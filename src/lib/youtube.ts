import fs from 'node:fs';
import path from 'node:path';
import { links } from './data';

/**
 * Самые популярные длинные видео с канала YouTube для страницы «Контент» (/sketches/) (по просмотрам среди 15 последних,
 * которые отдаёт RSS; видео старше в ленту не попадают).
 * При сборке: id канала (из data/links.json, из кэша или со страницы канала по хендлу) → RSS плейлиста UULF…
 * (только длинные видео, без Shorts), запасной вариант — лента всех загрузок. Удачный ответ (вся лента) кэшируется
 * в data/youtube.json; без сети берётся кэш; без канала и кэша блок на странице не показывается.
 */
export interface YtVideo {
  id: string;
  title: string;
  published: string;
  views: number | null;
  url: string;
  thumbnail: string;
}

interface Cache { fetched?: string; channelId?: string; videos?: YtVideo[] }

// Сборка запускается из корня проекта, поэтому кэш ищем от process.cwd(): import.meta.url у собранного файла указывает в dist/
const CACHE = path.join(process.cwd(), 'data', 'youtube.json');
const TIMEOUT = 10_000;

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

/** Разбор Atom-ленты YouTube без зависимостей. */
export function parseFeed(xml: string): YtVideo[] {
  const out: YtVideo[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = e.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
    if (!id || !/^[\w-]{11}$/.test(id)) continue; // id YouTube — ровно 11 символов [A-Za-z0-9_-]
    out.push({
      id,
      title: decode(e.match(/<title>([^<]*)<\/title>/)?.[1] ?? ''),
      published: e.match(/<published>([^<]+)<\/published>/)?.[1] ?? '',
      views: Number(e.match(/<media:statistics[^>]*views="(\d+)"/)?.[1] ?? NaN) || null,
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    });
  }
  return out;
}

/** Id канала из HTML его страницы (youtube.com/@хендл). */
export function parseChannelId(html: string): string {
  return html.match(/"channelId":"(UC[\w-]{22})"/)?.[1] ?? html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ?? html.match(/youtube\.com\/channel\/(UC[\w-]{22})/)?.[1] ?? '';
}

function readCache(): Cache {
  try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return {}; }
}

function writeCache(data: Cache) {
  try {
    fs.writeFileSync(CACHE, JSON.stringify({ fetched: new Date().toISOString(), ...data }, null, 1) + '\n');
  } catch (e) {
    console.warn(`[youtube] кэш не записан: ${(e as Error).message}`);
  }
}

const configuredUrl = (links.youtube?.url || '').trim();
const configuredId = (process.env.YOUTUBE_CHANNEL || links.youtube?.channel_id || '').trim();

/** Адрес канала для кнопки «Канал на YouTube». */
export const youtubeUrl = configuredUrl || (configuredId ? `https://www.youtube.com/channel/${configuredId}` : '');

async function resolveChannelId(): Promise<string> {
  if (configuredId) return configuredId;
  const fromUrl = configuredUrl.match(/\/channel\/(UC[\w-]{22})/)?.[1];
  if (fromUrl) return fromUrl;
  const cached = readCache().channelId;
  if (cached) return cached;
  if (!configuredUrl) return '';
  const pageUrl = process.env.YOUTUBE_PAGE || configuredUrl;
  try {
    const res = await fetch(pageUrl, {
      headers: { 'accept-language': 'ru,en;q=0.8', cookie: 'SOCS=CAI; CONSENT=YES+' },
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const id = parseChannelId(await res.text());
    if (id) return id;
    console.warn('[youtube] на странице канала не нашёлся channelId — впишите youtube.channel_id в data/links.json');
  } catch (e) {
    console.warn(`[youtube] страница канала недоступна: ${(e as Error).message}`);
  }
  return '';
}

let memo: Promise<YtVideo[]> | null = null;

/** Самые просматриваемые сверху; без цифр просмотров — в конце, в порядке ленты (новые первыми). */
export const topByViews = (videos: YtVideo[], limit: number) =>
  [...videos].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, limit);

export function fetchLongVideos(limit = 3): Promise<YtVideo[]> {
  memo ??= (async () => {
    const channel = await resolveChannelId();
    const fallback = () => {
      const cached = topByViews(readCache().videos ?? [], limit);
      if (cached.length) console.warn('[youtube] лента недоступна, взят кэш data/youtube.json');
      return cached;
    };
    if (!channel) return fallback();
    const feeds = process.env.YOUTUBE_FEED
      ? [process.env.YOUTUBE_FEED]
      : [
          `https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${channel.replace(/^UC/, '')}`,
          `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`,
        ];
    for (const url of feeds) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
        if (!res.ok) continue;
        const videos = parseFeed(await res.text());
        if (videos.length) {
          writeCache({ channelId: channel, videos });
          return topByViews(videos, limit);
        }
      } catch (e) {
        console.warn(`[youtube] не удалось прочитать ${url}: ${(e as Error).message}`);
      }
    }
    return fallback();
  })();
  return memo;
}
