// The social worker: honest Instagram insights and the sync log (errors are shown, not swallowed).
// Pure functions from workers/social/src/lib.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  parseInsightsBatch,
  insightsVerdict,
  appendLog,
  filterLog,
  LOG_MAX,
  pinStats,
  pinMetrics90d,
  pinEmptyReason,
  normalizePinterest,
  pinPages,
  pinLifetime,
  pinAnalyticsQueue,
  pinAnalyticsStop,
  PIN_PAGE_SIZE,
  ytIsShort,
} from "../workers/social/src/lib.mjs";
import { pinViews, itemsOf, summarize, pinterestStats, PINTEREST_VIEWS } from "../shared/metrics.mjs";
import { phraseOf } from "../shared/phrases/refusals.mjs";

const media = [{ id: "1" }, { id: "2" }, { id: "3" }];
const okBody = (views) =>
  JSON.stringify({
    data: [
      { name: "views", values: [{ value: views }] },
      { name: "likes", total_value: { value: 5 } },
    ],
  });
const errBody = JSON.stringify({
  error: { message: "(#4) Application request limit reached", type: "OAuthException", code: 4 },
});

test("insights: successful batch answers → metrics by id, errors collapse with a counter", () => {
  const { out, errors } = parseInsightsBatch(media, [
    { code: 200, body: okBody(100) },
    { code: 400, body: errBody },
    { code: 400, body: errBody },
  ]);
  assert.deepEqual(out, { 1: { views: 100, likes: 5 } });
  assert.deepEqual(errors, ["400 (#4) Application request limit reached ×2"]);
});

test("insights: a batch without an answer does not multiply per-video errors, neither does broken JSON", () => {
  assert.deepEqual(parseInsightsBatch(media, []), { out: {}, errors: [] });
  assert.deepEqual(parseInsightsBatch(media, null), { out: {}, errors: [] });
  const { out, errors } = parseInsightsBatch(media, [
    { code: 200, body: "не json" },
    { code: 500, body: "" },
  ]);
  assert.deepEqual(out, { 1: {} });
  // an error Meta did not name is coded words of the worker; the line reads as before
  assert.deepEqual(errors, [{ error: "social.insights_unnamed", params: { status: "500" } }]);
  assert.equal(phraseOf(errors[0]), "500 ошибка insights");
  const twice = parseInsightsBatch(media, [
    { code: 500, body: "" },
    { code: 500, body: "" },
  ]).errors;
  assert.deepEqual(twice, [{ error: "social.insights_unnamed_times", params: { status: "500", times: 2 } }]);
  assert.equal(phraseOf(twice[0]), "500 ошибка insights ×2");
});

test("verdict: no views on any video while there were before → fatal (do not overwrite the feed)", () => {
  const prev = { items: [{ id: "a", views: 10 }] };
  const v = insightsVerdict(
    { insights: { asked: 100, got: 0, errors: ["400 (#4) Application request limit reached ×100"] } },
    prev,
  );
  assert.equal(v.fatal, true);
  assert.deepEqual(v.error, {
    error: "social.insights_none_errors",
    params: { asked: 100, errors: "400 (#4) Application request limit reached ×100" },
  });
  assert.deepEqual(
    insightsVerdict({ insights: { asked: 100, got: 0, errors: [] } }, prev).error,
    { error: "social.insights_none", params: { asked: 100 } },
    "no errors — no tail",
  );
});

