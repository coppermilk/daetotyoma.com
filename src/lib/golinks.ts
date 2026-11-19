/**
 * Короткие ссылки go.daetotyoma.com для дашборда /admin/: воркер go заводит ссылку на каждый ролик из лент (поле source —
 * «сеть:id»). При сборке, если задан GO_API_TOKEN (секрет API_TOKEN воркера) или DASHBOARD_PASSWORD (пароль админки, воркер его
 * тоже принимает), берём список со статистикой и показываем у каждого видео его короткие ссылки с переходами. Иначе — ничего.
 */
import { createHash } from 'node:crypto';

export interface GoLink { slug: string; short: string; url: string; note: string; source: string | null; clicks: number; week: number; bots: number; last: string | null; created_at: string }

export const SITE_URL = (process.env.SITE_URL || 'https://daetotyoma.com').replace(/\/$/, '');
const HASH_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // 31 знак, без 0, 1, i, l, o — тот же, что в воркере go

/**
 * Имя ссылки на ролик — чистая функция от «сеть:id»: папка сети и 7 знаков SHA-256 (та же формула, что shortHash в воркере go:
 * первые len байт хеша, каждый — знак алфавита по модулю 31). tiktok:7709914477419924758 → tiktok/k7mqz4x. Не зависит ни от
 * названия, ни от даты, ни от базы: при любой пересборке и после любого переименования ролика выходит тем же (docs/ANNOUNCE.md).
 */
export function hashName(source: string, len = 7): string {
  const bytes = createHash('sha256').update(source, 'utf8').digest();
  return `${source.split(':')[0]}/${Array.from(bytes.subarray(0, len), (b) => HASH_ALPHABET[b % 31]).join('')}`;
}

/** «сеть:id» по адресу ролика (как parseTarget в воркере go); null — чужой адрес (сайт, канал, QR). */
export function sourceOfUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    const path = u.pathname;
    let m: RegExpMatchArray | null;
    if (/(^|\.)tiktok\.com$/.test(host) && (m = path.match(/\/video\/(\d{6,})/))) return `tiktok:${m[1]}`;
    if (host === 'youtu.be' && (m = path.match(/^\/([\w-]{11})/))) return `youtube:${m[1]}`;
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) {
      const v = u.searchParams.get('v') ?? '';
      const id = path.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/)?.[1] ?? (/^\/watch/.test(path) && /^[\w-]{11}$/.test(v) ? v : null);
      if (id) return `youtube:${id}`;
    }
    if (/(^|\.)instagram\.com$/.test(host) && (m = path.match(/^\/(?:reels?|p|tv)\/([\w-]+)/))) return `instagram:${m[1]}`;
    if (/(^|\.)pinterest\.[a-z.]+$/.test(host) && (m = path.match(/^\/pin\/(\d{6,})/))) return `pinterest:${m[1]}`;
  } catch {
    /* не адрес */
  }
  return null;
}

const BASE = (process.env.GO_URL || 'https://go.daetotyoma.com').replace(/\/$/, '');

/** Адрес ссылки на ролик: go.daetotyoma.com/tiktok/n23x885 (по папке сразу видно, куда ведёт; то же имя работает и на домене сайта). */
export const videoLink = (source: string) => `${BASE}/${hashName(source)}`;
const TOKEN = (process.env.GO_API_TOKEN || '').trim();
const PASSWORD = (process.env.DASHBOARD_PASSWORD || '').trim(); // тот же пароль, что у админки — воркер go его тоже принимает
const AUTH = TOKEN ? `Bearer ${TOKEN}` : PASSWORD ? `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}` : '';

let listMemo: Promise<GoLink[]> | null = null;

/** Все короткие ссылки (один запрос за сборку): для снимка /admin/links.json и для карты по источникам. */
export function allShortLinks(): Promise<GoLink[]> {
  listMemo ??= (async () => {
    if (!AUTH) return [];
    try {
      const res = await fetch(`${BASE}/api/links`, { headers: { Authorization: AUTH }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { links: GoLink[] };
      console.log(`[go] коротких ссылок: ${data.links.length}`);
      return data.links;
    } catch (e) {
      console.warn(`[go] ссылки не получены: ${(e as Error).message}`);
      return [];
    }
  })();
  return listMemo;
}

/** Ссылки по источнику («tiktok:7689…», «youtube:abc», «instagram:Df7f…», «pinterest:1010…»). */
export async function shortLinks(): Promise<Map<string, GoLink>> {
  const map = new Map<string, GoLink>();
  for (const l of await allShortLinks()) if (l.source) map.set(l.source, l);
  return map;
}

/** Все ссылки на каждый ролик — основная хешевая, старые tt-…, свои имена — по адресу, куда ведут; основная первой. */
export async function linksByVideo(): Promise<Map<string, GoLink[]>> {
  const map = new Map<string, GoLink[]>();
  for (const l of await allShortLinks()) {
    const key = sourceOfUrl(l.url) ?? l.source;
    if (!key) continue;
    map.set(key, [...(map.get(key) ?? []), l]);
  }
  for (const list of map.values()) list.sort((a, b) => Number(!!b.source) - Number(!!a.source) || b.clicks - a.clicks);
  return map;
}

export const GO_HOST = BASE.replace(/^https?:\/\//, '');

/** Ключ источника, как его считает воркер go: «сеть:id»; у Instagram id — код из адреса (reel/<код>/), а не числовой id медиа. */
export function sourceKey(platform: string, id: string, url: string): string {
  if (platform === 'instagram') {
    const code = url.match(/\/(?:reels?|p|tv)\/([\w-]+)/)?.[1];
    return `instagram:${code ?? id}`;
  }
  return `${platform}:${id}`;
}
