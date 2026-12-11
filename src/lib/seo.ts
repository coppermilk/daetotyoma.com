import { thumbOf, videoThumbnail } from "../../shared/video-thumb.mjs";
import { HANDLE, links, film, email, agent, manager, nameIn } from "./data";
import { phrases, fill } from "../i18n";
import { DEFAULT_LOCALE, type Locale } from "../../shared/i18n.mjs";

/** Структурированные данные (JSON-LD) из data/*.json. Ничего сверх того, что есть на сайте.
 *  Слова узлов (имя сайта, описание, род занятий) — из каталога `meta` на языке, который называет страница. */
type Node = Record<string, unknown>;

const actorName = film.role.match(/\(([^)]+)\)/)?.[1] ?? "";
// «Artem Herych» → givenName «Artem», familyName «Herych»: имя из титров фильма, оно уже есть в alternateName и в теме письма кастингу
const [givenName, ...familyParts] = actorName.split(/\s+/).filter(Boolean);
const releaseDate = (() => {
  const m = film.release.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined;
})();

/** Имена, по которым сайт ищут (брендовые запросы): хендл без «@» и домен без зоны — «da_eto_tyoma», «daetotyoma». */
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

/** Главная как страница-профиль создателя (schema.org ProfilePage): главное на ней — Person. */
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

/** Профили в соцсетях: адрес и название сервиса — для sameAs и счётчиков подписчиков. */
export const PROFILES: Record<string, { name: string; url: string } | undefined> = {
  tiktok: links.tiktok ? { name: "TikTok", url: links.tiktok } : undefined,
  youtube: links.youtube?.url ? { name: "YouTube", url: links.youtube.url } : undefined,
  telegram: links.telegram ? { name: "Telegram", url: links.telegram } : undefined,
  pinterest: links.pinterest ? { name: "Pinterest", url: links.pinterest } : undefined,
};

/** Person с профилями (sameAs) и числом подписчиков по сетям (InteractionCounter) — это читают поисковики и ИИ-агенты.
 *  extra.profiles — профили, которых нет в data/links.json (Instagram приходит из фида), extra.followers — подписчики по сетям. */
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
    // языки и темы — только то, что есть на сайте: русские скетчи, английские медиакит и блок «In English»; темы — из форматов и био
    knowsLanguage: ["ru", "en"],
    knowsAbout: t.person.knowsAbout,
    performerIn: { "@type": "Movie", name: film.title, sameAs: film.letterboxd },
    ...(contacts.length ? { contactPoint: contacts } : {}),
    sameAs: Object.values(profiles).map((p) => p.url),
    ...(counters.length ? { interactionStatistic: counters } : {}),
  };
}

const real = (addr?: string) => !!addr && !addr.trim().startsWith("[");
/** Контакты: сотрудничество — почта сайта, кастинги — агент, предложения от компаний — менеджер (data/links.json). */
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

/** Услуги для брендов (страница «Брендам» и посадочные): Service с каталогом форматов; цены и сроки — в media-kit.json (data/offer.json). */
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

/** FAQPage: вопросы и ответы, которые целиком видны на странице (разметка не отличается от текста). */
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

/** Ролик для VideoObject: то, что есть в фиде (название, дата, адреса). Обложка — YouTube (стабильный адрес) или своя копия на сайте (TikTok: /images/tiktok/<id>.webp, fetch-feeds; временные ссылки сетей в разметку не идут). */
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

/** VideoObject; null, если у ролика нет стабильной обложки: Search Console («Missing field thumbnailUrl») — лучше без узла, чем узел с ошибкой. */
export function videoNode(site: URL, v: VideoLd, locale: Locale = DEFAULT_LOCALE): Node | null {
  const thumbnailUrl = videoThumbnail(site, v);
  if (!thumbnailUrl) return null;
  const t = phrases("meta", locale);
  return {
    "@type": "VideoObject",
    name: v.title,
    description: v.description ?? fill(t.video.description, { title: v.title, handle: HANDLE }),
    ...(v.published ? { uploadDate: new Date(v.published).toISOString() } : {}),
    url: v.url.replace(/\?utm_[^#]*$/, ""), // у TikTok адрес из API с utm-метками — в разметке чистый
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

/** hreflang для страницы и её переводов (ru ↔ en ↔ de): link rel="alternate" в head делает BaseLayout. */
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
