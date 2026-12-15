/**
 * The single source of truth for the site's numbers: one computation per build by the shared/metrics.mjs formulas over the
 * src/data/*.json feeds. Everything that shows numbers — home, «Брендам», «Контент», llms.txt, the media kit, JSON-LD,
 * /truth.json, /admin/data.json and through it the admin — reads only from here. Rule: a new number on a page = a new Truth
 * field + a line in scripts/truth-check.mjs. The manual TikTok Studio snapshot (data/audience.json) gives only what the API
 * lacks: demographics with a date.
 *
 * Without feeds, or without some networks present in the snapshot (the worker did not answer during the build), the whole
 * last-truth snapshot data/truth.json is used, marked stale with a loud log — the site does not substitute manual numbers,
 * invent anything or "sag" to the remaining networks; without a snapshot there are no numbers at all (pages survive that).
 */
import { SNAPSHOT_WRITE } from "./snapshot.ts";
import fs from "node:fs";
import path from "node:path";
import { summarize, itemsOf, sketchViews, incomplete, deriveOf, DEFINITIONS, NETWORKS } from "../../shared/metrics.mjs";
import { DEFAULT_LOCALE, type Locale } from "../../shared/i18n.mjs";
import { formatList } from "./format";
import type { WorkerYouTube } from "./youtube";
import { loadTikTok, loadInstagram, loadPinterest, loadTelegram } from "./feeds";
import { workerFeed, fetchLongAll, fetchShorts, cachedYouTube } from "./youtube";
import { audience, links, videos as featuredList, collabVideos } from "./data";
import { allSketches } from "./shorts";
import { findSketch } from "./best";

export interface TruthSource {
  net: string;
  name: string;
  kind: "video" | "channel";
  fetched_at: string | null;
  items: number;
}
/** Shape of the summarize() summary from shared/metrics.mjs (the module is untyped — described here). */
interface Summary {
  as_of: string | null;
  sources: TruthSource[];
  followers: { total: number; by: Record<string, number> };
  views: { all_time: number; by: Record<string, number>; year: number; year_by: Record<string, number> };
  engagement_year: { likes: number; shares: number; comments: number; videos: number };
  derived: Derived;
  videos: { total: number; by: Record<string, number> };
  pinterest: PinterestTruth | null;
}
/** Pinterest reach (shared/metrics.mjs → pinterestStats): not views, not part of view sums. d90 — a 90-day window before each
 *  pin's measurement (from/to — measurement dates), lifetime — all time; pins — how many pins have numbers. */
type Num = number | null;
export interface PinterestTruth {
  total_pins: number;
  d90: {
    period: "90d";
    days: number;
    from: string | null;
    to: string | null;
    pins: number;
    impressions: Num;
    saves: Num;
    clicks: Num;
    outbound_clicks: Num;
    video_views: Num;
  } | null;
  lifetime: {
    period: "lifetime";
    pins: number;
    impressions: Num;
    saves: Num;
    clicks: Num;
    outbound_clicks: Num;
    reactions: Num;
    comments: Num;
  } | null;
}
/** Strong numbers from the sums (shared/metrics.mjs → deriveOf): views per video and engagement (%) over the last 365 days. */
export interface Derived {
  views_per_video: number | null;
  engagement_rate: number | null;
}
export interface Featured {
  net: string;
  title: string;
  url: string | null;
  views: number | null;
}
/** An example video of «Коллаборации» (key — data/videos.json → collabs.sketch): views summed across networks
 *  (shared/metrics.mjs → sketchViews), by — per network; net, id, url, embed — the copy the player shows (src/lib/best.ts →
 *  bestCopy, as on «Контент»). */
export interface CollabTruth {
  title: string;
  views: number | null;
  by: Record<string, number>;
  net: string | null;
  id: string | null;
  url: string | null;
  embed: string | null;
}
export interface Truth {
  generated_at: string;
  as_of: string | null; // the oldest of the feeds that made it into the build
  stale: boolean; // true — numbers from the data/truth.json snapshot, there were no feeds during the build
  followers: { total: number; by: Record<string, number> };
  views: { all_time: number; by: Record<string, number>; year: number; year_by: Record<string, number> };
  engagement_year: { likes: number; shares: number; comments: number; videos: number };
  derived: Derived; // views per video and engagement over 365 days — from the same sums
  videos: {
    total: number;
    by: Record<string, number>;
    featured: Record<string, Featured>;
    collabs?: Record<string, CollabTruth>;
  };
  pinterest?: PinterestTruth | null; // pin impressions, saves, clicks — separate from views
  demographics: {
    source: string;
    as_of: string | null;
    viewers_7_days: typeof audience.viewers_7_days;
    followers: typeof audience.followers;
    traffic: typeof audience.traffic;
    posting: string;
  };
  profiles: Record<string, string>; // profile addresses per network (Instagram from the feed, the rest from data/links.json)
  sources: TruthSource[];
  definitions: typeof DEFINITIONS;
}

