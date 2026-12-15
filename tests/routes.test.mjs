// Pages of the site by language (shared/routes.mjs; docs/ARCHITECTURE.md, phase 3, step M3): Russian without a prefix,
// other languages under /<language>/, and a page exists in a language only when the catalog of its phrases does.
// The registry is checked twice — against the catalogs in the repository (what the site builds today) and against
// invented sets of catalogs (what happens when a file appears or goes away). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROUTES,
  SHELL,
  START,
  WORDS,
  alternatesOf,
  areaOf,
  areasOf,
  hrefIn,
  localePath,
  localesOf,
  routeAt,
  siteLocales,
  sitePaths,
  splitLocale,
  switcherOf,
} from "../shared/routes.mjs";
import { DEFAULT_LOCALE, LOCALES, ogLocale } from "../shared/i18n.mjs";
import { MENU, TABS } from "../shared/pages.mjs";
import { untranslated } from "../shared/localized.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
/** The catalogs in the repository. */
const onDisk = (area, locale) => fs.existsSync(path.join(ROOT, `src/i18n/${locale}/${area}.json`));
/** Invented catalogs: has(["ru/home", "en/foreign"]). */
const having = (files) => (area, locale) => files.includes(`${locale}/${area}`);
const HOME = ROUTES.find((r) => r.path === START);
/** Functions that write for a person — a number, a date, a list, a format, an answer, a node for machines. */
const WRITERS = [
  "fmtStat",
  "fmtPercent",
  "formatDate",
  "statsMonth",
  "listNetworks",
  "mediaKitFormats",
  "landingsIn",
  "faqFor",
  "episodeName",
  "seriesTitle",
  "offerOf",
  "videoNode",
  "serviceNode",
  "movieNode",
];
/** Those of them that need the words of the language: a day, a list. */
const WORDED = ["formatDate", "listNetworks"];
/** Calls of the named functions in a source: the name and the text between its parentheses. */
function calls(src, names) {
  const out = [];
  for (const m of src.matchAll(new RegExp(`(?<![\\w.])(${names.join("|")})\\(`, "g"))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < src.length && depth; i++) depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0;
    out.push({ name: m[1], args: src.slice(m.index + m[0].length, i - 1) });
  }
  return out;
}
const links = (list) => list.map((l) => `${l.code}${l.current ? "*" : ""} ${l.href}`);

test("a page address in a language: Russian without a prefix, the others with one", () => {
  assert.equal(DEFAULT_LOCALE, "ru");
  assert.equal(localePath("/"), "/");
  assert.equal(localePath("/", "en"), "/en/");
  assert.equal(localePath("/acting/", "ru"), "/acting/");
  assert.equal(localePath("/acting/", "de"), "/de/acting/");
  for (const [address, locale, same] of [
    ["/", "ru", "/"],
    ["/en/", "en", "/"],
    ["/en", "en", "/"],
    ["/de/acting/", "de", "/acting/"],
    ["/acting", "ru", "/acting/"],
    ["/acting/index.html", "ru", "/acting/"],
    ["/en/index.html", "en", "/"],
    // a page whose name only starts like a language is a Russian page
    ["/events/", "ru", "/events/"],
    ["/developers/", "ru", "/developers/"],
    // the default language has no prefix of its own: /ru/… is not an address of the site
    ["/ru/", "ru", "/ru/"],
  ])
    assert.deepEqual(splitLocale(address), { locale, path: same }, address);
  for (const locale of LOCALES)
    for (const route of ROUTES)
      assert.deepEqual(splitLocale(localePath(route.path, locale)), { locale, path: route.path });
});

