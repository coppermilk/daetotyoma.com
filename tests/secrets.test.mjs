// Secrets and settings are one list (docs/SECRETS.md). Run: npm test.
// Code cannot read from the environment what is not in the list; the list cannot keep what code does not read; removed names
// do not come back; addresses, the link domain, profiles and the Telegram channel live only in data/links.json and are derived in shared/site.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RESOURCES } from "../functions/_lib/commands.mjs";
import * as site from "../shared/site.mjs";
import * as wakeShared from "../shared/wake.mjs";
import { TOKENS_VAR } from "../shared/wake.mjs";
import links from "../data/links.json" with { type: "json" };
import { render as renderLinksGen, TARGET as LINKS_GEN } from "../scripts/site-gen.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function walk(p, out = []) {
  const abs = path.join(root, p);
  if (!fs.existsSync(abs)) return out;
  if (fs.statSync(abs).isFile()) {
    out.push(p);
    return out;
  }
  for (const f of fs.readdirSync(abs)) {
    if (f === "node_modules" || f === "dist" || f.startsWith(".")) continue;
    walk(path.join(p, f), out);
  }
  return out;
}
const CODE = /\.(mjs|js|ts|astro)$/;
const sources = (...paths) => paths.flatMap((p) => walk(p)).filter((f) => CODE.test(f));

