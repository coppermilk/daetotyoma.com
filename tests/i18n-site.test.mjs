// Phrase catalogs of the site (src/i18n/<language>/<area>.json; docs/ARCHITECTURE.md, phase 3, steps M2 and M3). The Russian
// file of an area is the source: its keys are the contract. An area without a Russian file belongs to pages that exist only
// in other languages (the landing for foreign brands, the English media kit) — its source is the English file. This test
// holds what the type checker cannot see — files of other languages carry the same keys and placeholders as the source,
// no phrase is empty, markup lives only under keys that end in `Html`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALES, INTL_LOCALES, DEFAULT_LOCALE, fill, placeholders, pieces } from "../shared/i18n.mjs";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/i18n");
const areasOf = (lang) =>
  fs.existsSync(path.join(DIR, lang))
    ? fs
        .readdirSync(path.join(DIR, lang))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5))
        .sort()
    : [];
const load = (lang, area) => JSON.parse(fs.readFileSync(path.join(DIR, lang, `${area}.json`), "utf8"));
/** The language whose file is the source of an area: Russian, or English for an area that has no Russian file. */
const SOURCES = [DEFAULT_LOCALE, "en"];
const sourceOf = (area) => SOURCES.find((lang) => areasOf(lang).includes(area));
// A phrase with a count is one object with a form per plural category of the language (shared/i18n.mjs, `counted`):
// { "one": "{n} …", "few": "{n} …", "many": "{n} …", "other": "{n} …" }. Languages differ in their
// categories (Russian has four, English and German two), so such an object is one leaf of the catalog, not four keys.
const CATEGORIES = ["zero", "one", "two", "few", "many", "other"];
const isPlural = (node) =>
  !!node &&
  typeof node === "object" &&
  !Array.isArray(node) &&
  Object.keys(node).length > 0 &&
  Object.keys(node).every((k) => CATEGORIES.includes(k));
const categoriesOf = (lang) => [...new Intl.PluralRules(INTL_LOCALES[lang]).resolvedOptions().pluralCategories].sort();
/** Flat list of [dotted key, phrase or plural forms]; arrays count as lists of phrases or of objects. */
const leaves = (node, prefix = "") =>
  typeof node === "string" || isPlural(node)
    ? [[prefix, node]]
    : Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
/** Texts of a leaf: the phrase itself, or every form of a plural. */
const textsOf = (leaf) => (typeof leaf === "string" ? [leaf] : Object.values(leaf));
/** Placeholders of a leaf; the count `{n}` of a plural is the mechanism's own and may be left out of a form ("ein Video"). */
const placeholdersOf = (leaf) =>
  typeof leaf === "string"
    ? placeholders(leaf)
    : [...new Set(Object.values(leaf).flatMap((form) => placeholders(form)))].filter((name) => name !== "n").sort();

test("site phrase catalogs: every area has a source — the Russian file, and for pages only in other languages the English one", () => {
  assert.equal(DEFAULT_LOCALE, "ru");
  const ru = areasOf("ru");
  assert.ok(ru.includes("chrome") && ru.includes("home"), "the header/footer and home catalogs exist");
  const areas = new Set();
  for (const lang of fs.readdirSync(DIR).filter((d) => fs.statSync(path.join(DIR, d)).isDirectory())) {
    assert.ok(LOCALES.includes(lang), `folder src/i18n/${lang}: the language is in shared/i18n.mjs`);
    for (const area of areasOf(lang)) {
      assert.ok(sourceOf(area), `${lang}/${area}.json: the area has a source (a Russian or English file)`);
      areas.add(area);
    }
  }
  // areas of the pages that exist only abroad: listed here, so a Russian area cannot lose its Russian file unnoticed
  assert.deepEqual(
    [...areas].filter((area) => sourceOf(area) !== DEFAULT_LOCALE).sort(),
    ["foreign", "kit", "kitPage"],
    "areas without a Russian file are only pages for foreign brands",
  );
  // every area is typed from its source: src/i18n/index.ts lists it in Areas, so a mistyped key fails `astro check`
  const index = fs.readFileSync(path.join(DIR, "index.ts"), "utf8");
  for (const area of areas)
    assert.match(
      index,
      new RegExp(`import type \\w+ from "\\./${sourceOf(area)}/${area}\\.json";`),
      `area ${area} is in Areas`,
    );
});