test("verdict: a first sync without views is not fatal but a warning; some without views is a warning; all present — nothing", () => {
  const first = insightsVerdict({ insights: { asked: 50, got: 0, errors: [] } }, null);
  assert.equal(first.fatal, false);
  assert.deepEqual(first.warning, { error: "social.insights_none", params: { asked: 50 } });
  assert.match(phraseOf(first.warning), /просмотров нет ни у одного из 50/);
  const part = insightsVerdict(
    { insights: { asked: 100, got: 97, errors: ["500 ошибка insights ×3"] } },
    { items: [{ views: 1 }] },
  );
  assert.equal(part.fatal, false);
  assert.deepEqual(part.warning, {
    error: "social.insights_some_errors",
    params: { got: 97, asked: 100, errors: "500 ошибка insights ×3" },
  });
  assert.match(phraseOf(part.warning), /просмотры есть у 97 из 100 роликов — 500/);
  // the list holds words of the worker (an unnamed error): the warning is the line, both phrases in it
  const own = insightsVerdict(
    {
      insights: {
        asked: 100,
        got: 97,
        errors: [{ error: "social.insights_unnamed_times", params: { status: "500", times: 3 } }],
      },
    },
    { items: [{ views: 1 }] },
  );
  assert.equal(own.warning, "insights: просмотры есть у 97 из 100 роликов — 500 ошибка insights ×3");
  assert.deepEqual(insightsVerdict({ insights: { asked: 100, got: 100, errors: [] } }, { items: [{ views: 1 }] }), {
    fatal: false,
    error: null,
    warning: null,
  });
  assert.deepEqual(
    insightsVerdict({}, null),
    { fatal: false, error: null, warning: null },
    "a feed without the insights block (old worker) — no verdict",
  );
});

test("log: a ring of LOG_MAX entries, selection by days and network, newest first", () => {
  let log = [];
  for (let i = 0; i < LOG_MAX + 20; i++)
    log = appendLog(log, {
      at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      platform: i % 2 ? "tiktok" : "instagram",
      ok: i % 7 !== 0,
    });
  assert.equal(log.length, LOG_MAX, "old entries are pushed out");
  assert.equal(log[0].at, new Date(Date.UTC(2026, 10, 1, 0, 20)).toISOString());
  const now = Date.UTC(2026, 10, 1, 12, 0);
  const all = filterLog(log, { days: 1, limit: 300, now });
  assert.equal(all.length, LOG_MAX);
  assert.ok(all[0].at > all[1].at, "newest first");
  const ig = filterLog(log, { days: 1, platform: "instagram", limit: 5, now });
  assert.equal(ig.length, 5);
  assert.ok(ig.every((e) => e.platform === "instagram"));
  assert.equal(
    filterLog(log, { days: 1, limit: 300, now: now + 3 * 86_400_000 }).length,
    0,
    "older than the window — left out",
  );
  assert.deepEqual(filterLog(null, {}), []);
});