test("the site today: the start page in three languages, the other registry pages in Russian", () => {
  const today = sitePaths(onDisk).map((p) => `${p.route.id} ${p.locale} ${p.path}`);
  assert.deepEqual(today.slice(0, 3), ["home ru /", "home en /en/", "home de /de/"]);
  // every other page of the registry exists in Russian only: nobody has approved its texts in another language yet
  assert.deepEqual(
    today.slice(3),
    ROUTES.filter((r) => r.path !== START).map((r) => `${r.id} ru ${r.path}`),
  );
  assert.deepEqual(siteLocales(onDisk), ["ru", "en", "de"]);
  // hreflang in <head> of each of the three pages: the same four links, x-default is the Russian page
  const expected = [
    { hreflang: "ru", href: "/" },
    { hreflang: "en", href: "/en/" },
    { hreflang: "de", href: "/de/" },
    { hreflang: "x-default", href: "/" },
  ];
  for (const address of ["/", "/en/", "/de/"])
    assert.deepEqual(alternatesOf(routeAt(address, onDisk)?.route, onDisk), expected, address);
  // the switcher on the start pages
  assert.deepEqual(links(switcherOf(HOME, "ru", onDisk)), ["ru* /", "en /en/", "de /de/"]);
  assert.deepEqual(links(switcherOf(HOME, "de", onDisk)), ["ru /", "en /en/", "de* /de/"]);
  // a page of the registry that exists in Russian only: its own language leads to the page itself, the others — to their start pages
  const acting = routeAt("/acting/", onDisk);
  assert.equal(acting?.route.id, "acting");
  assert.deepEqual(links(switcherOf(acting.route, "ru", onDisk)), ["ru* /acting/", "en /en/", "de /de/"]);
  assert.deepEqual(alternatesOf(acting.route, onDisk), [], "a page in one language has no hreflang");
  assert.equal(routeAt("/en/acting/", onDisk), null);
  // a page outside the registry: the English media kit lives at an address without a prefix
  assert.equal(routeAt("/media-kit/", onDisk), null);
  assert.deepEqual(links(switcherOf(null, "ru", onDisk)), ["ru* /", "en /en/", "de /de/"]);
  assert.deepEqual(alternatesOf(null, onDisk), []);
  assert.deepEqual(
    switcherOf(HOME, "ru", onDisk).map((l) => l.label),
    ["RU", "EN", "DE"],
  );
});

/** Invented catalogs by page: the Russian start page with the chrome, the landing abroad with the areas it borrows. */
const shell = (locale) => SHELL.map((area) => `${locale}/${area}`);
const home = ["ru/home", ...shell("ru")];
const abroad = (locale) => areasOf(HOME, locale).map((area) => `${locale}/${area}`);

test("a page exists in a language only when its phrase catalog does: no file — no address, hreflang or switcher item", () => {
  const paths = (has) => sitePaths(has, [HOME]).map((p) => p.path);
  assert.deepEqual(abroad("en"), ["en/foreign", "en/kit", "en/brief", "en/offer"]);
  assert.deepEqual(paths(having([...home, ...abroad("en"), ...abroad("de")])), ["/", "/en/", "/de/"]);
  // the German landing loses its catalog
  const noGerman = having([...home, ...abroad("en"), ...abroad("de").filter((f) => f !== "de/foreign")]);
  assert.deepEqual(paths(noGerman), ["/", "/en/"]);
  assert.equal(routeAt("/de/", noGerman), null);
  assert.deepEqual(
    alternatesOf(HOME, noGerman).map((a) => `${a.hreflang} ${a.href}`),
    ["ru /", "en /en/", "x-default /"],
  );
  assert.deepEqual(links(switcherOf(HOME, "ru", noGerman)), ["ru* /", "en /en/"]);
  // a catalog the page borrows is a part of the page: without the words of the media kit there is no landing either
  assert.deepEqual(paths(having([...home, ...abroad("en").filter((f) => f !== "en/kit")])), ["/"]);
  // Russian only: one language — no hreflang at all, the switcher has one item
  const russianOnly = having(home);
  assert.deepEqual(alternatesOf(HOME, russianOnly), []);
  assert.deepEqual(links(switcherOf(HOME, "ru", russianOnly)), ["ru* /"]);
  // a Russian catalog does not make a foreign page, and the other way round
  assert.deepEqual(localesOf(HOME, having([...home, "en/home", ...shell("en"), "ru/foreign"])), ["ru"]);
});

