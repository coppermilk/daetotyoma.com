// Admin usage log (functions/_lib/admin-usage.mjs): a counter of page visits in KV.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  viennaDay,
  deviceOf,
  pageKey,
  addVisit,
  noteVisit,
  readUsage,
  summarize,
  USAGE_PREFIX,
  shapeOf,
  elementKey,
  parseKey,
  addClick,
  addShown,
  noteHit,
  readElements,
  summarizeElements,
  CLICKS_PREFIX,
  SHOWN_PREFIX,
  KEYS_PER_PAGE,
  OTHER_KEY,
  ZONES,
  KINDS,
} from "../functions/_lib/admin-usage.mjs";
import { adminBlock, elementsBlock, elementName, targetName } from "../functions/_lib/usage.mjs";
import { withAdmin } from "./setup/admin.mjs";

const kvOf = (store = new Map()) => ({
  store,
  get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null),
  put: async (k, v) => {
    store.set(k, v);
  },
});
const req = (path, headers = {}) => new Request(`https://daetotyoma.com${path}`, { headers });
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1";

test("day and minute in Vienna time; phone by User-Agent; the page key is an id from the section map", () => {
  assert.deepEqual(
    viennaDay(Date.parse("2026-12-01T23:30:00Z")),
    { day: "2026-12-02", minute: 30 },
    "23:30 UTC is already the next day in Vienna",
  );
  assert.equal(deviceOf(PHONE), "m");
  assert.equal(deviceOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15"), "d");
  assert.equal(pageKey("/admin/dashboard/task/390"), "task");
  assert.equal(pageKey("/admin/team/board/task/390"), "task", "a task under the board is a thread too, not «Board»");
  assert.equal(pageKey("/admin/team/board/"), "team.board");
  assert.equal(pageKey("/admin/dashboard/1255"), "task");
  assert.equal(pageKey("/admin/search"), "search");
  assert.equal(pageKey("/admin/analytics/links/tg"), "analytics.links", "a detail page counts toward its list");
  assert.equal(
    pageKey("/admin/team/commands/access/"),
    "team.commands",
    "a page inside a menu item counts toward its item",
  );
  assert.equal(pageKey("/admin/team/spend"), "team.spend");
});

test("a visit goes to the day record: a page counter by device and an active minute; background requests do not count", async () => {
  const kv = kvOf(),
    env = { ADMIN_KV: kv },
    at = Date.parse("2026-12-01T10:00:20Z");
  assert.equal(
    await noteVisit(env, req("/admin/analytics/growth/", { "user-agent": PHONE }), "/admin/analytics/growth", at),
    true,
  );
  assert.equal(
    await noteVisit(
      env,
      req("/admin/analytics/growth/", { "user-agent": PHONE }),
      "/admin/analytics/growth",
      at + 10_000,
    ),
    true,
    "the same minute",
  );
  assert.equal(await noteVisit(env, req("/admin/analytics/growth/"), "/admin/analytics/growth", at + 120_000), true);
  assert.equal(
    await noteVisit(env, req("/admin/data.json", { "sec-fetch-dest": "empty" }), "/admin/data.json", at),
    false,
    "a script fetch is not a visit",
  );
  assert.equal(
    await noteVisit(env, new Request("https://daetotyoma.com/admin/refresh", { method: "POST" }), "/admin/refresh", at),
    false,
    "an action is not a page view",
  );
  assert.equal(await noteVisit({}, req("/admin/"), "/admin", at), false, "without storage — quietly nothing");
  const rec = JSON.parse(kv.store.get(`${USAGE_PREFIX}2026-12-01`));
  assert.deepEqual(rec.pages["analytics.growth"], { d: 1, m: 2 });
  assert.equal(rec.minutes.length, 2, "two different minutes");
  const u = await readUsage(env, 7, at + 3_600_000);
  assert.deepEqual([u.views, u.phone, u.phone_share, u.minutes_per_day, u.days_with_data], [3, 2, 67, 2, 1]);
  assert.deepEqual(u.pages[0], { page: "analytics.growth", d: 1, m: 2, n: 3 });
});

test("the summary and the «Usage» page block: empty is honest, no storage is said in words", () => {
  assert.deepEqual(addVisit(null, { key: "today", device: "d", minute: 5 }), {
    pages: { today: { d: 1, m: 0 } },
    minutes: [5],
  });
  const s = summarize(
    [
      {
        day: "2026-12-01",
        rec: { pages: { today: { d: 3, m: 1 }, "team.board": { d: 2, m: 0 } }, minutes: [1, 2, 3] },
      },
    ],
    30,
  );
  assert.equal(s.pages[0].page, "today");
  const html = adminBlock(s);
  assert.ok(html.includes("Сегодня") && html.includes("Команда → Доска") && html.includes("с телефона 17%"));
  assert.ok(
    adminBlock(null).includes("не подключено") &&
      adminBlock({ days: 7, views: 0 }).includes("переходов пока нет") &&
      adminBlock(undefined) === "",
  );
});

// ---------- button and link counter ----------

test("an element's target is reduced to a route: numbers, role, link and sketch names become a star, a trailing action stays", () => {
  assert.equal(shapeOf("/admin/dashboard/2073/status/done"), "/admin/dashboard/*/status/done");
  assert.equal(shapeOf("/admin/dashboard/task/511"), "/admin/dashboard/task/*");
  assert.equal(shapeOf("/admin/team/board/task/511"), "/admin/team/board/task/*");
  assert.equal(shapeOf("/admin/team/board/task/511?back=board"), "/admin/team/board/task/*?back=board");
  assert.equal(
    shapeOf("/admin/team/board/?view=archive"),
    "/admin/team/board?view=archive",
    "a board view is not a task",
  );
  assert.equal(shapeOf("/admin/dashboard/team/site-lead/pause"), "/admin/dashboard/team/*/pause");
  assert.equal(shapeOf("/admin/analytics/links/tiktok/39rvmry"), "/admin/analytics/links/*");
  assert.equal(shapeOf("/admin/analytics/links/tg-collabs/delete"), "/admin/analytics/links/*/delete");
  assert.equal(
    shapeOf("/admin/analytics/links/sync"),
    "/admin/analytics/links/sync",
    "a list action is not a link name",
  );
  assert.equal(shapeOf("/admin/analytics/links/#new"), "/admin/analytics/links#new");
  assert.equal(shapeOf("/admin/content/video/7716593931009608982/?tab=links"), "/admin/content/video/*?tab=links");
  assert.equal(shapeOf("/admin/content/video/uJHbRJgjTi4/merge"), "/admin/content/video/*/merge");
  assert.equal(shapeOf("/admin/content/video/"), "/admin/content/video", "the list is not a sketch");
  assert.equal(
    shapeOf("/admin/content/video/posts/"),
    "/admin/content/video/posts",
    "a page inside «Videos» is not a sketch id",
  );
  assert.equal(shapeOf("/admin/team/docs/board/"), "/admin/team/docs/*");
  assert.equal(
    shapeOf("/admin/team/docs/start/"),
    "/admin/team/docs/start",
    "pages inside «Documents» are not a document name",
  );
  assert.equal(shapeOf("/admin/team/docs/competitors/"), "/admin/team/docs/competitors");
  assert.equal(shapeOf("/admin/team/staff/site-lead/"), "/admin/team/staff/*");
  assert.equal(
    shapeOf("/admin/team/spend/?days=90"),
    "/admin/team/spend?days=90",
    "the period switcher is its own element",
  );
  assert.equal(
    shapeOf("/admin/team/spend/#tokens"),
    "/admin/team/spend#tokens",
    "the block anchor of a merged page is as the script sent it",
  );
  assert.equal(shapeOf("ext:www.tiktok.com"), "ext:www.tiktok.com");
  assert.equal(shapeOf(""), "");
});

test("element key: kind|zone|route|label; an unknown kind or zone, an empty element and junk do not count", () => {
  assert.equal(
    elementKey("b|main|/admin/dashboard/2073/status/approved|Принять"),
    "b|main|/admin/dashboard/*/status/approved|Принять",
  );
  assert.equal(elementKey("a|top|/admin/content/video/|"), "a|top|/admin/content/video|");
  assert.equal(elementKey("s|bar||Ещё"), "s|bar||Ещё");
  assert.equal(
    elementKey("b|main||кнопка | с чертой"),
    "b|main||кнопка с чертой",
    "a bar in the label does not break the key",
  );
  for (const bad of ["z|top|/x|y", "a|side|/x|", "b|main||", "", null, "просто текст", { a: 1 }])
    assert.equal(elementKey(bad), null);
  assert.ok(elementKey(`b|main||${"я".repeat(500)}`).length < 90, "the label is cut");
  assert.deepEqual(parseKey("b|main|/admin/limit|Сохранить"), {
    kind: "b",
    zone: "main",
    target: "/admin/limit",
    label: "Сохранить",
  });
  assert.deepEqual(
    [KINDS, ZONES],
    [
      ["a", "b", "s"],
      ["top", "sub", "bar", "pop", "main"],
    ],
  );
});

test("clicks and impressions pile up in their day records; a page remembers no more than the ceiling of distinct elements — the rest go to «other»", () => {
  let c = addClick(null, { page: "today", key: "b|main||Принять", device: "d" });
  c = addClick(c, { page: "today", key: "b|main||Принять", device: "m" });
  assert.deepEqual(c, { today: { "b|main||Принять": [1, 1] } });
  const s = addShown(
    addShown(null, {
      page: "today",
      keys: ["a|top|/admin/content/video|", "a|top|/admin/content/video|", "b|main||Принять"],
    }),
    { page: "today", keys: ["b|main||Принять"] },
  );
  assert.deepEqual(
    s,
    { today: { "a|top|/admin/content/video|": 1, "b|main||Принять": 2 } },
    "a repeat in one message is one impression",
  );
  let full = null;
  for (let i = 0; i < KEYS_PER_PAGE + 5; i++)
    full = addClick(full, { page: "video", key: `b|main||кнопка ${i}`, device: "d" });
  assert.equal(Object.keys(full.video).length, KEYS_PER_PAGE + 1);
  assert.deepEqual(full.video[OTHER_KEY], [5, 0]);
  assert.deepEqual(
    addClick(full, { page: "video", key: "b|main||кнопка 0", device: "d" }).video["b|main||кнопка 0"],
    [2, 0],
    "a known element still counts after the ceiling",
  );
});

test("script message → record → summary: clicked ones on top, shown without clicks as a separate list", async () => {
  const kv = kvOf(),
    env = { ADMIN_KV: kv },
    at = Date.parse("2026-12-08T10:00:00Z");
  const post = (ua) =>
    new Request("https://daetotyoma.com/admin/usage/hit", { method: "POST", headers: ua ? { "user-agent": ua } : {} });
  assert.equal(
    await noteHit(
      env,
      post(),
      {
        t: "s",
        p: "/admin/today/",
        keys: [
          "a|top|/admin/content/video/|",
          "b|main|/admin/dashboard/2073/status/approved|Принять",
          "b|main|/admin/dashboard/2173/status/approved|Принять",
          "мусор",
          "a|top|/admin/team/board/|",
        ],
      },
      at,
    ),
    3,
    "two «Принять» buttons are one route",
  );
  assert.equal(
    await noteHit(
      env,
      post(PHONE),
      { t: "c", p: "/admin/today/?msg=x", k: "b|main|/admin/dashboard/2073/status/approved|Принять" },
      at,
    ),
    1,
  );
  assert.equal(
    await noteHit(
      env,
      post(),
      { t: "c", p: "/admin/today/", k: "b|main|/admin/dashboard/2411/status/approved|Принять" },
      at,
    ),
    1,
  );
  assert.equal(await noteHit(env, post(), { t: "c", p: "/admin/team/board/task/511", k: "s|main||подробнее" }, at), 1);
  for (const bad of [
    null,
    "строка",
    {},
    { t: "c", p: "/admin/today/", k: "мусор" },
    { t: "s", p: "/admin/today/", keys: "не список" },
    { t: "s", p: "/admin/today/", keys: [] },
    { t: "x" },
  ])
    assert.equal(await noteHit(env, post(), bad, at), 0);
  assert.equal(
    await noteHit({}, post(), { t: "c", p: "/admin/today/", k: "s|main||подробнее" }, at),
    0,
    "without storage — quietly nothing",
  );
  assert.deepEqual(JSON.parse(kv.store.get(`${CLICKS_PREFIX}2026-12-08`)), {
    today: { "b|main|/admin/dashboard/*/status/approved|Принять": [1, 1] },
    task: { "s|main||подробнее": [1, 0] },
  });
  assert.deepEqual(Object.keys(JSON.parse(kv.store.get(`${SHOWN_PREFIX}2026-12-08`)).today).length, 3);
  assert.ok(!kv.store.has(`${USAGE_PREFIX}2026-12-08`), "messages do not touch the visit log");
  const e = await readElements(env, 7, at + 3_600_000);
  assert.deepEqual([e.known, e.clicked, e.clicks, e.never_total, e.days_with_data], [4, 2, 3, 2, 1]);
  assert.deepEqual(e.elements[0], {
    page: "today",
    kind: "b",
    zone: "main",
    target: "/admin/dashboard/*/status/approved",
    label: "Принять",
    n: 2,
    d: 1,
    m: 1,
    shown: 1,
  });
  assert.deepEqual(
    e.never.map((x) => x.target),
    ["/admin/content/video", "/admin/team/board"],
  );
  assert.equal(
    (await readElements(env, 7, at, 1)).never.length,
    1,
    "the list is no longer than the limit, the total is never_total",
  );
  assert.equal(await readElements({}, 7, at), null);
});

test("the «buttons and links» block on «Usage»: an element in words, a page by name, foreign text escaped; empty is honest", () => {
  assert.equal(targetName("/admin/content/video"), "Контент → Видео");
  assert.equal(targetName("/admin/content/queue#new"), "Контент → Очередь#new");
  assert.equal(targetName("/admin/team/spend#tokens"), "Команда → Расход#tokens");
  assert.equal(targetName("/admin/today"), "Сегодня", "a one-page section without a repeated name");
  assert.equal(targetName("/admin/video"), "/admin/video", "an old address is not a page — it stays a route");
  assert.equal(targetName("ext:www.tiktok.com"), "наружу: www.tiktok.com");
  assert.equal(targetName("/admin/dashboard/*/reply"), "/admin/dashboard/*/reply");
  assert.equal(
    elementName({ kind: "a", zone: "bar", target: "/admin/content/video", label: "" }),
    "ссылка → Контент → Видео · нижняя панель",
  );
  assert.equal(
    elementName({ kind: "b", zone: "main", target: "/admin/limit", label: "Сохранить" }),
    "кнопка «Сохранить» → /admin/limit",
  );
  const sum = summarizeElements(
    [{ day: "2026-12-08", rec: { today: { "b|main||<b>Принять</b>": [2, 1] } } }],
    [{ day: "2026-12-08", rec: { today: { "b|main||<b>Принять</b>": 5, "a|top|/admin/analytics/growth|": 5 } } }],
    7,
  );
  const html = elementsBlock(sum, 7);
  assert.ok(
    html.includes("элементов 2, нажимали 1, нажатий 3") &&
      html.includes("&lt;b&gt;Принять&lt;/b&gt;") &&
      !html.includes("<b>Принять</b>"),
  );
  assert.ok(html.includes("Показывали, но не нажимали (1)") && html.includes("ссылка → Аналитика → Рост · шапка"));
  assert.ok(
    elementsBlock(null, 7).includes("пока нет") &&
      elementsBlock({ known: 0 }, 7).includes("пока нет") &&
      elementsBlock(undefined, 7) === "",
  );
  assert.ok(
    adminBlock({
      ...summarize([{ day: "2026-12-08", rec: { pages: { today: { d: 1, m: 0 } }, minutes: [1] } }], 7),
      elements: sum,
    }).includes("Админка: кнопки и ссылки за 7 дн."),
  );
});

test("route POST /admin/usage/hit: behind the password, only from its own pages, an empty answer; junk and a large body do not break it", async () => {
  const kv = new Map();
  await withAdmin(
    async ({ hit }) => {
      const send = (body, headers = {}) =>
        hit("/admin/usage/hit", { method: "POST", headers: { "content-type": "text/plain", ...headers }, body });
      const ok = await send(JSON.stringify({ t: "c", p: "/admin/today/", k: "a|top|/admin/content/video/|" }));
      assert.equal(ok.status, 204);
      assert.equal(await ok.text(), "");
      assert.equal((await send("не json")).status, 204);
      assert.equal(
        (
          await send(
            JSON.stringify({ t: "s", p: "/admin/today/", keys: Array(20_000).fill("a|top|/admin/content/video/|") }),
          )
        ).status,
        204,
        "a body too large is silently dropped",
      );
      assert.equal(
        (
          await send(JSON.stringify({ t: "c", p: "/admin/today/", k: "a|top|/admin/content/video/|" }), {
            "sec-fetch-site": "cross-site",
          })
        ).status,
        403,
      );
    },
    { kv },
  );
  const day = [...kv.keys()].find((k) => k.startsWith(CLICKS_PREFIX));
  assert.deepEqual(
    JSON.parse(kv.get(day)),
    { today: { "a|top|/admin/content/video|": [1, 0] } },
    "one click counted — its own",
  );
  assert.ok(![...kv.keys()].some((k) => k.startsWith(SHOWN_PREFIX)));
});

test("the shell script puts the counter on every link, button and disclosure itself — without page markup", () => {
  const js = fs.readFileSync(new URL("../public/admin/assets/admin.js", import.meta.url), "utf8");
  for (const need of [
    '"/admin/usage/hit"',
    "a[href], button, summary, input[type=submit], [role=button]",
    "keepalive: true",
    'closest("[data-u]")',
    "getClientRects()",
    "}, true);",
  ])
    assert.ok(js.includes(need), need);
  for (const zone of ZONES) assert.ok(js.includes(`"${zone}"`), `zone ${zone}`);
});
