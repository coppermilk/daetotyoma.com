/**
 * Короткие ссылки go.daetotyoma.com для админки: воркер go заводит ссылку на каждый ролик из фидов (поле source —
 * «сеть:id»). При сборке, если задан DASHBOARD_PASSWORD (пароль админки, воркер go его принимает), берём список со статистикой и показываем у каждого видео его короткие ссылки с переходами. Иначе — ничего.
 */
import { createHash } from "node:crypto";
import { SITE_URL, GO_URL, LINK_DOMAIN } from "../../shared/site.mjs";

// Адреса и домен ссылок — из одного места (shared/site.mjs ← data/links.json); переменных сборки для них нет
export { SITE_URL, GO_URL, LINK_DOMAIN };

export interface GoLink {
  slug: string;
  short: string;
  url: string;
  note: string;
  source: string | null;
  clicks: number;
  week: number;
  bots: number;
  last: string | null;
  created_at: string;
}

const HASH_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // 31 знак, без 0, 1, i, l, o — тот же, что в воркере go

/**
 * Имя ссылки на ролик — чистая функция от «сеть:id»: папка сети и 7 знаков SHA-256 (та же формула, что shortHash в воркере go:
 * первые len байт хеша, каждый — знак алфавита по модулю 31). tiktok:7709914477419924758 → tiktok/k7mqz4x. Не зависит ни от
 * названия, ни от даты, ни от базы: при любой пересборке и после любого переименования ролика выходит тем же (docs/ANNOUNCE.md).
 */
export function hashName(source: string, len = 7): string {
  const bytes = createHash("sha256").update(source, "utf8").digest();
  return `${source.split(":")[0]}/${Array.from(bytes.subarray(0, len), (b) => HASH_ALPHABET[b % 31]).join("")}`;
}

/** «сеть:id» по адресу ролика (как parseTarget в воркере go); null — чужой адрес (сайт, канал, QR). */
export function sourceOfUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, "");
    const path = u.pathname;
    let m: RegExpMatchArray | null;
    if (/(^|\.)tiktok\.com$/.test(host) && (m = path.match(/\/video\/(\d{6,})/))) return `tiktok:${m[1]}`;
    if (host === "youtu.be" && (m = path.match(/^\/([\w-]{11})/))) return `youtube:${m[1]}`;
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) {
      const v = u.searchParams.get("v") ?? "";
      const id =
        path.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/)?.[1] ??
        (/^\/watch/.test(path) && /^[\w-]{11}$/.test(v) ? v : null);
      if (id) return `youtube:${id}`;
    }
    if (/(^|\.)instagram\.com$/.test(host) && (m = path.match(/^\/(?:reels?|p|tv)\/([\w-]+)/)))
      return `instagram:${m[1]}`;
    if (/(^|\.)pinterest\.[a-z.]+$/.test(host) && (m = path.match(/^\/pin\/(\d{6,})/))) return `pinterest:${m[1]}`;
  } catch {
    /* не адрес */
  }
  return null;
}

const BASE = GO_URL;

/** Адрес профиля по той же конвенции: слово и есть адрес — telegram.daetotyoma.com/ (корень поддомена ведёт на профиль). */
export const profileLink = (name: string): string => `https://${name}.${LINK_DOMAIN}/`;

/**
 * Публичный адрес ссылки на ролик: tiktok.daetotyoma.com/n23x885. Важен только код: сокращатель принимает любое слово впереди
 * и любой поддомен (решение Тёмы), слово лишь говорит, куда ведёт.
 */
export function videoLink(source: string): string {
  const [net, code] = hashName(source).split("/");
  return `https://${net}.${LINK_DOMAIN}/${code}`;
}