test("Pinterest: parsing pin analytics — totals, the daily sum, empty", () => {
  assert.deepEqual(
    pinStats({
      all: { lifetime_metrics: { IMPRESSION: 1200, SAVE: 15, PIN_CLICK: 40, OUTBOUND_CLICK: 3, VIDEO_MRC_VIEW: 800 } },
    }),
    { impressions: 1200, saves: 15, clicks: 40, outbound_clicks: 3, video_views: 800 },
  );
  assert.deepEqual(
    pinStats({ all: { daily_metrics: [{ metrics: { IMPRESSION: 10, SAVE: 1 } }, { metrics: { IMPRESSION: 5 } }] } }),
    { impressions: 15, saves: 1, clicks: null, outbound_clicks: null, video_views: null },
  );
  assert.equal(pinStats({ all: {} }), null);
  assert.equal(pinStats(null), null);
  // The PinAnalyticsResponse schema: period numbers are summary_metrics; lifetime_metrics holds only comments and reactions (or is
  // empty) and used to shadow the totals, which produced «asked 25 · got 0 · errors []»
  assert.deepEqual(
    pinStats({
      all: {
        lifetime_metrics: {},
        summary_metrics: {
          IMPRESSION: 240,
          SAVE: 20,
          PIN_CLICK: 37,
          OUTBOUND_CLICK: 20,
          VIDEO_MRC_VIEW: 20,
          SAVE_RATE: 0.18,
        },
        daily_metrics: [],
      },
    }),
    { impressions: 240, saves: 20, clicks: 37, outbound_clicks: 20, video_views: 20 },
  );
  assert.deepEqual(
    pinStats({
      all: {
        lifetime_metrics: { TOTAL_COMMENTS: 2, TOTAL_REACTIONS: 5 },
        daily_metrics: [
          { data_status: "READY", metrics: { IMPRESSION: 7, VIDEO_MRC_VIEW: 3 } },
          { data_status: "PROCESSING", metrics: {} },
        ],
      },
    }),
    { impressions: 7, saves: null, clicks: null, outbound_clicks: null, video_views: 3 },
    "no summary — the sum of daily values, lifetime does not override it",
  );
  assert.equal(
    pinStats({
      all: {
        lifetime_metrics: { TOTAL_COMMENTS: 2 },
        summary_metrics: {},
        daily_metrics: [{ data_status: "BEFORE_PIN_CREATED", metrics: {} }],
      },
    }),
    null,
    "empty gives null",
  );
  // an answer without numbers is coded words of the worker (its shape in the parameters); the line reads as before
  const shape = pinEmptyReason({
    all: {
      lifetime_metrics: {},
      summary_metrics: {},
      daily_metrics: [{ data_status: "BEFORE_PIN_CREATED" }, { data_status: "READY" }],
    },
  });
  assert.deepEqual(shape, {
    error: "social.pin_analytics_shape_statuses",
    params: {
      path: "/v5/pins/…/analytics",
      summary: "{}",
      lifetime: "{}",
      days: 2,
      statuses: "BEFORE_PIN_CREATED,READY",
    },
  });
  assert.match(
    phraseOf(shape),
    /^\/v5\/pins\/…\/analytics: 200 без чисел: summary \{\}, lifetime \{\}, дней 2 \(BEFORE_PIN_CREATED,READY\)$/,
  );
  assert.deepEqual(pinEmptyReason({}), {
    error: "social.pin_analytics_empty",
    params: { path: "/v5/pins/…/analytics" },
  });
  assert.equal(phraseOf(pinEmptyReason({})), "/v5/pins/…/analytics: 200 без чисел: пустой ответ");
  assert.equal(phraseOf(pinEmptyReason({}, 3)), "/v5/pins/…/analytics: 200 без чисел: пустой ответ ×3");
  assert.equal(
    phraseOf(pinEmptyReason({ items: [] }, 2)),
    "/v5/pins/…/analytics: 200 без чисел: ключи ответа items ×2",
  );
  // pin_metrics of the pin list (boards/{id}/pins?pin_metrics=true) — a fallback source for 90 days
  assert.deepEqual(
    pinMetrics90d({ "90d": { pin_click: 7, impression: 2, clickthrough: 3 }, lifetime_metrics: { impression: 9 } }),
    { impressions: 2, saves: null, clicks: 7, outbound_clicks: 3, video_views: null },
  );
  assert.equal(pinMetrics90d({ "90d": {} }), null);
  assert.equal(pinMetrics90d(null), null);
  const feed = normalizePinterest(
    { username: "u", follower_count: 1, monthly_views: 2 },
    [{ id: "b", name: "B" }],
    {
      b: [
        {
          id: "1",
          title: "x",
          media: { media_type: "video", images: { "600x": { url: "https://i/1.jpg", width: 600, height: 900 } } },
        },
      ],
    },
    { 1: { impressions: 9, saves: 0, clicks: 0, outbound_clicks: 0, video_views: 4, as_of: "2026-11-20" } },
    Date.parse("2026-11-26T03:10:00Z"),
  );
  const pin = feed.boards[0].pins[0];
  assert.equal(pin.is_video, true);
  assert.deepEqual(
    pin.stats,
    {
      impressions: 9,
      saves: 0,
      clicks: 0,
      outbound_clicks: 0,
      video_views: 4,
      days: 90,
      period: "90d",
      as_of: "2026-11-20",
    },
    "the analytics cache carries the measurement date",
  );
  assert.equal(pin.lifetime, null);
  const fromList = normalizePinterest(
    null,
    [{ id: "b", name: "B" }],
    {
      b: [
        {
          id: "2",
          title: "y",
          pin_metrics: { "90d": { impression: 50, save: 1 } },
          media: { images: { "600x": { url: "https://i/2.jpg" } } },
        },
      ],
    },
    {},
    Date.parse("2026-11-26T03:10:00Z"),
  );
  assert.deepEqual(
    fromList.boards[0].pins[0].stats,
    {
      impressions: 50,
      saves: 1,
      clicks: null,
      outbound_clicks: null,
      video_views: null,
      days: 90,
      period: "90d",
      as_of: "2026-11-26",
    },
    "no analytics — the list's pin_metrics",
  );
});

