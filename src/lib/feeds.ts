import fs from "node:fs";
import path from "node:path";
import { phraseOf } from "../../shared/phrases/refusals.mjs";

/**
 * Social feeds on the pages and in the admin: src/data/<network>.json is written by the scripts/fetch-feeds.mjs build step from
 * the social.daetotyoma.com worker feeds (docs/FEEDS.md). Without network access to the worker there are no files — loaders
 * return null, pages show nothing («Контент» has a manual fallback list, data/videos.json). YouTube is read by
 * src/lib/youtube.ts (it has fallback sources).
 */

/** A history point: followers n and, where the worker already writes them, total views v on day d. */
export interface HistoryPoint {
  d: string;
  n: number;
  v?: number | null;
}

// ---------- TikTok ----------
export interface TikTokVideo {
  id: string;
  title: string;
  description: string;
  hashtags: string[];
  views: number;
  likes: number;
  comments: number;
  shares: number;
  created_at: string;
  duration: number | null;
  url: string | null;
  embed: string | null;
  cover: string | null; // a temporary TikTok link — for the post cover in the post feed, not used on pages
  thumb?: string | null; // our own copy of the cover on the site (/images/tiktok/<id>.webp, fetch-feeds): only for VideoObject; no file — null
}
export interface TikTokData {
  fetched_at: string | null;
  user: { name: string | null; followers: number | null; likes: number | null; videos: number | null } | null;
  history?: HistoryPoint[];
  videos: TikTokVideo[];
}

// ---------- Instagram ----------
export interface IgItem {
  id: string;
  type: "REELS" | "VIDEO" | "IMAGE" | "CAROUSEL_ALBUM" | string;
  shortcode: string | null;
  caption: string;
  title: string;
  hashtags: string[];
  permalink: string | null;
  thumbnail: string | null; // a temporary Instagram CDN link, never put on the site
  timestamp: string | null;
  likes: number | null;
  comments: number | null;
  views: number | null; // from insights, videos only
  shares: number | null;
  saved: number | null;
}
/** Instagram account insights over 30 days (Graph API): by day, totals, follower demographics; errors — metrics Meta did not return. */
export interface IgAccount {
  since: string;
  until: string;
  daily: Record<string, { d: string; n: number | null }[]>;
  totals: Record<string, number | null>;
  demographics: Record<string, { key: string; n: number }[]>;
  errors: Record<string, string>;
}
export interface IgFeed {
  fetched_at: string | null;
  user: {
    id: string;
    username: string | null;
    name: string | null;
    followers: number | null;
    media_count: number | null;
  } | null;
  items: IgItem[];
  account?: IgAccount | null;
  history?: HistoryPoint[];
  /** The worker's insights summary: for how many videos views were requested, how many got them, what the Graph API answered */
  insights?: { asked: number; got: number; errors: string[] };
}

// ---------- Telegram (the channel's public web version, no sign-in) ----------
/** A link from a channel post: from the text, the preview under the post or an inline button; short — leads to the short link domain (trackable). */
export interface TgLink {
  href: string;
  text: string;
  kind: "text" | "preview" | "button";
  short: boolean;
}
/** A channel post: text — without tags, html — only a[href] b i u s code pre blockquote br (never insert into pages unescaped). */
export interface TgPost {
  id: number;
  date: string;
  text: string;
  html: string;
  links: TgLink[];
  video: boolean;
  photos: number;
  views: number | null;
  url: string;
}
export interface TgFeed {
  fetched_at: string | null;
  channel: string | null;
  url?: string | null;
  subscribers: number | null;
  posts: TgPost[];
  history?: HistoryPoint[];
}