test("a new page in a language is one file: the catalog appears — the address, hreflang and switcher item appear", () => {
  const about = ROUTES.find((r) => r.id === "about");
  const contact = ROUTES.find((r) => r.id === "contact");
  assert.deepEqual(areasOf(about, "en"), ["about", ...SHELL]);
  assert.deepEqual(areasOf(contact, "en"), ["contact", ...SHELL, "brief"], "«Contacts» also take the brief form");
  const routes = [HOME, about, contact];
  const site = [...home, ...abroad("en"), ...abroad("de"), "ru/about", "ru/contact", "ru/brief"];
  const paths = (has) => sitePaths(has, routes).map((p) => p.path);
  // the chrome exists in English: the page is one file away
  const before = having([...site, ...shell("en")]);
  const after = having([...site, ...shell("en"), "en/about"]);
  assert.deepEqual(paths(before), ["/", "/en/", "/de/", "/about/", "/contact/"]);
  assert.deepEqual(paths(after), ["/", "/en/", "/de/", "/about/", "/en/about/", "/contact/"]);
  assert.deepEqual(alternatesOf(about, before), []);
  assert.deepEqual(
    alternatesOf(about, after).map((a) => `${a.hreflang} ${a.href}`),
    ["ru /about/", "en /en/about/", "x-default /about/"],
  );
  // the switcher leads to the same page where it exists and to the start page of a language where it does not
  assert.deepEqual(links(switcherOf(about, "ru", before, routes)), ["ru* /about/", "en /en/", "de /de/"]);
  assert.deepEqual(links(switcherOf(about, "ru", after, routes)), ["ru* /about/", "en /en/about/", "de /de/"]);
  assert.deepEqual(links(switcherOf(about, "en", after, routes)), ["ru /about/", "en* /en/about/", "de /de/"]);
  assert.deepEqual(routeAt("/en/about/", after, routes), { route: about, locale: "en" });
  assert.equal(routeAt("/de/about/", after, routes), null);
  // the first page in a language brings the chrome with it: the page's own catalog alone is not a page
  assert.deepEqual(paths(having([...site, "en/about"])), paths(before));
  assert.deepEqual(paths(having([...site, "en/about", "en/chrome", "en/meta"])), paths(before), "no lightbox labels");
  // a page without a Russian version: x-default is its first language
  const abroadOnly = having([...home, ...shell("en"), ...shell("de"), "en/about", "de/about"]);
  assert.deepEqual(
    alternatesOf(about, abroadOnly).map((a) => `${a.hreflang} ${a.href}`),
    ["en /en/about/", "de /de/about/", "x-default /en/about/"],
  );
});

test("links between pages: in the page's language where the page exists; otherwise to the Russian one", () => {
  const about = ROUTES.find((r) => r.id === "about");
  const contact = ROUTES.find((r) => r.id === "contact");
  const routes = [HOME, about, contact];
  const has = having([...home, ...abroad("en"), "ru/about", "ru/contact", "ru/brief", ...shell("en"), "en/about"]);
  const to = (href, locale) => hrefIn(href, locale, has, routes);
  // Russian pages: every link stays as written — the addresses of the site never change
  for (const href of [
    "/",
    "/about/",
    "/contact/#brief",
    "/content/",
    "#brief",
    "mailto:a@b.c",
    "https://example.com/about/",
  ])
    assert.equal(to(href, "ru"), href);
  // an English page: the page that exists in English, with its anchor; the start page of the language
  assert.equal(to("/about/", "en"), "/en/about/");
  assert.equal(to("/about/#me", "en"), "/en/about/#me");
  assert.equal(to("/about/?from=menu", "en"), "/en/about/?from=menu");
  assert.equal(to("/", "en"), "/en/");
  // a page that is not in English yet, a page outside the registry, an address that is not a page of the site
  assert.equal(to("/contact/#brief", "en"), "/contact/#brief");
  assert.equal(to("/collabs/harry-potter/", "en"), "/collabs/harry-potter/");
  assert.equal(to("/media-kit/", "en"), "/media-kit/");
  for (const href of ["#brief", "mailto:a@b.c", "https://example.com/about/", "/video/showreel.mp4"])
    assert.equal(to(href, "en"), href);
  // German has neither the chrome nor the page: the link leads to the Russian page
  assert.equal(to("/about/", "de"), "/about/");
});