test("site phrase catalogs: phrases are not empty, markup only under keys ending in Html", () => {
  for (const lang of LOCALES)
    for (const area of areasOf(lang))
      for (const [key, leaf] of leaves(load(lang, area))) {
        const at = `${lang}/${area}.json → ${key}`;
        if (typeof leaf !== "string")
          assert.deepEqual(
            Object.keys(leaf).sort(),
            categoriesOf(lang),
            `${at}: plural forms follow the language's rules`,
          );
        for (const phrase of textsOf(leaf)) {
          assert.equal(typeof phrase, "string", at);
          assert.ok(phrase.trim(), `${at}: empty phrase`);
          assert.equal(phrase, phrase.trim(), `${at}: surrounding spaces belong to the page markup, not to the phrase`);
          // a key (or any part of its path) that ends in Html marks an HTML fragment; everything else is plain text
          if (!key.split(".").some((part) => part.endsWith("Html")))
            assert.ok(
              !/<[a-z/!]|&[a-z]+;|&#\d+;/i.test(phrase),
              `${at}: markup or an entity in a plain phrase — the key must end in Html`,
            );
        }
      }
});

test("site phrase catalogs: an area's translation has the same keys and placeholders as the source file", () => {
  let checked = 0;
  for (const lang of LOCALES)
    for (const area of areasOf(lang)) {
      const from = sourceOf(area);
      if (lang === from) continue;
      const source = new Map(leaves(load(from, area)));
      const tr = new Map(leaves(load(lang, area)));
      assert.deepEqual(
        [...tr.keys()].sort(),
        [...source.keys()].sort(),
        `${lang}/${area}.json: keys as in ${from}/${area}.json`,
      );
      for (const [key, leaf] of tr) {
        const at = `${lang}/${area}.json → ${key}`;
        assert.equal(typeof leaf, typeof source.get(key), `${at}: a phrase with a count stays a phrase with a count`);
        assert.deepEqual(placeholdersOf(leaf), placeholdersOf(source.get(key)), `${at}: placeholders`);
      }
      checked++;
    }
  // brief and offer in English and German against Russian, the landing and the kit in German against English
  assert.ok(checked >= 6, `translations checked: ${checked}`);
});

test("fill: fills in values, an unfilled placeholder is an error, not a hole on the page", () => {
  assert.equal(fill("Telegram-канал «{name}»", { name: "да это тёма" }), "Telegram-канал «да это тёма»");
  assert.equal(
    fill("{views} просмотров в {networks}", { views: "6,6 млн", networks: "TikTok" }),
    "6,6 млн просмотров в TikTok",
  );
  assert.equal(fill("без подстановок", {}), "без подстановок");
  assert.equal(fill("{n} и ещё раз {n}", { n: 3 }), "3 и ещё раз 3");
  assert.throws(() => fill("привет, {name}", {}), /no value for \{name\}/);
  assert.throws(() => fill("{toString}", {}), /no value/);
  assert.deepEqual(placeholders("{views} … {networks} … {views}"), ["networks", "views"]);
});

test("pieces: a phrase with markup inside is cut at the placeholders in the order the language puts them", () => {
  assert.deepEqual(pieces("Подробнее в {link}."), ["Подробнее в ", { name: "link" }, "."]);
  assert.deepEqual(pieces("{a}{b} и {a}"), [{ name: "a" }, { name: "b" }, " и ", { name: "a" }]);
  assert.deepEqual(pieces("без подстановок"), ["без подстановок"]);
  assert.deepEqual(pieces(""), []);
  // the pieces put back together are the phrase itself: nothing is lost on the way to a page
  for (const phrase of ["Пишите на почту: {email}.", "{views} просмотров в {networks}", "текст"])
    assert.equal(
      pieces(phrase)
        .map((p) => (typeof p === "string" ? p : `{${p.name}}`))
        .join(""),
      phrase,
    );
});

test("site phrase catalogs: the check rules catch what they should", () => {
  assert.ok(isPlural({ one: "{n} ролик", few: "{n} ролика", many: "{n} роликов", other: "{n} ролика" }));
  assert.ok(!isPlural({ one: "первый", second: "второй" }), "a plain group of keys is not plural forms");
  assert.ok(!isPlural({}) && !isPlural(["a"]) && !isPlural("a"));
  assert.deepEqual(categoriesOf("ru"), ["few", "many", "one", "other"]);
  assert.deepEqual(categoriesOf("en"), ["one", "other"]);
  assert.deepEqual(categoriesOf("de"), ["one", "other"]);
  assert.deepEqual(
    leaves({ a: "x", b: { c: "y", videos: { one: "{n} v", other: "{n} vs" } }, list: ["p", { q: "r" }] }).map(
      (l) => l[0],
    ),
    ["a", "b.c", "b.videos", "list.0", "list.1.q"],
  );
  assert.deepEqual(placeholdersOf({ one: "ein Video von {who}", other: "{n} Videos von {who}" }), ["who"]);
  assert.deepEqual(placeholdersOf("{views} в {networks}"), ["networks", "views"]);
});