// ---------- Pinterest (social worker: all pins of all boards, analytics — docs/FEEDS.md) ----------
export interface Pin {
  id: string;
  title: string;
  description: string;
  link: string | null;
  url: string;
  created_at: string | null;
  image: { url: string; width: number | null; height: number | null; src?: string | null } | null; // src — the webp address on the site
  is_video?: boolean;
  /** Pin analytics over `days` (90) days before as_of (period "90d"): impressions, saves, clicks, outbound clicks, video views; null — no numbers */
  stats?: {
    impressions: number | null;
    saves: number | null;
    clicks: number | null;
    outbound_clicks: number | null;
    video_views: number | null;
    days: number;
    period?: "90d";
    as_of?: string;
  } | null;
  /** All time (pin_metrics → the list's lifetime_metrics; the API has no all-time video views); null — Pinterest did not return it */
  lifetime?: {
    impressions: number | null;
    saves: number | null;
    clicks: number | null;
    outbound_clicks: number | null;
    reactions: number | null;
    comments: number | null;
    period: "lifetime";
  } | null;
}
export interface PinBoard {
  id: string;
  name: string;
  description: string;
  pin_count: number | null;
  url: string | null;
  pins: Pin[];
}
export interface PinFeed {
  fetched_at: string | null;
  user: {
    username: string | null;
    followers: number | null;
    monthly_views: number | null;
    pins: number | null;
    boards: number | null;
  } | null;
  boards: PinBoard[];
  history?: HistoryPoint[];
  /** The worker's pin analytics summary: how many were requested, how many got numbers, the window in days, Pinterest errors */
  analytics?: {
    asked: number;
    got: number;
    days: number;
    errors: string[];
    pins?: number;
    pages?: number;
    more?: boolean;
    with_stats?: number;
    from_analytics?: number;
    from_list?: number;
    with_lifetime?: number;
  };
}

const read = <T>(name: string): T | null => {
  const file = path.join(process.cwd(), "src/data", `${name}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (e) {
    console.warn(`[feeds] не прочитал ${file}: ${(e as Error).message}`);
    return null;
  }
};

/** The TikTok feed, if the build step put it there; null — no file or an empty feed. */
export const loadTikTok = (): TikTokData | null => {
  const data = read<TikTokData>("tiktok");
  return data && Array.isArray(data.videos) && data.videos.length > 0 ? data : null;
};
/** An item of a feed's list of errors is a network's words (a string) or the worker's coded words ({ error, params },
 *  shared/refusal.mjs); the pages, the admin and the log of the build read a line, so the codes get their phrase here. */
const errorLines = (errors: unknown[]): string[] => errors.map((e) => String(phraseOf(e)));
export const loadInstagram = (): IgFeed | null => {
  const data = read<IgFeed>("instagram");
  if (Array.isArray(data?.insights?.errors)) data.insights.errors = errorLines(data.insights.errors);
  return data;
};
export const loadPinterest = (): PinFeed | null => {
  const data = read<PinFeed>("pinterest");
  if (Array.isArray(data?.analytics?.errors)) data.analytics.errors = errorLines(data.analytics.errors);
  return data;
};
export const loadTelegram = (): TgFeed | null => read<TgFeed>("telegram");

/** Embed address of an Instagram reel/post (the Instagram player in an iframe). */
export const igEmbedUrl = (item: IgItem) =>
  item.shortcode ? `https://www.instagram.com/${item.type === "REELS" ? "reel" : "p"}/${item.shortcode}/embed/` : null;
/** The official Pinterest pin widget (iframe only, no pinit.js) — Player.astro draws it in a frame sized exactly to the widget. */
export const pinEmbedUrl = (id: string) => `https://assets.pinterest.com/ext/embed.html?id=${encodeURIComponent(id)}`;

/** Merge overrides from the admin sketch page (src/data/merge-overrides.json is written by the build step from the site's
 *  /merge-overrides.json); no file — no overrides. Combined with data/merge_overrides.json in src/lib/shorts.ts
 *  (shared/sketch.mjs, mergeOverrides). */
export const loadSiteOverrides = (): { merge?: string[][]; split?: string[][] } =>
  read<{ merge?: string[][]; split?: string[][] }>("merge-overrides") ?? {};
