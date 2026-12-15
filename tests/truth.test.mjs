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

test("followers: one formula for the raw and the normalised feed", () => {
  assert.equal(followersOf("tiktok", F.tiktok), 18910);
  assert.equal(followersOf("tiktok", F.tiktok_raw), 18910, "the worker's raw feed: follower_count");
  assert.equal(followersOf("youtube", F.youtube), 10900);
  assert.equal(followersOf("instagram", F.instagram), 940);
  assert.equal(followersOf("telegram", F.telegram), 287);
  assert.equal(followersOf("pinterest", F.pinterest), null, "not connected — null, not zero");
  assert.equal(followersOf("tiktok", null), null);
});

test("all-time views are the sum of the feed's videos, not the channel counter", () => {
  assert.equal(viewsAllTime("tiktok", F.tiktok), 9286 + 2694 + 40941);
  assert.equal(viewsAllTime("tiktok", F.tiktok_raw), 9286 + 2694 + 40941, "raw feed: view_count");
  assert.equal(viewsAllTime("youtube", F.youtube), 3294 + 1447 + 6253);
  assert.notEqual(viewsAllTime("youtube", F.youtube), F.youtube.channel.views, "channel.views is not used");
  assert.equal(viewsAllTime("instagram", F.instagram), 4818 + 1808 + 11016);
  assert.equal(viewsAllTime("telegram", F.telegram), null, "channel posts are not videos");
  assert.equal(viewsAllTime("pinterest", F.pinterest), null);
});

test("last 365 days — videos by publish date; raw TikTok dates are in seconds", () => {
  const y = yearOf("tiktok", F.tiktok, NOW);
  assert.deepEqual(y, {
    videos: 3,
    views: 9286 + 2694 + 40941,
    likes: y.likes,
    shares: y.shares,
    comments: y.comments,
  });
  assert.ok(y.likes > 0 && y.comments >= 0);
  assert.deepEqual(yearOf("tiktok", F.tiktok_raw, NOW), y, "the raw and the normalised feed give the same");
  assert.equal(
    yearOf("tiktok", F.tiktok, Date.parse("2028-01-01T00:00:00Z")).videos,
    0,
    "a year later there are no videos in the last 365 days",
  );
  assert.equal(yearOf("telegram", F.telegram, NOW), null);
  assert.equal(
    itemsOf("tiktok", F.tiktok_raw)[0].at,
    itemsOf("tiktok", F.tiktok)[0].at,
    "create_time (seconds) → the same ISO date",
  );
});

test("the worker's history point and the summary over all feeds", () => {
  assert.deepEqual(historyPoint("tiktok", F.tiktok_raw), { n: 18910, v: 9286 + 2694 + 40941 });
  assert.deepEqual(historyPoint("telegram", F.telegram), { n: 287, v: null });
  const s = summarize(
    { tiktok: F.tiktok, youtube: F.youtube, instagram: F.instagram, pinterest: F.pinterest, telegram: F.telegram },
    NOW,
  );
  assert.equal(s.followers.total, 18910 + 10900 + 940 + 287, "Telegram counts (Tyoma's decision)");
  assert.deepEqual(
    Object.keys(s.followers.by),
    ["tiktok", "youtube", "instagram", "telegram"],
    "an empty Pinterest is left out",
  );
  assert.equal(s.views.all_time, 52921 + 10994 + 17642);
  assert.deepEqual(s.views.year_by, { tiktok: 52921, youtube: 10994, instagram: 17642 });
  assert.equal(s.views.year, s.views.all_time, "in the fixture all videos are younger than a year");
  assert.deepEqual(s.videos, { total: 9, by: { tiktok: 3, youtube: 3, instagram: 3 } });
  assert.equal(
    s.as_of,
    [F.tiktok, F.youtube, F.instagram, F.telegram].map((f) => f.fetched_at).sort()[0],
    "the date is the oldest feed",
  );
  assert.deepEqual(
    s.sources.map((x) => x.net),
    ["tiktok", "youtube", "instagram", "telegram"],
  );
  assert.equal(s.engagement_year.videos, 9);
});

