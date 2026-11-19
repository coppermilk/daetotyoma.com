/**
 * Короткие ссылки go.daetotyoma.com для дашборда /admin/: воркер go заводит ссылку на каждый ролик из лент (поле source —
 * «сеть:id»). При сборке, если задан GO_API_TOKEN (секрет API_TOKEN воркера) или DASHBOARD_PASSWORD (пароль админки, воркер его
 * тоже принимает), берём список со статистикой и показываем у каждого видео его короткие ссылки с переходами. Иначе — ничего.
 */
export interface GoLink { slug: string; short: string; url: string; note: string; source: string | null; clicks: number; week: number; bots: number; last: string | null; created_at: string }

const BASE = (process.env.GO_URL || 'https://go.daetotyoma.com').replace(/\/$/, '');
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

export const GO_HOST = BASE.replace(/^https?:\/\//, '');

/** Ключ источника, как его считает воркер go: «сеть:id»; у Instagram id — код из адреса (reel/<код>/), а не числовой id медиа. */
export function sourceKey(platform: string, id: string, url: string): string {
  if (platform === 'instagram') {
    const code = url.match(/\/(?:reels?|p|tv)\/([\w-]+)/)?.[1];
    return `instagram:${code ?? id}`;
  }
  return `${platform}:${id}`;
}
