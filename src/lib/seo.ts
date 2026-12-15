import { thumbOf, videoThumbnail } from "../../shared/video-thumb.mjs";
import { HANDLE, links, film, email, agent, manager, nameIn } from "./data";
import { phrases, fill } from "../i18n";
import { DEFAULT_LOCALE, type Locale } from "../../shared/i18n.mjs";

/** Structured data (JSON-LD) from data/*.json. Nothing beyond what is on the site.
 *  Node words (site name, description, occupation) come from the `meta` catalog in the language the page names. */
type Node = Record<string, unknown>;

const actorName = film.role.match(/\(([^)]+)\)/)?.[1] ?? "";
// "Artem Herych" → givenName "Artem", familyName "Herych": the name from the film credits, already in alternateName and in the
// casting email subject
const [givenName, ...familyParts] = actorName.split(/\s+/).filter(Boolean);
const releaseDate = (() => {
  const m = film.release.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined;
})();

/** Names people search the site by (brand queries): the handle without "@" and the domain without the TLD — "da_eto_tyoma", "daetotyoma". */
const brandNames = (site: URL) => [HANDLE.replace(/^@/, ""), site.hostname.replace(/^www\./, "").split(".")[0]];

export function websiteNode(site: URL, locale: Locale = DEFAULT_LOCALE): Node {
  const t = phrases("meta", locale);
  return {
    "@type": "WebSite",
    "@id": new URL("#website", site).href,
    url: site.href,
    name: t.siteName,
    alternateName: brandNames(site),
    description: t.bio,
    inLanguage: locale,
    publisher: { "@id": new URL("#person", site).href },
  };
}

/** The home page as the creator's profile page (schema.org ProfilePage): its main entity is the Person. */
export function profilePageNode(site: URL, locale: Locale = DEFAULT_LOCALE): Node {
  return {
    "@type": "ProfilePage",
    "@id": new URL("#profile", site).href,
    url: site.href,
    name: phrases("meta", locale).siteName,
    inLanguage: locale,
    isPartOf: { "@id": new URL("#website", site).href },
    mainEntity: { "@id": new URL("#person", site).href },
  };
}

/** Social profiles: address and service name — for sameAs and follower counters. */
export const PROFILES: Record<string, { name: string; url: string } | undefined> = {
  tiktok: links.tiktok ? { name: "TikTok", url: links.tiktok } : undefined,
  youtube: links.youtube?.url ? { name: "YouTube", url: links.youtube.url } : undefined,
  telegram: links.telegram ? { name: "Telegram", url: links.telegram } : undefined,
  pinterest: links.pinterest ? { name: "Pinterest", url: links.pinterest } : undefined,
};

/** Person with profiles (sameAs) and followers per network (InteractionCounter) — read by search engines and AI agents.
 *  extra.profiles — profiles missing from data/links.json (Instagram comes from the feed), extra.followers — followers per network. */
export function personNode(
  site: URL,
  extra: { profiles?: Record<string, { name: string; url: string }>; followers?: Record<string, number> } = {},
  locale: Locale = DEFAULT_LOCALE,
): Node {
  const t = phrases("meta", locale);
  const contacts = contactPoints(locale);
  const profiles: Record<string, { name: string; url: string }> = {};
  for (const [net, p] of Object.entries({ ...PROFILES, ...(extra.profiles ?? {}) })) if (p) profiles[net] = p;
  const counters = Object.entries(extra.followers ?? {})
    .filter(([net, n]) => n != null && net in profiles)
    .map(([net, n]) => ({
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/FollowAction",
      userInteractionCount: n,
      interactionService: { "@type": "WebSite", name: profiles[net].name, url: profiles[net].url },
    }));
  return {
    "@type": "Person",
    "@id": new URL("#person", site).href,
    name: t.person.name,
    alternateName: [t.siteName, ...brandNames(site), ...(actorName ? [actorName] : [])],
    description: t.bio,
    url: site.href,
    image: new URL("og.jpg", site).href,
    jobTitle: t.person.jobTitle,
    ...(givenName && familyParts.length ? { givenName, familyName: familyParts.join(" ") } : {}),
    homeLocation: { "@type": "Place", name: t.person.home },
    // languages and topics — only what is on the site: Russian sketches, the English media kit and the "In English" block; topics
    // come from the formats and the bio
    knowsLanguage: ["ru", "en"],
    knowsAbout: t.person.knowsAbout,
    performerIn: { "@type": "Movie", name: film.title, sameAs: film.letterboxd },
    ...(contacts.length ? { contactPoint: contacts } : {}),
    sameAs: Object.values(profiles).map((p) => p.url),
    ...(counters.length ? { interactionStatistic: counters } : {}),
  };
}

