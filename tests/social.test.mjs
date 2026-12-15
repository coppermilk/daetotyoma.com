// Воркер social: честные insights Instagram и журнал синхронизаций (просьба Тёмы 23.11.2026: ошибки не глотать, а показывать).
// Чистые функции из workers/social/src/lib.mjs. Запуск: npm test.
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

test("insights: удачные ответы пакета → метрики по id, ошибки схлопываются со счётчиком", () => {
  const { out, errors } = parseInsightsBatch(media, [
    { code: 200, body: okBody(100) },
    { code: 400, body: errBody },
    { code: 400, body: errBody },
  ]);
  assert.deepEqual(out, { 1: { views: 100, likes: 5 } });
  assert.deepEqual(errors, ["400 (#4) Application request limit reached ×2"]);
});

test("insights: пакет без ответа не плодит ошибок по роликам, кривой JSON — тоже", () => {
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

test("приговор: просмотров нет ни у одного, а раньше были → fatal (фид не перезаписывать)", () => {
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
    "без ошибок — без хвоста",
  );
});

test("приговор: первая синхронизация без просмотров — не fatal, но warning; часть без просмотров — warning; всё есть — ничего", () => {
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
    "фид без блока insights (старый воркер) — без приговора",
  );
});

test("журнал: кольцо на LOG_MAX записей, выборка по дням и сети, новые сверху", () => {
  let log = [];
  for (let i = 0; i < LOG_MAX + 20; i++)
    log = appendLog(log, {
      at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      platform: i % 2 ? "tiktok" : "instagram",
      ok: i % 7 !== 0,
    });
  assert.equal(log.length, LOG_MAX, "старые записи вытесняются");
  assert.equal(log[0].at, new Date(Date.UTC(2026, 10, 1, 0, 20)).toISOString());
  const now = Date.UTC(2026, 10, 1, 12, 0);
  const all = filterLog(log, { days: 1, limit: 300, now });
  assert.equal(all.length, LOG_MAX);
  assert.ok(all[0].at > all[1].at, "новые сверху");
  const ig = filterLog(log, { days: 1, platform: "instagram", limit: 5, now });
  assert.equal(ig.length, 5);
  assert.ok(ig.every((e) => e.platform === "instagram"));
  assert.equal(
    filterLog(log, { days: 1, limit: 300, now: now + 3 * 86_400_000 }).length,
    0,
    "старше окна — не попадает",
  );
  assert.deepEqual(filterLog(null, {}), []);
});

test("Pinterest: разбор аналитики пина — итоги, дневная сумма, пусто", () => {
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
  // Схема PinAnalyticsResponse: цифры периода — summary_metrics; lifetime_metrics — только комментарии и реакции (или пуст)
  // и раньше заслонял итоги: так 25.11 вышло «asked 25 · got 0 · errors []»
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
    "без summary — сумма дневных, lifetime не заслоняет",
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
    "пусто — null",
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
  // pin_metrics списка пинов (boards/{id}/pins?pin_metrics=true) — запасной источник за 90 дней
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
    "кэш аналитики — с датой замера",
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
    "без analytics — pin_metrics списка",
  );
});

// Полный фид Pinterest (просьба Тёмы 26.11, №156/№164): все страницы списка по bookmark, lifetime из pin_metrics, очередь аналитики
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/pinterest-pages.json", import.meta.url), "utf8"));

test("Pinterest: пагинация по bookmark — все три страницы, параметры повторяются, bookmark передаётся", async () => {
  const calls = [];
  const get = async (path, params) => {
    calls.push({ path, params });
    return fixture.pages[calls.length - 1];
  };
  const r = await pinPages(get, "boards/b/pins", { page_size: String(PIN_PAGE_SIZE), pin_metrics: "true" });
  assert.equal(r.items.length, 5, "до: первая страница — 2 пина; после: все 5");
  assert.equal(r.pages, 3);
  assert.equal(r.more, false);
  assert.deepEqual(
    calls.map((c) => c.params.bookmark ?? null),
    [null, "bm-page-2", "bm-page-3"],
  );
  assert.ok(calls.every((c) => c.params.page_size === "250" && c.params.pin_metrics === "true"));
  assert.ok(
    r.items.some((p) => p.id === "1010354497667136634"),
    "пин «Бедный дракончик» с третьей страницы в фиде",
  );
  // предел страниц: дальше не идём, more = true
  const capped = await pinPages(async () => ({ items: [{ id: "x" }], bookmark: "again" }), "boards", {}, 4);
  assert.deepEqual([capped.items.length, capped.pages, capped.more], [4, 4, true]);
});

