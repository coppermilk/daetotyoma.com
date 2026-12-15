// The single source of truth for numbers: ONE formula per metric — here and only here. This dependency-free module is imported
// by the feed worker (history points and /status), the site build (src/lib/truth.ts → pages, llms.txt, the media kit, JSON-LD,
// /truth.json, /admin/data.json), the admin functions and tests. The formulas work both on the worker's raw feed (TikTok
// Display API: follower_count, view_count, create_time) and on the normalized src/data/<network>.json (followers, views,
// created_at).
//
// Definitions:
//  - a network's followers — the followers field of its feed; "total" — the sum over all networks that have it (TikTok,
//    YouTube, Instagram, Telegram, Pinterest — Telegram counts);
//  - "all time" views — the sum of views of all videos in the feed (YouTube channel.views is not used: it is a different
//    quantity); Telegram post views are not added (they are not videos);
//  - "last 365 days" — videos released in the last 365 days from the moment of computation: their views, likes, shares,
//    comments and count;
//  - formatting for people — fmtStat: 6 580 465 → «6,6 млн», 30 750 → «31 тыс.» (rounding, not truncating the fraction).
import { FEED_NETWORKS } from "./networks.mjs";
import * as i18n from "./i18n.mjs";

/** Networks with a feed — from the network directory (shared/networks.mjs): followers and views are counted over them. */
export const NETWORKS = Object.fromEntries(FEED_NETWORKS.map((n) => [n.id, { name: n.name, kind: n.kind }]));
export const NETWORK_IDS = Object.keys(NETWORKS);

/**
 * The flag (one place): whether Pinterest pin video views (stats.video_views, a 90-day window before stats.as_of) count as
 * views — of the sketch (/admin/videos.json → by.pinterest.views), the network and the whole truth. On (docs/DECISIONS.md):
 * Pinterest analytics are part of the site's overall analytics. Impressions, saves and clicks never count as views — they are
 * a separate truth field (pinterestStats → truth.pinterest).
 */
export const PINTEREST_VIEWS = true;

/** A pin's video views for view sums: with the flag off — null (not added to sums). */
export const pinViews = (pin, on = PINTEREST_VIEWS) => (on ? num(pin?.stats?.video_views) : null);

const PIN_D90 = ["impressions", "saves", "clicks", "outbound_clicks", "video_views"];
const PIN_LIFE = ["impressions", "saves", "clicks", "outbound_clicks", "reactions", "comments"];
/**
 * Pinterest reach separately from views: sums over all pins of all boards — d90 (stats: a 90-day window before as_of, each pin
 * with its own measurement date; from/to — the earliest and latest) and lifetime (all time, without video views). pins — how
 * many pins have numbers; null — no feed or no pin has numbers.
 */
export function pinterestStats(feed) {
  const pins = (feed?.boards || []).flatMap((b) => b.pins || []);
  const block = (src, keys) => {
    const have = pins.filter((p) => p?.[src]);
    if (!have.length) return null;
    const out = { pins: have.length };
    for (const k of keys) out[k] = have.some((p) => num(p[src][k]) != null) ? sum(have, (p) => p[src][k]) : null;
    return out;
  };
  const d90 = block("stats", PIN_D90),
    lifetime = block("lifetime", PIN_LIFE);
  if (!d90 && !lifetime) return null;
  const dates = pins
    .map((p) => p?.stats?.as_of)
    .filter(Boolean)
    .sort();
  const to = dates[dates.length - 1] ?? null;
  return {
    total_pins: pins.length,
    // the window is 90 days before the latest measurement: from = to − 90 days (not the earliest pin measurement, which made the
    // window look like "day—day")
    d90: d90 ? { period: "90d", days: 90, from: to ? shiftDay(to, -90) : null, to, ...d90 } : null,
    lifetime: lifetime ? { period: "lifetime", ...lifetime } : null,
  };
}
export const YEAR_MS = 365 * 86_400_000;
/**
 * Yearly median of sketch views — one definition for the admin «Сегодня» and «Видео» (otherwise two pages showed different
 * medians over different sketch counts). Counted over short videos (kind "short") released within 365 days before asOf; asOf
 * is the moment the data was built (the export's generated_at), not "now": otherwise the number depends on the hour of
 * opening. rows — sketch rows { kind, published, views }. Returns { median, count }; no sketches — median null.
 */
