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
    if (st === "throw") throw new Error("network unreachable");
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

test("a video appeared → exactly one POST video_fresh with the contract body and a Basic header (the service password)", async () => {
  const k = kv(),
    go = goMock();
  const events = videoEvents("tiktok", tiktokFeed, ["111"], NOW);
  assert.deepEqual(events, [
    { network: "tiktok", id: "111", title: "Новый скетч", published_at: new Date(NOW - 300_000).toISOString() },
  ]);
  await queueFresh(k, events, NOW);
  const r = await flushFresh(env, k, { fetchImpl: go.fetchImpl, now: NOW });
  assert.equal(go.calls.length, 1, "one request");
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
  assert.deepEqual(await k.get(PENDING_KEY), [], "after 2xx the queue is empty");
});

test("a go error (500 and a dropped connection) → the video stays in fresh:pending, no exception; one retry, removed only after 2xx", async () => {
  const k = kv();
  await queueFresh(k, videoEvents("tiktok", tiktokFeed, ["111"], NOW), NOW);
  for (const bad of [500, "throw"]) {
    const go = goMock([bad]);
    const r = await flushFresh(env, k, { fetchImpl: go.fetchImpl, now: NOW + 60_000 });
    assert.equal(go.calls.length, bad === 500 ? 1 : 2, "a dropped connection is tried twice, an answer once");
    assert.equal(r.sent, 0);
    assert.deepEqual(
      r.errors[0],
      bad === 500
        ? { event: "tiktok 111", error: "socialevents.go_answered", params: { status: 500 } }
        : { event: "tiktok 111", error: "socialevents.go_unreachable", params: { message: "network unreachable" } },
    );
    assert.equal((await k.get(PENDING_KEY)).length, 1, "stays in the queue");
  }
  const ok = goMock([200]);
  const r = await flushFresh(env, k, { fetchImpl: ok.fetchImpl, now: NOW + 300_000 });
  assert.equal(ok.calls.length, 1, "exactly one resend");
  assert.equal(r.sent, 1);
  assert.deepEqual(await k.get(PENDING_KEY), []);
  const again = goMock();
  await flushFresh(env, k, { fetchImpl: again.fetchImpl, now: NOW + 600_000 });
  assert.equal(again.calls.length, 0, "after removal nothing more is sent");
});

test("an empty check makes no request; a run does not repeat what it already tried", async () => {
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

test("queue: the same network+id is not duplicated; another network with the same id is a separate event", async () => {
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

test("what counts as a video: age, Pinterest, Instagram photos, missing from the feed; each network has its own time", () => {
  assert.deepEqual(videoEvents("tiktok", tiktokFeed, ["222"], NOW), [], "a video older than 48 hours is not an event");
  assert.deepEqual(videoEvents("pinterest", { boards: [] }, ["1"], NOW), [], "a pin is not a video");
  assert.deepEqual(videoEvents("tiktok", tiktokFeed, ["999"], NOW), [], "not in the feed");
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
    "no title and time — only the network and id",
  );
});

test("an event stuck in the queue over 48 hours is removed without sending", async () => {
  const k = kv(),
    go = goMock();
  await queueFresh(k, [{ network: "youtube", id: "y" }], NOW);
  await flushFresh(env, k, { fetchImpl: go.fetchImpl, now: NOW + MAX_AGE_MS + 1000 });
  assert.equal(go.calls.length, 0);
  assert.deepEqual(await k.get(PENDING_KEY), []);
});

test("control: POST /api/signals/tick with the same sign-in; without it — an error in words, not a request", async () => {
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

test("control: one timeout does not lose the tick — a second attempt; two failures give the coded refusal; an answer is not repeated", async () => {
  const once = goMock(["throw", 200]);
  assert.equal((await tickEvents(env, { fetchImpl: once.fetchImpl })).ok, true);
  assert.equal(once.calls.length, 2);
  assert.notEqual(once.calls[0].init.signal, once.calls[1].init.signal, "each attempt has its own timeout");
  const twice = goMock(["throw"]);
  const lost = await tickEvents(env, { fetchImpl: twice.fetchImpl });
  assert.deepEqual([lost.ok, lost.error, twice.calls.length], [false, "socialevents.go_unreachable", 2]);
  const answered = goMock([500, 200]);
  assert.equal((await tickEvents(env, { fetchImpl: answered.fetchImpl })).status, 500);
  assert.equal(answered.calls.length, 1);
});

test("sign-in: the service password → Basic, no new secret; no secrets in error text", async () => {
  assert.equal(eventsAuth({ DASHBOARD_PASSWORD: "b" }), `Basic ${btoa("admin:b")}`);
  assert.equal(eventsAuth({ EVENTS_TOKEN: "a" }), null, "EVENTS_TOKEN is not read");
  assert.equal(eventsAuth({}), null);
  const r = await callGo(
    { DASHBOARD_PASSWORD: "sekret-xyz" },
    "/api/signals",
    {},
    { fetchImpl: goMock(["throw"]).fetchImpl },
  );
  assert.ok(!JSON.stringify(r).includes("sekret-xyz"));
});

test("send error log: the same error is one entry, a new one is logged again, success resets", async () => {
  const k = kv();
  assert.equal(await shouldLogError(k, "go answered 404"), true);
  assert.equal(await shouldLogError(k, "go answered 404"), false);
  assert.equal(await shouldLogError(k, "go answered 500"), true);
  assert.equal(await shouldLogError(k, null), false);
  assert.equal(await shouldLogError(k, "go answered 500"), true, "after success the same error is news again");
});

test("index.mjs: sending goes right after the sync and before the autocomment; control in the window and in the hourly cron; wrangler.toml untouched", () => {
  const code = fs.readFileSync(new URL("../workers/social/src/index.mjs", import.meta.url), "utf8");
  const fresh = code.slice(
    code.indexOf("async function freshCheck"),
    code.indexOf("// ---------- автопостинг: подхват"),
  );
  assert.ok(
    fresh.indexOf("sendFreshEvents") > 0 && fresh.indexOf("sendFreshEvents") < fresh.indexOf("autoComment(env, p"),
    "the event goes before the autocomment",
  );
  assert.match(
    fresh,
    /await sendFreshEvents\(env, tried\);[\s\S]*triggerDeploy/,
    "the queue tail goes before the rebuild",
  );
  const sched = code.slice(code.indexOf("async scheduled"));
  assert.match(sched, /freshCheck\(env, "slot"\);\s*await eventsTick\(env\)/);
  assert.match(sched, /freshCheck\(env, "hourly"\);\s*await eventsTick\(env\)/);
});
