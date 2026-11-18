#!/usr/bin/env node
// Шаг сборки на Cloudflare Pages (запускается сам как "prebuild" перед `astro build`).
// Берёт ролики у воркера https://tiktok.daetotyoma.com/feed.json, собирает подборки по
// tiktok-rules.json, кладёт webp-обложки в public/images/tiktok/ и данные в src/data/tiktok.json.
// Формат данных тот же, что делал плагин Netlify, — страницы менять не нужно.
// Сборку никогда не валит: если воркер недоступен, остаются прошлые данные.

import fs from "node:fs/promises";
import path from "node:path";
import { buildData } from "../netlify/plugins/tiktok/lib.js";

const FEED_URL = process.env.TIKTOK_FEED_URL || "https://tiktok.daetotyoma.com/feed.json";
const DATA_OUT = path.resolve("src/data/tiktok.json");
const COVERS_DIR = path.resolve("public/images/tiktok");
const COVERS_URL = "/images/tiktok";
const RULES = path.resolve("tiktok-rules.json");

const log = (...a) => console.log("[tiktok]", ...a);
const warn = (...a) => console.warn("[tiktok] ⚠️", ...a);

async function keepOld(reason) {
  warn(`${reason} — оставляю прошлые данные`);
  try {
    await fs.access(DATA_OUT);
  } catch {
    await fs.mkdir(path.dirname(DATA_OUT), { recursive: true });
    await fs.writeFile(DATA_OUT, JSON.stringify({ fetched_at: null, user: null, totals: { views: 0, likes: 0 }, collections: [], videos: [] }, null, 2));
  }
}

try {
  const res = await fetch(FEED_URL, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    await keepOld(`воркер ответил ${res.status}`);
  } else {
    const feed = await res.json();
    const rules = JSON.parse(await fs.readFile(RULES, "utf8"));
    const data = await buildData(feed, rules, { coversDir: COVERS_DIR, coversUrl: COVERS_URL, width: 760, quality: 75, log, warn });
    await fs.mkdir(path.dirname(DATA_OUT), { recursive: true });
    await fs.writeFile(DATA_OUT, JSON.stringify(data, null, 2));
    log(`роликов ${data.videos.length}, данные от ${data.fetched_at}`);
  }
} catch (err) {
  await keepOld(err.message);
}
