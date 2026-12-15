/**
 * go.daetotyoma.com short links for the admin: the go worker creates a link for every video from the feeds (the source field —
 * "network:id"). At build time, if DASHBOARD_PASSWORD is set (the admin password, the go worker accepts it), we take the list
 * with statistics and show each video's short links with clicks. Otherwise — nothing.
 */
import { buildAuth } from "../../scripts/build-auth.mjs";
import { createHash } from "node:crypto";
import { SITE_URL, GO_URL, LINK_DOMAIN } from "../../shared/site.mjs";

// Addresses and the link domain come from one place (shared/site.mjs ← data/links.json); there are no build variables for them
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

const HASH_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // 31 characters, no 0, 1, i, l, o — the same as in the go worker

/**
 * A video link name is a pure function of "network:id": the network folder and 7 characters of SHA-256 (the same formula as
 * shortHash in the go worker: the first len bytes of the hash, each one an alphabet character modulo 31).
 * tiktok:7709914477419924758 → tiktok/k7mqz4x. Depends on neither title, date nor database: it comes out the same on any
 * rebuild and after any rename of the video (docs/ANNOUNCE.md).
 */
export function hashName(source: string, len = 7): string {
  const bytes = createHash("sha256").update(source, "utf8").digest();
  return `${source.split(":")[0]}/${Array.from(bytes.subarray(0, len), (b) => HASH_ALPHABET[b % 31]).join("")}`;
}

/** "network:id" from a video address (like parseTarget in the go worker); null — a foreign address (site, channel, QR). */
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
    /* not an address */
  }
  return null;
}

const BASE = GO_URL;

/** A profile address by the same convention: the word is the address — telegram.daetotyoma.com/ (the subdomain root leads to the profile). */
export const profileLink = (name: string): string => `https://${name}.${LINK_DOMAIN}/`;

/**
 * Public address of a video link: tiktok.daetotyoma.com/n23x885. Only the code matters: the shortener accepts any leading word
 * and any subdomain; the word only says where it leads.
 */
export function videoLink(source: string): string {
  const [net, code] = hashName(source).split("/");
  return `https://${net}.${LINK_DOMAIN}/${code}`;
}

/** The link name in the shortener's database (tiktok/n23x885) from any public form of the address; null — does not look like our link. */
export function slugOfShort(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.replace(/^\/+|\/+$/g, "");
    const sub = host.endsWith(`.${LINK_DOMAIN}`) ? host.slice(0, -LINK_DOMAIN.length - 1) : "";
    if (/^[a-z]+\/[a-z0-9]{6,12}$/.test(path)) return path;
    if (sub && sub !== "go" && path === "") return sub; // profile: telegram.daetotyoma.com/ → name telegram
    if (sub && sub !== "go" && /^[a-z0-9]{6,12}$/.test(path)) return `${sub}/${path}`;
    if (sub && sub !== "go" && /^[a-z0-9]{4}$/.test(path)) return `${sub}-${path}`; // foreign address: amazon.daetotyoma.com/e3cs → amazon-e3cs
    if (/^[a-z]+\/[a-z0-9]{4}$/.test(path)) return path.replace("/", "-");
    if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(path)) return path;
  } catch {
    /* not an address */
  }
  return null;
}
const AUTH = buildAuth(); // the build's own key (BUILD_KEY), or the admin password until the key is set

interface GoList {
  links: GoLink[];
  names: Record<string, string>;
}
let listMemo: Promise<GoList> | null = null;

/** The go worker's link list (one request per build): links and the readable video names issued. No answer — empty. */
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

/** All short links: for the /admin/links.json snapshot and the map by source. */
export const allShortLinks = (): Promise<GoLink[]> => goList().then((l) => l.links);

/**
 * Readable video names: Map(source → name). The go worker issues and stores the names (link_names) — the build does not compute
 * them, so the address in a post does not change when a caption is edited or a video deleted. No answer from the worker —
 * empty, links stay hashed.
 */
export const videoNames = async (): Promise<Map<string, string>> => new Map(Object.entries((await goList()).names));

/** A video address for posts: the readable name from the go worker (tiktok.daetotyoma.com/chernyy-pidzhak) if issued, else the hash code. */
export async function readableVideoLink(source: string): Promise<string> {
  const name = (await videoNames()).get(source);
  return name ? `https://${source.split(":")[0]}.${LINK_DOMAIN}/${name}` : videoLink(source);
}

/** Links by source ("tiktok:7689…", "youtube:abc", "instagram:Df7f…", "pinterest:1010…"). */
export async function shortLinks(): Promise<Map<string, GoLink>> {
  const map = new Map<string, GoLink>();
  for (const l of await allShortLinks()) if (l.source) map.set(l.source, l);
  return map;
}

/** All links to each video — the main hashed one and custom names — by target address; the main one first. */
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

/** The source key as the go worker computes it: "network:id"; for Instagram the id is the code from the address (reel/<code>/), not the numeric media id. */
export function sourceKey(platform: string, id: string, url: string): string {
  if (platform === "instagram") {
    const code = url.match(/\/(?:reels?|p|tv)\/([\w-]+)/)?.[1];
    return `instagram:${code ?? id}`;
  }
  return `${platform}:${id}`;
}
