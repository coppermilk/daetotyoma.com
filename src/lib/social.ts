import fs from 'node:fs';
import path from 'node:path';

/**
 * Данные Instagram и Pinterest: src/data/instagram.json и src/data/pinterest.json пишет шаг сборки
 * scripts/fetch-social.mjs из лент воркера social.daetotyoma.com (см. docs/SOCIAL.md). Без сети до воркера
 * файлов нет — функции возвращают пустые списки, страницы ничего не показывают.
 */
export interface IgItem {
  id: string;
  type: 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM' | string;
  shortcode: string | null;
  caption: string;
  title: string;
  hashtags: string[];
  permalink: string | null;
  thumbnail: string | null;   // временная ссылка CDN Instagram, на сайт не кладётся
  thumbnail_src?: string | null;   // адрес webp на сайте (качает scripts/fetch-social.mjs)
  thumbnail_width?: number | null;
  thumbnail_height?: number | null;
  timestamp: string | null;
  likes: number | null;
  comments: number | null;
  views: number | null;       // из insights, только у роликов
  shares: number | null;
  saved: number | null;
}
export interface IgFeed {
  fetched_at: string | null;
  user: { id: string; username: string | null; name: string | null; followers: number | null; media_count: number | null } | null;
  items: IgItem[];
}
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
}

const read = <T>(name: string): T | null => {
  const file = path.join(process.cwd(), 'src/data', `${name}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (e) {
    console.warn(`[social] не прочитал ${file}: ${(e as Error).message}`);
    return null;
  }
};

export const loadInstagram = (): IgFeed | null => read<IgFeed>('instagram');
export const loadPinterest = (): PinFeed | null => read<PinFeed>('pinterest');

const normTag = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

/** Адрес встраивания рилса/поста Instagram (плеер Instagram в iframe). */
export const igEmbedUrl = (item: IgItem) => (item.shortcode ? `https://www.instagram.com/${item.type === 'REELS' ? 'reel' : 'p'}/${item.shortcode}/embed/` : null);

/** Рилсы по популярности: просмотры из insights, без них — лайки. */
export function reelsTop(limit = 4): IgItem[] {
  const items = loadInstagram()?.items ?? [];
  return items
    .filter((i) => i.type === 'REELS' || i.type === 'VIDEO')
    .sort((a, b) => (b.views ?? b.likes ?? 0) - (a.views ?? a.likes ?? 0))
    .slice(0, limit);
}

/** Рилсы с любым из тегов (регистр и ё/е не важны), самые популярные сверху. */
export function reelsByTags(tags: string[], limit = 2): IgItem[] {
  const want = new Set(tags.map(normTag));
  return reelsTop(Infinity).filter((i) => i.hashtags.some((h) => want.has(normTag(h)))).slice(0, limit);
}

/** Доска Pinterest по названию (регистр и ё/е не важны); только пины с картинкой на сайте. */
export function board(name: string): PinBoard | null {
  const b = (loadPinterest()?.boards ?? []).find((x) => normTag(x.name) === normTag(name));
  return b ? { ...b, pins: b.pins.filter((p) => p.image?.src) } : null;
}
