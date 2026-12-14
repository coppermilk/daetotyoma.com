// Every phrase with {placeholders} gets exactly its values (docs/ARCHITECTURE.md, phase 3, step M2). `fill` and <Phrase> stop
// the build on a placeholder without a value — right for a page, but a branch of a template that the build did not take
// (no feeds, an empty field of data) would stop the production build instead of the test run. This test reads the code of
// the site, finds each call and compares what it passes with the placeholders of the phrase in the source catalog of its
// area (Russian, or English for the pages that exist only abroad; translations carry the same placeholders —
// tests/i18n-site.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { placeholders } from "../shared/i18n.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const walk = (dir) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
const siteCode = () =>
  ["src/pages", "src/components", "src/layouts", "src/lib"]
    .flatMap(walk)
    .filter((f) => /\.(astro|ts)$/.test(f) && !/\/admin\/|\/lib\/admin/.test(f))
    .sort();
const catalogs = new Map();
const catalog = (area) => {
  if (!catalogs.has(area)) {
    const source = ["ru", "en"].find((lang) => fs.existsSync(path.join(ROOT, `src/i18n/${lang}/${area}.json`)));
    assert.ok(source, `у области ${area} нет каталога-источника`);
    catalogs.set(area, JSON.parse(read(`src/i18n/${source}/${area}.json`)));
  }
  return catalogs.get(area);
};
const at = (where) => where.slice(1).reduce((node, key) => (node == null ? node : node[key]), catalog(where[0]));
const keysAfterDot = (s) => s.split(".").filter(Boolean);

// `phrases('area')`, `phrases('area', locale)` or `phrases('area', localeOf(Astro.currentLocale))`: the language is a
// parameter, the keys are the same in every language
const LOCALE_ARG = String.raw`(?:,\s*[\w.]+(?:\([\w.]*\))?\s*)?`;
const FROM_CATALOG = String.raw`phrases\(\s*['"](\w+)['"]\s*${LOCALE_ARG}\)((?:\.\w+)*)`;
const CALL = new RegExp(
  String.raw`\b(?:fill|fillPhrase)\(\s*((?:phrases\(\s*['"]\w+['"]\s*${LOCALE_ARG}\)|\w+)(?:\.\w+)*)\s*,\s*\{`,
  "g",
);
const ANY_CALL = /\b(?:fill|fillPhrase)\(\s*([^,\n]+),/g;

/** Names bound to a catalog or to a part of one in a file: name → [area, ...keys]. */
function bindings(src) {
  const map = new Map();
  const spread = (list, base) => {
    for (const part of list
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)) {
      const [key, alias] = part.split(":").map((s) => s.trim());
      if (!map.has(alias ?? key)) map.set(alias ?? key, [...base, key]);
    }
  };
  for (const m of src.matchAll(new RegExp(String.raw`const\s+(\w+)\s*=\s*${FROM_CATALOG}\s*;`, "g")))
    map.set(m[1], [m[2], ...keysAfterDot(m[3])]);
  for (const m of src.matchAll(new RegExp(String.raw`const\s+\{([^}]+)\}\s*=\s*${FROM_CATALOG}\s*;`, "g")))
    spread(m[1], [m[2], ...keysAfterDot(m[3])]);
  for (let size = -1; size !== map.size;) {
    size = map.size;
    for (const m of src.matchAll(/const\s+(\w+)\s*=\s*(\w+)((?:\.\w+)+)\s*;/g))
      if (!map.has(m[1]) && map.has(m[2])) map.set(m[1], [...map.get(m[2]), ...keysAfterDot(m[3])]);
    for (const m of src.matchAll(/const\s+\{([^}]+)\}\s*=\s*(\w+)((?:\.\w+)*)\s*;/g))
      if (map.has(m[2])) spread(m[1], [...map.get(m[2]), ...keysAfterDot(m[3])]);
  }
  return map;
}

