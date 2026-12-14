// Pages of the site by language (docs/ARCHITECTURE.md, phase 3, step M3). One rule for every address: Russian lives without
// a prefix (addresses never change), any other language under /<language>/. A page exists in a language only when the
// catalog of its phrases does (src/i18n/<language>/<area>.json): no file — no address, no hreflang, no item in the switcher.
// Everything about languages on a page comes from here: the addresses its route file builds (src/pages/[locale]/<page>.astro),
// hreflang in <head>, the RU · EN · DE switcher, the links between pages, the start pages named in /media-kit.json.
//
// A catalog of a page is its own area plus the areas its template borrows (`needs`): the chrome around every page, the
// form of the brief on «Контакты». So the first page in a new language brings the chrome with it, and every next one is
// one file.
//
// The module is pure: whether a catalog exists is asked through `has(area, locale)`, so the site answers from its bundle
// (src/lib/routes.ts) and tests from the folder.
import { DEFAULT_LOCALE, LOCALES } from "./i18n.mjs";

/** @typedef {import("./i18n.mjs").Locale} Locale */
/**
 * @typedef {object} Template
 * @property {string} area               the catalog area with the phrases of the page
 * @property {readonly string[]} [needs] the areas its template borrows besides its own
 * @property {boolean} [words]           the template writes a date or a list of names: in another language it needs WORDS
 */
/**
 * @typedef {object} RouteOnly
 * @property {string} id         the name of the page; its route file asks for its addresses by it
 * @property {string} path       the address in Russian, with both slashes: "/", "/acting/"
 * @property {Template} [abroad] the page in the other languages, when it is another page there
 */
/** @typedef {RouteOnly & Template} Route */
/** @typedef {(area: string, locale: Locale) => boolean} HasCatalog */

/**
 * What every page of the site's own templates borrows: the chrome (header, footer, tabs, labels of photos and players),
 * the site's name and description for machines (<title>, Open Graph, JSON-LD) and the labels of the photo lightbox.
 */
export const SHELL = Object.freeze(["chrome", "meta", "lightbox"]);

/**
 * Words of a language around numbers — the pattern of a day and the "and" of a list. Russian takes them from Intl
 * (shared/i18n.mjs); another language keeps them in this area of its catalogs, the way its approved pages write them
 * (src/lib/format.ts: formatDate, formatList). A page that prints a date or a list (`words`) needs the area there.
 */
export const WORDS = "kit";

/**
 * Pages whose template takes the language. A page gets here when its template does; then a new language for it is one
 * file — the catalog of its area (and, once per language, the areas of SHELL).
 *
 * The start page abroad is not a translation of the Russian one: /en/ and /de/ are the landing for foreign brands, with
 * its own template and its own areas (`abroad`).
 * @type {readonly Route[]}
 */
export const ROUTES = Object.freeze([
  { id: "home", path: "/", area: "home", needs: SHELL, abroad: { area: "foreign", needs: ["kit", "brief", "offer"] } },
  { id: "content", path: "/content/", area: "content", needs: SHELL },
  {
    id: "collabs",
    path: "/collabs/",
    area: "collabs",
    needs: [...SHELL, "landing", "mediaKit", "brief", "offer"],
    words: true,
  },
  {
    id: "collabsHarryPotter",
    path: "/collabs/harry-potter/",
    area: "collabsHarryPotter",
    needs: [...SHELL, "landing", "mediaKit"],
    words: true,
  },
  {
    id: "collabsRecaps",
    path: "/collabs/recaps/",
    area: "collabsRecaps",
    needs: [...SHELL, "landing", "mediaKit"],
    words: true,
  },
  {
    id: "seriesHogwarts",
    path: "/series/hogwarts/",
    area: "seriesHogwarts",
    needs: [...SHELL, "landing"],
    words: true,
  },
  { id: "acting", path: "/acting/", area: "acting", needs: SHELL },
  { id: "premieres", path: "/premieres/", area: "premieres", needs: SHELL },
  { id: "events", path: "/events/", area: "events", needs: SHELL },
  { id: "about", path: "/about/", area: "about", needs: SHELL },
  { id: "backstage", path: "/backstage/", area: "backstage", needs: SHELL },
  { id: "donate", path: "/donate/", area: "donate", needs: SHELL },
  { id: "contact", path: "/contact/", area: "contact", needs: [...SHELL, "brief"] },
  { id: "privacy", path: "/privacy/", area: "privacy", needs: SHELL },
  { id: "terms", path: "/terms/", area: "terms", needs: SHELL },
  { id: "impressum", path: "/impressum/", area: "impressum", needs: SHELL },
]);

/** The address of the start page; every language of the site has one. */
export const START = "/";

/**
 * The address of a page in a language: "/acting/" → "/acting/" (ru), "/en/acting/" (en).
 * @param {string} path
 * @param {Locale} [locale]
 */
export const localePath = (path, locale = DEFAULT_LOCALE) => (locale === DEFAULT_LOCALE ? path : `/${locale}${path}`);

