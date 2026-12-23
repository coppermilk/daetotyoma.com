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
import { keysOfObject } from "./setup/source.mjs";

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
    assert.ok(source, `area ${area} has no source catalog`);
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

test("phrases with placeholders: every fill call passes exactly the values the phrase has", () => {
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
      assert.equal(typeof phrase, "string", `${here}: the catalog has no phrase ${where.join(".")}`);
      assert.deepEqual(
        keysOfObject(src, m.index + m[0].length - 1),
        placeholders(phrase),
        `${here}: the call's values against the placeholders of the phrase «${phrase}» (${where.join(".")})`,
      );
      checked++;
    }
    const resolved = direct.filter((m) => resolve(map, m[1])).length;
    const total = [...src.matchAll(ANY_CALL)].length;
    const listed = CHOSEN_AT_RUN_TIME.filter((d) => d.file === file).length;
    assert.equal(
      total - resolved,
      listed,
      `${file}: fill calls where the phrase is chosen at run time: ${total - resolved}, listed ${listed} (CHOSEN_AT_RUN_TIME)`,
    );
  }
  assert.ok(checked >= 60, `calls checked: ${checked}`);
});

test("phrases with placeholders: calls where the phrase is chosen at run time get the values for every possible phrase", () => {
  for (const d of CHOSEN_AT_RUN_TIME) {
    const list = d.phrases(read(d.file));
    assert.ok(list.length > 0, `${d.file} ${d.call}: phrases found`);
    for (const where of list) {
      const phrase = at(where);
      assert.equal(typeof phrase, "string", `${d.call}: the catalog has no phrase ${where.join(".")}`);
      const need = placeholders(phrase);
      if (d.some)
        assert.ok(
          need.every((name) => d.values.includes(name)),
          `${where.join(".")}: {${need}}`,
        );
      else assert.deepEqual(need, d.values, `${d.file} ${d.call}: placeholders of the phrase ${where.join(".")}`);
    }
  }
});

test("phrases with placeholders: <Phrase> has a slot or a value for every placeholder", () => {
  let checked = 0;
  for (const file of siteCode().filter((f) => f.endsWith(".astro"))) {
    const src = read(file);
    const map = bindings(src);
    for (const m of src.matchAll(/<Phrase\s+text=\{([^}]+)\}[^>]*?(\/?)>/g)) {
      const here = `${file}:${lineOf(src, m.index)} <Phrase text={${m[1]}}>`;
      const where = resolve(map, m[1].trim());
      assert.ok(where, `${here}: unknown which catalog the phrase is from`);
      const phrase = at(where);
      assert.equal(typeof phrase, "string", `${here}: the catalog has no phrase ${where.join(".")}`);
      const inner = src.slice(m.index, m[2] ? m.index + m[0].length : src.indexOf("</Phrase>", m.index));
      const slots = [...inner.matchAll(/\bslot="(\w+)"/g)].map((s) => s[1]);
      const valuesAt = inner.indexOf("values={{");
      const values = valuesAt < 0 ? [] : keysOfObject(inner, valuesAt + "values={".length);
      assert.deepEqual(
        [...new Set([...slots, ...values])].sort(),
        placeholders(phrase),
        `${here}: slots and values against the placeholders of the phrase «${phrase}»`,
      );
      checked++;
    }
  }
  assert.ok(checked >= 10, `<Phrase> checked: ${checked}`);
});

test("phrases with placeholders: the code parser sees nested templates, strings and shorthand keys", () => {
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