const SNAPSHOT = path.join(process.cwd(), "data", "truth.json");
const dateOf = (source: string): string | null => {
  const m = source.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const profilesOf = (igUser: string | null | undefined): Record<string, string> => {
  const p: Record<string, string> = {};
  if (links.tiktok) p.tiktok = links.tiktok;
  if (links.youtube?.url) p.youtube = links.youtube.url;
  if (igUser) p.instagram = `https://www.instagram.com/${igUser}/`;
  if (links.pinterest) p.pinterest = links.pinterest;
  if (links.telegram) p.telegram = links.telegram;
  return p;
};
const demographics = (): Truth["demographics"] => ({
  source: audience.source,
  as_of: dateOf(audience.source),
  viewers_7_days: audience.viewers_7_days,
  followers: audience.followers,
  traffic: audience.traffic,
  posting: audience.posting,
});

let memo: Promise<Truth> | null = null;
/** Computed once per build: all pages and exports get the same object. */
export function computeTruth(): Promise<Truth> {
  memo ??= compute();
  return memo;
}

/** Network names for captions: 'views' — where views are counted ("TikTok, YouTube и Instagram"), 'all' — all networks of the
 *  build. The conjunction is in the page's language (src/lib/format.ts, formatList). */
export const listNetworks = (t: Truth, kind: "views" | "all" = "views", locale: Locale = DEFAULT_LOCALE): string =>
  formatList(
    t.sources.filter((s) => kind === "all" || t.views.by[s.net] != null).map((s) => s.name),
    locale,
  );

async function compute(): Promise<Truth> {
  const tt = loadTikTok(),
    ig = loadInstagram(),
    pin = loadPinterest(),
    tg = loadTelegram();
  // YouTube: the worker feed; without it — the youtube.ts fallbacks (API key, RSS, cache) in the same feed shape
  let yt: WorkerYouTube | Record<string, unknown> | null = workerFeed();
  const [long, shorts] = await Promise.all([fetchLongAll(), fetchShorts()]);
  if (!yt) {
    const cache = cachedYouTube();
    const items = [...long, ...shorts];
    yt = items.length
      ? {
          fetched_at: cache.fetched,
          channel: cache.channel ? { subscribers: cache.channel.subscribers } : null,
          items: items.map((v) => ({
            id: v.id,
            title: v.title,
            published_at: v.published,
            views: v.views,
            likes: v.likes,
            comments: v.comments,
            url: v.url,
          })),
        }
      : null;
  }
  const s = summarize({ tiktok: tt, youtube: yt, instagram: ig, pinterest: pin, telegram: tg }) as Summary;
  // The truth is either complete or past: if a network from the snapshot is missing in this build (the worker did not answer,
  // the feed is empty) or came without views (Instagram without insights), numbers do not silently "sag" to the remaining
  // networks — the whole snapshot is used, marked stale. A permanently disconnected network leaves the snapshot only after
  // data/truth.json is deleted (then the next build writes a new one).
  const snap = readSnapshot();
  const { missing, degraded } = incomplete(s, snap);
  if (!s.sources.some((x: TruthSource) => x.kind === "video") || missing.length || degraded.length) {
    if (snap) {
      const igErrors = (ig as { insights?: { errors?: string[] } } | null)?.insights?.errors ?? [];
      const why =
        [
          missing.length ? `в сборке нет фидов: ${missing.join(", ")}` : "",
          degraded.length
            ? `фид без просмотров: ${degraded.join(", ")}${igErrors.length ? ` (${igErrors.join("; ")})` : ""}`
            : "",
        ]
          .filter(Boolean)
          .join("; ") || "фидов при сборке нет";
      console.warn(`[truth] ${why} — цифры из снимка data/truth.json на ${snap.as_of} (stale)`);
      return {
        ...snap,
        derived: deriveOf(snap.views, snap.engagement_year),
        generated_at: new Date().toISOString(),
        stale: true,
        demographics: demographics(),
        profiles: snap.profiles ?? profilesOf(null),
      };
    }
    console.warn("[truth] фидов нет и снимка data/truth.json нет — цифр на сайте не будет");
    return {
      generated_at: new Date().toISOString(),
      as_of: null,
      stale: true,
      followers: { total: 0, by: {} },
      views: { all_time: 0, by: {}, year: 0, year_by: {} },
      engagement_year: { likes: 0, shares: 0, comments: 0, videos: 0 },
      derived: { views_per_video: null, engagement_rate: null },
      videos: { total: 0, by: {}, featured: {} },
      pinterest: null,
      demographics: demographics(),
      profiles: profilesOf(null),
      sources: [],
      definitions: DEFINITIONS,
    };
  }
  // Case videos of the pages (data/videos.json: only id, title, address) — their views come from the feed by id
  const featured: Record<string, Featured> = {};
  const ttItems = itemsOf("tiktok", tt) as Array<{ id: string; views: number | null }>;
  for (const v of featuredList)
    featured[v.tiktok_id] = {
      net: "tiktok",
      title: v.title,
      url: v.url,
      views: ttItems.find((i) => i.id === v.tiktok_id)?.views ?? snap?.videos.featured?.[v.tiktok_id]?.views ?? null,
    };
  // Example videos of «Коллаборации» (data/videos.json → collabs): the sketch by key from the common merge; the copy shown is
  // the one bestCopy picked (the same as on «Контент»), views are summed across networks; sketch not in feeds — from the snapshot
  const collabs: Record<string, CollabTruth> = {};
  const { sketches } = await allSketches();
  for (const v of collabVideos) {
    const sk = findSketch(sketches, v.sketch);
    const old = snap?.videos.collabs?.[v.sketch];
    if (!sk) {
      console.warn(
        `[truth] «Продукт в скетче»: скетча «${v.sketch}» нет в склейке — ${old ? "из снимка data/truth.json" : "без плеера и цифр"}`,
      );
      collabs[v.sketch] = old ?? { title: v.title, views: null, by: {}, net: null, id: null, url: null, embed: null };
      continue;
    }
    const ids: Record<string, string> = {};
    for (const c of [sk, ...sk.copies]) ids[c.platform] ??= c.id; // one copy per network: repeats (re-uploads) come last in copies
    const sv = sketchViews(ids, { tiktok: tt, youtube: yt, instagram: ig }) as {
      total: number | null;
      by: Record<string, number>;
    };
    collabs[v.sketch] = {
      title: v.title,
      views: sv.total ?? old?.views ?? null,
      by: sv.total != null ? sv.by : (old?.by ?? {}),
      net: sk.platform,
      id: sk.id,
      url: sk.url,
      embed: sk.embed,
    };
  }
  const truth: Truth = {
    generated_at: new Date().toISOString(),
    as_of: s.as_of,
    stale: false,
    followers: s.followers,
    views: s.views,
    engagement_year: s.engagement_year,
    derived: s.derived,
    videos: { total: s.videos.total, by: s.videos.by, featured, collabs },
    pinterest: s.pinterest,
    demographics: demographics(),
    profiles: profilesOf(ig?.user?.username),
    sources: s.sources,
    definitions: DEFINITIONS,
  };
  writeSnapshot(truth);
  console.log(
    `[truth] подписчики ${truth.followers.total} ${JSON.stringify(truth.followers.by)}; просмотры всего ${truth.views.all_time}, за 365 дней ${truth.views.year}; сети: ${truth.sources.map((x) => `${x.net} ${x.items} от ${x.fetched_at ?? "?"}`).join(", ")}`,
  );
  return truth;
}

function readSnapshot(): Truth | null {
  try {
    return JSON.parse(fs.readFileSync(SNAPSHOT, "utf8")) as Truth;
  } catch {
    return null;
  }
}
/** The snapshot without generated_at: with the same numbers the file does not change (git holds the last known truth). */
function writeSnapshot(truth: Truth) {
  if (!SNAPSHOT_WRITE) return;
  const { generated_at: _g, ...rest } = truth;
  const next = JSON.stringify({ ...rest, stale: false }, null, 1) + "\n";
  try {
    if (fs.existsSync(SNAPSHOT) && fs.readFileSync(SNAPSHOT, "utf8") === next) return;
    fs.writeFileSync(SNAPSHOT, next);
  } catch (e) {
    console.warn(`[truth] снимок не записан: ${(e as Error).message}`);
  }
}
export { NETWORKS };

/** The truth for the public /truth.json: without viewer countries (audience geography is hidden on the site). The admin takes
 *  the full `computeTruth()` (`/admin/data.json`, the «Аудитория» page). */
export function publicTruth(t: Truth) {
  const { countries: _hiddenCountries, ...viewers } = t.demographics.viewers_7_days;
  return { ...t, demographics: { ...t.demographics, viewers_7_days: viewers } };
}