// The full Pinterest feed: all pages of the list by bookmark, lifetime from pin_metrics, the analytics queue
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/pinterest-pages.json", import.meta.url), "utf8"));

test("Pinterest: pagination by bookmark — all three pages, parameters repeat, bookmark is passed", async () => {
  const calls = [];
  const get = async (path, params) => {
    calls.push({ path, params });
    return fixture.pages[calls.length - 1];
  };
  const r = await pinPages(get, "boards/b/pins", { page_size: String(PIN_PAGE_SIZE), pin_metrics: "true" });
  assert.equal(r.items.length, 5, "before: the first page has 2 pins; after: all 5");
  assert.equal(r.pages, 3);
  assert.equal(r.more, false);
  assert.deepEqual(
    calls.map((c) => c.params.bookmark ?? null),
    [null, "bm-page-2", "bm-page-3"],
  );
  assert.ok(calls.every((c) => c.params.page_size === "250" && c.params.pin_metrics === "true"));
  assert.ok(
    r.items.some((p) => p.id === "1010354497667136634"),
    "the pin from the third page is in the feed",
  );
  // the page limit: no further, more = true
  const capped = await pinPages(async () => ({ items: [{ id: "x" }], bookmark: "again" }), "boards", {}, 4);
  assert.deepEqual([capped.items.length, capped.pages, capped.more], [4, 4, true]);
});

test("Pinterest: the normalized feed — every pin has 90-day stats, lifetime where Pinterest gave it", async () => {
  let i = 0;
  const { items } = await pinPages(async () => fixture.pages[i++], "boards/b/pins");
  const feed = normalizePinterest(
    { username: "u" },
    [{ id: "b", name: "Скетчи", pin_count: 5 }],
    { b: items },
    {},
    Date.parse("2026-11-26T03:10:00Z"),
  );
  const pins = feed.boards[0].pins;
  assert.equal(pins.length, 5);
  assert.ok(pins.every((p) => p.stats?.period === "90d" && p.stats.days === 90));
  assert.deepEqual(pins[0].lifetime, {
    impressions: 1001,
    saves: 11,
    clicks: 20,
    outbound_clicks: 1,
    reactions: 3,
    comments: 1,
    period: "lifetime",
  });
  assert.equal(
    pins.find((p) => p.id === "1010354497667136634").lifetime,
    null,
    "no lifetime_metrics — null, not zeros",
  );
  assert.equal(pinLifetime({ lifetime_metrics: {} }), null);
});

