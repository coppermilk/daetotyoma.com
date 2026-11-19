import platformsJson from '../../data/platforms.json';
import { loadTikTok } from './tiktok';
import { loadInstagram, igEmbedUrl } from './social';
import { fetchShorts } from './youtube';

/**
 * Общий топ коротких видео для «Контента»: TikTok + YouTube Shorts + Instagram Reels.
 * Места в топе делятся между сетями по весам из data/platforms.json (минимум одно место сети, где есть ролики),
 * внутри сети — самые популярные по просмотрам; одинаковые названия (один скетч в нескольких сетях) схлопываются:
 * ролик остаётся у сети с большим весом. Сети на странице чередуются по весу.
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
  embed: string;         // адрес плеера
  poster: Poster | null; // кадр-обложка на сайте (сейчас на страницах не используется: только оригинальные плееры)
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
        embed: `https://www.tiktok.com/player/v1/${v.id}?rel=0`,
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
        embed: `https://www.youtube-nocookie.com/embed/${v.id}?rel=0`,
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

  // Сети по убыванию веса (при равных — порядок в platforms.json); внутри сети — по просмотрам, без просмотров — по лайкам
  const order = (Object.keys(weights) as Platform[]).filter((p) => counts[p]).sort((a, b) => (weights[b] ?? 1) - (weights[a] ?? 1));
  const byPlatform = new Map<Platform, Short[]>();
  for (const p of order) {
    byPlatform.set(p, items.filter((i) => i.platform === p && (i.views > 0 || (i.likes ?? 0) > 0)).sort((a, b) => b.views - a.views || (b.likes ?? 0) - (a.likes ?? 0)));
  }

  // Квоты: доля по весу, минимум одно место, остаток — по наибольшим дробным частям, не больше, чем есть роликов
  const totalW = order.reduce((s, p) => s + (weights[p] ?? 1), 0);
  const quota = new Map<Platform, number>();
  const exact = new Map<Platform, number>();
  for (const p of order) {
    const available = byPlatform.get(p)!.length;
    exact.set(p, (limit * (weights[p] ?? 1)) / totalW);
    quota.set(p, Math.min(available, Math.max(1, Math.floor(exact.get(p)!))));
  }
  let rest = limit - [...quota.values()].reduce((s, n) => s + n, 0);
  while (rest > 0) {
    const next = order.filter((p) => quota.get(p)! < byPlatform.get(p)!.length).sort((a, b) => (exact.get(b)! - quota.get(b)!) - (exact.get(a)! - quota.get(a)!))[0];
    if (!next) break;
    quota.set(next, quota.get(next)! + 1);
    rest--;
  }
  while (rest < 0) { // лимит меньше числа сетей: убираем места у самых лёгких
    const last = [...order].reverse().find((p) => quota.get(p)! > 0);
    if (!last) break;
    quota.set(last, quota.get(last)! - 1);
    rest++;
  }

  // Набор: сеть за сетью по весу, одинаковые названия пропускаем; недобор отдаём следующим сетям
  const seen = new Set<string>();
  const picked = new Map<Platform, Short[]>();
  const take = (p: Platform, n: number) => {
    const out = picked.get(p) ?? [];
    for (const it of byPlatform.get(p)!) {
      if (out.length >= n) break;
      if (out.includes(it)) continue;
      if (cfg.dedupe_titles && it.key.length >= 4) {
        if (seen.has(it.key)) continue;
        seen.add(it.key);
      }
      out.push(it);
    }
    picked.set(p, out);
  };
  for (const p of order) take(p, quota.get(p)!);
  let short = limit - [...picked.values()].reduce((s, a) => s + a.length, 0);
  for (const p of order) {
    if (short <= 0) break;
    const before = picked.get(p)!.length;
    take(p, before + short);
    short -= picked.get(p)!.length - before;
  }

  // Порядок на странице: чередование по долям (у каждой сети свои ролики по убыванию популярности)
  const list = order
    .flatMap((p) => picked.get(p)!.map((it, i, arr) => ({ it, pos: (i + 1) / arr.length, w: weights[p] ?? 1 })))
    .sort((a, b) => a.pos - b.pos || b.w - a.w)
    .map((x) => ({ ...x.it, score: x.it.views }));
  const platforms = Object.keys(counts) as Platform[];
  return { items: list.slice(0, limit), counts, platforms, total: Object.values(counts).reduce((s, n) => s + (n ?? 0), 0) };
}