// Environment names the code reads: env.NAME, ctx.env.NAME, process.env.NAME, import.meta.env.NAME, env["NAME"]
function envNames(files) {
  const found = new Map();
  const add = (name, file) => found.set(name, [...(found.get(name) || []), file]);
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(/\benv\??\.([A-Z][A-Z0-9_]{1,})\b/g)) add(m[1], f);
    for (const m of text.matchAll(/\benv\[\s*["'`]([A-Z][A-Z0-9_]{1,})["'`]\s*\]/g)) add(m[1], f);
  }
  return found;
}

const COMPONENTS = {
  pages: { title: "Site", files: () => sources("functions") },
  go: { title: "Worker go", files: () => sources("workers/go/src") },
  social: { title: "Worker social", files: () => sources("workers/social/src") },
  build: { title: "Build", files: () => sources("src", "scripts", "astro.config.mjs") },
};

// What SECRETS.md lists by section: names from the first column of the tables
function registry() {
  const text = read("docs/SECRETS.md");
  const sections = {};
  let current = null;
  for (const line of text.split("\n")) {
    const h = line.match(/^## (.+)/);
    if (h) {
      current = h[1];
      sections[current] = [];
      continue;
    }
    if (!current || !line.startsWith("|")) continue;
    const first = line.split("|")[1] || "";
    for (const m of first.matchAll(/`([A-Z][A-Z0-9_]+(?:_<[^>]+>)?)`/g)) sections[current].push(m[1]);
  }
  return sections;
}
const SECTION = {
  pages: "Site (Cloudflare Pages: `functions/`)",
  go: "Worker go (`workers/go/`)",
  social: "Worker social (`workers/social/`)",
  build: "Build and scripts (`src/`, `scripts/`, `astro.config.mjs`)",
};

// No dynamic names: all role run tokens are one JSON file in the WAKE_TOKENS secret (shared/wake.mjs → parseTokens)

test("SECRETS.md: all four sections are in place and the document is not published on /developers/", () => {
  const reg = registry();
  for (const key of Object.keys(SECTION))
    assert.ok(reg[SECTION[key]]?.length, `docs/SECRETS.md has no section «${SECTION[key]}»`);
  assert.ok(
    !RESOURCES.some((r) => r.file === "docs/SECRETS.md"),
    "secret names are not named on public pages: SECRETS.md is not an MCP resource",
  );
});

for (const [key, comp] of Object.entries(COMPONENTS)) {
  test(`${comp.title}: everything the code reads from the environment is in SECRETS.md, and vice versa`, () => {
    const reg = new Set(registry()[SECTION[key]]);
    const used = envNames(comp.files());
    const missing = [...used.keys()].filter((n) => !reg.has(n));
    assert.deepEqual(
      missing,
      [],
      `the code reads them, but docs/SECRETS.md («${SECTION[key]}») does not list them: ${missing.map((n) => `${n} (${[...new Set(used.get(n))].join(", ")})`).join("; ")}`,
    );
    const unused = [...reg].filter((n) => !used.has(n) && !n.includes("<"));
    assert.deepEqual(
      unused,
      [],
      `listed in docs/SECRETS.md («${SECTION[key]}»), but the code does not read: ${unused.join(", ")}`,
    );
  });
}
test("role wake tokens are one secret WAKE_TOKENS of the go worker; no per-role secrets (WAKE_TOKEN_<ID>) anywhere", () => {
  assert.equal(TOKENS_VAR, "WAKE_TOKENS");
  assert.ok(registry()[SECTION.go].includes("WAKE_TOKENS"), "WAKE_TOKENS is in the go worker's registry");
  assert.ok(
    !Object.values(registry())
      .flat()
      .some((n) => n.startsWith("WAKE_TOKEN_")),
    "the registry has no WAKE_TOKEN_<ROLE ID> pattern",
  );
  assert.ok(!("tokenVar" in wakeShared), "tokenVar is gone: a per-role secret name is no longer built");
});

test("removed secrets and overrides are read nowhere in the code and are not in wrangler.toml", () => {
  const REMOVED = [
    "BOARD_KEY",
    "ROLE_WAKE",
    "API_TOKEN",
    "GO_API_TOKEN",
    "FEED_TOKEN",
    "SOCIAL_FEED_TOKEN",
    "YOUTUBE_API_KEY",
    "YOUTUBE_API_BASE",
    "YOUTUBE_CHANNEL",
    "YOUTUBE_PAGE",
    "YOUTUBE_FEED",
    "SOCIAL_FEED_URL",
    "TIKTOK_FEED_URL",
    "SITE_URL",
    "LINK_DOMAIN",
    "PASS_HOSTS",
    "PROFILES",
    "SELF_URL",
    "TELEGRAM_CHANNEL",
  ];
  const all = new Map();
  for (const comp of Object.values(COMPONENTS))
    for (const [n, fs_] of envNames(comp.files())) all.set(n, [...(all.get(n) || []), ...fs_]);
  for (const n of REMOVED)
    assert.ok(
      !all.has(n),
      `${n} is removed: code (${[...new Set(all.get(n) || [])].join(", ")}) reads it from the environment again`,
    );
  for (const f of ["workers/go/wrangler.toml", "workers/social/wrangler.toml"]) {
    const vars =
      read(f)
        .split(/^\[vars\]\s*$/m)[1]
        ?.split(/^\[/m)[0] || "";
    const names = [...vars.matchAll(/^([A-Z][A-Z0-9_]+)\s*=/gm)].map((m) => m[1]);
    for (const n of REMOVED) assert.ok(!names.includes(n), `${f}: [vars] contains ${n} again`);
  }
});

test("the workers' wrangler.toml variables are listed in SECRETS.md", () => {
  for (const [file, key] of [
    ["workers/go/wrangler.toml", "go"],
    ["workers/social/wrangler.toml", "social"],
  ]) {
    const vars =
      read(file)
        .split(/^\[vars\]\s*$/m)[1]
        ?.split(/^\[/m)[0] || "";
    const names = [...vars.matchAll(/^([A-Z][A-Z0-9_]+)\s*=/gm)].map((m) => m[1]);
    const reg = new Set(registry()[SECTION[key]]);
    for (const n of names) assert.ok(reg.has(n), `${file}: variable ${n} is not listed in docs/SECRETS.md`);
  }
});

test("shared/links.gen.mjs matches data/links.json (fix: npm run site)", () => {
  assert.equal(
    fs.readFileSync(LINKS_GEN, "utf8"),
    renderLinksGen(links),
    "shared/links.gen.mjs is stale: run npm run site and commit the file",
  );
});

test("nobody but tests reads JSON with an import attribute: the Pages Functions bundler (wrangler 3) does not understand it", () => {
  const bad = sources("functions", "workers", "shared", "src", "scripts", "astro.config.mjs").filter((f) =>
    /from\s+["'][^"']+\.json["']\s+(with|assert)\b/.test(read(f)),
  );
  assert.deepEqual(
    bad,
    [],
    "importing JSON with with/assert breaks the Pages Functions build: take the fields through shared/links.gen.mjs",
  );
});

test("shared/site.mjs derives everything from data/links.json, and the Astro site uses it", () => {
  assert.equal(site.LINK_DOMAIN, links.short_links.domain.toLowerCase());
  assert.equal(site.SITE_URL, `https://${links.short_links.domain}`);
  assert.equal(site.SOCIAL_URL, `https://social.${site.LINK_DOMAIN}`);
  assert.equal(site.LINKS_URL, `https://link.${site.LINK_DOMAIN}/`);
  assert.match(site.GO_URL, /^https:\/\/go\./);
  assert.equal(site.TELEGRAM_CHANNEL, "da_eto_tyoma");
  for (const name of ["tiktok", "telegram", "youtube", "instagram", "pinterest", "letterboxd"])
    assert.match(site.PROFILES[name] || "", /^https:\/\//, `profile ${name}`);
  assert.ok(Object.isFrozen(site.PROFILES));
  assert.match(read("astro.config.mjs"), /site:\s*SITE_URL/);
});

test("the Pinterest profile is the international www.pinterest.com, not a country subdomain (at., de., …; №242)", () => {
  assert.equal(new URL(site.PROFILES.pinterest).hostname, "www.pinterest.com");
});

test("site and worker addresses are not hard-coded: only shared/site.mjs and data/links.json", () => {
  const HOSTS = [
    /https:\/\/social\.daetotyoma\.com/,
    /https:\/\/go\.daetotyoma\.com/,
    /https:\/\/link\.daetotyoma\.com/,
  ];
  const files = sources("functions", "workers/go/src", "workers/social/src", "shared").filter(
    (f) => f !== "shared/site.mjs" && f !== "shared/links.gen.mjs",
  );
  const bad = [];
  for (const f of files) {
    const text = read(f)
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
    for (const re of HOSTS) if (re.test(text)) bad.push(`${f}: ${re.source}`);
  }
  assert.deepEqual(bad, [], "a hard-coded address — take it from shared/site.mjs");
});
