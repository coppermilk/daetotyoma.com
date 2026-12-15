#!/usr/bin/env node
/**
 * Recount the step M5 measures (docs/ARCHITECTURE.md, «М5, начало») and write them to the tables of
 * tests/admin-i18n.test.mjs:
 *   tests/fixtures/admin-russian-left.json — lines with Russian text in the admin code, per file;
 *   tests/fixtures/admin-pseudo-left.json  — distinct Russian words from code on each preview page in the pseudo-locale.
 *
 *   node scripts/admin-i18n-left.mjs           write, if no number grew (otherwise a list and exit code 1, files untouched)
 *   node scripts/admin-i18n-left.mjs --check   only compare
 *
 * Counts the same way as the test: the same files, the same pages, frozen clock, preview without a build, the same
 * database and network guards.
 */
import "../tests/setup/d1-guard.mjs";
import "../tests/setup/no-network.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freezeTime } from "./lib/frozen-time.mjs";
import { adminFiles, russianLines, codeWords } from "./lib/admin-i18n.mjs";
import { PSEUDO } from "../shared/pseudo.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CODE = path.join(ROOT, "tests/fixtures/admin-russian-left.json"),
  PAGES = path.join(ROOT, "tests/fixtures/admin-pseudo-left.json");
const check = process.argv.includes("--check");

const code = Object.fromEntries(
  adminFiles(ROOT)
    .map((f) => [f, russianLines(fs.readFileSync(path.join(ROOT, f), "utf8"))])
    .filter(([, n]) => n > 0),
);

freezeTime();
const { startPreview } = await import("./admin-preview.mjs");
const preview = await startPreview({ port: 0, pseudo: true, build: false });
const pages = {};
try {
  for (const p of preview.pages) {
    const url = new URL(preview.base + p.path);
    url.searchParams.set("lang", PSEUDO);
    const res = await fetch(url, { redirect: "manual", headers: { Accept: "text/html" } });
    pages[p.key] = codeWords(await res.text(), url.searchParams.get("q") || "").size;
  }
} finally {
  await preview.close();
}

const was = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const grew = [];
for (const [table, now, before] of [
  ["код", code, was(CODE)],
  ["страницы", pages, was(PAGES)],
])
  for (const [k, n] of Object.entries(now))
    if (n > (before[k] ?? 0)) grew.push(`${table}: ${k} ${before[k] ?? 0} → ${n}`);
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
console.log(
  `[admin-i18n-left] код: ${sum(code)} строк в ${Object.keys(code).length} файлах (было ${sum(was(CODE))}); страницы: ${sum(pages)} слов (было ${sum(was(PAGES))})`,
);
if (grew.length) {
  console.error(`Выросло — слово должно прийти из каталога, таблицы не тронуты:\n  ${grew.join("\n  ")}`);
  process.exit(1);
}
if (!check) {
  fs.writeFileSync(CODE, `${JSON.stringify(code, null, 2)}\n`);
  fs.writeFileSync(PAGES, `${JSON.stringify(pages, null, 2)}\n`);
}
