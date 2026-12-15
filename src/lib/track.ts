import linksJson from "../../data/links.json";
import filmJson from "../../data/film.json";
import { sourceOfUrl, videoLink, profileLink } from "./golinks";
import { loadTikTok, loadInstagram, loadPinterest } from "./feeds";
import { workerFeed } from "./youtube";

/**
 * Tracking of the site's outbound links: a link to a social network or a video goes through the shortener —
 * telegram.daetotyoma.com, youtube.daetotyoma.com/jt5ukdv (one convention: the leading word says where it leads; for a profile
 * the word is the whole address; no ?s= tails — it must be a short link).
 * The redirect is instant, and the admin «Ссылки» section shows which site page sends people where (the «Метка размещения»
 * slice): the shortener learns the page from the referrer (link.daetotyoma.com → links, /contact/ → contact, home → home).
 * Profiles: names from the go worker's PROFILES (wrangler.toml; the same addresses as here, in data/links.json) — created on the
 * first click. Videos: a hash name from the id if the video is in the build's feeds (otherwise the shortener would not know it —
 * then the address stays as is). No client JS is needed for this; email (mailto:) is not tracked.
 */
const norm = (u: string) =>
  u
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/^https?:\/\/(www\.)?/, "");

const PROFILES: Record<string, string> = {
  tiktok: linksJson.tiktok,
  telegram: linksJson.telegram,
  youtube: linksJson.youtube.url,
  instagram: linksJson.instagram,
  pinterest: linksJson.pinterest,
  letterboxd: linksJson.letterboxd || filmJson.letterboxd || "",
};
const profileByUrl = new Map(
  Object.entries(PROFILES)
    .filter(([, u]) => u)
    .map(([slug, u]) => [norm(u), slug]),
);

let known: Set<string> | null = null;
/** Videos present in the build's feeds: only for them is the hash name sure to resolve at the shortener. */
function knownSources(): Set<string> {
  if (known) return known;
  known = new Set<string>();
  for (const v of loadTikTok()?.videos ?? []) known.add(`tiktok:${v.id}`);
  for (const i of workerFeed()?.items ?? []) known.add(`youtube:${i.id}`);
  for (const i of loadInstagram()?.items ?? []) if (i.shortcode) known.add(`instagram:${i.shortcode}`);
  for (const b of loadPinterest()?.boards ?? []) for (const pin of b.pins) known.add(`pinterest:${pin.id}`);
  return known;
}

/** Address for href: through the shortener if it is a profile or a known video; otherwise as is. No ?s= tail: the shortener
 *  learns where the click came from by the referrer, so links from track() carry referrerpolicy={REFERRER}. */
export function track(url: string | null | undefined): string {
  if (!url || !/^https?:\/\//i.test(url)) return url ?? "";
  const profile = profileByUrl.get(norm(url));
  if (profile) return profileLink(profile);
  const source = sourceOfUrl(url);
  if (source && knownSources().has(source)) return videoLink(source);
  return url;
}

/** Referrer policy for links through the shortener: the full page address goes only to our own worker (the same daetotyoma.com
 *  zone); the site-wide strict-origin-when-cross-origin would leave it only the domain, and the placement tag would be lost. */
export const REFERRER = "no-referrer-when-downgrade" as const;
