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
  START,
  alternatesOf,
  areaOf,
  localePath,
  localesOf,
  routeAt,
  siteLocales,
  sitePaths,
  splitLocale,
  switcherOf,
} from "../shared/routes.mjs";
import { DEFAULT_LOCALE, LOCALES, ogLocale } from "../shared/i18n.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
/** The catalogs in the repository. */
const onDisk = (area, locale) => fs.existsSync(path.join(ROOT, `src/i18n/${locale}/${area}.json`));
/** Invented catalogs: has(["ru/home", "en/foreign"]). */
const having = (files) => (area, locale) => files.includes(`${locale}/${area}`);
const HOME = ROUTES.find((r) => r.path === START);
const links = (list) => list.map((l) => `${l.code}${l.current ? "*" : ""} ${l.href}`);

test("адрес страницы на языке: русский без префикса, остальные — с префиксом", () => {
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

test("сайт сегодня: стартовая страница на трёх языках — /, /en/, /de/", () => {
  assert.deepEqual(
    sitePaths(onDisk).map((p) => `${p.route.id} ${p.locale} ${p.path}`),
    ["home ru /", "home en /en/", "home de /de/"],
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
  // the switcher: on the start pages and on a page that exists only in Russian
  assert.deepEqual(links(switcherOf(HOME, "ru", onDisk)), ["ru* /", "en /en/", "de /de/"]);
  assert.deepEqual(links(switcherOf(HOME, "de", onDisk)), ["ru /", "en /en/", "de* /de/"]);
  assert.equal(routeAt("/acting/", onDisk), null);
  assert.deepEqual(links(switcherOf(null, "ru", onDisk)), ["ru* /", "en /en/", "de /de/"]);
  assert.deepEqual(alternatesOf(null, onDisk), [], "у страницы на одном языке hreflang нет");
  assert.deepEqual(
    switcherOf(HOME, "ru", onDisk).map((l) => l.label),
    ["RU", "EN", "DE"],
  );
});

test("страница есть на языке, только когда есть каталог её фраз: нет файла — нет адреса, hreflang и пункта в переключателе", () => {
  // the German landing loses its catalog
  const noGerman = having(["ru/home", "en/foreign"]);
  assert.deepEqual(
    sitePaths(noGerman).map((p) => p.path),
    ["/", "/en/"],
  );
  assert.equal(routeAt("/de/", noGerman), null);
  assert.deepEqual(
    alternatesOf(HOME, noGerman).map((a) => `${a.hreflang} ${a.href}`),
    ["ru /", "en /en/", "x-default /"],
  );
  assert.deepEqual(links(switcherOf(HOME, "ru", noGerman)), ["ru* /", "en /en/"]);
  // Russian only: one language — no hreflang at all, the switcher has one item
  const russianOnly = having(["ru/home"]);
  assert.deepEqual(alternatesOf(HOME, russianOnly), []);
  assert.deepEqual(links(switcherOf(HOME, "ru", russianOnly)), ["ru* /"]);
  // a Russian catalog does not make a foreign page, and the other way round
  assert.deepEqual(localesOf(HOME, having(["ru/home", "en/home", "ru/foreign"])), ["ru"]);
});

test("новая страница на языке — один файл: каталог появился — появились адрес, hreflang и пункт переключателя", () => {
  const routes = [...ROUTES, { id: "acting", path: "/acting/", area: "acting" }];
  const acting = routes[routes.length - 1];
  const before = having(["ru/home", "en/foreign", "de/foreign", "ru/acting"]);
  const after = having(["ru/home", "en/foreign", "de/foreign", "ru/acting", "en/acting"]);
  const paths = (has) => sitePaths(has, routes).map((p) => p.path);
  assert.deepEqual(paths(before), ["/", "/en/", "/de/", "/acting/"]);
  assert.deepEqual(paths(after), ["/", "/en/", "/de/", "/acting/", "/en/acting/"]);
  assert.deepEqual(alternatesOf(acting, before), []);
  assert.deepEqual(
    alternatesOf(acting, after).map((a) => `${a.hreflang} ${a.href}`),
    ["ru /acting/", "en /en/acting/", "x-default /acting/"],
  );
  // the switcher leads to the same page where it exists and to the start page of a language where it does not
  assert.deepEqual(links(switcherOf(acting, "ru", before, routes)), ["ru* /acting/", "en /en/", "de /de/"]);
  assert.deepEqual(links(switcherOf(acting, "ru", after, routes)), ["ru* /acting/", "en /en/acting/", "de /de/"]);
  assert.deepEqual(links(switcherOf(acting, "en", after, routes)), ["ru /acting/", "en* /en/acting/", "de /de/"]);
  assert.deepEqual(routeAt("/en/acting/", after, routes), { route: acting, locale: "en" });
  assert.equal(routeAt("/de/acting/", after, routes), null);
  // a page without a Russian version: x-default is its first language
  const abroadOnly = having(["ru/home", "en/foreign", "de/foreign", "en/acting", "de/acting"]);
  assert.deepEqual(
    alternatesOf(acting, abroadOnly).map((a) => `${a.hreflang} ${a.href}`),
    ["en /en/acting/", "de /de/acting/", "x-default /en/acting/"],
  );
});

test("реестр: у каждой страницы есть каталог-источник и файл маршрута для других языков", () => {
  const ids = new Set();
  for (const route of ROUTES) {
    assert.ok(!ids.has(route.id), `id ${route.id} один на страницу`);
    ids.add(route.id);
    assert.match(route.path, /^\/([a-z0-9-]+\/)*$/, `${route.id}: адрес с обоими слэшами`);
    assert.ok(onDisk(route.area, DEFAULT_LOCALE), `${route.id}: русский каталог ${route.area}`);
    if (route.abroad) {
      assert.ok(!onDisk(route.abroad, DEFAULT_LOCALE), `${route.id}: у области ${route.abroad} русского файла нет`);
      assert.ok(onDisk(route.abroad, "en"), `${route.id}: источник области ${route.abroad} — английский файл`);
      assert.equal(areaOf(route, "de"), route.abroad);
    }
    assert.equal(areaOf(route, DEFAULT_LOCALE), route.area);
    // src/pages/[locale]/<page>.astro asks the registry for its addresses by the id of the page
    const file = `src/pages/[locale]/${route.path === START ? "index" : route.path.slice(1, -1)}.astro`;
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${route.id}: файл маршрута ${file}`);
    assert.match(read(file), new RegExp(`getStaticPaths = \\(\\) => pathsOf\\('${route.id}'\\)`), file);
  }
  // pages by language are built by the registry alone: no folder of a language among the pages
  for (const locale of LOCALES)
    assert.ok(
      !fs.existsSync(path.join(ROOT, "src/pages", locale)),
      `src/pages/${locale}/ — страницы языка строит реестр`,
    );
  // and every route file belongs to a page of the registry
  const walk = (dir) =>
    fs
      .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  for (const file of walk("src/pages/[locale]")) {
    const id = read(file).match(/pathsOf\('(\w+)'\)/)?.[1];
    assert.ok(id && ids.has(id), `${file}: страница есть в реестре`);
  }
});

test("язык страницы в разметке: Astro знает те же языки, og:locale — из общей карты локалей", () => {
  const config = read("astro.config.mjs");
  assert.match(
    config,
    /i18n: \{ locales: \[\.\.\.LOCALES\], defaultLocale: DEFAULT_LOCALE, routing: \{ prefixDefaultLocale: false \} \}/,
  );
  assert.deepEqual(LOCALES.map(ogLocale), ["ru_RU", "en_US", "de_AT"]);
  assert.equal(ogLocale("fr"), "ru_RU", "незнакомый язык — язык по умолчанию");
  const layout = read("src/layouts/BaseLayout.astro");
  assert.match(layout, /const alternates = alternatesAt\(path\);/, "hreflang — из реестра, а не от страницы");
  assert.doesNotMatch(layout, /alternates\?:/, "страница не передаёт hreflang руками");
  // both switchers (the Russian header and the landing abroad) ask the registry
  for (const file of ["src/components/Header.astro", "src/components/ForeignPage.astro"])
    assert.match(read(file), /\{switcher\(path, \w[\w.()]*\)\.map\(/, file);
});