test("Pinterest: нормализованный фид — у всех пинов stats за 90 дней, lifetime где Pinterest отдал", async () => {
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
    "без lifetime_metrics — null, а не нули",
  );
  assert.equal(pinLifetime({ lifetime_metrics: {} }), null);
});

test("Pinterest: очередь аналитики — сначала без цифр (свежие первыми), потом свежие со вчерашними цифрами, потом самые старые", () => {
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
    "не больше limit за прогон",
  );
  // 181 пин, по 25 за ночь: за 8 ночей цифры у всех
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

test("Pinterest: видео-просмотры входят в просмотры (решение Тёмы 26.11, №196), показы — никогда", () => {
  assert.equal(PINTEREST_VIEWS, true, "DECISIONS 26.11.2026: аналитика Pinterest входит в общую аналитику сайта");
  const pin = {
    id: "1",
    stats: { impressions: 900, saves: 7, clicks: 30, outbound_clicks: 2, video_views: 40, as_of: "2026-11-26" },
  };
  assert.equal(pinViews(pin), 40);
  assert.equal(pinViews(pin, false), null, "выключенный флаг убирает просмотры пинов");
  assert.equal(
    pinViews({ stats: { impressions: 900, video_views: null } }),
    null,
    "показы не подставляются вместо видео-просмотров",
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
  assert.equal(s.views.by.pinterest, 40, "в истине у Pinterest только видео-просмотры, не показы");
  assert.equal(s.views.all_time, 40);
  assert.deepEqual(s.pinterest, pinterestStats(feed), "охват Pinterest — отдельным полем сводки");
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
  assert.equal(pinterestStats({ boards: [{ pins: [bare] }] }), null, "нет цифр ни у одного пина — null");
  assert.equal(pinterestStats(null), null);
});

test("замок «Обновить»: те же сети за минуту — заняты, другая сеть или через минуту — нет (№184)", async () => {
  const { refreshBusy } = await import("../workers/social/src/lib.mjs");
  const now = Date.parse("2026-11-26T16:21:00Z");
  const last = { at: "2026-11-26T16:20:30Z", targets: ["youtube"] };
  assert.equal(refreshBusy(last, ["youtube"], now), true);
  assert.equal(
    refreshBusy(last, ["instagram"], now),
    false,
    "Instagram через 30 с после YouTube не ждёт ежечасной проверки",
  );
  assert.equal(refreshBusy(last, ["youtube", "instagram"], now), false);
  assert.equal(
    refreshBusy(
      { at: "2026-11-26T16:20:30Z", targets: ["tiktok", "youtube", "instagram", "pinterest"] },
      ["instagram"],
      now,
    ),
    true,
    "«все» держит и одну сеть",
  );
  assert.equal(refreshBusy(last, ["youtube"], now + 60_000), false);
  assert.equal(refreshBusy(null, ["youtube"], now), false);
});

test("ночь social — один запуск: крон в wrangler.toml тот же, что NIGHTLY_CRON в коде, и в нём все сети", async () => {
  const { readFileSync } = await import("node:fs");
  const code = readFileSync(new URL("../workers/social/src/index.mjs", import.meta.url), "utf8");
  const toml = readFileSync(new URL("../workers/social/wrangler.toml", import.meta.url), "utf8");
  const nightly = /const NIGHTLY_CRON = "([^"]+)"/.exec(code)?.[1];
  assert.equal(nightly, "0 3 * * *");
  const crons = JSON.parse(/^crons = (\[.*\])$/m.exec(toml)[1]);
  assert.ok(crons.includes(nightly), "иначе ночной запуск пойдёт по запасной ветке (без Telegram)");
  const nets = JSON.parse(/const NIGHTLY = (\[[^\]]+\])/.exec(code)[1]);
  assert.deepEqual([...nets].sort(), ["instagram", "pinterest", "telegram", "tiktok", "youtube"]);
});

test("аналитика пинов: прогон останавливается на лимите API Pinterest или подзапросов, но не на ошибке отдельного пина (ночь 29.11.2026)", () => {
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

test("YouTube: до 180 с — Shorts, длиннее и без длительности — нет", () => {
  assert.equal(ytIsShort(45), true, "45 с — короткий, даже если он в плейлисте UULF");
  assert.equal(ytIsShort(180), true);
  assert.equal(ytIsShort(181), false);
  assert.equal(ytIsShort(380), false);
  assert.equal(ytIsShort(0), false);
  assert.equal(ytIsShort(null), false);
});
