#!/usr/bin/env node
/**
 * Собирает docs/TODO.md из собранного сайта (dist/): все [скобки] и пустые фото-слоты по страницам.
 *
 *   npm run build && npm run todo
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pieces } from "../shared/i18n.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
if (!fs.existsSync(dist)) {
  console.error("Нет папки dist/ — сначала npm run build");
  process.exit(1);
}

const ROUTES = [
  "/",
  "/content/",
  "/backstage/",
  "/collabs/",
  "/premieres/",
  "/events/",
  "/links/",
  "/acting/",
  "/contact/",
  "/donate/",
  "/privacy/",
  "/terms/",
  "/impressum/",
];
// Where the text of a page is edited: its phrases live in a catalog (src/i18n/ru/<area>.json), the template holds keys.
const AREA = {
  "/": "home",
  "/content/": "content",
  "/backstage/": "backstage",
  "/collabs/": "collabs",
  "/premieres/": "premieres",
  "/events/": "events",
  "/links/": "links",
  "/acting/": "acting",
  "/contact/": "contact",
  "/donate/": "donate",
  "/privacy/": "privacy",
  "/terms/": "terms",
  "/impressum/": "impressum",
};
const NOTE = {
  "/content/": "ролики из TikTok и YouTube сами, ручной список — data/videos.json",
  "/donate/": "ссылка Revolut и тексты — data/links.json, donate",
  "/privacy/": "почта из data/links.json",
  "/terms/": "почта из data/links.json",
  "/impressum/": "почта из data/links.json",
};
const sourceOf = (route) => `src/i18n/ru/${AREA[route]}.json${NOTE[route] ? ` (${NOTE[route]})` : ""}`;

// Empty photo slots are found in the built pages by the phrases the slot is rendered with — taken from the catalog, so an
// edit of a phrase does not blind this script.
const chrome = JSON.parse(fs.readFileSync(path.join(root, "src/i18n/ru/chrome.json"), "utf8"));
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A phrase as a pattern: its text literally, each {placeholder} replaced by the given group. */
const pattern = (phrase, groups) =>
  pieces(phrase)
    .map((piece) => (typeof piece === "string" ? literal(piece) : groups[piece.name]))
    .join("");
const SLOT = new RegExp(
  `<div role="img" aria-label="${pattern(chrome.photo.slot, { label: '([^"]+)' })}"[^>]*>([\\s\\S]*?)</div>`,
  "g",
);
const IMMICH = new RegExp(pattern(chrome.photo.immich, { n: "(\\d+)" }));

const decode = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
const text = (html) =>
  decode(html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");

const pages = [];
for (const route of ROUTES) {
  const file = path.join(dist, route, "index.html");
  if (!fs.existsSync(file)) continue;
  const html = fs.readFileSync(file, "utf8");
  const title = decode((html.match(/<title>(.*?)<\/title>/) || [, route])[1]).replace(/ — Тёма \(da_eto_tyoma\)$/, "");
  const body = html.replace(/[\s\S]*<main[^>]*>/, "").replace(/<footer[\s\S]*$/, "");
  const brackets = new Map();
  for (const m of text(body).matchAll(/\[[^\]]+\]/g)) brackets.set(m[0], (brackets.get(m[0]) || 0) + 1);
  const slots = [];
  for (const m of body.matchAll(SLOT)) {
    const immich = (m[2].match(IMMICH) || [])[1];
    slots.push({ label: decode(m[1]), immich: immich ? Number(immich) : null });
  }
  pages.push({ route, title, brackets, slots, source: sourceOf(route) });
}

const totalBrackets = pages.reduce((n, p) => n + [...p.brackets.values()].reduce((a, b) => a + b, 0), 0);
const totalSlots = pages.reduce((n, p) => n + p.slots.length, 0);
const linksJson = JSON.parse(fs.readFileSync(path.join(root, "data", "links.json"), "utf8"));
const youtubeNote =
  linksJson.youtube?.channel_id || linksJson.youtube?.url
    ? ""
    : "- **YouTube** — `data/links.json`, поле `youtube.channel_id` (id канала вида UC…) и `youtube.url`. Пока пусто, блок «Длинные видео» на «Контенте» скрыт.\n";

let md = `# Что осталось заполнить

Файл собран командой \`npm run todo\` из готового сайта. После правок на страницах запустите её снова — руками не править.

Всего мест в скобках: ${totalBrackets}. Пустых фото-слотов: ${totalSlots}.

## Коротко

- **Тексты в [скобках]** — список по страницам ниже; где править, указано у каждой страницы.
- **Фото** — положите файл в \`assets/photos/\` и впишите путь в поле \`src\` нужного \`<PhotoSlot>\` (например \`src="assets/photos/snape.jpg"\`). Номер запроса Immich у каждого слота — запрос из \`scripts/immich.mjs\` (\`npm run immich\`).
- **Кадры из альбома Immich** — на страницах стоят превью с экрана (до 1150 px); \`npm run immich -- pull-album\` скачает их заново в лучшем качестве по списку \`data/photos.json\`.
- **Превью ссылки (OG)** — сейчас \`public/og.jpg\` собрана из логотипа (\`npm run og\`); когда будет настоящая картинка — заменить файл.
- **Фавикон и иконки** — сейчас маска из логотипа (\`npm run icons\`).
${youtubeNote}- **Раз в квартал** — цифры TikTok Studio в \`data/audience.json\` (возраст, пол, страны зрителей; главная и «Коллаборации»).

## Скобки по страницам
`;
for (const p of pages) {
  if (!p.brackets.size) continue;
  md += `\n### ${p.title} (\`${p.route}\`) — ${p.source}\n`;
  for (const [t, n] of p.brackets) md += `- ${t}${n > 1 ? ` × ${n}` : ""}\n`;
}
md += `\n## Пустые фото-слоты\n`;
for (const p of pages) {
  if (!p.slots.length) continue;
  md += `\n### ${p.title} (\`${p.route}\`) — ${p.slots.length}\n`;
  for (const s of p.slots) md += `- ${s.label}${s.immich ? ` — Immich №${s.immich}` : ""}\n`;
}

const out = path.join(root, "docs", "TODO.md");
fs.writeFileSync(out, md);
console.log(
  `Готово: docs/TODO.md — ${totalBrackets} мест в скобках, ${totalSlots} пустых слотов на ${pages.length} страницах`,
);
