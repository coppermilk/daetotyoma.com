import { SNAPSHOT_WRITE, BUILD_OFFLINE } from "./snapshot.ts";
import fs from "node:fs";
import type { HistoryPoint } from "./feeds";
import path from "node:path";
import { links } from "./data";

/**
 * YouTube channel videos for «Контент» (/content/): long ones — the three most popular, Shorts — into the common top of short
 * videos (src/lib/shorts.ts); followers and views — into the single source of truth (src/lib/truth.ts). Sources, at build
 * time, in order:
 *  - the social.daetotyoma.com worker feed (`src/data/youtube.json`, written by scripts/fetch-feeds.mjs in prebuild): all
 *    channel videos with views and duration, channel followers — no API key needed;
 *  - otherwise the playlist RSS (the last 15 videos with views), falling back to the all-uploads feed.
 * The channel id comes from data/links.json, the cache or the channel page by handle. A successful answer is cached in
 * data/youtube.json; without network the cache is used; without a channel and a cache the block is not shown.
 */
export interface YtVideo {
  id: string;
  title: string;
  published: string;
  views: number | null;
  url: string;
  thumbnail: string;
  seconds?: number | null; // duration, when the source returns it (worker, API) — needed to merge copies in src/lib/shorts.ts
  likes?: number | null; // likes and comments — only from the worker and the API (for the admin)
  comments?: number | null;
}

export interface YtChannel {
  subscribers: number | null;
  views: number | null;
  videos: number | null;
}
interface Cache {
  fetched?: string;
  channelId?: string;
  source?: "worker" | "rss";
  channel?: YtChannel;
  videos?: YtVideo[];
  shorts?: YtVideo[];
}

/** The YouTube feed from the social.daetotyoma.com worker: src/data/youtube.json (in .gitignore), written by scripts/fetch-feeds.mjs. */
export interface WorkerYouTube {
  history?: HistoryPoint[]; // followers by day (written by the social worker)
  fetched_at: string | null;
  channel: {
    id?: string;
    title?: string;
    handle?: string;
    subscribers?: number | null;
    views?: number | null;
    videos?: number | null;
  } | null;
  items: {
    id: string;
    title?: string;
    published_at?: string;
    seconds?: number | null;
    short?: boolean;
    thumbnail?: string;
    url?: string;
    views?: number | null;
    likes?: number | null;
    comments?: number | null;
  }[];
}
type Kind = "long" | "shorts"; // long videos (playlist UULF…) or Shorts (UUSH…)

// The build runs from the project root, so the cache is looked up from process.cwd(): a built file's import.meta.url points into dist/
const CACHE = path.join(process.cwd(), "data", "youtube.json");
const WORKER_FEED = path.join(process.cwd(), "src", "data", "youtube.json");
const TIMEOUT = 10_000;

const decode = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();

/** Dependency-free YouTube Atom feed parsing. */
function parseFeed(xml: string): YtVideo[] {
  const out: YtVideo[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = e.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
    if (!id || !/^[\w-]{11}$/.test(id)) continue; // a YouTube id is exactly 11 characters [A-Za-z0-9_-]
    out.push({
      id,
      title: decode(e.match(/<title>([^<]*)<\/title>/)?.[1] ?? ""),
      published: e.match(/<published>([^<]+)<\/published>/)?.[1] ?? "",
      views: Number(e.match(/<media:statistics[^>]*views="(\d+)"/)?.[1] ?? NaN) || null,
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    });
  }
  return out;
}

const num = (v: unknown): number | null => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

/** The worker feed, if the build step put it there and it is not empty (for /admin/ and loadKind). */
export function workerFeed(): WorkerYouTube | null {
  try {
    const feed = JSON.parse(fs.readFileSync(WORKER_FEED, "utf8")) as WorkerYouTube;
    return Array.isArray(feed.items) && feed.items.length ? feed : null;
  } catch {
    return null;
  }
}

/** Channel statistics from the cache (written when the build went through the worker or the API). */

/** Everything known about the channel from the data/youtube.json cache (the fallback feed for src/lib/truth.ts when the worker did not answer). */
export function cachedYouTube(): {
  channel: YtChannel | null;
  videos: YtVideo[];
  shorts: YtVideo[];
  fetched: string | null;
} {
  const c = readCache();
  return { channel: c.channel ?? null, videos: c.videos ?? [], shorts: c.shorts ?? [], fetched: c.fetched ?? null };
}

/** Channel id from its page HTML (youtube.com/@handle). */
function parseChannelId(html: string): string {
  return (
    html.match(/"channelId":"(UC[\w-]{22})"/)?.[1] ??
    html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ??
    html.match(/youtube\.com\/channel\/(UC[\w-]{22})/)?.[1] ??
    ""
  );
}

function readCache(): Cache {
  try {
    return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  } catch {
    return {};
  }
}

