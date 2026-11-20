import fs from 'node:fs';
import type { HistoryPoint } from './feeds';
import path from 'node:path';
import { links } from './data';

/**
 * Видео с канала YouTube для «Контента» (/content/): длинные — три самых популярных, Shorts — в общий топ коротких видео
 * (src/lib/shorts.ts); подписчики и просмотры — в единый источник истины (src/lib/truth.ts). Источники, при сборке, по порядку:
 *  - фид воркера social.daetotyoma.com (`src/data/youtube.json`, пишет scripts/fetch-feeds.mjs в prebuild): все видео
 *    канала с просмотрами и длительностью, подписчики канала — ключ API не нужен;
 *  - YouTube Data API v3, если задан ключ `YOUTUBE_API_KEY` (переменная сборки на хостинге): все видео канала
 *    (плейлисты UULF… и UUSH…) с просмотрами и статистика канала (подписчики, просмотры, число видео);
 *  - иначе RSS плейлиста (15 последних видео с просмотрами), запасной вариант — фид всех загрузок.
 * Id канала — из data/links.json, из кэша или со страницы канала по хендлу. Удачный ответ кэшируется в data/youtube.json;
 * без сети берётся кэш; без канала и кэша блок на странице не показывается. Ключ в репозиторий не попадает.
 */
export interface YtVideo {
  id: string;
  title: string;
  published: string;
  views: number | null;
  url: string;
  thumbnail: string;
  seconds?: number | null; // длительность, когда источник её отдаёт (воркер, API) — нужна для склейки копий в src/lib/shorts.ts
  likes?: number | null;   // лайки и комментарии — только от воркера и API (для админки)
  comments?: number | null;
}

export interface YtChannel { subscribers: number | null; views: number | null; videos: number | null }
interface Cache { fetched?: string; channelId?: string; source?: 'worker' | 'api' | 'rss'; channel?: YtChannel; videos?: YtVideo[]; shorts?: YtVideo[] }

/** Фид YouTube от воркера social.daetotyoma.com: src/data/youtube.json (в .gitignore), пишет scripts/fetch-feeds.mjs. */
export interface WorkerYouTube {
  history?: HistoryPoint[]; // подписчики по дням (пишет воркер social)
  fetched_at: string | null;
  channel: { id?: string; title?: string; handle?: string; subscribers?: number | null; views?: number | null; videos?: number | null } | null;
  items: { id: string; title?: string; published_at?: string; seconds?: number | null; short?: boolean; thumbnail?: string; url?: string; views?: number | null; likes?: number | null; comments?: number | null }[];
}
type Kind = 'long' | 'shorts'; // длинные видео (плейлист UULF…) или Shorts (UUSH…)

// Сборка запускается из корня проекта, поэтому кэш ищем от process.cwd(): import.meta.url у собранного файла указывает в dist/
const CACHE = path.join(process.cwd(), 'data', 'youtube.json');
const WORKER_FEED = path.join(process.cwd(), 'src', 'data', 'youtube.json');
const TIMEOUT = 10_000;
const API_KEY = (process.env.YOUTUBE_API_KEY || '').trim();
const API_BASE = (process.env.YOUTUBE_API_BASE || 'https://www.googleapis.com/youtube/v3').replace(/\/$/, '');
const MAX_VIDEOS = 500; // больше одного канала Тёмы не понадобится; квота API: ~25 запросов на такую сборку

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

