#!/usr/bin/env node
/**
 * Снимок HTML всех страниц админки на демо-данных — для шага М5 (docs/ARCHITECTURE.md): перенос фразы в каталог — не правка,
 * русский HTML до и после совпадает байт в байт.
 *
 *   node scripts/admin-snapshot.mjs --out /tmp/a            страницы предпросмотра по-русски → /tmp/a/<ключ>.html
 *   node scripts/admin-snapshot.mjs --out /tmp/q --lang qps  то же на псевдоязыке (транслитерация, shared/phrases/admin.mjs)
 *   diff -r /tmp/before /tmp/after                          что изменилось
 *
 * Чтобы два прогона одного кода совпадали, часы и случайность застывают (scripts/lib/frozen-time.mjs). Страницы сборки (dist/) снимаются, если есть dist/; номера версий файлов стилей и скриптов (?v=…) — как в коде.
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