// ── What is still written in Russian in the code of the site ────────────────────────────────────────────────────────────
// Step M2 moved the phrases of pages into catalogs. This table is the rest, by file: the number of lines with Cyrillic
// outside comments and styles. It is a ratchet — a number only goes down, and a file that is not listed holds none.
const SRC = path.resolve(DIR, "..");
const LEFT = {
  // keys of data compared with feeds (hashtags, playlist names) and labels of the merge report: data, not phrases of a page
  "src/lib/cluster.ts": 7,
  "src/lib/data.ts": 4,
  "src/lib/landing.ts": 10,
  "src/lib/mediakit.ts": 1,
  "src/lib/shorts.ts": 5,
  "src/pages/content.astro": 2,
  // lines of the build log and build errors: read by whoever runs the build, never shown on a page
  "src/lib/announce.ts": 2,
  "src/lib/feeds.ts": 1,
  "src/lib/golinks.ts": 2,
  "src/lib/igviews.ts": 1,
  "src/lib/images.ts": 1,
  "src/lib/subtitles.ts": 2,
  "src/lib/truth.ts": 8,
  "src/lib/youtube.ts": 6,
  "src/pages/tgedit.json.ts": 2,
  // the documentation page and what the admin panel shows (step M5)
  "src/components/DocMirror.astro": 1,
  "src/lib/docs.ts": 3,
  "src/lib/subtitles-merge.ts": 1,
  "src/lib/top.ts": 8,
  "src/pages/developers.astro": 18,
};
const blank = (m) => m.replace(/[^\n]/g, "");
/** Source without styles and comments; line numbers stay in place. */
const withoutComments = (src) =>
  src
    .replace(/<style[\s\S]*?<\/style>/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const cyrillicLines = (src) =>
  withoutComments(src)
    .split("\n")
    .filter((line) => /[\u0410-\u044F\u0401\u0451]/.test(line)).length;
const walk = (dir) =>
  fs
    .readdirSync(path.join(SRC, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
/** Code of the public site: pages, components, layouts and libraries; the admin panel is step M5. */
const siteCode = () =>
  ["pages", "components", "layouts", "lib"]
    .flatMap(walk)
    .filter((f) => /\.(astro|ts)$/.test(f))
    .filter((f) => !/^(pages|components)\/admin\/|^lib\/admin/.test(f))
    .map((f) => `src/${f}`)
    .sort();

test("Russian text in the site code: only what is recorded, and the number of lines does not grow", () => {
  const found = Object.fromEntries(
    siteCode()
      .map((f) => [f, cyrillicLines(fs.readFileSync(path.join(SRC, "..", f), "utf8"))])
      .filter(([, n]) => n > 0),
  );
  for (const [file, n] of Object.entries(found)) {
    const allowed = LEFT[file] ?? 0;
    assert.ok(
      n <= allowed,
      `${file}: ${n} lines with Russian text, ${allowed} recorded. A page phrase is a key in src/i18n/ru/<area>.json ` +
        `(phrases, fill, <Phrase>); for a data key or a build log line fix the number in LEFT and note what it is`,
    );
  }
  // the ratchet: when a file gets cleaner, its number here goes down with it
  for (const [file, allowed] of Object.entries(LEFT))
    assert.equal(found[file] ?? 0, allowed, `${file}: less Russian text now — lower the number in LEFT`);
});

test("Russian text in the site code: the counter sees a template line and skips comments and styles", () => {
  assert.equal(cyrillicLines('<h1>Привет</h1>\n<p class="x">{t.text}</p>'), 1);
  assert.equal(cyrillicLines("// комментарий\nconst a = 1; // ещё один\n/* и\n такой */\n<!-- и такой -->"), 0);
  assert.equal(cyrillicLines("<style>\n  .a::after { content: 'текст'; }\n</style>"), 0);
  assert.equal(cyrillicLines('const url = "https://example.com/путь";'), 1, "an address in a string is not a comment");
  assert.equal(cyrillicLines("const tag = 'снейп';\nconsole.log(`готово`);"), 2);
});
