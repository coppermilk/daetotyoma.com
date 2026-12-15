#!/usr/bin/env node
/**
 * HTML snapshot of every admin page on demo data — for step M5 (docs/ARCHITECTURE.md): moving a phrase to a catalog is
 * not an edit, the Russian HTML before and after matches byte for byte.
 *
 *   node scripts/admin-snapshot.mjs --out /tmp/a            preview pages in Russian → /tmp/a/<key>.html
 *   node scripts/admin-snapshot.mjs --out /tmp/q --lang qps  the same in the pseudo-locale (transliteration, shared/phrases/admin.mjs)
 *   diff -r /tmp/before /tmp/after                          what changed
 *
 * So that two runs of the same code match, the clock and randomness are frozen (scripts/lib/frozen-time.mjs). Build
 * pages (dist/) are captured if dist/ exists; version numbers of style and script files (?v=…) are as in the code.
 */
import fs from "node:fs";
import path from "node:path";
import { freezeTime } from "./lib/frozen-time.mjs";

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return fallback;
  return argv[i].includes("=") ? argv[i].slice(name.length + 3) : argv[i + 1];
};
const out = arg("out");
const lang = arg("lang", "");
if (!out) {
  console.error("нужен --out <папка>");
  process.exit(2);
}

freezeTime();

const { startPreview } = await import("./admin-preview.mjs");
const preview = await startPreview({ port: 0, pseudo: lang === "qps" });
fs.mkdirSync(out, { recursive: true });
const keys = [];
try {
  for (const p of preview.pages) {
    const url = new URL(preview.base + p.path);
    if (lang) url.searchParams.set("lang", lang);
    const res = await fetch(url, { redirect: "manual", headers: { Accept: "text/html,application/xhtml+xml" } }); // as a browser asks: the board answers an Accept without HTML with JSON
    const body = (await res.text()).replaceAll(preview.base, "http://preview"); // the port is new on every run
    fs.writeFileSync(path.join(out, `${p.key}.html`), `<!-- ${res.status} ${p.path} -->\n${body}`);
    keys.push(p.key);
  }
} finally {
  await preview.close();
}
console.log(`[admin-snapshot] ${keys.length} страниц${lang ? ` (${lang})` : ""} → ${out}`);
for (const w of preview.warnings) console.log(`  - ${w}`);
