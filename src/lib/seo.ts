import { SITE_NAME, HANDLE, BIO, links, film } from './data';

/** Структурированные данные (JSON-LD) из data/*.json. Ничего сверх того, что есть на сайте. */
type Node = Record<string, unknown>;

const actorName = film.role.match(/\(([^)]+)\)/)?.[1] ?? '';
const releaseDate = (() => {
  const m = film.release.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined;
})();

/** Имена, по которым сайт ищут (брендовые запросы): хендл без «@» и домен без зоны — «da_eto_tyoma», «daetotyoma». */
const brandNames = (site: URL) => [HANDLE.replace(/^@/, ''), site.hostname.replace(/^www\./, '').split('.')[0]];

export function websiteNode(site: URL): Node {
  return { '@type': 'WebSite', '@id': new URL('#website', site).href, url: site.href, name: SITE_NAME, alternateName: brandNames(site), description: BIO, inLanguage: 'ru', publisher: { '@id': new URL('#person', site).href } };
}

/** Главная как страница-профиль создателя (schema.org ProfilePage): главное на ней — Person. */
export function profilePageNode(site: URL): Node {
  return { '@type': 'ProfilePage', '@id': new URL('#profile', site).href, url: site.href, name: SITE_NAME, inLanguage: 'ru', isPartOf: { '@id': new URL('#website', site).href }, mainEntity: { '@id': new URL('#person', site).href } };
}

/** Профили в соцсетях: адрес и название сервиса — для sameAs и счётчиков подписчиков. */
export const PROFILES: Record<string, { name: string; url: string } | undefined> = {
  tiktok: links.tiktok ? { name: 'TikTok', url: links.tiktok } : undefined,
  youtube: links.youtube?.url ? { name: 'YouTube', url: links.youtube.url } : undefined,
  telegram: links.telegram ? { name: 'Telegram', url: links.telegram } : undefined,
  pinterest: links.pinterest ? { name: 'Pinterest', url: links.pinterest } : undefined,
};

/** Person с профилями (sameAs) и числом подписчиков по сетям (InteractionCounter) — это читают поисковики и ИИ-агенты.
 *  extra.profiles — профили, которых нет в data/links.json (Instagram приходит из фида), extra.followers — подписчики по сетям. */
export function personNode(site: URL, extra: { profiles?: Record<string, { name: string; url: string }>; followers?: Record<string, number> } = {}): Node {
  const profiles: Record<string, { name: string; url: string }> = {};
  for (const [net, p] of Object.entries({ ...PROFILES, ...(extra.profiles ?? {}) })) if (p) profiles[net] = p;
  const counters = Object.entries(extra.followers ?? {})
    .filter(([net, n]) => n != null && net in profiles)
    .map(([net, n]) => ({ '@type': 'InteractionCounter', interactionType: 'https://schema.org/FollowAction', userInteractionCount: n, interactionService: { '@type': 'WebSite', name: profiles[net].name, url: profiles[net].url } }));
  return {
    '@type': 'Person',
    '@id': new URL('#person', site).href,
    name: 'Тёма',
    alternateName: [SITE_NAME, ...brandNames(site), ...(actorName ? [actorName] : [])],
    description: BIO,
    url: site.href,
    image: new URL('og.jpg', site).href,
    jobTitle: 'Автор скетчей, актёр, косплеер',
    homeLocation: { '@type': 'Place', name: 'Вена' },
    sameAs: Object.values(profiles).map((p) => p.url),
    ...(counters.length ? { interactionStatistic: counters } : {}),
  };
}

export function movieNode(site: URL, posterUrl?: string): Node {
  return {
    '@type': 'Movie',
    name: film.title,
    ...(posterUrl ? { image: new URL(posterUrl, site).href } : {}),
    director: { '@type': 'Person', name: film.director },
    actor: { '@type': 'Person', '@id': new URL('#person', site).href, name: actorName || 'Тёма' },
    duration: `PT${film.runtime_min}M`,
    inLanguage: 'ru',
    ...(releaseDate ? { datePublished: releaseDate } : {}),
    countryOfOrigin: { '@type': 'Country', name: 'Austria' },
    productionCompany: { '@type': 'Organization', name: 'Filmakademie Wien' },
    sameAs: film.letterboxd,
  };
}

export function graph(nodes: Node[]) {
  return { '@context': 'https://schema.org', '@graph': nodes };
}