/** Index just past a string or template literal that starts at `i` (templates may nest through `${…}`). */
function skipString(src, i) {
  const quote = src[i];
  for (i++; i < src.length; i++) {
    if (src[i] === "\\") i++;
    else if (src[i] === quote) return i + 1;
    else if (quote === "`" && src[i] === "$" && src[i + 1] === "{") i = closing(src, i + 1);
  }
  return i;
}
/** Index of the bracket that closes the one at `open`. */
function closing(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(src, i) - 1;
    else if ("{([".includes(c)) depth++;
    else if ("})]".includes(c) && --depth === 0) return i;
  }
  return src.length;
}
/** Top-level keys of the object literal whose `{` is at `open`. */
function keysOfObject(src, open) {
  const end = closing(src, open);
  const keys = [];
  let start = open + 1;
  const take = (to) => {
    const entry = src.slice(start, to).trim();
    if (entry) keys.push(entry.match(/^['"]?(\w+)/)?.[1] ?? entry);
    start = to + 1;
  };
  for (let i = open + 1; i < end; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(src, i) - 1;
    else if ("{([".includes(c)) i = closing(src, i);
    else if (c === ",") take(i);
  }
  take(end);
  return keys.sort();
}
const resolve = (map, expr) => {
  const direct = expr.match(new RegExp(`^${FROM_CATALOG}$`));
  if (direct) return [direct[1], ...keysAfterDot(direct[2])];
  const [root, ...rest] = expr.split(".");
  return map.has(root) ? [...map.get(root), ...rest] : null;
};
const lineOf = (src, index) => src.slice(0, index).split("\n").length;

// Calls whose phrase is chosen at run time. Each lists every phrase the call can get; the count per file is checked, so a
// new call of this kind has to be written down here too.
const CHOSEN_AT_RUN_TIME = [
  {
    file: "src/pages/llms.txt.ts",
    call: "fill(phrase, { url })",
    // the helper `page(phrase, path)`: every phrase handed to it
    phrases: (src) => [...src.matchAll(/\bpage\(\s*t((?:\.\w+)+)\s*,/g)].map((m) => ["llms", ...keysAfterDot(m[1])]),
    values: ["url"],
  },
  {
    file: "src/pages/llms.txt.ts",
    call: "fill(line, { bio })",
    phrases: () => catalog("llms").intro.map((_, i) => ["llms", "intro", String(i)]),
    values: ["bio"],
    some: true, // only the first line names the author
  },
  {
    file: "src/lib/mediakit.ts",
    call: "fill(f.recap[person], { note })",
    phrases: () => ["first", "third"].map((person) => ["mediaKit", "formats", "recap", person]),
    values: ["note"],
  },
];

test("фразы с подстановками: каждый вызов fill передаёт ровно те значения, что стоят во фразе", () => {
  let checked = 0;
  for (const file of siteCode()) {
    const src = read(file);
    const map = bindings(src);
    const direct = [...src.matchAll(CALL)];
    for (const m of direct) {
      const here = `${file}:${lineOf(src, m.index)} fill(${m[1]}, …)`;
      const where = resolve(map, m[1]);
      if (!where) continue; // counted below with the calls chosen at run time
      const phrase = at(where);
      assert.equal(typeof phrase, "string", `${here}: в каталоге нет фразы ${where.join(".")}`);
      assert.deepEqual(
        keysOfObject(src, m.index + m[0].length - 1),
        placeholders(phrase),
        `${here}: значения вызова и подстановки фразы «${phrase}» (${where.join(".")})`,
      );
      checked++;
    }
    const resolved = direct.filter((m) => resolve(map, m[1])).length;
    const total = [...src.matchAll(ANY_CALL)].length;
    const listed = CHOSEN_AT_RUN_TIME.filter((d) => d.file === file).length;
    assert.equal(
      total - resolved,
      listed,
      `${file}: вызовов fill, где фраза выбирается на ходу, ${total - resolved}, записано ${listed} (CHOSEN_AT_RUN_TIME)`,
    );
  }
  assert.ok(checked >= 60, `проверено вызовов: ${checked}`);
});

test("фразы с подстановками: вызовы, где фраза выбирается на ходу, получают значения для каждой возможной фразы", () => {
  for (const d of CHOSEN_AT_RUN_TIME) {
    const list = d.phrases(read(d.file));
    assert.ok(list.length > 0, `${d.file} ${d.call}: фразы нашлись`);
    for (const where of list) {
      const phrase = at(where);
      assert.equal(typeof phrase, "string", `${d.call}: в каталоге нет фразы ${where.join(".")}`);
      const need = placeholders(phrase);
      if (d.some)
        assert.ok(
          need.every((name) => d.values.includes(name)),
          `${where.join(".")}: {${need}}`,
        );
      else assert.deepEqual(need, d.values, `${d.file} ${d.call}: подстановки фразы ${where.join(".")}`);
    }
  }
});

test("фразы с подстановками: у <Phrase> на каждую подстановку есть слот или значение", () => {
  let checked = 0;
  for (const file of siteCode().filter((f) => f.endsWith(".astro"))) {
    const src = read(file);
    const map = bindings(src);
    for (const m of src.matchAll(/<Phrase\s+text=\{([^}]+)\}[^>]*?(\/?)>/g)) {
      const here = `${file}:${lineOf(src, m.index)} <Phrase text={${m[1]}}>`;
      const where = resolve(map, m[1].trim());
      assert.ok(where, `${here}: неизвестно, из какого каталога фраза`);
      const phrase = at(where);
      assert.equal(typeof phrase, "string", `${here}: в каталоге нет фразы ${where.join(".")}`);
      const inner = src.slice(m.index, m[2] ? m.index + m[0].length : src.indexOf("</Phrase>", m.index));
      const slots = [...inner.matchAll(/\bslot="(\w+)"/g)].map((s) => s[1]);
      const valuesAt = inner.indexOf("values={{");
      const values = valuesAt < 0 ? [] : keysOfObject(inner, valuesAt + "values={".length);
      assert.deepEqual(
        [...new Set([...slots, ...values])].sort(),
        placeholders(phrase),
        `${here}: слоты и значения против подстановок фразы «${phrase}»`,
      );
      checked++;
    }
  }
  assert.ok(checked >= 10, `проверено <Phrase>: ${checked}`);
});

test("фразы с подстановками: разбор кода видит вложенные шаблоны, строки и сокращённые ключи", () => {
  const src = "fill(t.a, { views, source: `x${d ? `, ${d}` : ''}`, list: [1, 2].join(', '), 'n': f({ a: 1 }) })";
  assert.deepEqual(keysOfObject(src, src.indexOf("{")), ["list", "n", "source", "views"]);
  assert.deepEqual(keysOfObject("{}", 0), []);
  const map = bindings(
    "const t = phrases('home');\nconst s = t.summary;\nconst { landings, a: b } = phrases(\"mediaKit\").x;",
  );
  assert.deepEqual(map.get("s"), ["home", "summary"]);
  assert.deepEqual(map.get("landings"), ["mediaKit", "x", "landings"]);
  assert.deepEqual(map.get("b"), ["mediaKit", "x", "a"]);
  assert.deepEqual(resolve(map, "s.videos"), ["home", "summary", "videos"]);
  assert.deepEqual(resolve(map, "phrases('chrome').photo.zoom"), ["chrome", "photo", "zoom"]);
  // the language as the second argument does not change where a phrase is looked up
  const byLocale = bindings(
    "const t = phrases('foreign', locale);\nconst words = phrases(\"kit\", Astro.props.locale).numbers;",
  );
  assert.deepEqual(byLocale.get("t"), ["foreign"]);
  assert.deepEqual(byLocale.get("words"), ["kit", "numbers"]);
  assert.deepEqual(resolve(byLocale, "phrases('kit', voice).formats.recap.note"), ["kit", "formats", "recap", "note"]);
  assert.equal(resolve(map, "line"), null);
});
