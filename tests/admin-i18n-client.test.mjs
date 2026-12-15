// The admin's client scripts speak from catalogs too (docs/ARCHITECTURE.md, phase 3, step M5): the areas named client* of
// shared/phrases/<language>/admin/ go to the browser as /admin/phrases.<language>.js (functions/_lib/client-phrases.mjs), and
// the scripts of public/admin/ and of the build's admin pages (the <script> of src/pages/admin/**/*.astro, bundled by Astro)
// read them with phrase("clientArea.key", params). This test keeps those areas whole (every key a
// script asks for exists, with the placeholders the call fills, and every phrase is asked for) and checks that the reader in
// the browser writes a phrase exactly as t() does on the server, in Russian and in the pseudo-locale.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { placeholders } from "../shared/i18n.mjs";
import { ADMIN, t, inLocale } from "../shared/phrases/admin.mjs";
import { PSEUDO } from "../shared/pseudo.mjs";
import {
  isClientArea,
  clientPhrases,
  clientPhrasesJs,
  phrasesVersion,
  phrasesSrc,
  phrasesResponse,
} from "../functions/_lib/client-phrases.mjs";
import { keysOfObject } from "./setup/source.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const walk = (dir) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

/** The client scripts: every script of public/admin/, the shell script included, and the build's admin pages, whose
 *  <script> Astro bundles into a file of its own. */
const scripts = () => [
  ...walk("public/admin").filter((f) => f.endsWith(".js")),
  ...walk("src/pages/admin").filter((f) => f.endsWith(".astro")),
];
const clientKeys = () =>
  Object.entries(ADMIN.ru)
    .filter(([area]) => isClientArea(area))
    .flatMap(([area, catalog]) => Object.keys(catalog).map((name) => `${area}.${name}`));
const phraseOf = (key) => {
  const dot = key.indexOf(".");
  return ADMIN.ru[key.slice(0, dot)]?.[key.slice(dot + 1)];
};
const formsOf = (p) => (typeof p === "string" ? [p] : Object.values(p));

test("client areas are only client…, and the shell has one", () => {
  assert.ok(isClientArea("client") && isClientArea("clientBoard"));
  assert.ok(!isClientArea("clients") && !isClientArea("nav") && !isClientArea("shell"));
  assert.ok(clientKeys().length > 10, "the shell script has its own words");
});

test("every phrase() in admin scripts is a client-area key, and the call passes exactly the phrase's substitutions", () => {
  let calls = 0;
  for (const file of scripts()) {
    const src = read(file);
    for (const m of src.matchAll(/\bphrase\(\s*"([a-z]\w*)\.([\w.-]+)"\s*(,\s*\{)?/g)) {
      calls++;
      const [, area, name, withValues] = m;
      const key = `${area}.${name}`;
      assert.ok(isClientArea(area), `${file}: phrase("${key}") — scripts read only client… areas`);
      const p = phraseOf(key);
      assert.ok(p !== undefined, `${file}: phrase("${key}") — no such key`);
      const wanted = [
        ...new Set([...formsOf(p).flatMap(placeholders), ...(typeof p === "string" ? [] : ["n"])]),
      ].sort();
      const given = withValues ? keysOfObject(src, m.index + m[0].length - 1) : [];
      assert.deepEqual(given, wanted, `${file}: phrase("${key}") — substitutions`);
    }
  }
  assert.ok(calls > 10, `${calls} phrase() calls found`);
});

test("every client phrase is used: the key is named in admin scripts", () => {
  const code = scripts().map(read).join("\n");
  for (const key of clientKeys()) assert.ok(code.includes(`"${key}"`), `${key}: no "${key}" in the scripts`);
});

/** Run the file /admin/phrases.<language>.js as a browser would and return its self.phrase. */
function browserPhrase(locale) {
  const self = {};
  vm.runInNewContext(clientPhrasesJs(locale), { self, Intl, Object, Math, Number, String });
  return self.phrase;
}
/** Values for a phrase: a word for each placeholder; for forms, n runs through the forms of the language. */
const samples = (p) => {
  const base = Object.fromEntries(
    formsOf(p)
      .flatMap(placeholders)
      .map((k) => [k, `«${k}»`]),
  );
  return typeof p === "string" ? [base] : [1, 3, 5, 21, 1234567].map((n) => ({ ...base, n }));
};

test("phrase() in the browser writes the phrase like t() on the server: in Russian and in the pseudo-locale", () => {
  for (const locale of ["ru", PSEUDO]) {
    const phrase = browserPhrase(locale);
    for (const key of clientKeys())
      for (const values of samples(phraseOf(key)))
        assert.equal(
          phrase(key, values),
          inLocale(locale, () => t(key, values)),
          `${locale}: ${key}`,
        );
  }
  const phrase = browserPhrase("ru");
  assert.equal(phrase("client.nope"), "client.nope", "missing key gives the key, not an exception");
  assert.equal(phrase("client.roleLabel", {}), ADMIN.ru.client.roleLabel, "missing value keeps the placeholder");
});

test("phrase file: one data line and a reader, markup cannot close the script", () => {
  const js = clientPhrasesJs("ru");
  assert.match(js, /^self\.ADMIN_PHRASES=\{/);
  assert.doesNotMatch(js, /<\/?script/i);
  assert.deepEqual(Object.keys(clientPhrases("ru")).sort(), clientKeys().sort());
  assert.equal(clientPhrases(PSEUDO)["client.close"], "[Zákrýtʹ]");
  assert.match(phrasesVersion(), /^[0-9a-f]{8}$/);
  assert.equal(phrasesSrc("ru"), `/admin/phrases.ru.js?v=${phrasesVersion()}`);
});

test("response of /admin/phrases.<locale>.js: admin locales, the pseudo-locale only where allowed; a versioned address is cached long", async () => {
  assert.equal(phrasesResponse("xx"), null);
  assert.equal(phrasesResponse(PSEUDO), null);
  const qps = phrasesResponse(PSEUDO, { pseudo: true });
  assert.ok(qps && (await qps.text()).includes("[Zákrýtʹ]"));
  const res = phrasesResponse("ru", { versioned: true });
  assert.equal(res.headers.get("Content-Type"), "text/javascript; charset=utf-8");
  assert.match(res.headers.get("Cache-Control"), /immutable/);
  assert.match(phrasesResponse("ru").headers.get("Cache-Control"), /max-age=300$/);
  assert.equal(await res.text(), clientPhrasesJs("ru"));
});
