// Secret names from docs/SECRETS.md are not named on the public /developers/ (AGENTS.md, rule 9). The source documents stay whole;
// the build hides the names while rendering (src/lib/docs.ts: hidePublicNames). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { COMMANDS, RESOURCES, PROMPTS } from "../functions/_lib/commands.mjs";
import { HIDDEN, countNames, namesHider, secretNames } from "../shared/secret-names.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => fs.readFileSync(root + p, "utf8");
const names = secretNames(read("docs/SECRETS.md"));
const hide = namesHider(names);

test("the name list is read from every table of docs/SECRETS.md", () => {
  for (const n of [
    "DASHBOARD_PASSWORD",
    "GITHUB_TOKEN",
    "CF_API_TOKEN",
    "ADMIN_SESSION_KEY",
    "WAKE_TOKENS",
    "ADMIN_KV",
  ]) {
    assert.ok(names.includes(n), `${n} is missing from the parsed list`);
  }
  assert.ok(names.length >= 60, `only ${names.length} names parsed`);
});

test("the hider replaces whole names only", () => {
  assert.equal(hide("set DASHBOARD_PASSWORD and GITHUB_TOKEN"), `set ${HIDDEN} and ${HIDDEN}`);
  assert.equal(hide("<code>DEV=1</code>"), `<code>${HIDDEN}=1</code>`);
  assert.equal(hide("PROFILES, MY_ASSETS, dashboard_password"), "PROFILES, MY_ASSETS, dashboard_password");
});

test("the public documents and the registry text, as they go to /developers/, name no secret", () => {
  const pub = RESOURCES.filter((r) => !r.internal);
  assert.ok(pub.length > 0);
  const texts = [
    ...pub.map((r) => [r.file, read(r.file)]),
    ...pub.map((r) => [`${r.uri} title`, `${r.title} ${r.description}`]),
    ...COMMANDS.map((c) => [
      `command ${c.name}`,
      `${c.title} ${c.description} ${Object.keys(c.input?.properties || {}).join(", ")}`,
    ]),
    ...PROMPTS.map((p) => [`prompt ${p.name}`, `${p.title} ${p.description}`]),
  ];
  const left = texts
    .map(([where, text]) => [where, countNames(names, hide(text))])
    .filter(([, found]) => Object.keys(found).length);
  assert.deepEqual(left, [], `secret names would reach /developers/: ${JSON.stringify(left)}`);
});

test("the page template hides names in the registry table and the mirror hides them in documents", () => {
  const docs = read("src/lib/docs.ts");
  assert.match(
    docs,
    /part === "public"[\s\S]*hidePublicNames\(doc\.html\)/,
    "mirrorDocs('public') must hide names in the HTML",
  );
  assert.match(docs, /hidePublicNames\(t\.text\)/, "the table of contents must hide names too");
  const page = read("src/pages/developers.astro");
  for (const field of ["c.title", "c.description", "r.title", "r.description", "p.title", "p.description"]) {
    assert.ok(page.includes(`hide(${field})`), `developers.astro prints ${field} without hide()`);
  }
});

test(
  "the built /developers/, when there is a build, names no secret",
  { skip: !fs.existsSync(root + "dist/developers/index.html") },
  () => {
    const found = countNames(names, read("dist/developers/index.html"));
    assert.deepEqual(found, {}, `dist/developers/index.html names secrets: ${JSON.stringify(found)}`);
  },
);
