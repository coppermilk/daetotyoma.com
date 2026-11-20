import fs from 'node:fs';
import path from 'node:path';
import type { Video } from './data';
import { formatDate } from './format';

/**
 * Ленты соцсетей на страницах и в админке: src/data/<сеть>.json пишет шаг сборки scripts/fetch-feeds.mjs из лент воркера
 * social.daetotyoma.com (docs/FEEDS.md). Без сети до воркера файлов нет — загрузчики возвращают null, страницы ничего не показывают
 * (у «Контента» есть ручной запасной список data/videos.json). YouTube читает src/lib/youtube.ts (у него есть запасные источники).
 */

/** Точка истории: подписчики n и, когда воркер их уже пишет, суммарные просмотры v на день d. */
export interface HistoryPoint { d: string; n: number; v?: number | null }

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
  cover: string | null; // временная ссылка TikTok — для обложки поста в ленте постов, на страницах не используется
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
  type: 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM' | string;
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
  user: { id: string; username: string | null; name: string | null; followers: number | null; media_count: number | null } | null;
  items: IgItem[];
  account?: IgAccount | null;
  history?: HistoryPoint[];
}

// ---------- Telegram (публичная веб-версия канала, без входа) ----------
export interface TgPost { id: number; date: string; text: string; video: boolean; photos: number; views: number | null; url: string }
export interface TgFeed {
  fetched_at: string | null;
  channel: string | null;
  url?: string | null;
  subscribers: number | null;
  posts: TgPost[];
  history?: HistoryPoint[];
}

// ---------- Pinterest (не подключён, код спит; решение Тёмы) ----------
export interface Pin {
  id: string;
  title: string;
  description: string;
  link: string | null;
  url: string;
  created_at: string | null;
  image: { url: string; width: number | null; height: number | null; src?: string | null } | null; // src — адрес webp на сайте
}
export interface PinBoard { id: string; name: string; description: string; pin_count: number | null; url: string | null; pins: Pin[] }
export interface PinFeed {
  fetched_at: string | null;
  user: { username: string | null; followers: number | null; monthly_views: number | null; pins: number | null; boards: number | null } | null;
  boards: PinBoard[];
  history?: HistoryPoint[];
}

const read = <T>(name: string): T | null => {
  const file = path.join(process.cwd(), 'src/data', `${name}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (e) {
    console.warn(`[feeds] не прочитал ${file}: ${(e as Error).message}`);
    return null;
  }
};

/** Лента TikTok, если шаг сборки её положил; null — файла нет или лента пустая. */
export const loadTikTok = (): TikTokData | null => {
  const data = read<TikTokData>('tiktok');
  return data && Array.isArray(data.videos) && data.videos.length > 0 ? data : null;
};
export const loadInstagram = (): IgFeed | null => read<IgFeed>('instagram');
export const loadPinterest = (): PinFeed | null => read<PinFeed>('pinterest');
export const loadTelegram = (): TgFeed | null => read<TgFeed>('telegram');

/** Рост за N дней по истории: разница между последней точкой и точкой не моложе N дней назад; null — истории мало. */
export function growth(history: HistoryPoint[] | undefined | null, days = 7, field: 'n' | 'v' = 'n'): number | null {
  const pts = (history ?? []).filter((h) => h[field] != null);
  if (pts.length < 2) return null;
  const last = pts[pts.length - 1];
  const cutoff = new Date(Date.parse(last.d) - days * 86_400_000).toISOString().slice(0, 10);
  const base = [...pts].reverse().find((h) => h.d <= cutoff);
  return base ? (last[field] as number) - (base[field] as number) : null;
}

/** Адрес встраивания рилса/поста Instagram (плеер Instagram в iframe). */
export const igEmbedUrl = (item: IgItem) => (item.shortcode ? `https://www.instagram.com/${item.type === 'REELS' ? 'reel' : 'p'}/${item.shortcode}/embed/` : null);

const normTag = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
/** Ролик из ленты TikTok в формате записи data/videos.json (для «Событий»). */
const toVideo = (v: TikTokVideo, playlist: string): Video => ({
  playlist,
  title: v.title || `Скетч от ${formatDate(v.created_at)}`,
  views: v.views,
  tiktok_id: v.id,
  url: v.url ?? `https://www.tiktok.com/@da_eto_tyoma/video/${v.id}`,
  embed: `https://www.tiktok.com/player/v1/${v.id}`,
});

/** Самые популярные ролики ленты TikTok с любым из тегов (регистр и ё/е не важны); пока ленты нет — пусто. */
export function videosByTags(tags: string[], limit = 2, playlist = 'События'): Video[] {
  const data = loadTikTok();
  if (!data) return [];
  const want = new Set(tags.map(normTag));
  return data.videos
    .filter((v) => (v.hashtags ?? []).some((h) => want.has(normTag(h))))
    .sort((a, b) => b.views - a.views)
    .slice(0, limit)
    .map((v) => toVideo(v, playlist));
}
