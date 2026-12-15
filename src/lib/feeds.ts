import fs from "node:fs";
import path from "node:path";
import { phraseOf } from "../../shared/phrases/refusals.mjs";

/**
 * Фиды соцсетей на страницах и в админке: src/data/<сеть>.json пишет шаг сборки scripts/fetch-feeds.mjs из фидов воркера
 * social.daetotyoma.com (docs/FEEDS.md). Без сети до воркера файлов нет — загрузчики возвращают null, страницы ничего не показывают
 * (у «Контента» есть ручной запасной список data/videos.json). YouTube читает src/lib/youtube.ts (у него есть запасные источники).
 */

/** Точка истории: подписчики n и, когда воркер их уже пишет, суммарные просмотры v на день d. */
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
  cover: string | null; // временная ссылка TikTok — для обложки поста в фиде постов, на страницах не используется
  thumb?: string | null; // своя копия обложки на сайте (/images/tiktok/<id>.webp, fetch-feeds): только для VideoObject; нет файла — null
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
  thumbnail: string | null; // временная ссылка CDN Instagram, на сайт не кладётся
  timestamp: string | null;
  likes: number | null;
  comments: number | null;
  views: number | null; // из insights, только у роликов
  shares: number | null;
  saved: number | null;
}
/** Инсайты аккаунта Instagram за 30 дней (Graph API): по дням, итоги, демография подписчиков; errors — метрики, которые Meta не отдала. */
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
  /** Итог insights воркера: у скольких роликов спросили просмотры, у скольких получили, что ответил Graph API */
  insights?: { asked: number; got: number; errors: string[] };
}

// ---------- Telegram (публичная веб-версия канала, без входа) ----------
/** Ссылка из поста канала: из текста, превью под постом или инлайн-кнопки; short — ведёт на домен коротких ссылок (трекабельная). */
export interface TgLink {
  href: string;
  text: string;
  kind: "text" | "preview" | "button";
  short: boolean;
}
/** Пост канала: text — без тегов, html — только a[href] b i u s code pre blockquote br (в страницы не вставлять, только экранированным). */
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

// ---------- Pinterest (воркер social: все пины всех досок, аналитика — docs/FEEDS.md) ----------
export interface Pin {
  id: string;
  title: string;
  description: string;
  link: string | null;
  url: string;
  created_at: string | null;
  image: { url: string; width: number | null; height: number | null; src?: string | null } | null; // src — адрес webp на сайте
  is_video?: boolean;
  /** Аналитика пина за days (90) дней до as_of (period "90d"): показы, сохранения, клики, переходы по ссылке, видео-просмотры; null — цифр нет */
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
  /** За всё время (pin_metrics → lifetime_metrics списка; видео-просмотров за всё время в API нет); null — Pinterest не отдал */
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
  /** Итог аналитики пинов воркера: у скольких спросили, у скольких получили, окно в днях, ошибки Pinterest */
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

/** Фид TikTok, если шаг сборки его положил; null — файла нет или фид пустой. */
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

/** Адрес встраивания рилса/поста Instagram (плеер Instagram в iframe). */
export const igEmbedUrl = (item: IgItem) =>
  item.shortcode ? `https://www.instagram.com/${item.type === "REELS" ? "reel" : "p"}/${item.shortcode}/embed/` : null;
/** Официальный виджет пина Pinterest (только iframe, без pinit.js) — его рисует Player.astro в кадре ровно под размер виджета. */
export const pinEmbedUrl = (id: string) => `https://assets.pinterest.com/ext/embed.html?id=${encodeURIComponent(id)}`;

/** Ручные решения по склейке со страницы скетча в админке (src/data/merge-overrides.json пишет шаг сборки из /merge-overrides.json
 *  сайта); файла нет — решений нет. Складываются с data/merge_overrides.json в src/lib/shorts.ts (shared/sketch.mjs, mergeOverrides). */
export const loadSiteOverrides = (): { merge?: string[][]; split?: string[][] } =>
  read<{ merge?: string[][]; split?: string[][] }>("merge-overrides") ?? {};