test("registry: every page has source catalogs, the template takes the language from the address, there is a route file for other languages", () => {
  const ids = new Set();
  for (const route of ROUTES) {
    assert.ok(!ids.has(route.id), `id ${route.id} is one per page`);
    ids.add(route.id);
    assert.match(route.path, /^\/([a-z0-9-]+\/)*$/, `${route.id}: an address with both slashes`);
    // every area the Russian template takes words from has its Russian file
    assert.equal(areaOf(route, DEFAULT_LOCALE), route.area);
    for (const area of areasOf(route, DEFAULT_LOCALE))
      assert.ok(onDisk(area, DEFAULT_LOCALE), `${route.id}: Russian catalog ${area}`);
    for (const area of SHELL) assert.ok(areasOf(route, DEFAULT_LOCALE).includes(area), `${route.id}: shell ${area}`);
    if (route.abroad) {
      assert.ok(
        !onDisk(route.abroad.area, DEFAULT_LOCALE),
        `${route.id}: area ${route.abroad.area} has no Russian file`,
      );
      assert.equal(areaOf(route, "de"), route.abroad.area);
      for (const area of areasOf(route, "en")) assert.ok(onDisk(area, "en"), `${route.id}: English catalog ${area}`);
    }
    // src/pages/[locale]/<page>.astro asks the registry for its addresses by the id of the page
    const name = route.path === START ? "index" : route.path.slice(1, -1);
    const file = `src/pages/[locale]/${name}.astro`;
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${route.id}: route file ${file}`);
    assert.match(read(file), new RegExp(`getStaticPaths = \\(\\) => pathsOf\\('${route.id}'\\)`), file);
    if (route.abroad) continue; // another page abroad: its own template, the Russian one is never built in another language
    // the route file renders the Russian page itself — one template for every language, the same scoped styles
    const page = [`src/pages/${name}.astro`, `src/pages/[${name}].astro`].find((f) =>
      fs.existsSync(path.join(ROOT, f)),
    );
    assert.ok(page, `${route.id}: page template src/pages/${name}.astro`);
    const up = path.posix.relative(path.posix.dirname(file), page);
    assert.ok(read(file).includes(`import Page from '${up}';`), `${file}: builds the Russian page template (${up})`);
    // and that template takes the language from the address: no catalog is asked without it
    const src = read(page);
    assert.match(src, /localeOf\(Astro\.currentLocale\)/, `${page}: the language comes from the address`);
    assert.match(src, new RegExp(`phrases\\('${route.area}', (locale|localeOf\\(Astro\\.currentLocale\\))\\)`), page);
    assert.doesNotMatch(src, /\bemail\.href\b/, `${page}: the letter is in the page's language (emailIn)`);
    // the same holds for the template the page is built with (the landing pages share one) and for everything that
    // writes for a person: a number, a date, a list, a format, an answer — each call names the language
    const landing = /from '(?:\.\.\/)+components\/Landing\.astro'/.test(src);
    const sources = landing ? [page, "src/components/Landing.astro"] : [page];
    let dated = false;
    for (const f of sources) {
      const text = read(f);
      assert.doesNotMatch(text, /phrases\('\w+'\)/, `${f}: a catalog without a language`);
      // a link of its own to a page of the site goes through linksIn (a button localises its address itself)
      assert.doesNotMatch(
        text,
        /<a\b[^>]*\bhref="\/(?!media-kit\/)[a-z]/,
        `${f}: a link to a site page bypassing linksIn`,
      );
      for (const { name, args } of calls(text, WRITERS))
        assert.match(args, /\b(locale|ENGLISH)\b/, `${f}: ${name}(${args}) — without the page's language`);
      dated ||= calls(text, WORDED).length > 0;
    }
    // a template that writes a day or a list needs the words of the language for them (WORDS) in every other language
    assert.equal(!!route.words, dated, `${route.id}: words — for a page that writes a date or a list`);
    assert.equal(areasOf(route, "en").includes(WORDS), dated, `${route.id}: catalog ${WORDS} in another language`);
    assert.ok(
      !areasOf(route, DEFAULT_LOCALE).includes(WORDS),
      `${route.id}: in Russian the day and the conjunction come from Intl`,
    );
  }
  // the helpers of the pages write in the language they are given: no catalog of their own language, no default
  const lib = read("src/lib/landing.ts");
  assert.doesNotMatch(lib, /phrases\("\w+"\)/, "src/lib/landing.ts: a catalog without a language");
  assert.doesNotMatch(lib, /locale: Locale = /, "src/lib/landing.ts: the language is a required parameter");
  // pages by language are built by the registry alone: no folder of a language among the pages
  for (const locale of LOCALES)
    assert.ok(
      !fs.existsSync(path.join(ROOT, "src/pages", locale)),
      `src/pages/${locale}/ — the registry builds the language's pages`,
    );
  // and every route file belongs to a page of the registry
  const walk = (dir) =>
    fs
      .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  for (const file of walk("src/pages/[locale]")) {
    const id = read(file).match(/pathsOf\('(\w+)'\)/)?.[1];
    assert.ok(id && ids.has(id), `${file}: the page is in the registry`);
  }
});