/**
 * The language an address is in and the same address in Russian: "/en/acting/" → { locale: "en", path: "/acting/" }.
 * @param {string} pathname
 * @returns {{ locale: Locale, path: string }}
 */
export function splitLocale(pathname) {
  const bare = String(pathname || "/")
    .replace(/\/index\.html?$/i, "/")
    .replace(/^\/+|\/+$/g, "");
  const path = bare ? `/${bare}/` : "/";
  const first = path.split("/")[1];
  const locale = LOCALES.find((l) => l !== DEFAULT_LOCALE && l === first);
  return locale ? { locale, path: path.slice(locale.length + 1) } : { locale: DEFAULT_LOCALE, path };
}

/**
 * Every catalog area a page takes its words from in a language: its own first, then the borrowed ones.
 * @param {Route} route
 * @param {Locale} locale
 * @returns {string[]}
 */
export function areasOf(route, locale) {
  const abroad = locale !== DEFAULT_LOCALE;
  const page = (abroad && route.abroad) || route;
  const areas = [page.area, ...(page.needs ?? [])];
  return abroad && page.words && !areas.includes(WORDS) ? [...areas, WORDS] : areas;
}

/** The catalog area of a page in a language. @param {Route} route @param {Locale} locale */
export const areaOf = (route, locale) => areasOf(route, locale)[0];

/**
 * Languages a page exists in, in the order of the site's languages: those that have every area the page takes words from.
 * @param {Route} route
 * @param {HasCatalog} has
 */
export const localesOf = (route, has) =>
  LOCALES.filter((locale) => areasOf(route, locale).every((area) => has(area, locale)));

/**
 * The page that lives at an address, in whatever language the address is.
 * @param {string} pathname
 * @param {HasCatalog} has
 * @param {readonly Route[]} [routes]
 * @returns {{ route: Route, locale: Locale } | null}
 */
export function routeAt(pathname, has, routes = ROUTES) {
  const { locale, path } = splitLocale(pathname);
  const route = routes.find((r) => r.path === path);
  return route && has(areaOf(route, locale), locale) ? { route, locale } : null;
}

/**
 * Every address of the registry in every language it exists in — what the site builds.
 * @param {HasCatalog} has
 * @param {readonly Route[]} [routes]
 * @returns {{ route: Route, locale: Locale, path: string }[]}
 */
export const sitePaths = (has, routes = ROUTES) =>
  routes.flatMap((route) =>
    localesOf(route, has).map((locale) => ({ route, locale, path: localePath(route.path, locale) })),
  );

/**
 * hreflang links of a page: one per language it exists in, then x-default — the Russian version, or the first language
 * when there is no Russian one. A page in one language gets none.
 * @param {Route | null | undefined} route
 * @param {HasCatalog} has
 * @returns {{ hreflang: string, href: string }[]}
 */
export function alternatesOf(route, has) {
  const locales = route ? localesOf(route, has) : [];
  if (!route || locales.length < 2) return [];
  const main = locales.includes(DEFAULT_LOCALE) ? DEFAULT_LOCALE : locales[0];
  return [
    ...locales.map((locale) => ({ hreflang: locale, href: localePath(route.path, locale) })),
    { hreflang: "x-default", href: localePath(route.path, main) },
  ];
}

/**
 * Languages of the site: those that have a start page.
 * @param {HasCatalog} has
 * @param {readonly Route[]} [routes]
 * @returns {Locale[]}
 */
export function siteLocales(has, routes = ROUTES) {
  const start = routes.find((r) => r.path === START);
  return start ? localesOf(start, has) : [DEFAULT_LOCALE];
}

/**
 * The language switcher of a page: every language of the site, each leading to the same page in that language, or to
 * the start page of the language when this page is not there. `current` marks the language of the page itself.
 * @param {Route | null | undefined} route   the page, or nothing for a page outside the registry
 * @param {Locale} locale                    the language of the page
 * @param {HasCatalog} has
 * @param {readonly Route[]} [routes]
 * @returns {{ code: Locale, label: string, href: string, current: boolean }[]}
 */
export function switcherOf(route, locale, has, routes = ROUTES) {
  const here = route ? localesOf(route, has) : [];
  return siteLocales(has, routes).map((code) => ({
    code,
    label: code.toUpperCase(),
    href: localePath(route && here.includes(code) ? route.path : START, code),
    current: code === locale,
  }));
}

/**
 * Where a link between pages leads from a page in a language: to the same page in that language when it exists there,
 * to the Russian one otherwise — the reader gets the page, not a dead end. An anchor or a query stays as written.
 * @param {string} href     the address as the Russian pages write it: "/contact/#brief"
 * @param {Locale} locale   the language of the page the link stands on
 * @param {HasCatalog} has
 * @param {readonly Route[]} [routes]
 */
export function hrefIn(href, locale, has, routes = ROUTES) {
  if (locale === DEFAULT_LOCALE) return href;
  const cut = href.search(/[?#]/);
  const path = cut < 0 ? href : href.slice(0, cut);
  const route = routes.find((r) => r.path === path);
  return route && localesOf(route, has).includes(locale) ? localePath(path, locale) + href.slice(path.length) : href;
}
