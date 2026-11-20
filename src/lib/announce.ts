import announceJson from '../../data/announce.json';
import platformsJson from '../../data/platforms.json';
import { allSketches, shortName, titleKey, type Short } from './shorts';
import type { ClusterReport } from './cluster';
import { loadInstagram, loadPinterest, loadTikTok, type Pin } from './feeds';
import { cleanTitle } from './admin';
import { hashName, sourceKey, videoLink, SITE_URL } from './golinks';
import fs from 'node:fs';

/**
 * Лента готовых постов о новых роликах — для Telegram и любого другого «рта» (docs/ANNOUNCE.md).
 * Знание о том, что такое «один ролик в нескольких сетях», берётся из allSketches() — то же, что у «Контента» и «Видео»;
 * здесь к скетчу только подклеивается пин Pinterest (по названию и дате), считаются имена ссылок и готовность.
 * Пост готов, когда собраны все сети из data/announce.json или с самой ранней публикации прошло wait_hours.
 * Имя ссылки — чистая функция от сети и id (hashName), поэтому лента одинакова при любой пересборке и без базы сокращателя.
 */
export type Net = 'tiktok' | 'youtube' | 'instagram' | 'pinterest';
export interface Post {
  id: string;                        // имя участника без папки (n23x885): стабильный ключ для дедупа у постера — тот, что уже публиковался, иначе самый ранний
  title: string;                     // без хештегов
  cover: string | null;              // обложка: YouTube (стабильный адрес), иначе временная ссылка обложки из ленты TikTok/Instagram, иначе нет
  links: Partial<Record<Net, string>>; // https://go.daetotyoma.com/<сеть>/<хеш> — только где ролик вышел
  published: string | null;          // самая ранняя публикация среди сетей
  nets: Net[];
  missing: Net[];                    // сети из конфига, где ролика (пока) нет
  ready: boolean;
  kind: 'short' | 'long';
  duration: number | null;
  ids: string[];                     // все участники (с повторами) — имена без папки
  published_ids: string[];           // участники, которые уже были в опубликованной ленте (их больше одного = дубль в канале)
}

const cfg = announceJson as { platforms: Net[]; wait_hours: number; shorts_only: boolean; max_duration_sec: number; cover_from: Net[] };
const DEDUPE_DAYS = platformsJson.shorts.dedupe_days ?? 14;
const DAY = 86_400_000;

/** Пины по ключу названия: пин считается копией скетча, если название совпадает и дата в пределах dedupe_days. */
function pinIndex(): (key: string, published: string | null) => Pin | null {
  const byKey = new Map<string, Pin[]>();
  for (const b of loadPinterest()?.boards ?? []) {
    for (const pin of b.pins) {
      const key = titleKey(pin.title || pin.description);
      if (key.length < 4) continue;
      byKey.set(key, [...(byKey.get(key) ?? []), pin]);
    }
  }
  return (key, published) => {
    const list = byKey.get(key);
    if (!list?.length) return null;
    if (!published) return list[0];
    const t = Date.parse(published);
    const near = list
      .filter((p) => !p.created_at || Math.abs(Date.parse(p.created_at) - t) <= DEDUPE_DAYS * DAY)
      .sort((a, b) => Math.abs(Date.parse(a.created_at ?? published) - t) - Math.abs(Date.parse(b.created_at ?? published) - t));
    return near[0] ?? null;
  };
}

let memo: Promise<Post[]> | null = null;

/** Все скетчи как посты, новые сверху (считается один раз за сборку). */
export function announcePosts(): Promise<Post[]> {
  memo ??= build();
  return memo;
}

/**
 * Какие id постер уже видел: лента предыдущего деплоя (ANNOUNCE_PREVIOUS — путь к файлу или адрес; иначе
 * SITE_URL/admin/posts.json под паролем сборки). Нужно для стабильности: старому скетчу не даём новый id, иначе постер
 * выложит его повторно. Без доступа — пустое множество, и id считается по самому раннему участнику.
 */
