import announceJson from '../../data/announce.json';
import platformsJson from '../../data/platforms.json';
import { allSketches, titleKey, type Short } from './shorts';
import { loadInstagram, loadPinterest, type Pin } from './social';
import { loadTikTok } from './tiktok';
import { cleanTitle } from './admin';
import { hashName, sourceKey, videoLink, SITE_URL } from './golinks';

/**
 * Лента готовых постов о новых роликах — для Telegram и любого другого «рта» (docs/ANNOUNCE.md).
 * Знание о том, что такое «один ролик в нескольких сетях», берётся из allSketches() — то же, что у «Контента» и «Видео»;
 * здесь к скетчу только подклеивается пин Pinterest (по названию и дате), считаются имена ссылок и готовность.
 * Пост готов, когда собраны все сети из data/announce.json или с самой ранней публикации прошло wait_hours.
 * Имя ссылки — чистая функция от сети и id (hashName), поэтому лента одинакова при любой пересборке и без базы сокращателя.
 */
export type Net = 'tiktok' | 'youtube' | 'instagram' | 'pinterest';
export interface Post {
  id: string;                        // имя самой ранней копии без папки: k7mqz4x — стабильный ключ для дедупа у постера
  title: string;                     // без хештегов
  cover: string | null;              // обложка: YouTube (стабильный адрес), иначе обложка с сайта, иначе нет
  links: Partial<Record<Net, string>>; // https://go.daetotyoma.com/<сеть>/<хеш> — только где ролик вышел
  published: string | null;          // самая ранняя публикация среди сетей
  nets: Net[];
  missing: Net[];                    // сети из конфига, где ролика (пока) нет
  ready: boolean;
  kind: 'short' | 'long';
  duration: number | null;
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

async function build(): Promise<Post[]> {
  const { sketches } = await allSketches();
  const findPin = pinIndex();
  const ttCover = new Map((loadTikTok()?.videos ?? []).map((v) => [v.id, v.cover] as const));
  const igCover = new Map((loadInstagram()?.items ?? []).map((i) => [i.id, i.thumbnail_src ?? null] as const));
  const posts: Post[] = [];
  for (const s of sketches) {
    if (cfg.shorts_only && s.kind !== 'short') continue;
    if (s.duration != null && s.duration > cfg.max_duration_sec) continue;
    const copies: Short[] = [s, ...s.copies];
    const parts = copies.map((c) => ({ net: c.platform as Net, id: c.id, source: sourceKey(c.platform, c.id, c.url), published: c.published }));
    const published = parts.map((p) => p.published).filter((d): d is string => !!d).sort()[0] ?? null;
    const pin = findPin(s.key, published);
    if (pin) parts.push({ net: 'pinterest', id: pin.id, source: `pinterest:${pin.id}`, published: pin.created_at });
    parts.sort((a, b) => (a.published ?? '9').localeCompare(b.published ?? '9'));
    const links: Partial<Record<Net, string>> = {};
    for (const net of cfg.platforms) {
      const part = parts.find((p) => p.net === net);
      if (part) links[net] = videoLink(part.source);
    }
    // Подпись поста — из первой сети по порядку конфига (обычно TikTok), а не из копии с наибольшими просмотрами
    const primary = cfg.platforms.map((net) => copies.find((c) => c.platform === net)).find((c): c is Short => !!c) ?? s;
    const nets = cfg.platforms.filter((n) => n in links);
    const missing = cfg.platforms.filter((n) => !(n in links));
    const ready = missing.length === 0 || (published != null && Date.now() - Date.parse(published) >= cfg.wait_hours * 3_600_000);
    posts.push({
      id: hashName(parts[0]!.source).split('/')[1]!,
      title: cleanTitle(primary.title),
      cover: coverOf(parts, ttCover, igCover),
      links,
      published,
      nets,
      missing,
      ready,
      kind: s.kind,
      duration: s.duration,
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