test("Pinterest: the analytics queue — first those without numbers (newest first), then fresh ones with yesterday's numbers, then the oldest", () => {
  const now = Date.parse("2026-11-26T03:10:00Z");
  const pins = [
    { id: "old-cached", created_at: "2025-01-01" },
    { id: "never-new", created_at: "2026-11-25" },
    { id: "never-old", created_at: "2025-05-01" },
    { id: "recent-stale", created_at: "2026-11-20" },
    { id: "recent-fresh", created_at: "2026-11-21" },
    { id: "mid-cached", created_at: "2026-03-01" },
  ];
  const cache = {
    "old-cached": { as_of: "2026-11-10" },
    "recent-stale": { as_of: "2026-11-24" },
    "recent-fresh": { as_of: "2026-11-26" },
    "mid-cached": { as_of: "2026-11-20" },
  };
  assert.deepEqual(
    pinAnalyticsQueue(pins, cache, 10, now).map((p) => p.id),
    ["never-new", "never-old", "recent-stale", "old-cached", "mid-cached", "recent-fresh"],
  );
  assert.deepEqual(
    pinAnalyticsQueue(pins, cache, 2, now).map((p) => p.id),
    ["never-new", "never-old"],
    "at most limit per run",
  );
  // 181 pins, 25 a night: after 8 nights all have numbers
  const many = Array.from({ length: 181 }, (_, k) => ({
    id: String(k),
    created_at: new Date(now - k * 86_400_000).toISOString(),
  }));
  const c = {};
  let nights = 0;
  while (Object.keys(c).length < many.length && nights < 20) {
    for (const p of pinAnalyticsQueue(many, c, 25, now + nights * 86_400_000))
      c[p.id] = { as_of: new Date(now + nights * 86_400_000).toISOString().slice(0, 10) };
    nights++;
  }
  assert.equal(nights, 8);
});

test("Pinterest: video views count as views (Tyoma's decision 26.11, №196), impressions never", () => {
  assert.equal(
    PINTEREST_VIEWS,
    true,
    "DECISIONS 26.11.2026: Pinterest analytics is part of the site's overall analytics",
  );
  const pin = {
    id: "1",
    stats: { impressions: 900, saves: 7, clicks: 30, outbound_clicks: 2, video_views: 40, as_of: "2026-11-26" },
  };
  assert.equal(pinViews(pin), 40);
  assert.equal(pinViews(pin, false), null, "the flag off removes pin views");
  assert.equal(
    pinViews({ stats: { impressions: 900, video_views: null } }),
    null,
    "impressions do not replace video views",
  );
  const quiet = {
    id: "2",
    stats: { impressions: 100, saves: 1, clicks: 3, outbound_clicks: 0, video_views: null, as_of: "2026-11-24" },
    lifetime: { impressions: 5000, saves: 20, clicks: 90, outbound_clicks: 4, reactions: 11, comments: 1 },
  };
  const bare = { id: "3" };
  const feed = {
    fetched_at: "2026-11-26T00:00:00Z",
    user: { followers: 10 },
    boards: [{ pins: [pin, quiet] }, { pins: [bare] }],
  };
  assert.deepEqual(
    itemsOf("pinterest", feed).map((x) => x.views),
    [40, null, null],
  );
  const s = summarize({ pinterest: feed });
  assert.equal(s.views.by.pinterest, 40, "in the truth Pinterest has only video views, not impressions");
  assert.equal(s.views.all_time, 40);
  assert.deepEqual(s.pinterest, pinterestStats(feed), "Pinterest reach is a separate summary field");
  assert.deepEqual(s.pinterest.d90, {
    period: "90d",
    days: 90,
    from: "2026-08-28",
    to: "2026-11-26",
    pins: 2,
    impressions: 1000,
    saves: 8,
    clicks: 33,
    outbound_clicks: 2,
    video_views: 40,
  });
  assert.deepEqual(s.pinterest.lifetime, {
    period: "lifetime",
    pins: 1,
    impressions: 5000,
    saves: 20,
    clicks: 90,
    outbound_clicks: 4,
    reactions: 11,
    comments: 1,
  });
  assert.equal(s.pinterest.total_pins, 3);
  assert.equal(pinterestStats({ boards: [{ pins: [bare] }] }), null, "no numbers on any pin — null");
  assert.equal(pinterestStats(null), null);
});

