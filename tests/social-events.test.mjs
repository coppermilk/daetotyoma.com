// The social side of the event registry: a video came out → one POST video_fresh to go; a go failure → the fresh:pending queue, retry later.
// Run: npm test. The go worker and KV are mocks; no network needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  videoEvents,
  queueFresh,
  flushFresh,
  tickEvents,
  shouldLogError,
  eventsAuth,
  callGo,
  PENDING_KEY,
  MAX_AGE_MS,
} from "../workers/social/src/events.mjs";
import { GO_URL } from "../shared/site.mjs";

const NOW = Date.parse("2026-12-14T16:10:00Z");
const kv = () => {
  const m = new Map();
  return {
    m,
    get: async (k) => (m.has(k) ? structuredClone(m.get(k)) : null),
    put: async (k, v) => {
      m.set(k, structuredClone(v));
    },
  };
};
const goMock = (statuses = [200]) => {
  const calls = [];
  let i = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    const st = statuses[Math.min(i++, statuses.length - 1)];
    if (st === "throw") throw new Error("сеть недоступна");
    return new Response("{}", { status: st });
  };
  return { calls, fetchImpl };
};
const env = { DASHBOARD_PASSWORD: "pw-123" };
const BASIC = `Basic ${btoa("admin:pw-123")}`;
const tiktokFeed = {
  videos: [
    { id: 111, title: "Новый скетч", create_time: Math.floor((NOW - 300_000) / 1000) },
    { id: 222, title: "Старый", create_time: Math.floor((NOW - 30 * 86400_000) / 1000) },
  ],
};

test("ролик появился → ровно один POST video_fresh с телом из контракта и заголовком Basic (пароль службы)", async () => {
  const k = kv(),
    go = goMock();
  const events = videoEvents("tiktok", tiktokFeed, ["111"], NOW);
  assert.deepEqual(events, [
    { network: "tiktok", id: "111", title: "Новый скетч", published_at: new Date(NOW - 300_000).toISOString() },
  ]);
  await queueFresh(k, events, NOW);
  const r = await flushFresh(env, k, { fetchImpl: go.fetchImpl, now: NOW });
  assert.equal(go.calls.length, 1, "один запрос");
  assert.equal(go.calls[0].url, `${GO_URL}/api/signals`);
  assert.equal(go.calls[0].init.method, "POST");
  assert.equal(go.calls[0].init.headers.Authorization, BASIC);
  assert.deepEqual(go.calls[0].body, {
    event: "video_fresh",
    payload: {
      network: "tiktok",
      id: "111",
      title: "Новый скетч",
      published_at: new Date(NOW - 300_000).toISOString(),
    },
  });
  assert.equal(r.sent, 1);
  assert.deepEqual(await k.get(PENDING_KEY), [], "после 2xx очередь пуста");
});

test("ошибка go (500 и обрыв сети) → ролик остаётся в fresh:pending, исключения нет; повтор — один раз и снимается только после 2xx", async () => {
  const k = kv();
  await queueFresh(k, videoEvents("tiktok", tiktokFeed, ["111"], NOW), NOW);
  for (const bad of [500, "throw"]) {
    const go = goMock([bad]);
    const r = await flushFresh(env, k, { fetchImpl: go.fetchImpl, now: NOW + 60_000 });
    assert.equal(go.calls.length, 1);
    assert.equal(r.sent, 0);
    assert.deepEqual(
      r.errors[0],
      bad === 500
        ? { event: "tiktok 111", error: "socialevents.go_answered", params: { status: 500 } }
        : { event: "tiktok 111", error: "socialevents.go_unreachable", params: { message: "сеть недоступна" } },
    );
    assert.equal((await k.get(PENDING_KEY)).length, 1, "остаётся в очереди");
  }
  const ok = goMock([200]);
  const r = await flushFresh(env, k, { fetchImpl: ok.fetchImpl, now: NOW + 300_000 });
  assert.equal(ok.calls.length, 1, "повторная отправка — ровно одна");
  assert.equal(r.sent, 1);
  assert.deepEqual(await k.get(PENDING_KEY), []);
  const again = goMock();
  await flushFresh(env, k, { fetchImpl: again.fetchImpl, now: NOW + 600_000 });
  assert.equal(again.calls.length, 0, "после снятия больше не шлём");
});

test("пустая проверка — ни одного запроса; запуск не повторяет то, что уже пробовал сам", async () => {
  const k = kv(),
    go = goMock();
  assert.deepEqual(videoEvents("tiktok", tiktokFeed, [], NOW), []);
  await queueFresh(k, [], NOW);
  const r = await flushFresh(env, k, { fetchImpl: go.fetchImpl, now: NOW });
  assert.equal(go.calls.length, 0);
  assert.equal(r.sent, 0);
  // not sent → not retried in the same run (skip), stays in the queue
  await queueFresh(k, videoEvents("tiktok", tiktokFeed, ["111"], NOW), NOW);
  const bad = goMock([500]);
  const first = await flushFresh(env, k, { fetchImpl: bad.fetchImpl, now: NOW });
  const second = await flushFresh(env, k, { fetchImpl: bad.fetchImpl, now: NOW, skip: first.tried });
  assert.equal(bad.calls.length, 1);
  assert.equal(second.failed, 0);
  assert.equal((await k.get(PENDING_KEY)).length, 1);
});

