import fs from 'node:fs';
import path from 'node:path';
import { links } from './data';

/**
 * Три последних длинных видео с канала YouTube для страницы «Скетчи».
 * Берутся при сборке из RSS канала: плейлист UULF… (только длинные, без Shorts), запасной вариант — все загрузки.
 * Удачный ответ кэшируется в data/youtube.json; без сети берётся кэш; без канала и кэша блок на странице не показывается.
 */
export interface YtVideo {
  id: string;
  title: string;
  published: string;
  views: number | null;
  url: string;
  thumbnail: string;
}

// Сборка запускается из корня проекта, поэтому кэш ищем от process.cwd(): import.meta.url у собранного файла указывает в dist/
const CACHE = path.join(process.cwd(), 'data', 'youtube.json');

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

/** Разбор Atom-ленты YouTube без зависимостей. */
export function parseFeed(xml: string): YtVideo[] {
  const out: YtVideo[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = e.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
    if (!id) continue;
    const title = decode(e.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
    const published = e.match(/<published>([^<]+)<\/published>/)?.[1] ?? '';
    const views = e.match(/<media:statistics[^>]*views="(\d+)"/)?.[1];
    out.push({
      id,
      title,
      published,
      views: views ? Number(views) : null,
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    });
  }
  return out;
}

function readCache(): YtVideo[] {
  try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')).videos ?? []; } catch { return []; }
}

function writeCache(videos: YtVideo[]) {
  try {
    fs.writeFileSync(CACHE, JSON.stringify({ fetched: new Date().toISOString(), videos }, null, 1) + '\n');
  } catch (e) {
    console.warn(`[youtube] кэш не записан: ${(e as Error).message}`);
  }
}

export const youtubeChannel = (process.env.YOUTUBE_CHANNEL || links.youtube?.channel_id || '').trim();
export const youtubeUrl = (links.youtube?.url || '').trim() || (youtubeChannel ? `https://www.youtube.com/channel/${youtubeChannel}` : '');

let memo: Promise<YtVideo[]> | null = null;

export function fetchLongVideos(limit = 3): Promise<YtVideo[]> {
  memo ??= (async () => {
    if (!youtubeChannel) return [];
    const feeds = process.env.YOUTUBE_FEED
      ? [process.env.YOUTUBE_FEED]
      : [
          `https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${youtubeChannel.replace(/^UC/, '')}`,
          `https://www.youtube.com/feeds/videos.xml?channel_id=${youtubeChannel}`,
        ];
    for (const url of feeds) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) continue;
        const videos = parseFeed(await res.text()).slice(0, limit);
        if (videos.length) { writeCache(videos); return videos; }
      } catch (e) {
        console.warn(`[youtube] не удалось прочитать ${url}: ${(e as Error).message}`);
      }
    }
    const cached = readCache().slice(0, limit);
    if (cached.length) console.warn('[youtube] лента недоступна, взят кэш data/youtube.json');
    return cached;
  })();
  return memo;
}
