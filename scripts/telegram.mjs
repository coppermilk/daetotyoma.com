#!/usr/bin/env node
/**
 * Export of the public Telegram channel's posts via the web version t.me/s/<channel> (no keys or sign-in).
 *
 *   npm run telegram                 all posts → data/telegram.json and docs/TELEGRAM.md (summary by month, events marked)
 *   npm run telegram -- --photos     also the posts' photos → .telegram/photos/<id>-<n>.jpg (folder in .gitignore)
 *   npm run telegram -- --limit 100  no deeper than 100 posts
 *
 * The channel comes from data/links.json (the telegram field). The web version gives ~20 posts per page, older ones are
 * requested with ?before=<id of the earliest post on the page>, the script walks back to the first post.
 * Needs access to t.me (for photos also cdn*.telesco.pe). In a Claude cloud session run with NODE_USE_ENV_PROXY=1.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseTelegramPage } from "../workers/social/src/lib.mjs";
import { dateFormat } from "../shared/i18n.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const links = JSON.parse(fs.readFileSync(path.join(root, "data", "links.json"), "utf8"));
const channel = (links.telegram || "").replace(/^https?:\/\/t\.me\//, "").replace(/\/.*$/, "");
if (!channel) {
  console.error("В data/links.json нет ссылки на канал (поле telegram).");
  process.exit(1);
}

const args = process.argv.slice(2);
const wantPhotos = args.includes("--photos");
const limit = Number(args[args.indexOf("--limit") + 1]) || Infinity;
const BASE = process.env.TELEGRAM_BASE || "https://t.me";

// Page parsing is shared with the social worker (workers/social/src/lib.mjs) so that the rule lives in one place
export function parsePage(html) {
  const { posts, more } = parseTelegramPage(html, channel);
  return { posts, more };
}

async function fetchPage(url) {
  const res = await fetch(url, { headers: { "accept-language": "ru,en;q=0.8" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return res.text();
}

const all = new Map();
let url = `${BASE}/s/${channel}`;
while (url && all.size < limit) {
  const { posts, more } = parsePage(await fetchPage(url));
  let added = 0;
  for (const p of posts)
    if (!all.has(p.id)) {
      all.set(p.id, p);
      added++;
    }
  process.stdout.write(`  ${all.size} постов\r`);
  if (!added) break;
  const oldest = Math.min(...posts.map((p) => p.id));
  url = more ? (more.startsWith("http") ? more : BASE + more) : `${BASE}/s/${channel}?before=${oldest}`;
}
const posts = [...all.values()].sort((a, b) => b.id - a.id);
console.log(`\nВсего постов: ${posts.length}`);

fs.writeFileSync(
  path.join(root, "data", "telegram.json"),
  JSON.stringify({ channel, fetched: new Date().toISOString(), posts }, null, 1) + "\n",
);

if (wantPhotos) {
  const dir = path.join(root, ".telegram", "photos");
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const p of posts) {
    for (let i = 0; i < p.photos.length; i++) {
      const file = path.join(dir, `${p.id}-${i + 1}.jpg`);
      if (fs.existsSync(file)) continue;
      try {
        const res = await fetch(p.photos[i], { signal: AbortSignal.timeout(20_000) });
        if (res.ok) {
          fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
          n++;
        }
      } catch (e) {
        console.warn(`  фото ${p.id}: ${e.message}`);
      }
    }
  }
  console.log(`Фото скачано: ${n} → .telegram/photos/`);
}

// Summary: by month, posts about events marked
const EVENT =
  /показ|премьер|фест|косплей|конвент|встреч|хеллоуин|хэллоуин|выступ|кинотеатр|кинозал|билет|сцен|ярмарк|вечеринк|афиш|мероприят|comic ?con|фестивал/i;
const MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];
const byMonth = new Map();
for (const p of posts) {
  const d = new Date(p.date);
  const key = isNaN(d) ? "без даты" : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  if (!byMonth.has(key)) byMonth.set(key, []);
  byMonth.get(key).push(p);
}
let md = `# Посты канала «${links.telegram_name ?? channel}»\n\nВыгружено ${dateFormat().format(new Date())} из t.me/s/${channel}: ${posts.length} постов. Пометка «событие» ставится по словам в тексте (показ, фест, косплей, встреча, Хеллоуин…), её стоит проверить глазами. Исходные данные в \`data/telegram.json\`.\n`;
const events = posts.filter((p) => EVENT.test(p.text));
md += `\n## Похоже на события (${events.length})\n\n`;
for (const p of events)
  md += `- ${p.date.slice(0, 10)} · [${p.id}](${p.url})${p.photos.length ? ` · фото: ${p.photos.length}` : ""} — ${p.text.replace(/\s+/g, " ").slice(0, 220)}\n`;
md += `\n## Все посты по месяцам\n`;
for (const [month, list] of byMonth) {
  md += `\n### ${month} (${list.length})\n\n`;
  for (const p of list)
    md += `- ${p.date.slice(0, 10)} · [${p.id}](${p.url})${EVENT.test(p.text) ? " · **событие**" : ""}${p.photos.length ? ` · фото: ${p.photos.length}` : ""}${p.video ? " · видео" : ""} — ${p.text.replace(/\s+/g, " ").slice(0, 160) || "(без текста)"}\n`;
}
fs.writeFileSync(path.join(root, "docs", "TELEGRAM.md"), md);
console.log(`Сводка: docs/TELEGRAM.md (похоже на события: ${events.length})`);