test("strong numbers from sums: views per video and engagement for the last 365 days (plan «how AI finds Tyoma», item 4)", () => {
  assert.deepEqual(deriveOf({ year: 6_809_411 }, { likes: 756_267, shares: 93_925, comments: 4_878, videos: 323 }), {
    views_per_video: 21_082,
    engagement_rate: 12.6,
  });
  assert.deepEqual(
    deriveOf({ year: 0 }, { likes: 0, shares: 0, comments: 0, videos: 0 }),
    { views_per_video: null, engagement_rate: null },
    "no videos — null, not zero and not division by zero",
  );
  assert.deepEqual(
    deriveOf({ year: 1000 }, { likes: 100, shares: null, comments: null, videos: 4 }),
    { views_per_video: 250, engagement_rate: 10 },
    "a metric the network does not give is zero",
  );
  const s = summarize({ tiktok: F.tiktok, youtube: F.youtube, instagram: F.instagram }, NOW);
  assert.deepEqual(s.derived, deriveOf(s.views, s.engagement_year), "the summary computes the same formula");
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
    "the numbers have definitions in words for truth.json",
  );
});

test("the Pinterest 90-day window: from is 90 days before the freshest measurement, not «day—day»", () => {
  const pin = (id, as_of) => ({
    id,
    stats: { impressions: 10, saves: 1, clicks: 1, outbound_clicks: 0, video_views: 5, as_of },
  });
  const d90 = pinterestStats({ boards: [{ pins: [pin("1", "2026-12-07"), pin("2", "2026-12-08")] }] }).d90;
  assert.equal(d90.to, "2026-12-08");
  assert.equal(d90.from, "2026-09-09");
  const same = pinterestStats({ boards: [{ pins: [pin("1", "2026-12-08")] }] }).d90;
  assert.notEqual(same.from, same.to, "one measurement day does not collapse the window");
  assert.equal(
    pinterestStats({ boards: [{ pins: [{ id: "1", stats: { impressions: 1, video_views: 1 } }] }] }).d90.from,
    null,
    "no measurement date — no window",
  );
});

test("sketch views summed over networks: TikTok and YouTube by id, Instagram by the shortcode from the address", () => {
  const ids = { tiktok: F.tiktok.videos[0].id, youtube: F.youtube.items[0].id, instagram: "Df7fziwE-_k" };
  const sv = sketchViews(ids, F);
  assert.deepEqual(sv.by, { tiktok: 9286, youtube: 3294, instagram: 4818 });
  assert.equal(sv.total, 9286 + 3294 + 4818);
  assert.deepEqual(
    sketchViews({ tiktok: F.tiktok.videos[0].id, youtube: "нет-такого" }, F),
    { total: 9286, by: { tiktok: 9286 } },
    "not on a network — the network is not counted",
  );
  assert.deepEqual(sketchViews({ tiktok: "1" }, { tiktok: null }), { total: null, by: {} }, "nowhere — null, not zero");
});

