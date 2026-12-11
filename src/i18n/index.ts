// Phrase catalogs of the site (docs/ARCHITECTURE.md, phase 3, step M2): code holds keys, catalogs hold phrases.
// One file per area and language: src/i18n/<language>/<area>.json, an area being the site chrome or one page. The Russian
// file is the source and gives the area its type, so a mistyped key fails `astro check`; tests/i18n-site.test.mjs holds the
// rest (same keys and placeholders in every language, no empty phrases). An area without a Russian file belongs to pages
// that exist only in other languages (the landing for foreign brands, the English media kit): its source is the English file.
//
// A key that ends in `Html` holds an HTML fragment (entities such as &nbsp;, inline tags) and goes into a page with `set:html`;
// any other phrase is plain text and goes in with `{…}`. The Russian texts are approved (docs/DECISIONS.md): moving one here
// is a move, not an edit — the built HTML must stay the same byte for byte.
import { DEFAULT_LOCALE, fill, localeOf, type Locale } from "../../shared/i18n.mjs";
import type chrome from "./ru/chrome.json";
import type home from "./ru/home.json";
import type collabs from "./ru/collabs.json";
import type collabsHarryPotter from "./ru/collabsHarryPotter.json";
import type collabsRecaps from "./ru/collabsRecaps.json";
import type landing from "./ru/landing.json";
import type content from "./ru/content.json";
import type seriesHogwarts from "./ru/seriesHogwarts.json";
import type acting from "./ru/acting.json";
import type premieres from "./ru/premieres.json";
import type events from "./ru/events.json";
import type about from "./ru/about.json";
import type backstage from "./ru/backstage.json";
import type contact from "./ru/contact.json";
import type brief from "./ru/brief.json";
import type links from "./ru/links.json";
import type donate from "./ru/donate.json";
import type notFound from "./ru/notFound.json";
import type mediaKit from "./ru/mediaKit.json";
import type privacy from "./ru/privacy.json";
import type terms from "./ru/terms.json";
import type impressum from "./ru/impressum.json";
import type llms from "./ru/llms.json";
import type meta from "./ru/meta.json";
import type offer from "./ru/offer.json";
import type lightbox from "./ru/lightbox.json";
import type kit from "./en/kit.json";
import type foreign from "./en/foreign.json";
import type kitPage from "./en/kitPage.json";

/** Areas and the shape of their phrases (taken from the Russian files). */
export interface Areas {
  chrome: typeof chrome;
  home: typeof home;
  collabs: typeof collabs;
  collabsHarryPotter: typeof collabsHarryPotter;
  collabsRecaps: typeof collabsRecaps;
  landing: typeof landing;
  content: typeof content;
  seriesHogwarts: typeof seriesHogwarts;
  acting: typeof acting;
  premieres: typeof premieres;
  events: typeof events;
  about: typeof about;
  backstage: typeof backstage;
  contact: typeof contact;
  brief: typeof brief;
  links: typeof links;
  donate: typeof donate;
  notFound: typeof notFound;
  mediaKit: typeof mediaKit;
  privacy: typeof privacy;
  terms: typeof terms;
  impressum: typeof impressum;
  llms: typeof llms;
  meta: typeof meta;
  offer: typeof offer;
  lightbox: typeof lightbox;
  /** The media kit in a language other than Russian: what Tyoma does, formats, the words around the numbers. */
  kit: typeof kit;
  /** The start page abroad (/en/, /de/): the landing for foreign brands. */
  foreign: typeof foreign;
  /** The media kit for people (/media-kit/), English only. */
  kitPage: typeof kitPage;
}
export type Area = keyof Areas;

const files = import.meta.glob<Record<string, unknown>>("./*/*.json", { eager: true, import: "default" });
const fileOf = (area: string, locale: string) => `./${locale}/${area}.json`;

/** Is the area translated into the language (the file exists)? A page exists in a language only when its file does. */
export const hasPhrases = (area: Area, locale: Locale): boolean => fileOf(area, locale) in files;

/** Phrases of an area in a language. No silent fallback: a missing file is an error at build time. */
export function phrases<A extends Area>(area: A, locale: Locale = DEFAULT_LOCALE): Areas[A] {
  const found = files[fileOf(area, locale)];
  if (!found) throw new Error(`i18n: no phrases for "${area}" in "${locale}" (src/i18n/${locale}/${area}.json)`);
  return found as Areas[A];
}

// `localeOf` goes along for the components that take this module by a dynamic import (PhotoSlot, Zoom)
export { fill, localeOf };
