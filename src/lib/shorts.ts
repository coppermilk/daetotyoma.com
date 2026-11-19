import platformsJson from '../../data/platforms.json';
import { loadTikTok } from './tiktok';
import { loadInstagram, igEmbedUrl } from './social';
import { fetchShorts } from './youtube';

/**
 * Общий топ коротких видео для «Контента»: TikTok + YouTube Shorts + Instagram Reels.
 * Оценка = просмотры × вес платформы (data/platforms.json), одинаковые названия схлопываются
 * (один скетч, выложенный в несколько сетей, показывается один раз — версией с большей оценкой).
 */
export type Platform = 'tiktok' | 'youtube' | 'instagram';
export interface Poster { src: string; width?: number | null; height?: number | null }
export interface Short {
  platform: Platform;
  id: string;
  title: string;
  key: string;           // ключ названия для склейки дублей
  views: number;
  likes: number | null;
  published: string | null;
  url: string;           // страница ролика в соцсети
  embed: string;         // адрес плеера (с автозапуском: грузится по нажатию)
  poster: Poster | null; // кадр-обложка на сайте; у YouTube подставляет страница
  score: number;
}
export interface ShortsResult { items: Short[]; counts: Partial<Record<Platform, number>>; platforms: Platform[]; total: number }

const cfg = platformsJson.shorts;
export const PLATFORM_NAMES: Record<string, string> = platformsJson.names;

/** «TikTok», «TikTok и YouTube», «TikTok, YouTube и Instagram». */
export function listPlatforms(platforms: string[]): string {
  const names = platforms.map((p) => PLATFORM_NAMES[p] ?? p);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
}

/** Ключ названия: без тегов, упоминаний, эмодзи и знаков, в нижнем регистре, ё = е. */
export function titleKey(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/@[\w.]+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export async function rankShorts(limit: number = cfg.limit): Promise<ShortsResult> {
  const weights = cfg.weights as Record<Platform, number>;
  const items: Short[] = [];
  const counts: Partial<Record<Platform, number>> = {};

  const tt = loadTikTok();
  if (tt) {
    counts.tiktok = tt.videos.length;
    for (const v of tt.videos) {
      items.push({
        platform: 'tiktok',
        id: v.id,
        title: v.title,
        key: titleKey(v.title || v.description),
        views: v.views ?? 0,
        likes: v.likes,
        published: v.created_at,
        url: v.url ?? `https://www.tiktok.com/@da_eto_tyoma/video/${v.id}`,
        embed: `https://www.tiktok.com/player/v1/${v.id}?autoplay=1&rel=0`,
        poster: v.cover ? { src: v.cover, width: v.cover_width, height: v.cover_height } : null,
        score: 0,
      });
    }
  }

  const yt = await fetchShorts();
  if (yt.length) {
    counts.youtube = yt.length;
    for (const v of yt) {
      items.push({
        platform: 'youtube',
        id: v.id,
        title: v.title,
        key: titleKey(v.title),
        views: v.views ?? 0,
        likes: null,
        published: v.published,
        url: `https://www.youtube.com/shorts/${v.id}`,
        embed: `https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&rel=0`,
        poster: null,
        score: 0,
      });
    }
  }

  const ig = loadInstagram();
  if (ig) {
    const reels = ig.items.filter((i) => (i.type === 'REELS' || i.type === 'VIDEO') && i.shortcode);
    counts.instagram = reels.length;
    for (const i of reels) {
      items.push({
        platform: 'instagram',
        id: i.id,
        title: i.title,
        key: titleKey(i.title || i.caption),
        views: i.views ?? 0, // без insights просмотров нет — такой ролик в топ не попадёт
        likes: i.likes,
        published: i.timestamp,
        url: i.permalink ?? `https://www.instagram.com/reel/${i.shortcode}/`,
        embed: igEmbedUrl(i)!,
        poster: i.thumbnail_src ? { src: i.thumbnail_src, width: i.thumbnail_width, height: i.thumbnail_height } : null,
        score: 0,
      });
    }
  }

  for (const it of items) it.score = it.views * (weights[it.platform] ?? 1);
  let list = items.filter((i) => i.score > 0).sort((a, b) => b.score - a.score);
  if (cfg.dedupe_titles) {
    const seen = new Set<string>();
    list = list.filter((i) => {
      if (i.key.length < 4) return true;
      if (seen.has(i.key)) return false;
      seen.add(i.key);
      return true;
    });
  }
  const platforms = Object.keys(counts) as Platform[];
  return { items: list.slice(0, limit), counts, platforms, total: Object.values(counts).reduce((s, n) => s + (n ?? 0), 0) };
}