const real = (addr?: string) => !!addr && !addr.trim().startsWith("[");
/** Contacts: collaborations — the site email, castings — the agent, company offers — the manager (data/links.json). */
function contactPoints(locale: Locale): Node[] {
  const list: Node[] = [];
  if (email.filled)
    list.push({
      "@type": "ContactPoint",
      contactType: "collaborations",
      email: email.display,
      availableLanguage: ["ru", "en"],
    });
  if (real(agent?.email))
    list.push({
      "@type": "ContactPoint",
      contactType: "casting",
      name: nameIn(agent, locale),
      email: agent.email,
      availableLanguage: ["ru", "en"],
    });
  if (real(manager?.email))
    list.push({
      "@type": "ContactPoint",
      contactType: "public relations",
      name: nameIn(manager, locale),
      email: manager.email,
      availableLanguage: ["ru", "en"],
    });
  return list;
}

/** Services for brands (the «Брендам» page and landings): a Service with a catalog of formats; prices and terms are in media-kit.json (data/offer.json). */
export function serviceNode(
  site: URL,
  opts: { path: string; name: string; description: string; formats: { title: string; text: string }[] },
  locale: Locale = DEFAULT_LOCALE,
): Node {
  const t = phrases("meta", locale);
  return {
    "@type": "Service",
    "@id": new URL(`${opts.path}#service`, site).href,
    url: new URL(opts.path, site).href,
    name: opts.name,
    description: opts.description,
    serviceType: t.service.type,
    provider: { "@id": new URL("#person", site).href },
    areaServed: t.service.areas.map((name) => ({ "@type": "Place", name })),
    availableLanguage: ["ru", "en"],
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: t.service.catalog,
      itemListElement: opts.formats.map((f) => ({
        "@type": "Offer",
        itemOffered: { "@type": "Service", name: f.title, description: f.text },
      })),
    },
  };
}

/** FAQPage: questions and answers fully visible on the page (the markup does not differ from the text). */
export function faqNode(site: URL, path: string, items: { q: string; a: string }[]): Node {
  return {
    "@type": "FAQPage",
    "@id": new URL(`${path}#faq`, site).href,
    url: new URL(path, site).href,
    mainEntity: items.map((i) => ({
      "@type": "Question",
      name: i.q,
      acceptedAnswer: { "@type": "Answer", text: i.a },
    })),
  };
}

/** A video for VideoObject: what the feed has (title, date, addresses). The thumbnail is YouTube's (a stable address) or our own
 *  copy on the site (TikTok: /images/tiktok/<id>.webp, fetch-feeds; temporary network links never go into the markup). */
export interface VideoLd {
  title: string;
  published: string | null;
  url: string;
  embed: string;
  platform: string;
  description?: string;
  thumbnail?: string | null;
}

export { thumbOf };

/** VideoObject; null if the video has no stable thumbnail: for Search Console ("Missing field thumbnailUrl") no node beats a node with an error. */
export function videoNode(site: URL, v: VideoLd, locale: Locale = DEFAULT_LOCALE): Node | null {
  const thumbnailUrl = videoThumbnail(site, v);
  if (!thumbnailUrl) return null;
  const t = phrases("meta", locale);
  return {
    "@type": "VideoObject",
    name: v.title,
    description: v.description ?? fill(t.video.description, { title: v.title, handle: HANDLE }),
    ...(v.published ? { uploadDate: new Date(v.published).toISOString() } : {}),
    url: v.url.replace(/\?utm_[^#]*$/, ""), // TikTok's API address carries utm tags — the markup gets a clean one
    embedUrl: v.embed.replace(/\?.*$/, ""),
    thumbnailUrl,
    inLanguage: "ru", // the language of the sketch itself, whatever the language of the page
    author: { "@id": new URL("#person", site).href },
    actor: { "@id": new URL("#person", site).href },
  };
}

export function itemListNode(name: string, items: Node[]): Node {
  return {
    "@type": "ItemList",
    name,
    numberOfItems: items.length,
    itemListElement: items.map((item, i) => ({ "@type": "ListItem", position: i + 1, item })),
  };
}

/** hreflang for a page and its translations (ru ↔ en ↔ de): BaseLayout puts link rel="alternate" in head. */
export interface Alternate {
  hreflang: string;
  href: string;
}

export function movieNode(site: URL, posterUrl?: string, locale: Locale = DEFAULT_LOCALE): Node {
  return {
    "@type": "Movie",
    name: film.title,
    ...(posterUrl ? { image: new URL(posterUrl, site).href } : {}),
    director: { "@type": "Person", name: film.director },
    actor: {
      "@type": "Person",
      "@id": new URL("#person", site).href,
      name: actorName || phrases("meta", locale).movie.actor,
    },
    duration: `PT${film.runtime_min}M`,
    inLanguage: "ru", // the language of the film
    ...(releaseDate ? { datePublished: releaseDate } : {}),
    countryOfOrigin: { "@type": "Country", name: "Austria" },
    productionCompany: { "@type": "Organization", name: "Filmakademie Wien" },
    sameAs: film.letterboxd,
  };
}

export function graph(nodes: Node[]) {
  return { "@context": "https://schema.org", "@graph": nodes };
}