test("language words around numbers: in Russian Intl writes the day and the list, in another language the kit catalog does", () => {
  assert.equal(WORDS, "kit");
  const page = { id: "p", path: "/p/", area: "p", needs: SHELL, words: true };
  assert.deepEqual(areasOf(page, "ru"), ["p", ...SHELL]);
  assert.deepEqual(areasOf(page, "en"), ["p", ...SHELL, "kit"]);
  // the page appears in English only when the words are there too
  const files = ["ru/p", "en/p", ...LOCALES.flatMap((l) => SHELL.map((a) => `${l}/${a}`))];
  assert.deepEqual(localesOf(page, having(files)), ["ru"]);
  assert.deepEqual(localesOf(page, having([...files, "en/kit"])), ["ru", "en"]);
  // a page that already borrows the area names it once
  assert.deepEqual(areasOf({ ...page, needs: [...SHELL, "kit"] }, "en"), ["p", ...SHELL, "kit"]);
  // the catalogs hold the words in every language that has the area: a pattern of a day, twelve months, the "and"
  for (const locale of LOCALES.filter((l) => l !== DEFAULT_LOCALE && onDisk(WORDS, l))) {
    const words = JSON.parse(read(`src/i18n/${locale}/${WORDS}.json`));
    assert.match(words.date, /\{day\}.*\{month\}.*\{year\}/, `${locale}: day`);
    assert.equal(words.months.length, 12, `${locale}: months`);
    assert.match(words.list, /\{list\}.*\{last\}/, `${locale}: list`);
  }
  // one place writes them for the pages
  const format = read("src/lib/format.ts");
  assert.match(format, /export function formatDate\(iso: string, locale: Locale = DEFAULT_LOCALE\)/);
  assert.match(format, /export function formatList\(names: readonly string\[\], locale: Locale = DEFAULT_LOCALE\)/);
  assert.match(read("src/lib/truth.ts"), /formatList\(/, "the list of networks goes through formatList");
});

test("data in one language: on a page in another language the build names the field instead of putting in Russian text", () => {
  const where = "data/links.json → donate.intro";
  assert.equal(untranslated("спасибо!", "ru", where), "спасибо!");
  assert.equal(untranslated("", "en", where), "", "empty text does not exist in any language");
  assert.throws(
    () => untranslated("спасибо!", "en", where),
    /data\/links\.json → donate\.intro: the text exists in "ru" only; a page in "en"/,
  );
  // «Поддержать»: both texts Tyoma writes in data/links.json go through the guard
  const donate = read("src/pages/[donate].astro");
  for (const field of ["intro", "note"])
    assert.match(
      donate,
      new RegExp(
        `untranslated\\(\\(links\\.donate\\?\\.${field} \\|\\| ''\\)\\.trim\\(\\), locale, 'data/links\\.json → donate\\.${field}'\\)`,
      ),
    );
  // a letter in a language the data does not have stops the build (src/lib/data.ts, mailto): the pages hand it their language
  for (const page of ["acting", "contact"]) {
    const src = read(`src/pages/${page}.astro`);
    assert.equal(
      src.match(/mailHref\(\w+\.email, '\w+', locale\)/g)?.length,
      2,
      `${page}: the letters to the agent and the manager are in the page's language`,
    );
    assert.doesNotMatch(src, /mailHref\(\w+\.email, '\w+'\)/, page);
  }
});

test("the shell takes the language from the page address: header, footer, tabs, buttons, photo and player", () => {
  // no component of the chrome asks a catalog without the language
  const CHROME = ["Header", "Footer", "SectionTabs", "Cta", "Logo", "VideoFile", "PhotoSlot", "Zoom", "BriefForm"];
  for (const name of CHROME) {
    const src = read(`src/components/${name}.astro`);
    assert.doesNotMatch(src, /phrases\('\w+'\)/, `${name}: a catalog without a language`);
    assert.match(src, /localeOf\(Astro\.currentLocale\)/, `${name}: the language comes from the address`);
    assert.doesNotMatch(src, /href="\/[a-z]/, `${name}: a link to a site page bypassing linksIn`);
  }
  const layout = read("src/layouts/BaseLayout.astro");
  assert.doesNotMatch(layout, /phrases\('\w+'\)/);
  assert.match(
    layout,
    /identity = lang/,
    "the words about the site for machines are in the page's language unless the page named another",
  );
  // links inside the site are localised where they are drawn: the button does it for every page
  assert.match(read("src/components/Button.astro"), /href=\{to\(href\)\}/);
  // the names of the menu and of the tabs in the Russian catalog are the names the admin panel knows (shared/pages.mjs)
  const chrome = JSON.parse(read("src/i18n/ru/chrome.json"));
  const key = (href) => href.replace(/\//g, "");
  assert.deepEqual(chrome.header.items, Object.fromEntries(MENU.map((i) => [key(i.href), i.label])));
  assert.deepEqual(
    chrome.tabs.items,
    Object.fromEntries(
      Object.values(TABS)
        .flat()
        .map((t) => [key(t.href), t.label]),
    ),
  );
  // the pages for foreign brands say out loud which language they borrow the Russian parts in
  const foreign = read("src/components/ForeignPage.astro");
  assert.match(foreign, /const BORROWED = DEFAULT_LOCALE;/);
  assert.equal(foreign.match(/lang=\{BORROWED\}/g)?.length, 2, "both players");
  assert.match(foreign, /identity=\{BORROWED\}/);
  assert.match(read("src/pages/media-kit.astro"), /identity=\{DEFAULT_LOCALE\}/);
});

test("the page language in markup: Astro knows the same languages, og:locale comes from the shared locale map", () => {
  const config = read("astro.config.mjs");
  assert.match(
    config,
    /i18n: \{ locales: \[\.\.\.LOCALES\], defaultLocale: DEFAULT_LOCALE, routing: \{ prefixDefaultLocale: false \} \}/,
  );
  assert.deepEqual(LOCALES.map(ogLocale), ["ru_RU", "en_US", "de_AT"]);
  assert.equal(ogLocale("fr"), "ru_RU", "an unknown language — the default language");
  const layout = read("src/layouts/BaseLayout.astro");
  assert.match(
    layout,
    /const alternates = alternatesAt\(path\);/,
    "hreflang comes from the registry, not from the page",
  );
  assert.doesNotMatch(layout, /alternates\?:/, "the page does not pass hreflang by hand");
  // both switchers (the Russian header and the landing abroad) ask the registry
  for (const file of ["src/components/Header.astro", "src/components/ForeignPage.astro"])
    assert.match(read(file), /\{switcher\(path, \w[\w.()]*\)\.map\(/, file);
});