/** Разбор Atom-фида YouTube без зависимостей. */
function parseFeed(xml: string): YtVideo[] {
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

const num = (v: unknown): number | null => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** Длительность ISO 8601 (PT1H2M3S) в секундах. */
function isoSeconds(d: string | undefined): number {
  const m = (d ?? '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

/**
 * YouTube Data API v3: статистика канала и все длинные видео с просмотрами. Плейлист UULF… (длинные загрузки) API
 * обычно принимает; если нет — берём все загрузки UU… и отсеиваем ролики до 3 минут (Shorts).
 */
async function fetchViaApi(channel: string, kind: Kind = 'long'): Promise<{ channel: YtChannel; videos: YtVideo[] }> {
  const api = async (resource: string, params: Record<string, string>) => {
    const res = await fetch(`${API_BASE}/${resource}?${new URLSearchParams({ ...params, key: API_KEY })}`, { signal: AbortSignal.timeout(TIMEOUT) });
    if (!res.ok) throw new Error(`${resource}: HTTP ${res.status}`);
    return res.json();
  };
  const ch = await api('channels', { part: 'statistics', id: channel });
  const st = ch.items?.[0]?.statistics ?? {};
  const stats: YtChannel = { subscribers: num(st.subscriberCount), views: num(st.viewCount), videos: num(st.videoCount) };

  const ids: string[] = [];
  const listPlaylist = async (playlistId: string) => {
    let pageToken = '';
    do {
      const page = await api('playlistItems', { part: 'contentDetails', playlistId, maxResults: '50', ...(pageToken ? { pageToken } : {}) });
      for (const item of page.items ?? []) {
        const id = item.contentDetails?.videoId;
        if (id && /^[\w-]{11}$/.test(id) && !ids.includes(id)) ids.push(id);
      }
      pageToken = page.nextPageToken ?? '';
    } while (pageToken && ids.length < MAX_VIDEOS);
  };
  const prefix = kind === 'long' ? 'UULF' : 'UUSH';
  let exactPlaylist = true;
  try {
    await listPlaylist(prefix + channel.slice(2));
  } catch (e) {
    console.warn(`[youtube] плейлист ${prefix} недоступен (${(e as Error).message}), беру все загрузки и делю по длительности`);
    exactPlaylist = false;
    await listPlaylist('UU' + channel.slice(2));
  }

  const videos: YtVideo[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const page = await api('videos', { part: 'snippet,statistics,contentDetails', id: ids.slice(i, i + 50).join(',') });
    for (const v of page.items ?? []) {
      if (!exactPlaylist) {
        const short = isoSeconds(v.contentDetails?.duration) <= 180; // без точного плейлиста: Shorts — до 3 минут
        if (kind === 'long' ? short : !short) continue;
      }
      videos.push({
        id: v.id,
        title: v.snippet?.title ?? '',
        published: v.snippet?.publishedAt ?? '',
        views: num(v.statistics?.viewCount),
        url: `https://www.youtube.com/watch?v=${v.id}`,
        thumbnail: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
        seconds: isoSeconds(v.contentDetails?.duration) || null,
        likes: num(v.statistics?.likeCount),
        comments: num(v.statistics?.commentCount),
      });
    }
  }
  return { channel: stats, videos };
}

/** Фид воркера, если шаг сборки его положил и он не пустой (для /admin/ и loadKind). */
export function workerFeed(): WorkerYouTube | null {
  try {
    const feed = JSON.parse(fs.readFileSync(WORKER_FEED, 'utf8')) as WorkerYouTube;
    return Array.isArray(feed.items) && feed.items.length ? feed : null;
  } catch {
    return null;
  }
}

/** Статистика канала из кэша (пишется, когда сборка шла через воркер или API). */

/** Всё, что известно о канале из кэша data/youtube.json (запасной фид для src/lib/truth.ts, когда воркер не ответил). */
export function cachedYouTube(): { channel: YtChannel | null; videos: YtVideo[]; shorts: YtVideo[]; fetched: string | null } {
  const c = readCache();
  return { channel: c.channel ?? null, videos: c.videos ?? [], shorts: c.shorts ?? [], fetched: c.fetched ?? null };
}

/** Id канала из HTML его страницы (youtube.com/@хендл). */
function parseChannelId(html: string): string {
  return html.match(/"channelId":"(UC[\w-]{22})"/)?.[1] ?? html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ?? html.match(/youtube\.com\/channel\/(UC[\w-]{22})/)?.[1] ?? '';
}

function readCache(): Cache {
  try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return {}; }
}

function writeCache(data: Cache) {
  try {
    fs.writeFileSync(CACHE, JSON.stringify({ ...readCache(), fetched: new Date().toISOString(), ...data }, null, 1) + '\n');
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

const memo: Partial<Record<Kind, Promise<YtVideo[]>>> = {};
/** Какой путь дал видео в этой сборке: фид воркера, Data API по ключу, RSS или кэш data/youtube.json (раздел «Фиды» админки). */
export type YtSource = 'worker' | 'api' | 'rss' | 'cache';
let usedSource: YtSource | null = null;
export const youtubeSource = (): YtSource | null => usedSource;

/** Самые просматриваемые сверху; без цифр просмотров — в конце, в порядке фида (новые первыми). */
const topByViews = (videos: YtVideo[], limit: number) =>
  [...videos].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, limit);

/** Все видео одного вида: фид воркера, иначе API (если есть ключ), иначе RSS (15 последних), иначе кэш. Результат кэшируется в data/youtube.json. */
function loadKind(kind: Kind): Promise<YtVideo[]> {
  memo[kind] ??= (async () => {
    const key = kind === 'long' ? 'videos' : 'shorts';
    const feed = workerFeed();
    if (feed) {
      const videos: YtVideo[] = feed.items
        .filter((i) => /^[\w-]{11}$/.test(i.id) && (kind === 'shorts') === !!i.short)
        .map((i) => ({
          id: i.id,
          title: i.title ?? '',
          published: i.published_at ?? '',
          views: num(i.views),
          url: i.url || (i.short ? `https://www.youtube.com/shorts/${i.id}` : `https://www.youtube.com/watch?v=${i.id}`),
          thumbnail: i.thumbnail || `https://i.ytimg.com/vi/${i.id}/hqdefault.jpg`,
          seconds: num(i.seconds),
          likes: num(i.likes),
          comments: num(i.comments),
        }));
      const ch = feed.channel;
      writeCache({
        ...(ch?.id ? { channelId: ch.id } : {}),
        source: 'worker',
        ...(ch ? { channel: { subscribers: num(ch.subscribers), views: num(ch.views), videos: num(ch.videos) } } : {}),
        [key]: videos,
      });
      console.log(`[youtube] фид воркера: ${videos.length} видео (${kind}), подписчиков ${ch?.subscribers ?? '?'}, данные от ${feed.fetched_at}`);
      usedSource = 'worker';
      return videos;
    }
    const channel = await resolveChannelId();
    const fallback = () => {
      const cached = readCache()[key] ?? [];
      if (cached.length) { console.warn(`[youtube] фид ${kind} недоступна, взят кэш data/youtube.json`); usedSource = 'cache'; }
      return cached;
    };
    if (!channel) return fallback();
    if (API_KEY) {
      try {
        const { channel: stats, videos } = await fetchViaApi(channel, kind);
        if (videos.length) {
          writeCache({ channelId: channel, source: 'api', channel: stats, [key]: videos });
          console.log(`[youtube] API: ${videos.length} видео (${kind}), подписчиков ${stats.subscribers ?? '?'}`);
          usedSource = 'api';
          return videos;
        }
        console.warn(`[youtube] API не вернул видео (${kind}), пробую RSS`);
      } catch (e) {
        console.warn(`[youtube] API недоступен: ${(e as Error).message} — пробую RSS`);
      }
    }
    const prefix = kind === 'long' ? 'UULF' : 'UUSH';
    const feeds = kind === 'long' && process.env.YOUTUBE_FEED
      ? [process.env.YOUTUBE_FEED]
      : [
          `https://www.youtube.com/feeds/videos.xml?playlist_id=${prefix}${channel.replace(/^UC/, '')}`,
          ...(kind === 'long' ? [`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`] : []),
        ];
    for (const url of feeds) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
        if (!res.ok) continue;
        const videos = parseFeed(await res.text());
        if (videos.length) {
          writeCache({ channelId: channel, source: 'rss', [key]: videos });
          usedSource = 'rss';
          return videos;
        }
      } catch (e) {
        console.warn(`[youtube] не удалось прочитать ${url}: ${(e as Error).message}`);
      }
    }
    return fallback();
  })();
  return memo[kind]!;
}

/** Самые популярные длинные видео для блока «Длинные видео». */
export async function fetchLongVideos(limit = 3): Promise<YtVideo[]> {
  return topByViews(await loadKind('long'), limit);
}

/** Все известные длинные видео (для подсчёта охватов). */
export function fetchLongAll(): Promise<YtVideo[]> {
  return loadKind('long');
}

/** Все известные Shorts (для общего топа коротких видео, см. src/lib/shorts.ts). Без канала — пусто. */
export function fetchShorts(): Promise<YtVideo[]> {
  return loadKind('shorts');
}
