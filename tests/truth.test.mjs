// The single source of truth (shared/metrics.mjs): the same formulas for the feeds worker (raw TikTok), the site build and the admin.
// The fixture tests/fixtures/feeds.json — three videos per network from the feeds. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  followersOf,
  viewsAllTime,
  yearOf,
  itemsOf,
  sketchViews,
  historyPoint,
  summarize,
  incomplete,
  pinterestStats,
  deriveOf,
  pluralRu,
  fmtPercent,
  fmtPercentEn,
  fmtStat,
  fmtStatEn,
  fmtStatDe,
  fmtViews,
  NETWORKS,
  DEFINITIONS,
} from "../shared/metrics.mjs";

const F = JSON.parse(fs.readFileSync(new URL("./fixtures/feeds.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-11-20T12:00:00Z");

test("подписчики: одна формула для сырого и нормализованного фида", () => {
  assert.equal(followersOf("tiktok", F.tiktok), 18910);
  assert.equal(followersOf("tiktok", F.tiktok_raw), 18910, "сырой фид воркера: follower_count");
  assert.equal(followersOf("youtube", F.youtube), 10900);
  assert.equal(followersOf("instagram", F.instagram), 940);
  assert.equal(followersOf("telegram", F.telegram), 287);
  assert.equal(followersOf("pinterest", F.pinterest), null, "не подключён — null, не ноль");
  assert.equal(followersOf("tiktok", null), null);
});

test("просмотры за всё время — сумма роликов фида, а не счётчик канала", () => {
  assert.equal(viewsAllTime("tiktok", F.tiktok), 9286 + 2694 + 40941);
  assert.equal(viewsAllTime("tiktok", F.tiktok_raw), 9286 + 2694 + 40941, "сырой фид: view_count");
  assert.equal(viewsAllTime("youtube", F.youtube), 3294 + 1447 + 6253);
  assert.notEqual(viewsAllTime("youtube", F.youtube), F.youtube.channel.views, "channel.views не используется");
  assert.equal(viewsAllTime("instagram", F.instagram), 4818 + 1808 + 11016);
  assert.equal(viewsAllTime("telegram", F.telegram), null, "посты канала — не ролики");
  assert.equal(viewsAllTime("pinterest", F.pinterest), null);
});

test("за 365 дней — ролики по дате выхода; сырые даты TikTok в секундах", () => {
  const y = yearOf("tiktok", F.tiktok, NOW);
  assert.deepEqual(y, {
    videos: 3,
    views: 9286 + 2694 + 40941,
    likes: y.likes,
    shares: y.shares,
    comments: y.comments,
  });
  assert.ok(y.likes > 0 && y.comments >= 0);
  assert.deepEqual(yearOf("tiktok", F.tiktok_raw, NOW), y, "сырой и нормализованный фид дают одно и то же");
  assert.equal(
    yearOf("tiktok", F.tiktok, Date.parse("2028-01-01T00:00:00Z")).videos,
    0,
    "через год роликов за 365 дней нет",
  );
  assert.equal(yearOf("telegram", F.telegram, NOW), null);
  assert.equal(
    itemsOf("tiktok", F.tiktok_raw)[0].at,
    itemsOf("tiktok", F.tiktok)[0].at,
    "create_time (секунды) → та же ISO-дата",
  );
});

test("точка истории воркера и сводка по всем фидам", () => {
  assert.deepEqual(historyPoint("tiktok", F.tiktok_raw), { n: 18910, v: 9286 + 2694 + 40941 });
  assert.deepEqual(historyPoint("telegram", F.telegram), { n: 287, v: null });
  const s = summarize(
    { tiktok: F.tiktok, youtube: F.youtube, instagram: F.instagram, pinterest: F.pinterest, telegram: F.telegram },
    NOW,
  );
  assert.equal(s.followers.total, 18910 + 10900 + 940 + 287, "Telegram учитывается (решение Тёмы)");
  assert.deepEqual(
    Object.keys(s.followers.by),
    ["tiktok", "youtube", "instagram", "telegram"],
    "пустой Pinterest не входит",
  );
  assert.equal(s.views.all_time, 52921 + 10994 + 17642);
  assert.deepEqual(s.views.year_by, { tiktok: 52921, youtube: 10994, instagram: 17642 });
  assert.equal(s.views.year, s.views.all_time, "в фикстуре все ролики моложе года");
  assert.deepEqual(s.videos, { total: 9, by: { tiktok: 3, youtube: 3, instagram: 3 } });
  assert.equal(
    s.as_of,
    [F.tiktok, F.youtube, F.instagram, F.telegram].map((f) => f.fetched_at).sort()[0],
    "дата — самый старый фид",
  );
  assert.deepEqual(
    s.sources.map((x) => x.net),
    ["tiktok", "youtube", "instagram", "telegram"],
  );
  assert.equal(s.engagement_year.videos, 9);
});

test("сильные цифры из сумм: просмотры на ролик и вовлечённость за 365 дней (план «как ИИ найдёт Тёму», п. 4)", () => {
  assert.deepEqual(deriveOf({ year: 6_809_411 }, { likes: 756_267, shares: 93_925, comments: 4_878, videos: 323 }), {
    views_per_video: 21_082,
    engagement_rate: 12.6,
  });
  assert.deepEqual(
    deriveOf({ year: 0 }, { likes: 0, shares: 0, comments: 0, videos: 0 }),
    { views_per_video: null, engagement_rate: null },
    "нет роликов — null, не ноль и не деление на ноль",
  );
  assert.deepEqual(
    deriveOf({ year: 1000 }, { likes: 100, shares: null, comments: null, videos: 4 }),
    { views_per_video: 250, engagement_rate: 10 },
    "метрика, которую сеть не отдаёт, — ноль",
  );
  const s = summarize({ tiktok: F.tiktok, youtube: F.youtube, instagram: F.instagram }, NOW);
  assert.deepEqual(s.derived, deriveOf(s.views, s.engagement_year), "сводка считает ту же формулу");
  assert.equal(fmtPercent(12.6), "12,6%");
  assert.equal(fmtPercentEn(12.6), "12.6%");
  assert.equal(fmtPercent(null), "—");
  assert.deepEqual(
    [1, 2, 4, 5, 11, 12, 21, 22, 111, 322].map((n) => pluralRu(n, ["ролик", "ролика", "роликов"])),
    [
      "1 ролик",
      "2 ролика",
      "4 ролика",
      "5 роликов",
      "11 роликов",
      "12 роликов",
      "21 ролик",
      "22 ролика",
      "111 роликов",
      "322 ролика",
    ],
  );
  assert.equal(fmtStatDe(6_580_465), "6,6 Mio.");
  assert.equal(fmtStatDe(30_750), "31 Tsd.");
  assert.equal(fmtStatDe(940), "940");
  assert.ok(
    DEFINITIONS.views_per_video && DEFINITIONS.engagement_rate,
    "у цифр есть определения словами для truth.json",
  );
});

test("окно Pinterest за 90 дней: from — за 90 дней до самого свежего замера, а не «день—день»", () => {
  const pin = (id, as_of) => ({
    id,
    stats: { impressions: 10, saves: 1, clicks: 1, outbound_clicks: 0, video_views: 5, as_of },
  });
  const d90 = pinterestStats({ boards: [{ pins: [pin("1", "2026-12-07"), pin("2", "2026-12-08")] }] }).d90;
  assert.equal(d90.to, "2026-12-08");
  assert.equal(d90.from, "2026-09-09");
  const same = pinterestStats({ boards: [{ pins: [pin("1", "2026-12-08")] }] }).d90;
  assert.notEqual(same.from, same.to, "один день замера не схлопывает окно");
  assert.equal(
    pinterestStats({ boards: [{ pins: [{ id: "1", stats: { impressions: 1, video_views: 1 } }] }] }).d90.from,
    null,
    "нет даты замера — нет окна",
  );
});

test("просмотры скетча суммарно по сетям: TikTok и YouTube по id, Instagram по шорткоду из адреса", () => {
  const ids = { tiktok: F.tiktok.videos[0].id, youtube: F.youtube.items[0].id, instagram: "Df7fziwE-_k" };
  const sv = sketchViews(ids, F);
  assert.deepEqual(sv.by, { tiktok: 9286, youtube: 3294, instagram: 4818 });
  assert.equal(sv.total, 9286 + 3294 + 4818);
  assert.deepEqual(
    sketchViews({ tiktok: F.tiktok.videos[0].id, youtube: "нет-такого" }, F),
    { total: 9286, by: { tiktok: 9286 } },
    "нет в сети — сеть не считается",
  );
  assert.deepEqual(
    sketchViews({ tiktok: "1" }, { tiktok: null }),
    { total: null, by: {} },
    "нигде нет — null, не ноль",
  );
});

test("структура: ролики «Продукт в скетче» — ключ скетча в data/videos.json без id сетей и цифр, на странице — из truth", () => {
  const videos = JSON.parse(fs.readFileSync(new URL("../data/videos.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(videos.collabs) && videos.collabs.length >= 1);
  for (const v of videos.collabs) {
    assert.match(v.sketch, /^.+\|\d{4}-\d{2}-\d{2}$/, "ключ скетча «название|день» (src/lib/best.ts → sketchRef)");
    assert.ok(!("views" in v) && !("tiktok_id" in v), "ни просмотров, ни id сети в данных: копию выбирает bestCopy");
  }
  const page = fs.readFileSync(new URL("../src/pages/collabs.astro", import.meta.url), "utf8");
  assert.match(page, /truth\.videos\.collabs/);
  assert.match(page, /<Player src=\{v\.embed\}/, "только Player.astro: нативный плеер выбранной сети");
  assert.ok(!/<iframe/.test(page));
});

test("форматирование: честное округление, одно на всех", () => {
  assert.equal(fmtStat(30750), "31 тыс.");
  assert.equal(fmtStat(18910), "19 тыс.");
  assert.equal(fmtStat(10900), "11 тыс.");
  assert.equal(fmtStat(940), "940");
  assert.equal(fmtStat(6580465), "6,6 млн");
  assert.equal(fmtStat(11292635), "11,3 млн");
  assert.equal(fmtStat(394400), "394 тыс.");
  assert.equal(fmtStat(null), "—");
  // the English variant for In English on Collaborations: the same rounding rules
  assert.equal(fmtStatEn(6580465), "6.6M");
  assert.equal(fmtStatEn(11292635), "11.3M");
  assert.equal(fmtStatEn(2000000), "2M");
  assert.equal(fmtStatEn(30750), "31K");
  assert.equal(fmtStatEn(940), "940");
  assert.equal(fmtStatEn(null), "—");
  assert.equal(fmtViews(537600), "537,6 тыс.");
  assert.equal(fmtViews(66000), "66 тыс.");
  assert.equal(fmtViews(1200000), "1,2 млн");
  assert.ok(Object.keys(NETWORKS).length === 5 && DEFINITIONS.followers.includes("Telegram"));
});

test("истина либо полная, либо прошлая: сеть без просмотров или без фида → снимок", () => {
  const snap = summarize({ tiktok: F.tiktok, youtube: F.youtube, instagram: F.instagram, telegram: F.telegram }, NOW);
  const noViews = { ...F.instagram, items: F.instagram.items.map((i) => ({ ...i, views: null })) };
  const degraded = summarize({ tiktok: F.tiktok, youtube: F.youtube, instagram: noViews, telegram: F.telegram }, NOW);
  assert.equal(degraded.views.by.instagram, undefined, "без insights у Instagram нет просмотров");
  assert.deepEqual(incomplete(degraded, snap), { missing: [], degraded: ["instagram"] });
  const without = summarize({ tiktok: F.tiktok, youtube: F.youtube, telegram: F.telegram }, NOW);
  assert.deepEqual(incomplete(without, snap), { missing: ["instagram"], degraded: [] });
  assert.deepEqual(incomplete(snap, snap), { missing: [], degraded: [] });
  assert.deepEqual(incomplete(degraded, null), { missing: [], degraded: [] }, "без снимка сравнивать не с чем");
});

// ---------- structure: numbers are read only from truth, formulas live only in shared/metrics.mjs ----------
import path from "node:path";
const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const walk = (dir, re, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, re, out);
    else if (re.test(e.name)) out.push(p);
  }
  return out;
};
const SRC = ["src", "functions", "scripts"].flatMap((d) => walk(path.join(ROOT, d), /\.(ts|astro|mjs|js)$/));
const rel = (p) => path.relative(ROOT, p);
const offenders = (re, allow = []) =>
  SRC.filter((p) => !allow.some((a) => rel(p) === a) && re.test(fs.readFileSync(p, "utf8"))).map(rel);

test("структура: охваты и старые форматеры (reach.ts, roundThousands, roundStat) исчезли", () => {
  assert.ok(
    !fs.existsSync(path.join(ROOT, "src/lib/reach.ts")),
    "src/lib/reach.ts должен быть удалён — его заменяет truth.ts",
  );
  assert.deepEqual(offenders(/computeReach|lib\/reach'|roundThousands|roundStat\b/), []);
});

test("структура: поля подписчиков фидов читает только shared/metrics.mjs", () => {
  // channel.subscribers, user.followers, raw TikTok follower_count — showing or summing followers bypassing truth is forbidden
  // (truth.ts only assembles the fallback YouTube feed in feed form; youtube.ts and feeds.ts are loaders and types;
  // follower_count in growth.mjs is the Instagram insights metric "new followers by day", not the network's followers)
  assert.deepEqual(
    offenders(/\.subscribers\b|user\??\.followers\b/, [
      "src/lib/youtube.ts",
      "src/lib/feeds.ts",
      "src/lib/truth.ts",
      "scripts/fetch-feeds.mjs",
    ]),
    [],
  );
  assert.deepEqual(
    offenders(/follower_count/, ["src/lib/feeds.ts", "functions/_lib/growth.mjs", "scripts/fetch-feeds.mjs"]),
    [],
  );
  // YouTube channel.views is a different quantity (channel views), not used on the site or in the admin
  assert.deepEqual(offenders(/channel\??\.views\b/, ["src/lib/youtube.ts"]), []);
  // a second formatter implementation is a second truth too
  assert.deepEqual(offenders(/function (fmtStat|fmtStatEn|fmtViews|formatViews)\b/), []);
});

test("структура: ручные данные без чисел аудитории", () => {
  const audience = JSON.parse(fs.readFileSync(path.join(ROOT, "data/audience.json"), "utf8"));
  assert.ok(
    !("last_365_days" in audience) && !("all_time" in audience),
    "data/audience.json — только демография с датой",
  );
  const videos = JSON.parse(fs.readFileSync(path.join(ROOT, "data/videos.json"), "utf8"));
  assert.ok(
    videos.videos.every((v) => !("views" in v)),
    "data/videos.json без просмотров — их даёт фид (truth.videos.featured)",
  );
  // data/audience.json is imported only by the facts factory and the admin JSON (mentions in comments and hints do not count)
  assert.deepEqual(
    offenders(/import [^;]*data\/audience\.json/, ["src/lib/data.ts", "src/pages/admin/audience.json.ts"]),
    [],
  );
});

test("структура: postbuild сверяет выходы с truth.json", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.match(pkg.scripts.postbuild, /^node scripts\/truth-check\.mjs(?: && |$)/);
  assert.ok(fs.existsSync(path.join(ROOT, "src/pages/truth.json.ts")));
});

test("структура: /media-kit/ и /media-kit.json — один сборщик mediaKit(), на странице ни одного числа руками (№183)", () => {
  const page = fs.readFileSync(path.join(ROOT, "src/pages/media-kit.astro"), "utf8");
  const json = fs.readFileSync(path.join(ROOT, "src/pages/media-kit.json.ts"), "utf8");
  assert.match(page, /await mediaKit\(/);
  assert.match(json, /await mediaKit\(/);
  assert.ok(!/computeTruth/.test(page), "страница берёт числа только из mediaKit(), не считает истину сама");
  const tpl = page.split("---")[2] ?? "";
  assert.ok(
    !/\d[\d\s.,]*\s*(K|M|%|views|followers)/.test(tpl.replace(/<style>[\s\S]*<\/style>/, "")),
    "в разметке нет чисел аудитории руками",
  );
  const cases = JSON.parse(fs.readFileSync(path.join(ROOT, "data/cases.json"), "utf8")).cases;
  assert.ok(
    cases.every((c) => c.fact?.en),
    "у каждого кейса есть fact.en для /media-kit/",
  );
  const collabs = fs.readFileSync(path.join(ROOT, "src/pages/collabs.astro"), "utf8");
  assert.match(collabs, /href="\/media-kit\/"/);
  assert.ok(
    !/[Мм]едиакит[^<]{0,60}\/media-kit\.json/.test(collabs.split("---")[2]),
    "JSON на «Коллаборациях» медиакитом не называется",
  );
});