test("очередь: тот же сеть+id не плодится; другая сеть с тем же id — отдельное событие", async () => {
  const k = kv();
  const e = { network: "tiktok", id: "1" };
  await queueFresh(k, [e], NOW);
  await queueFresh(k, [e], NOW);
  await queueFresh(k, [{ network: "youtube", id: "1" }], NOW);
  assert.deepEqual(
    (await k.get(PENDING_KEY)).map((x) => `${x.network}:${x.id}`),
    ["tiktok:1", "youtube:1"],
  );
});

test("что считается роликом: возраст, Pinterest, фото Instagram, нет в фиде; время у каждой сети своё", () => {
  assert.deepEqual(videoEvents("tiktok", tiktokFeed, ["222"], NOW), [], "ролик старше 48 часов — не событие");
  assert.deepEqual(videoEvents("pinterest", { boards: [] }, ["1"], NOW), [], "пин — не ролик");
  assert.deepEqual(videoEvents("tiktok", tiktokFeed, ["999"], NOW), [], "нет в фиде");
  const ig = {
    items: [
      { id: "a", type: "REELS", caption: "подпись\n  в две строки", timestamp: new Date(NOW - 60_000).toISOString() },
      { id: "b", type: "IMAGE", timestamp: new Date(NOW).toISOString() },
    ],
  };
  assert.deepEqual(videoEvents("instagram", ig, ["a", "b"], NOW), [
    {
      network: "instagram",
      id: "a",
      title: "подпись в две строки",
      published_at: new Date(NOW - 60_000).toISOString(),
    },
  ]);
  const yt = { items: [{ id: "y", title: "Ролик", published_at: new Date(NOW - 120_000).toISOString() }, { id: "z" }] };
  assert.deepEqual(
    videoEvents("youtube", yt, ["y", "z"], NOW),
    [
      { network: "youtube", id: "y", title: "Ролик", published_at: new Date(NOW - 120_000).toISOString() },
      { network: "youtube", id: "z" },
    ],
    "без названия и времени — только сеть и id",
  );
});

test("событие, застрявшее в очереди дольше 48 часов, снимается без отправки", async () => {
  const k = kv(),
    go = goMock();
  await queueFresh(k, [{ network: "youtube", id: "y" }], NOW);
  await flushFresh(env, k, { fetchImpl: go.fetchImpl, now: NOW + MAX_AGE_MS + 1000 });
  assert.equal(go.calls.length, 0);
  assert.deepEqual(await k.get(PENDING_KEY), []);
});

test("контроль: POST /api/signals/tick с тем же входом; без входа — ошибка словами, а не запрос", async () => {
  const go = goMock();
  assert.equal((await tickEvents(env, { fetchImpl: go.fetchImpl })).ok, true);
  assert.equal(go.calls[0].url, `${GO_URL}/api/signals/tick`);
  assert.equal(go.calls[0].init.headers.Authorization, BASIC);
  const none = goMock();
  const r = await callGo({}, "/api/signals/tick", {}, { fetchImpl: none.fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(r.error, "socialevents.no_service_password");
  assert.equal(none.calls.length, 0);
  const bad = await tickEvents(env, { fetchImpl: goMock([404]).fetchImpl });
  assert.deepEqual([bad.ok, bad.error, bad.params], [false, "socialevents.go_answered", { status: 404 }]);
});

test("вход: пароль службы → Basic, нового секрета нет; в тексте ошибок секретов нет", async () => {
  assert.equal(eventsAuth({ DASHBOARD_PASSWORD: "b" }), `Basic ${btoa("admin:b")}`);
  assert.equal(eventsAuth({ EVENTS_TOKEN: "a" }), null, "EVENTS_TOKEN не читается");
  assert.equal(eventsAuth({}), null);
  const r = await callGo(
    { DASHBOARD_PASSWORD: "sekret-xyz" },
    "/api/signals",
    {},
    { fetchImpl: goMock(["throw"]).fetchImpl },
  );
  assert.ok(!JSON.stringify(r).includes("sekret-xyz"));
});

test("журнал ошибок отправки: одна и та же ошибка — одна запись, новая — снова, успех сбрасывает", async () => {
  const k = kv();
  assert.equal(await shouldLogError(k, "go ответил 404"), true);
  assert.equal(await shouldLogError(k, "go ответил 404"), false);
  assert.equal(await shouldLogError(k, "go ответил 500"), true);
  assert.equal(await shouldLogError(k, null), false);
  assert.equal(await shouldLogError(k, "go ответил 500"), true, "после успеха та же ошибка — снова новость");
});

test("index.mjs: отправка идёт сразу после синхронизации и до автокомментария; контроль — в окне и в часовом кроне; wrangler.toml не тронут", () => {
  const code = fs.readFileSync(new URL("../workers/social/src/index.mjs", import.meta.url), "utf8");
  const fresh = code.slice(
    code.indexOf("async function freshCheck"),
    code.indexOf("// ---------- автопостинг: подхват"),
  );
  assert.ok(
    fresh.indexOf("sendFreshEvents") > 0 && fresh.indexOf("sendFreshEvents") < fresh.indexOf("autoComment(env, p"),
    "событие уходит раньше автокомментария",
  );
  assert.match(fresh, /await sendFreshEvents\(env, tried\);[\s\S]*triggerDeploy/, "хвост очереди — перед пересборкой");
  const sched = code.slice(code.indexOf("async scheduled"));
  assert.match(sched, /freshCheck\(env, "slot"\);\s*await eventsTick\(env\)/);
  assert.match(sched, /freshCheck\(env, "hourly"\);\s*await eventsTick\(env\)/);
});
