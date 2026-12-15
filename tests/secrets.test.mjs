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
  pages: { title: "Сайт", files: () => sources("functions") },
  go: { title: "Воркер go", files: () => sources("workers/go/src") },
  social: { title: "Воркер social", files: () => sources("workers/social/src") },
  build: { title: "Сборка", files: () => sources("src", "scripts", "astro.config.mjs") },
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
  pages: "Сайт (Cloudflare Pages: `functions/`)",
  go: "Воркер go (`workers/go/`)",
  social: "Воркер social (`workers/social/`)",
  build: "Сборка и скрипты (`src/`, `scripts/`, `astro.config.mjs`)",
};

// No dynamic names: all role run tokens are one JSON file in the WAKE_TOKENS secret (shared/wake.mjs → parseTokens)

test("SECRETS.md: все четыре раздела на месте и документ не публикуется на /developers/", () => {
  const reg = registry();
  for (const key of Object.keys(SECTION))
    assert.ok(reg[SECTION[key]]?.length, `в docs/SECRETS.md нет раздела «${SECTION[key]}»`);
  assert.ok(
    !RESOURCES.some((r) => r.file === "docs/SECRETS.md"),
    "имена секретов на публичных страницах не называем: SECRETS.md не ресурс MCP",
  );
});

for (const [key, comp] of Object.entries(COMPONENTS)) {
  test(`${comp.title}: всё, что код читает из окружения, записано в SECRETS.md, и наоборот`, () => {
    const reg = new Set(registry()[SECTION[key]]);
    const used = envNames(comp.files());
    const missing = [...used.keys()].filter((n) => !reg.has(n));
    assert.deepEqual(
      missing,
      [],
      `код читает, а в docs/SECRETS.md («${SECTION[key]}») их нет: ${missing.map((n) => `${n} (${[...new Set(used.get(n))].join(", ")})`).join("; ")}`,
    );
    const unused = [...reg].filter((n) => !used.has(n) && !n.includes("<"));
    assert.deepEqual(
      unused,
      [],
      `в docs/SECRETS.md («${SECTION[key]}») записано, а код не читает: ${unused.join(", ")}`,
    );
  });
}
test("токены запуска ролей — один секрет WAKE_TOKENS воркера go; секретов по роли (WAKE_TOKEN_<ID>) нет нигде", () => {
  assert.equal(TOKENS_VAR, "WAKE_TOKENS");
  assert.ok(registry()[SECTION.go].includes("WAKE_TOKENS"), "WAKE_TOKENS есть в реестре воркера go");
  assert.ok(
    !Object.values(registry())
      .flat()
      .some((n) => n.startsWith("WAKE_TOKEN_")),
    "в реестре нет шаблона WAKE_TOKEN_<ID РОЛИ>",
  );
  assert.ok(!("tokenVar" in wakeShared), "tokenVar убран: имя секрета на роль больше не строится");
});

test("убранные секреты и подмены не читаются нигде в коде и не стоят в wrangler.toml", () => {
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
      `${n} убран: код (${[...new Set(all.get(n) || [])].join(", ")}) его снова читает из окружения`,
    );
  for (const f of ["workers/go/wrangler.toml", "workers/social/wrangler.toml"]) {
    const vars =
      read(f)
        .split(/^\[vars\]\s*$/m)[1]
        ?.split(/^\[/m)[0] || "";
    const names = [...vars.matchAll(/^([A-Z][A-Z0-9_]+)\s*=/gm)].map((m) => m[1]);
    for (const n of REMOVED) assert.ok(!names.includes(n), `${f}: [vars] снова содержит ${n}`);
  }
});

test("переменные wrangler.toml воркеров записаны в SECRETS.md", () => {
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
    for (const n of names) assert.ok(reg.has(n), `${file}: переменная ${n} не записана в docs/SECRETS.md`);
  }
});

test("shared/links.gen.mjs не разошёлся с data/links.json (лечится: npm run site)", () => {
  assert.equal(
    fs.readFileSync(LINKS_GEN, "utf8"),
    renderLinksGen(links),
    "shared/links.gen.mjs устарел: выполните npm run site и закоммитьте файл",
  );
});

test("JSON с атрибутом импорта не читает никто, кроме тестов: сборщик Pages Functions (wrangler 3) его не понимает", () => {
  const bad = sources("functions", "workers", "shared", "src", "scripts", "astro.config.mjs").filter((f) =>
    /from\s+["'][^"']+\.json["']\s+(with|assert)\b/.test(read(f)),
  );
  assert.deepEqual(
    bad,
    [],
    "импорт JSON с with/assert ломает сборку Pages Functions: берите поля через shared/links.gen.mjs",
  );
});

test("shared/site.mjs выводит всё из data/links.json, а сайт Astro использует его", () => {
  assert.equal(site.LINK_DOMAIN, links.short_links.domain.toLowerCase());
  assert.equal(site.SITE_URL, `https://${links.short_links.domain}`);
  assert.equal(site.SOCIAL_URL, `https://social.${site.LINK_DOMAIN}`);
  assert.equal(site.LINKS_URL, `https://link.${site.LINK_DOMAIN}/`);
  assert.match(site.GO_URL, /^https:\/\/go\./);
  assert.equal(site.TELEGRAM_CHANNEL, "da_eto_tyoma");
  for (const name of ["tiktok", "telegram", "youtube", "instagram", "pinterest", "letterboxd"])
    assert.match(site.PROFILES[name] || "", /^https:\/\//, `профиль ${name}`);
  assert.ok(Object.isFrozen(site.PROFILES));
  assert.match(read("astro.config.mjs"), /site:\s*SITE_URL/);
});

test("профиль Pinterest — международный www.pinterest.com, не страновой поддомен (at., de., …; №242)", () => {
  assert.equal(new URL(site.PROFILES.pinterest).hostname, "www.pinterest.com");
});

test("адреса сайта и воркеров не записаны руками в коде: только shared/site.mjs и data/links.json", () => {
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
  assert.deepEqual(bad, [], "адрес записан руками — берите из shared/site.mjs");
});
