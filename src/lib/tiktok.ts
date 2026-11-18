import fs from 'node:fs';
import path from 'node:path';
import type { Video } from './data';
import { formatDate } from './format';

/**
 * Данные TikTok для «Скетчей»: src/data/tiktok.json пишет плагин сборки Netlify (netlify/plugins/tiktok)
 * из ленты, которую функции tiktok-callback и tiktok-daily кладут в Netlify Blobs (см. docs/TIKTOK.md).
 * Локально и до подключения TikTok файла нет — страница берёт ручной список из data/videos.json.
 */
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
  cover: string | null;         // адрес webp на сайте, например /images/tiktok/7….webp
  cover_width?: number | null;
  cover_height?: number | null;
}
export interface TikTokCollection { id: string; title: string; total?: number; videos: TikTokVideo[] }
export interface TikTokData {
  fetched_at: string | null;
  user: { name: string | null; followers: number | null; likes: number | null; videos: number | null } | null;
  totals: { views: number; likes: number };
  collections: TikTokCollection[];
  videos: TikTokVideo[];
}

const FILE = path.join(process.cwd(), 'src/data/tiktok.json');

/** Данные TikTok, если плагин их положил; null — файла нет или лента пустая. */
export function loadTikTok(): TikTokData | null {
  if (!fs.existsSync(FILE)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8')) as TikTokData;
    return Array.isArray(data.videos) && data.videos.length > 0 ? data : null;
  } catch (e) {
    console.warn(`[tiktok] не прочитал ${FILE}: ${(e as Error).message}`);
    return null;
  }
}

/** Ролик из ленты TikTok в формате карточки видео (как записи data/videos.json). */
export function toVideo(v: TikTokVideo, playlist: string): Video {
  const url = v.url ?? `https://www.tiktok.com/@da_eto_tyoma/video/${v.id}`;
  return {
    playlist,
    title: v.title || `Скетч от ${formatDate(v.created_at)}`,
    views: v.views,
    tiktok_id: v.id,
    url,
    embed: `https://www.tiktok.com/player/v1/${v.id}`,
    cover: v.cover,
    cover_width: v.cover_width ?? null,
    cover_height: v.cover_height ?? null,
    photo_slot_immich_query: null,
  };
}

const normTag = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

/** Самые популярные ролики ленты с любым из тегов (регистр и ё/е не важны); пока ленты нет — пусто. */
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
