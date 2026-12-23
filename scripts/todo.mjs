#!/usr/bin/env node
/**
 * Builds docs/TODO.md from the built site (dist/): every [bracket] and empty photo slot, by page.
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
  console.error("No dist/ folder: run npm run build first");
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
  "/content/": "videos from TikTok and YouTube come by themselves, the manual list is data/videos.json",
  "/donate/": "the Revolut link and texts are in data/links.json, donate",
  "/privacy/": "email from data/links.json",
  "/terms/": "email from data/links.json",
  "/impressum/": "email from data/links.json",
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
    : "- **YouTube** — `data/links.json`, the `youtube.channel_id` field (a channel id like UC…) and `youtube.url`. While they are empty, the «Длинные видео» (Long videos) block on «Контент» (Content) is hidden.\n";

let md = `# What is left to fill in

This file is built by \`npm run todo\` from the built site. After editing the pages run it again; do not edit by hand.

Bracket places in total: ${totalBrackets}. Empty photo slots: ${totalSlots}.

## In short

- **Texts in [brackets]** — the list by page is below; where to edit is given for each page.
- **Photos** — put the file into \`assets/photos/\` and write its path into the \`src\` field of the right \`<PhotoSlot>\` (for example \`src="assets/photos/snape.jpg"\`). The Immich query number of each slot is a query from \`scripts/immich.mjs\` (\`npm run immich\`).
- **Frames from the Immich album** — the pages carry screen previews (up to 1150 px); \`npm run immich -- pull-album\` downloads them again in better quality by the list in \`data/photos.json\`.
- **Link preview (OG)** — \`public/og.jpg\` is currently built from the logo (\`npm run og\`); when there is a real picture, replace the file.
- **Favicon and icons** — currently a mask from the logo (\`npm run icons\`).
${youtubeNote}- **Once a quarter** — the TikTok Studio numbers in \`data/audience.json\` (age, gender, viewers' countries; the home page and «Коллаборации» (Collaborations)).

## Brackets by page
`;
for (const p of pages) {
  if (!p.brackets.size) continue;
  md += `\n### ${p.title} (\`${p.route}\`) — ${p.source}\n`;
  for (const [t, n] of p.brackets) md += `- ${t}${n > 1 ? ` × ${n}` : ""}\n`;
}
md += `\n## Empty photo slots\n`;
for (const p of pages) {
  if (!p.slots.length) continue;
  md += `\n### ${p.title} (\`${p.route}\`) — ${p.slots.length}\n`;
  for (const s of p.slots) md += `- ${s.label}${s.immich ? ` — Immich №${s.immich}` : ""}\n`;
}

const out = path.join(root, "docs", "TODO.md");
fs.writeFileSync(out, md);
console.log(`Done: docs/TODO.md: ${totalBrackets} bracket places, ${totalSlots} empty slots on ${pages.length} pages`);