function writeCache(data: Cache) {
  if (!SNAPSHOT_WRITE) return;
  try {
    fs.writeFileSync(
      CACHE,
      JSON.stringify({ ...readCache(), fetched: new Date().toISOString(), ...data }, null, 1) + "\n",
    );
  } catch (e) {
    console.warn(`[youtube] кэш не записан: ${(e as Error).message}`);
  }
}

const configuredUrl = (links.youtube?.url || "").trim();
const configuredId = (links.youtube?.channel_id || "").trim();

/** Channel address for the «Канал на YouTube» button. */
export const youtubeUrl = configuredUrl || (configuredId ? `https://www.youtube.com/channel/${configuredId}` : "");

async function resolveChannelId(): Promise<string> {
  if (configuredId) return configuredId;
  const fromUrl = configuredUrl.match(/\/channel\/(UC[\w-]{22})/)?.[1];
  if (fromUrl) return fromUrl;
  const cached = readCache().channelId;
  if (cached) return cached;
  if (!configuredUrl) return "";
  try {
    const res = await fetch(configuredUrl, {
      headers: { "accept-language": "ru,en;q=0.8", cookie: "SOCS=CAI; CONSENT=YES+" },
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const id = parseChannelId(await res.text());
    if (id) return id;
    console.warn("[youtube] на странице канала не нашёлся channelId — впишите youtube.channel_id в data/links.json");
  } catch (e) {
    console.warn(`[youtube] страница канала недоступна: ${(e as Error).message}`);
  }
  return "";
}

const memo: Partial<Record<Kind, Promise<YtVideo[]>>> = {};
/** Which path gave the videos in this build: the worker feed, RSS or the data/youtube.json cache (the admin «Фиды» section). */
export type YtSource = "worker" | "rss" | "cache";
let usedSource: YtSource | null = null;
export const youtubeSource = (): YtSource | null => usedSource;

/** Most viewed first; without view numbers — at the end, in feed order (newest first). */
const topByViews = (videos: YtVideo[], limit: number) =>
  [...videos].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, limit);

/** All videos of one kind: the worker feed, else RSS (the last 15), else the cache. The result is cached in data/youtube.json. */
function loadKind(kind: Kind): Promise<YtVideo[]> {
  memo[kind] ??= (async () => {
    const key = kind === "long" ? "videos" : "shorts";
    const feed = workerFeed();
    if (feed) {
      const videos: YtVideo[] = feed.items
        .filter((i) => /^[\w-]{11}$/.test(i.id) && (kind === "shorts") === !!i.short)
        .map((i) => ({
          id: i.id,
          title: i.title ?? "",
          published: i.published_at ?? "",
          views: num(i.views),
          url:
            i.url || (i.short ? `https://www.youtube.com/shorts/${i.id}` : `https://www.youtube.com/watch?v=${i.id}`),
          thumbnail: i.thumbnail || `https://i.ytimg.com/vi/${i.id}/hqdefault.jpg`,
          seconds: num(i.seconds),
          likes: num(i.likes),
          comments: num(i.comments),
        }));
      const ch = feed.channel;
      writeCache({
        ...(ch?.id ? { channelId: ch.id } : {}),
        source: "worker",
        ...(ch ? { channel: { subscribers: num(ch.subscribers), views: num(ch.views), videos: num(ch.videos) } } : {}),
        [key]: videos,
      });
      console.log(
        `[youtube] фид воркера: ${videos.length} видео (${kind}), подписчиков ${ch?.subscribers ?? "?"}, данные от ${feed.fetched_at}`,
      );
      usedSource = "worker";
      return videos;
    }
    const channel = BUILD_OFFLINE ? "" : await resolveChannelId();
    const fallback = () => {
      const cached = readCache()[key] ?? [];
      if (cached.length) {
        console.warn(`[youtube] фид ${kind} недоступна, взят кэш data/youtube.json`);
        usedSource = "cache";
      }
      return cached;
    };
    if (!channel) return fallback();
    const prefix = kind === "long" ? "UULF" : "UUSH";
    const feeds = [
      `https://www.youtube.com/feeds/videos.xml?playlist_id=${prefix}${channel.replace(/^UC/, "")}`,
      ...(kind === "long" ? [`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`] : []),
    ];
    for (const url of feeds) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
        if (!res.ok) continue;
        const videos = parseFeed(await res.text());
        if (videos.length) {
          writeCache({ channelId: channel, source: "rss", [key]: videos });
          usedSource = "rss";
          return videos;
        }
      } catch (e) {
        console.warn(`[youtube] не удалось прочитать ${url}: ${(e as Error).message}`);
      }
    }
    return fallback();
  })();
  return memo[kind]!;
}

/** The most popular long videos for the «Длинные видео» block. */
export async function fetchLongVideos(limit = 3): Promise<YtVideo[]> {
  return topByViews(await loadKind("long"), limit);
}

/** All known long videos (for counting reach). */
export function fetchLongAll(): Promise<YtVideo[]> {
  return loadKind("long");
}

/** All known Shorts (for the common top of short videos, see src/lib/shorts.ts). No channel — empty. */
export function fetchShorts(): Promise<YtVideo[]> {
  return loadKind("shorts");
}