/** Имя ссылки в базе сокращателя (tiktok/n23x885) по любому публичному виду адреса; null — не похоже на нашу ссылку. */
export function slugOfShort(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.replace(/^\/+|\/+$/g, "");
    const sub = host.endsWith(`.${LINK_DOMAIN}`) ? host.slice(0, -LINK_DOMAIN.length - 1) : "";
    if (/^[a-z]+\/[a-z0-9]{6,12}$/.test(path)) return path;
    if (sub && sub !== "go" && path === "") return sub; // профиль: telegram.daetotyoma.com/ → имя telegram
    if (sub && sub !== "go" && /^[a-z0-9]{6,12}$/.test(path)) return `${sub}/${path}`;
    if (sub && sub !== "go" && /^[a-z0-9]{4}$/.test(path)) return `${sub}-${path}`; // чужой адрес: amazon.daetotyoma.com/e3cs → amazon-e3cs
    if (/^[a-z]+\/[a-z0-9]{4}$/.test(path)) return path.replace("/", "-");
    if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(path)) return path;
  } catch {
    /* не адрес */
  }
  return null;
}
const PASSWORD = (process.env.DASHBOARD_PASSWORD || "").trim(); // тот же пароль, что у админки — воркер go его тоже принимает
const AUTH = PASSWORD ? `Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}` : "";

interface GoList {
  links: GoLink[];
  names: Record<string, string>;
}
let listMemo: Promise<GoList> | null = null;

/** Список ссылок воркера go (один запрос за сборку): ссылки и выданные читаемые имена роликов. Нет ответа — пусто. */
function goList(): Promise<GoList> {
  listMemo ??= (async () => {
    if (!AUTH) return { links: [], names: {} };
    try {
      const res = await fetch(`${BASE}/api/links`, {
        headers: { Authorization: AUTH },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<GoList>;
      const links = data.links ?? [],
        names = data.names ?? {};
      console.log(`[go] коротких ссылок: ${links.length}, читаемых имён: ${Object.keys(names).length}`);
      return { links, names };
    } catch (e) {
      console.warn(`[go] ссылки не получены: ${(e as Error).message}`);
      return { links: [], names: {} };
    }
  })();
  return listMemo;
}

/** Все короткие ссылки: для снимка /admin/links.json и для карты по источникам. */
export const allShortLinks = (): Promise<GoLink[]> => goList().then((l) => l.links);

/**
 * Читаемые имена роликов (№321): Map(source → имя). Имена выдаёт и хранит воркер go (link_names) — сборка их не считает, поэтому
 * адрес в посте не меняется от правки подписи или удаления ролика. Нет ответа воркера — пусто, ссылки остаются хешевыми.
 */
export const videoNames = async (): Promise<Map<string, string>> => new Map(Object.entries((await goList()).names));

/** Адрес ролика для постов: читаемое имя от воркера go (tiktok.daetotyoma.com/chernyy-pidzhak), если оно выдано, иначе хешевый код. */
export async function readableVideoLink(source: string): Promise<string> {
  const name = (await videoNames()).get(source);
  return name ? `https://${source.split(":")[0]}.${LINK_DOMAIN}/${name}` : videoLink(source);
}

/** Ссылки по источнику («tiktok:7689…», «youtube:abc», «instagram:Df7f…», «pinterest:1010…»). */
export async function shortLinks(): Promise<Map<string, GoLink>> {
  const map = new Map<string, GoLink>();
  for (const l of await allShortLinks()) if (l.source) map.set(l.source, l);
  return map;
}

/** Все ссылки на каждый ролик — основная хешевая и свои имена — по адресу, куда ведут; основная первой. */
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

/** Ключ источника, как его считает воркер go: «сеть:id»; у Instagram id — код из адреса (reel/<код>/), а не числовой id медиа. */
export function sourceKey(platform: string, id: string, url: string): string {
  if (platform === "instagram") {
    const code = url.match(/\/(?:reels?|p|tv)\/([\w-]+)/)?.[1];
    return `instagram:${code ?? id}`;
  }
  return `${platform}:${id}`;
}
