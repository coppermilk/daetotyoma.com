import { thumbOf, videoThumbnail } from "../../shared/video-thumb.mjs";
import { SITE_NAME, HANDLE, BIO, links, film, email, agent, manager } from "./data";

/** Структурированные данные (JSON-LD) из data/*.json. Ничего сверх того, что есть на сайте. */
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

export function websiteNode(site: URL): Node {
  return {
    "@type": "WebSite",
    "@id": new URL("#website", site).href,
    url: site.href,
    name: SITE_NAME,
    alternateName: brandNames(site),
    description: BIO,
    inLanguage: "ru",
    publisher: { "@id": new URL("#person", site).href },
  };
}

/** Главная как страница-профиль создателя (schema.org ProfilePage): главное на ней — Person. */
export function profilePageNode(site: URL): Node {
  return {
    "@type": "ProfilePage",
    "@id": new URL("#profile", site).href,
    url: site.href,
    name: SITE_NAME,
    inLanguage: "ru",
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
): Node {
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
    name: "Тёма",
    alternateName: [SITE_NAME, ...brandNames(site), ...(actorName ? [actorName] : [])],
    description: BIO,
    url: site.href,
    image: new URL("og.jpg", site).href,
    jobTitle: "Блогер, автор скетчей, актёр, косплеер",
    ...(givenName && familyParts.length ? { givenName, familyName: familyParts.join(" ") } : {}),
    homeLocation: { "@type": "Place", name: "Вена" },
    // языки и темы — только то, что есть на сайте: русские скетчи, английские медиакит и блок «In English»; темы — из форматов и био
    knowsLanguage: ["ru", "en"],
    knowsAbout: [
      "Комедийные скетчи",
      "Гарри Поттер",
      "Косплей",
      "Пересказы фильмов и сериалов",
      "Актёрская игра в кино",
    ],
    performerIn: { "@type": "Movie", name: film.title, sameAs: film.letterboxd },
    ...(contactPoints().length ? { contactPoint: contactPoints() } : {}),
    sameAs: Object.values(profiles).map((p) => p.url),
    ...(counters.length ? { interactionStatistic: counters } : {}),
  };
}

const real = (addr?: string) => !!addr && !addr.trim().startsWith("[");
/** Контакты: сотрудничество — почта сайта, кастинги — агент, предложения от компаний — менеджер (data/links.json). */
function contactPoints(): Node[] {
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
      name: agent.name,
      email: agent.email,
      availableLanguage: ["ru", "en"],
    });
  if (real(manager?.email))
    list.push({
      "@type": "ContactPoint",
      contactType: "public relations",
      name: manager.name,
      email: manager.email,
      availableLanguage: ["ru", "en"],
    });
  return list;
}

/** Услуги для брендов (страница «Брендам» и посадочные): Service с каталогом форматов; цены и сроки — в media-kit.json (data/offer.json). */
export function serviceNode(
  site: URL,
  opts: { path: string; name: string; description: string; formats: { title: string; text: string }[] },
): Node {
  return {
    "@type": "Service",
    "@id": new URL(`${opts.path}#service`, site).href,
    url: new URL(opts.path, site).href,
    name: opts.name,
    description: opts.description,
    serviceType: "Реклама у блогера: интеграции в комедийных скетчах и пересказах",
    provider: { "@id": new URL("#person", site).href },
    areaServed: [
      { "@type": "Place", name: "Вена" },
      { "@type": "Place", name: "Онлайн" },
    ],
    availableLanguage: ["ru", "en"],
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: "Форматы сотрудничества",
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
export function videoNode(site: URL, v: VideoLd): Node | null {
  const thumbnailUrl = videoThumbnail(site, v);
  if (!thumbnailUrl) return null;
  return {
    "@type": "VideoObject",
    name: v.title,
    description: v.description ?? `${v.title} — скетч Тёмы (${HANDLE})`,
    ...(v.published ? { uploadDate: new Date(v.published).toISOString() } : {}),
    url: v.url.replace(/\?utm_[^#]*$/, ""), // у TikTok адрес из API с utm-метками — в разметке чистый
    embedUrl: v.embed.replace(/\?.*$/, ""),
    thumbnailUrl,
    inLanguage: "ru",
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

export function movieNode(site: URL, posterUrl?: string): Node {
  return {
    "@type": "Movie",
    name: film.title,
    ...(posterUrl ? { image: new URL(posterUrl, site).href } : {}),
    director: { "@type": "Person", name: film.director },
    actor: { "@type": "Person", "@id": new URL("#person", site).href, name: actorName || "Тёма" },
    duration: `PT${film.runtime_min}M`,
    inLanguage: "ru",
    ...(releaseDate ? { datePublished: releaseDate } : {}),
    countryOfOrigin: { "@type": "Country", name: "Austria" },
    productionCompany: { "@type": "Organization", name: "Filmakademie Wien" },
    sameAs: film.letterboxd,
  };
}

export function graph(nodes: Node[]) {
  return { "@context": "https://schema.org", "@graph": nodes };
}