export function yearMedian(rows, asOf = Date.now()) {
  const since = asOf - YEAR_MS;
  const list = (rows || [])
    .filter((r) => r.kind === "short" && r.published && Date.parse(r.published) >= since)
    .map((r) => Number(r.views))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const median = list.length
    ? list.length % 2
      ? list[(list.length - 1) / 2]
      : Math.round((list[list.length / 2 - 1] + list[list.length / 2]) / 2)
    : null;
  return { median, count: list.length };
}

/** A "YYYY-MM-DD" date (or an ISO time) shifted by `days` days — "YYYY-MM-DD". */
function shiftDay(iso, days) {
  const t = Date.parse(String(iso).slice(0, 10));
  return Number.isNaN(t) ? null : new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

const num = (v) => (v == null || v === "" || Number.isNaN(+v) ? null : +v);
const sum = (list, f) => list.reduce((s, x) => s + (num(f(x)) ?? 0), 0);
const isoOf = (v) => {
  if (v == null || v === "") return null;
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString(); // TikTok create_time is in seconds
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** A feed's videos (posts for Telegram) in one shape: { id, views, likes, comments, shares, at }. */
export function itemsOf(net, feed) {
  if (!feed) return [];
  if (net === "tiktok")
    return (feed.videos || []).map((v) => ({
      id: String(v.id),
      views: num(v.views ?? v.view_count),
      likes: num(v.likes ?? v.like_count),
      comments: num(v.comments ?? v.comment_count),
      shares: num(v.shares ?? v.share_count),
      at: isoOf(v.created_at ?? v.create_time),
      title: v.title ?? "",
      url: v.url ?? v.share_url ?? null,
    }));
  if (net === "youtube")
    return (feed.items || []).map((i) => ({
      id: String(i.id),
      views: num(i.views),
      likes: num(i.likes),
      comments: num(i.comments),
      shares: null,
      at: isoOf(i.published_at ?? i.published),
      title: i.title ?? "",
      url: i.url ?? null,
    }));
  if (net === "instagram")
    return (feed.items || []).map((i) => ({
      id: String(i.id),
      views: num(i.views),
      likes: num(i.likes),
      comments: num(i.comments),
      shares: num(i.shares),
      at: isoOf(i.timestamp),
      title: i.title ?? "",
      url: i.permalink ?? null,
    }));
  if (net === "pinterest")
    return (feed.boards || [])
      .flatMap((b) => b.pins || [])
      .map((p) => ({
        id: String(p.id),
        views: pinViews(p),
        likes: null,
        comments: null,
        shares: null,
        at: isoOf(p.created_at),
        title: p.title ?? "",
        url: p.url ?? null,
      }));
  if (net === "telegram")
    return (feed.posts || []).map((p) => ({
      id: String(p.id),
      views: num(p.views),
      likes: null,
      comments: null,
      shares: null,
      at: isoOf(p.date),
      title: "",
      url: p.url ?? null,
    }));
  return [];
}

/**
 * Views of one sketch summed across networks (the «Коллаборации» example videos, data/videos.json → collabs): ids — { tiktok,
 * youtube, instagram }, for Instagram the shortcode from the reel address or the id. by — only networks where the video was
 * found with views; total — their sum, null — found on no network.
 */
export function sketchViews(ids, feeds) {
  const by = {};
  for (const [net, id] of Object.entries(ids || {})) {
    if (!id) continue;
    const item = itemsOf(net, feeds?.[net]).find(
      (i) => i.id === String(id) || (net === "instagram" && i.url?.includes(`/${id}/`)),
    );
    if (item?.views != null) by[net] = item.views;
  }
  const nets = Object.keys(by);
  return { total: nets.length ? nets.reduce((s, n) => s + by[n], 0) : null, by };
}

/** A network's followers from its feed (null — not in the feed). */
export function followersOf(net, feed) {
  if (!feed) return null;
  if (net === "youtube") return num(feed.channel?.subscribers);
  if (net === "telegram") return num(feed.subscribers);
  return num(feed.user?.followers ?? feed.user?.follower_count);
}

/** All-time views — the sum of the feed's video views; a network without videos or views — null. */
export function viewsAllTime(net, feed) {
  if (!feed || NETWORKS[net]?.kind !== "video") return null;
  const items = itemsOf(net, feed);
  return items.some((i) => i.views != null) ? sum(items, (i) => i.views) : null;
}

/** Last 365 days: videos released no earlier than now − 365 days — count, views, likes, shares, comments. */
export function yearOf(net, feed, now = Date.now()) {
  if (!feed || NETWORKS[net]?.kind !== "video") return null;
  const since = now - YEAR_MS;
  const items = itemsOf(net, feed).filter((i) => i.at && Date.parse(i.at) >= since);
  return {
    videos: items.length,
    views: sum(items, (i) => i.views),
    likes: sum(items, (i) => i.likes),
    shares: sum(items, (i) => i.shares),
    comments: sum(items, (i) => i.comments),
  };
}

/** The worker's history point for a day: n — followers, v — all-time views (the same formulas as on the site). */
export const historyPoint = (net, feed) => ({ n: followersOf(net, feed), v: viewsAllTime(net, feed) });

/**
 * Strong numbers hidden in the sums: views per video and engagement over the last 365 days.
 * views_per_video — views of videos released in the last 365 days divided by their count (an integer); engagement_rate —
 * (likes + shares + comments) of the same videos over their views, as a percentage with one decimal; a network that does not
 * return a metric contributes zero, so the number is not inflated. No videos or views — null.
 */
export function deriveOf(views, engagement) {
  const videos = num(engagement?.videos),
    year = num(views?.year);
  const interactions =
    (num(engagement?.likes) ?? 0) + (num(engagement?.shares) ?? 0) + (num(engagement?.comments) ?? 0);
  return {
    views_per_video: videos && year != null ? Math.round(year / videos) : null,
    engagement_rate: year ? Math.round((interactions / year) * 1000) / 10 : null,
  };
}

/**
 * Summary over all feeds: feeds — { tiktok, youtube, instagram, pinterest, telegram } (null if a feed is missing).
 * followers.by and views.by — only networks with data; as_of — the oldest fetched_at among the counted feeds.
 */
export function summarize(feeds, now = Date.now()) {
  const followersBy = {},
    viewsBy = {},
    yearBy = {},
    videosBy = {},
    sources = [];
  const year = { videos: 0, views: 0, likes: 0, shares: 0, comments: 0 };
  for (const net of NETWORK_IDS) {
    const feed = feeds?.[net];
    if (!feed) continue;
    const f = followersOf(net, feed),
      v = viewsAllTime(net, feed),
      y = yearOf(net, feed, now);
    const items = itemsOf(net, feed);
    if (f == null && v == null && !items.length) continue; // an empty feed (the network is not connected)
    sources.push({
      net,
      name: NETWORKS[net].name,
      kind: NETWORKS[net].kind,
      fetched_at: feed.fetched_at ?? null,
      items: items.length,
    });
    if (f != null) followersBy[net] = f;
    if (v != null) viewsBy[net] = v;
    if (NETWORKS[net].kind === "video") videosBy[net] = items.length;
    if (y) {
      yearBy[net] = y;
      for (const k of Object.keys(year)) year[k] += y[k];
    }
  }
  const dates = sources
    .map((s) => s.fetched_at)
    .filter(Boolean)
    .sort();
  return {
    as_of: dates[0] ?? null,
    sources,
    followers: { total: Object.values(followersBy).reduce((s, n) => s + n, 0), by: followersBy },
    views: {
      all_time: Object.values(viewsBy).reduce((s, n) => s + n, 0),
      by: viewsBy,
      year: year.views,
      year_by: Object.fromEntries(Object.entries(yearBy).map(([k, y]) => [k, y.views])),
    },
    engagement_year: { likes: year.likes, shares: year.shares, comments: year.comments, videos: year.videos },
    derived: deriveOf({ year: year.views }, year),
    videos: { total: Object.values(videosBy).reduce((s, n) => s + n, 0), by: videosBy },
    pinterest: pinterestStats(feeds?.pinterest),
  };
}

/**
 * What the build lacks compared with the last truth snapshot (the truth is either complete or past): missing — snapshot
 * networks absent from the feeds; degraded — networks present but without views, although the snapshot had views (Instagram
 * without insights). In both cases the whole truth is taken from the snapshot, marked stale, rather than sagging to the
 * remaining networks.
 */
export function incomplete(summary, snapshot) {
  if (!snapshot) return { missing: [], degraded: [] };
  const have = new Set((summary?.sources || []).map((s) => s.net));
  const missing = (snapshot.sources || []).map((s) => s.net).filter((net) => !have.has(net));
  const degraded = Object.keys(snapshot.views?.by || {}).filter(
    (net) => have.has(net) && summary?.views?.by?.[net] == null,
  );
  return { missing, degraded };
}

/** In words — how each number is computed (for truth.json, llms.txt and the media kit). */
export const DEFINITIONS = {
  followers:
    "сумма подписчиков по сетям из их фидов: TikTok, YouTube, Instagram, Telegram (и Pinterest, когда подключён)",
  views_all_time:
    "сумма просмотров всех роликов в фидах TikTok, YouTube и Instagram на дату фида плюс видео-просмотры пинов Pinterest за 90 дней до замера",
  pinterest:
    "показы, сохранения, клики и переходы по ссылке пинов Pinterest — за 90 дней (d90: окно from–to, to — самый свежий замер, from — 90 дней до него) и за всё время (lifetime); в просмотры не входят",
  views_year: "просмотры роликов, вышедших за последние 365 дней до сборки (не «просмотры, полученные за год»)",
  views_per_video: "просмотры роликов за 365 дней, делённые на их число (среднее на ролик, целое)",
  engagement_rate:
    "лайки, репосты и комментарии роликов за 365 дней к их просмотрам, в процентах; сеть, не отдающая метрику, даёт ноль — число не завышено",
  engagement_year: "лайки, репосты и комментарии тех же роликов за 365 дней; где сеть не отдаёт метрику — ноль",
  demographics: "ручной снимок TikTok Studio с датой: возраст, пол, источники просмотров",
};

// ---------- formatting for people (one for the site, documents and the check) ----------
// The formatting itself lives in shared/i18n.mjs and takes a locale; these names stay as thin wrappers so that every number
// still enters the pages through this module (rule 2 of AGENTS.md: one source for the figures and their formatting).

/**
 * 6 580 465 → «6,6 млн», 30 750 → «31 тыс.», 940 → «940»: honest rounding (not truncating the fraction); locale — the page's language.
 * @param {unknown} n
 * @param {unknown} [locale]
 */
export const fmtStat = (n, locale) => i18n.fmtStat(n, locale);
/** The same for the "In English" block: 6 580 465 → "6.6M", 30 750 → "31K". @param {unknown} n */
export const fmtStatEn = (n) => i18n.fmtStat(n, "en");
/** The same for /de/: 6 580 465 → "6,6 Mio.", 30 750 → "31 Tsd.". @param {unknown} n */
export const fmtStatDe = (n) => i18n.fmtStat(n, "de");
/**
 * A Russian number with its noun: 1 ролик, 2 ролика, 5 роликов, 21 ролик, 322 ролика (forms — [one, two, five]).
 * @param {unknown} n
 * @param {readonly string[]} forms
 */
export const pluralRu = (n, forms) => i18n.plural(n, forms, "ru");
/** 12,6 → "12,6%" (the value is already a percentage, one decimal). @param {unknown} p @param {unknown} [locale] */
export const fmtPercent = (p, locale) => i18n.fmtPercent(p, locale);
/** The same with a dot: 12.6 → "12.6%". @param {unknown} p */
export const fmtPercentEn = (p) => i18n.fmtPercent(p, "en");
/**
 * 537 600 → «537,6 тыс.», 66 000 → «66 тыс.», 1 200 000 → «1,2 млн» — view captions of videos (one decimal).
 * @param {unknown} n
 * @param {unknown} [locale]
 */
export const fmtViews = (n, locale) => i18n.fmtViews(n, locale);