test("structure: the «product in a sketch» videos are a sketch key in data/videos.json without network ids and numbers, on the page they come from truth", () => {
  const videos = JSON.parse(fs.readFileSync(new URL("../data/videos.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(videos.collabs) && videos.collabs.length >= 1);
  for (const v of videos.collabs) {
    assert.match(v.sketch, /^.+\|\d{4}-\d{2}-\d{2}$/, "the sketch key «title|day» (src/lib/best.ts → sketchRef)");
    assert.ok(
      !("views" in v) && !("tiktok_id" in v),
      "neither views nor a network id in the data: bestCopy picks the copy",
    );
  }
  const page = fs.readFileSync(new URL("../src/pages/collabs.astro", import.meta.url), "utf8");
  assert.match(page, /truth\.videos\.collabs/);
  assert.match(page, /<Player src=\{v\.embed\}/, "only Player.astro: the native player of the chosen network");
  assert.ok(!/<iframe/.test(page));
});

test("formatting: honest rounding, one for all", () => {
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

test("truth is either complete or the previous one: a network without views or without a feed → snapshot", () => {
  const snap = summarize({ tiktok: F.tiktok, youtube: F.youtube, instagram: F.instagram, telegram: F.telegram }, NOW);
  const noViews = { ...F.instagram, items: F.instagram.items.map((i) => ({ ...i, views: null })) };
  const degraded = summarize({ tiktok: F.tiktok, youtube: F.youtube, instagram: noViews, telegram: F.telegram }, NOW);
  assert.equal(degraded.views.by.instagram, undefined, "without insights Instagram has no views");
  assert.deepEqual(incomplete(degraded, snap), { missing: [], degraded: ["instagram"] });
  const without = summarize({ tiktok: F.tiktok, youtube: F.youtube, telegram: F.telegram }, NOW);
  assert.deepEqual(incomplete(without, snap), { missing: ["instagram"], degraded: [] });
  assert.deepEqual(incomplete(snap, snap), { missing: [], degraded: [] });
  assert.deepEqual(
    incomplete(degraded, null),
    { missing: [], degraded: [] },
    "without a snapshot there is nothing to compare with",
  );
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

test("structure: reach and the old formatters (reach.ts, roundThousands, roundStat) are gone", () => {
  assert.ok(
    !fs.existsSync(path.join(ROOT, "src/lib/reach.ts")),
    "src/lib/reach.ts must be removed — truth.ts replaces it",
  );
  assert.deepEqual(offenders(/computeReach|lib\/reach'|roundThousands|roundStat\b/), []);
});

test("structure: only shared/metrics.mjs reads the feeds' follower fields", () => {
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

test("structure: hand-written data without audience numbers", () => {
  const audience = JSON.parse(fs.readFileSync(path.join(ROOT, "data/audience.json"), "utf8"));
  assert.ok(
    !("last_365_days" in audience) && !("all_time" in audience),
    "data/audience.json is only demographics with a date",
  );
  const videos = JSON.parse(fs.readFileSync(path.join(ROOT, "data/videos.json"), "utf8"));
  assert.ok(
    videos.videos.every((v) => !("views" in v)),
    "data/videos.json without views — the feed gives them (truth.videos.featured)",
  );
  // data/audience.json is imported only by the facts factory and the admin JSON (mentions in comments and hints do not count)
  assert.deepEqual(
    offenders(/import [^;]*data\/audience\.json/, ["src/lib/data.ts", "src/pages/admin/audience.json.ts"]),
    [],
  );
});

test("structure: postbuild checks the outputs against truth.json", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.match(pkg.scripts.postbuild, /^node scripts\/truth-check\.mjs(?: && |$)/);
  assert.ok(fs.existsSync(path.join(ROOT, "src/pages/truth.json.ts")));
});

test("structure: /media-kit/ and /media-kit.json have one builder mediaKit(), not a single hand-written number on the page (№183)", () => {
  const page = fs.readFileSync(path.join(ROOT, "src/pages/media-kit.astro"), "utf8");
  const json = fs.readFileSync(path.join(ROOT, "src/pages/media-kit.json.ts"), "utf8");
  assert.match(page, /await mediaKit\(/);
  assert.match(json, /await mediaKit\(/);
  assert.ok(
    !/computeTruth/.test(page),
    "the page takes numbers only from mediaKit() and does not compute the truth itself",
  );
  const tpl = page.split("---")[2] ?? "";
  assert.ok(
    !/\d[\d\s.,]*\s*(K|M|%|views|followers)/.test(tpl.replace(/<style>[\s\S]*<\/style>/, "")),
    "the markup has no hand-written audience numbers",
  );
  const cases = JSON.parse(fs.readFileSync(path.join(ROOT, "data/cases.json"), "utf8")).cases;
  assert.ok(
    cases.every((c) => c.fact?.en),
    "every case has fact.en for /media-kit/",
  );
  const collabs = fs.readFileSync(path.join(ROOT, "src/pages/collabs.astro"), "utf8");
  assert.match(collabs, /href="\/media-kit\/"/);
  assert.ok(
    !/[Мм]едиакит[^<]{0,60}\/media-kit\.json/.test(collabs.split("---")[2]),
    "the JSON on «Collabs» is not called a media kit",
  );
});