test("the refresh lock: the same networks within a minute are busy, another network or a minute later are not (№184)", async () => {
  const { refreshBusy } = await import("../workers/social/src/lib.mjs");
  const now = Date.parse("2026-11-26T16:21:00Z");
  const last = { at: "2026-11-26T16:20:30Z", targets: ["youtube"] };
  assert.equal(refreshBusy(last, ["youtube"], now), true);
  assert.equal(
    refreshBusy(last, ["instagram"], now),
    false,
    "Instagram 30 s after YouTube does not wait for the hourly check",
  );
  assert.equal(refreshBusy(last, ["youtube", "instagram"], now), false);
  assert.equal(
    refreshBusy(
      { at: "2026-11-26T16:20:30Z", targets: ["tiktok", "youtube", "instagram", "pinterest"] },
      ["instagram"],
      now,
    ),
    true,
    "«all» holds a single network too",
  );
  assert.equal(refreshBusy(last, ["youtube"], now + 60_000), false);
  assert.equal(refreshBusy(null, ["youtube"], now), false);
});

test("the social night is one run: the cron in wrangler.toml equals NIGHTLY_CRON in the code and covers all networks", async () => {
  const { readFileSync } = await import("node:fs");
  const code = readFileSync(new URL("../workers/social/src/index.mjs", import.meta.url), "utf8");
  const toml = readFileSync(new URL("../workers/social/wrangler.toml", import.meta.url), "utf8");
  const nightly = /const NIGHTLY_CRON = "([^"]+)"/.exec(code)?.[1];
  assert.equal(nightly, "0 3 * * *");
  const crons = JSON.parse(/^crons = (\[.*\])$/m.exec(toml)[1]);
  assert.ok(crons.includes(nightly), "otherwise the night run takes the fallback branch (without Telegram)");
  const nets = JSON.parse(/const NIGHTLY = (\[[^\]]+\])/.exec(code)[1]);
  assert.deepEqual([...nets].sort(), ["instagram", "pinterest", "telegram", "tiktok", "youtube"]);
});

test("the five-minute fresh check runs on Monday and Thursday: weekdays by name, as Cloudflare counts 1 = Sunday", async () => {
  const { readFileSync } = await import("node:fs");
  const code = readFileSync(new URL("../workers/social/src/index.mjs", import.meta.url), "utf8");
  const toml = readFileSync(new URL("../workers/social/wrangler.toml", import.meta.url), "utf8");
  const fresh = /const FRESH_CRON = "([^"]+)"/.exec(code)?.[1];
  const crons = JSON.parse(/^crons = (\[.*\])$/m.exec(toml)[1]);
  assert.ok(crons.includes(fresh), "the cron in wrangler.toml is the one the code waits for");
  const weekdays = fresh.split(" ")[4];
  assert.equal(weekdays, "MON,THU", "the publishing slots are FRESH_SLOTS mon,thu");
  assert.ok(!/\d/.test(weekdays), "a number here means another day on Cloudflare (1 = Sunday)");
  const slots = /^FRESH_SLOTS = "([^"]+)"/m.exec(toml)?.[1] ?? "";
  assert.ok(slots.startsWith("mon,thu "), `FRESH_SLOTS is ${slots}`);
});

test("pin analytics: a run stops at the Pinterest API or subrequest limit, but not at a single pin's error (night of 29.11.2026)", () => {
  for (const m of [
    "/v5/pins/1/analytics: You have exceeded your rate limit. Try again later.",
    "HTTP 429 Too Many Requests",
    "Too many subrequests.",
  ])
    assert.ok(pinAnalyticsStop(m), m);
  for (const m of [
    "/v5/pins/1/analytics: You are not permitted to access that resource.",
    "/v5/pins/1/analytics: Something went wrong on our end. Sorry about that.",
    "",
    undefined,
  ])
    assert.ok(!pinAnalyticsStop(m), String(m));
});

test("YouTube: up to 180 s is Shorts, longer or without a duration is not", () => {
  assert.equal(ytIsShort(45), true, "45 s is short even in the UULF playlist");
  assert.equal(ytIsShort(180), true);
  assert.equal(ytIsShort(181), false);
  assert.equal(ytIsShort(380), false);
  assert.equal(ytIsShort(0), false);
  assert.equal(ytIsShort(null), false);
});
