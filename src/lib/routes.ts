// Pages by language for this build: the route registry (shared/routes.mjs) answered from the phrase catalogs in the bundle.
import {
  START,
  alternatesOf,
  hrefIn,
  localePath,
  routeAt,
  siteLocales,
  sitePaths,
  splitLocale,
  switcherOf,
} from "../../shared/routes.mjs";
import { DEFAULT_LOCALE, type Locale } from "../../shared/i18n.mjs";
import { hasPhrases, type Area } from "../i18n";

const has = (area: string, locale: Locale) => hasPhrases(area as Area, locale);

/** hreflang links of the page at an address: every language it exists in and x-default; none for a page in one language. */
export const alternates = (pathname: string) => alternatesOf(routeAt(pathname, has)?.route, has);

/** The RU · EN · DE switcher of the page at an address: the same page in each language, or that language's start page. */
export const switcher = (pathname: string, locale: Locale) => switcherOf(routeAt(pathname, has)?.route, locale, has);

/**
 * Links between pages for a page in a language: `const to = linksIn(locale)`, then `href={to('/contact/#brief')}` — the
 * same page in the language of this one where it exists, the Russian page otherwise.
 */
export const linksIn = (locale: Locale) => (href: string) => hrefIn(href, locale, has);

/** The address of the page without its language — what the menu, the tabs and the sections of the site are written in. */
export const pageAt = (pathname: string) => splitLocale(pathname).path;

/** Start pages of the site by language: { ru: "/", en: "/en/", de: "/de/" }. */
export const LANGUAGE_PAGES: Partial<Record<Locale, string>> = Object.fromEntries(
  siteLocales(has).map((locale) => [locale, localePath(START, locale)]),
);

/**
 * The start page of a language for a text that names it (/llms.txt). A language without one is an error of the build:
 * the text would point at an address that does not exist.
 */
export function startPage(locale: Locale): string {
  const page = LANGUAGE_PAGES[locale];
  if (!page) throw new Error(`routes: the site has no start page in "${locale}" (src/i18n/${locale}/)`);
  return page;
}

/** A language other than the default one — what a page under /<language>/ is in. */
export type ForeignLocale = Exclude<Locale, typeof DEFAULT_LOCALE>;

/**
 * Addresses of a page in the other languages, for `getStaticPaths` of its route file src/pages/[locale]/<page>.astro:
 * one per language whose catalog has the page. The Russian page is its own file at the address without a prefix.
 */
export const pathsOf = (id: string) =>
  sitePaths(has)
    .filter((page) => page.route.id === id && page.locale !== DEFAULT_LOCALE)
    .map(({ locale }) => ({ params: { locale }, props: { locale: locale as ForeignLocale } }));
