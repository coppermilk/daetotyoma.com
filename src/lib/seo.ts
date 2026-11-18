import { SITE_NAME, links, film } from './data';

/** Структурированные данные (JSON-LD) из data/*.json. Ничего сверх того, что есть на сайте. */
type Node = Record<string, unknown>;

const actorName = film.role.match(/\(([^)]+)\)/)?.[1] ?? '';
const releaseDate = (() => {
  const m = film.release.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined;
})();

export function websiteNode(site: URL): Node {
  return { '@type': 'WebSite', '@id': new URL('#website', site).href, url: site.href, name: SITE_NAME, inLanguage: 'ru' };
}

export function personNode(site: URL): Node {
  return {
    '@type': 'Person',
    '@id': new URL('#person', site).href,
    name: 'Тёма',
    ...(actorName ? { alternateName: actorName } : {}),
    url: site.href,
    image: new URL('og.jpg', site).href,
    jobTitle: 'Автор скетчей, актёр, косплеер',
    homeLocation: { '@type': 'Place', name: 'Вена' },
    sameAs: [links.tiktok, links.telegram, links.youtube?.url].filter(Boolean),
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
