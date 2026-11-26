import fs from 'node:fs';
import path from 'node:path';

/**
 * Обложка ролика под плеер (Player.astro) — только файл с нашего сайта: public/images/covers/<сеть>-<id>.webp скачивает
 * сборка (scripts/fetch-feeds.mjs, saveCovers). Нет файла — null, и плеер рисует тёмный кадр с play и названием: до нажатия
 * страница не делает ни одного запроса к сетям.
 */
const DIR = path.resolve('public/images/covers');

export function coverFor(video: string | undefined): string | null {
  if (!video) return null;
  const key = video.replace(':', '-');
  if (!/^(tiktok|youtube|instagram)-[\w-]+$/.test(key)) return null;
  return fs.existsSync(path.join(DIR, `${key}.webp`)) ? `/images/covers/${key}.webp` : null;
}
