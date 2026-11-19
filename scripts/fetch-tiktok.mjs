#!/usr/bin/env node
// Шаг сборки (запускается сам как "prebuild" перед `astro build`, на Cloudflare Pages и локально).
// Берёт ролики у воркера https://tiktok.daetotyoma.com/feed.json, собирает подборки по
// tiktok-rules.json, кладёт webp-обложки в public/images/tiktok/ и данные в src/data/tiktok.json.
// Страницы читают результат через src/lib/tiktok.ts.
// Сборку никогда не валит: если воркер недоступен, остаются прошлые данные.

import fs from "node:fs/promises";
import path from "node:path";
import { buildData } from "./lib/tiktok-feed.mjs";

// Лента: общий воркер social.daetotyoma.com; пока TikTok там не подключён — прежний воркер tiktok.daetotyoma.com
const FEED_URLS = process.env.TIKTOK_FEED_URL ? [process.env.TIKTOK_FEED_URL] : ["https://social.daetotyoma.com/tiktok/feed.json"];
// Если ленты воркера закрыты секретом FEED_TOKEN, тот же токен лежит в переменной сборки SOCIAL_FEED_TOKEN
const FEED_HEADERS = process.env.SOCIAL_FEED_TOKEN ? { Authorization: `Bearer ${process.env.SOCIAL_FEED_TOKEN}` } : {};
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

async function fetchFeed() {
  const errors = [];
  for (const url of FEED_URLS) {
    try {
      const res = await fetch(url, { headers: FEED_HEADERS, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`ответил ${res.status}`);
      const feed = await res.json();
      if (!Array.isArray(feed.videos)) throw new Error("в ответе нет videos");
      log(`лента: ${url}`);
      return feed;
    } catch (err) {
      errors.push(`${new URL(url).host}: ${err.message}`);
    }
  }
  throw new Error(errors.join("; "));
}

try {
  const feed = await fetchFeed();
  {
    const rules = JSON.parse(await fs.readFile(RULES, "utf8"));
    const data = await buildData(feed, rules, { coversDir: COVERS_DIR, coversUrl: COVERS_URL, width: 760, quality: 75, log, warn });
    await fs.mkdir(path.dirname(DATA_OUT), { recursive: true });
    await fs.writeFile(DATA_OUT, JSON.stringify(data, null, 2));
    log(`роликов ${data.videos.length}, данные от ${data.fetched_at}`);
  }
} catch (err) {
  await keepOld(err.message);
}