let prevMemo: Promise<Set<string>> | null = null;
export function previousIds(): Promise<Set<string>> {
  prevMemo ??= (async () => {
    const src = (process.env.ANNOUNCE_PREVIOUS || '').trim();
    const password = (process.env.DASHBOARD_PASSWORD || '').trim();
    try {
      let text: string | null = null;
      if (src && !/^https?:/.test(src)) text = fs.readFileSync(src, 'utf8');
      else if (src || password) {
        const url = src || `${SITE_URL}/admin/posts.json`;
        const res = await fetch(url, { headers: password ? { Authorization: `Basic ${Buffer.from(`admin:${password}`).toString('base64')}` } : {}, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        text = await res.text();
      }
      if (!text) return new Set();
      const ids = new Set<string>((JSON.parse(text).posts ?? []).map((p: { id: string }) => String(p.id)));
      console.log(`[announce] в предыдущей ленте ${ids.size} постов`);
      return ids;
    } catch (e) {
      console.warn(`[announce] предыдущая лента не прочитана: ${(e as Error).message}`);
      return new Set();
    }
  })();
  return prevMemo;
}

/** Отчёт склейки для раздела «Посты»: спорные места и группы, где постер уже опубликовал больше одного участника. */
export async function announceReport(): Promise<{ cluster: ClusterReport; duplicates: Post[] }> {
  const [{ report }, posts] = await Promise.all([allSketches(), announcePosts()]);
  return { cluster: report, duplicates: posts.filter((p) => p.published_ids.length > 1) };
}

async function build(): Promise<Post[]> {
  const [{ sketches }, previous] = await Promise.all([allSketches(), previousIds()]);
  const findPin = pinIndex();
  const ttCover = new Map((loadTikTok()?.videos ?? []).map((v) => [v.id, v.cover] as const));
  const igCover = new Map((loadInstagram()?.items ?? []).map((i) => [i.id, i.thumbnail ?? null] as const));
  const posts: Post[] = [];
  for (const s of sketches) {
    if (cfg.shorts_only && s.kind !== 'short') continue;
    if (s.duration != null && s.duration > cfg.max_duration_sec) continue;
    const copies: Short[] = [s, ...s.copies];
    const parts = copies.map((c) => ({ net: c.platform as Net, id: c.id, source: sourceKey(c.platform, c.id, c.url), published: c.published, name: shortName(c) }));
    const published = parts.map((p) => p.published).filter((d): d is string => !!d).sort()[0] ?? null;
    const pin = findPin(s.key, published);
    if (pin) parts.push({ net: 'pinterest', id: pin.id, source: `pinterest:${pin.id}`, published: pin.created_at, name: hashName(`pinterest:${pin.id}`).split('/')[1]! });
    parts.sort((a, b) => (a.published ?? '9').localeCompare(b.published ?? '9'));
    const links: Partial<Record<Net, string>> = {};
    for (const net of cfg.platforms) {
      const part = parts.find((p) => p.net === net); // самый ранний в сети: повтор (перезалив) ссылки не получает
      if (part) links[net] = videoLink(part.source);
    }
    const ids = parts.map((p) => p.name);
    const publishedIds = ids.filter((id) => previous.has(id));
    // Подпись поста — из первой сети по порядку конфига (обычно TikTok), а не из копии с наибольшими просмотрами
    const primary = cfg.platforms.map((net) => copies.find((c) => c.platform === net)).find((c): c is Short => !!c) ?? s;
    const nets = cfg.platforms.filter((n) => n in links);
    const missing = cfg.platforms.filter((n) => !(n in links));
    const ready = missing.length === 0 || (published != null && Date.now() - Date.parse(published) >= cfg.wait_hours * 3_600_000);
    posts.push({
      id: publishedIds[0] ?? ids[0]!, // уже опубликованный участник (самый ранний из них), иначе самый ранний
      title: cleanTitle(primary.title),
      cover: coverOf(parts, ttCover, igCover),
      links,
      published,
      nets,
      missing,
      ready,
      kind: s.kind,
      duration: s.duration,
      ids,
      published_ids: publishedIds,
    });
  }
  posts.sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''));
  return posts;
}

function coverOf(parts: { net: Net; id: string }[], tt: Map<string, string | null>, ig: Map<string, string | null>): string | null {
  for (const net of cfg.cover_from) {
    const part = parts.find((p) => p.net === net);
    if (!part) continue;
    if (net === 'youtube') return `https://i.ytimg.com/vi/${part.id}/hqdefault.jpg`;
    const local = net === 'tiktok' ? tt.get(part.id) : net === 'instagram' ? ig.get(part.id) : null;
    if (local) return local.startsWith('/') ? `${SITE_URL}${local}` : local;
  }
  return null;
}

/** Лента для постера: только готовые посты и только нужные поля (docs/ANNOUNCE.md). */
export async function announceFeed(): Promise<{ generated_at: string; posts: Pick<Post, 'id' | 'title' | 'cover' | 'links'>[] }> {
  const posts = (await announcePosts()).filter((p) => p.ready).map(({ id, title, cover, links }) => ({ id, title, cover, links }));
  return { generated_at: new Date().toISOString(), posts };
}
