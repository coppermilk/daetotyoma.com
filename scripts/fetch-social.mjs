#!/usr/bin/env node
// Шаг сборки (prebuild): ленты Instagram, Pinterest и YouTube от воркера social.daetotyoma.com → src/data/instagram.json,
// src/data/pinterest.json и src/data/youtube.json; картинки пинов скачиваются в public/images/pinterest/<id>.webp (у Pinterest
// ссылки на картинки временные). Сборку никогда не валит: если воркер недоступен, остаются прошлые данные.
// Адрес воркера можно подменить переменной SOCIAL_FEED_URL. Что с этими данными делать на страницах — см. docs/SOCIAL.md.

import fs from "node:fs/promises";
import path from "node:path";

const BASE = (process.env.SOCIAL_FEED_URL || "https://social.daetotyoma.com").replace(/\/$/, "");
// Если ленты воркера закрыты секретом FEED_TOKEN, тот же токен лежит в переменной сборки SOCIAL_FEED_TOKEN
const FEED_HEADERS = process.env.SOCIAL_FEED_TOKEN ? { Authorization: `Bearer ${process.env.SOCIAL_FEED_TOKEN}` } : {};
const DATA_DIR = path.resolve("src/data");
const PIN_DIR = path.resolve("public/images/pinterest");
const PIN_URL = "/images/pinterest";
const PIN_WIDTH = 1200;
const PIN_QUALITY = 78;
const PIN_MAX_DOWNLOADS = 300;
const IG_DIR = path.resolve("public/images/instagram");
const IG_URL = "/images/instagram";
const IG_WIDTH = 760;        // постер плеера 9:16 до 367px → хватит и на экраны 2x
const IG_MAX_DOWNLOADS = 0;   // обложки рилсов на страницах сейчас не нужны (только оригинальные плееры); поднять, если понадобятся

const log = (...a) => console.log("[social]", ...a);
const warn = (...a) => console.warn("[social] ⚠️", ...a);
const empty = {
  instagram: { fetched_at: null, user: null, items: [] },
  pinterest: { fetched_at: null, user: null, boards: [] },
  youtube: { fetched_at: null, channel: null, items: [] },
  telegram: { fetched_at: null, channel: null, subscribers: null, posts: [] },
};

async function keepOld(platform, reason) {
  warn(`${platform}: ${reason} — оставляю прошлые данные`);
  const file = path.join(DATA_DIR, `${platform}.json`);
  try {
    await fs.access(file);
  } catch {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(file, JSON.stringify(empty[platform], null, 2));
  }
}

async function fetchFeed(platform) {
  const res = await fetch(`${BASE}/${platform}/feed.json`, { headers: FEED_HEADERS, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
  return res.json();
}

// Картинки: скачать, сжать в webp, подставить адрес на сайте и размеры. Уже скачанные не трогаем (кэш сборки).
// items — объекты, source(item) → временная ссылка, apply(item, {src, width, height} | null) — записать результат.
async function cacheImages({ items, dir, urlBase, width, budget, label, source, apply }) {
  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    warn(`пакет sharp не установлен — ${label} не скачаны`);
    return;
  }
  await fs.mkdir(dir, { recursive: true });
  let fetched = 0, cached = 0, failed = 0;
  const queue = [...items];
  const worker = async () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      const file = path.join(dir, `${it.id}.webp`);
      const done = async () => {
        const meta = await sharp(file).metadata();
        apply(it, { src: `${urlBase}/${it.id}.webp`, width: meta.width ?? null, height: meta.height ?? null });
      };
      if (await fs.stat(file).then(() => true, () => false)) { await done(); cached++; continue; }
      if (budget-- <= 0) { apply(it, null); continue; }
      try {
        const res = await fetch(source(it), { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await sharp(Buffer.from(await res.arrayBuffer())).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: PIN_QUALITY }).toFile(file);
        await done();
        fetched++;
      } catch (err) {
        failed++;
        apply(it, null);
        warn(`${label}, ${it.id}: ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  log(`${label}: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, всего ${items.length}`);
}

const savePinImages = (feed) =>
  cacheImages({
    items: feed.boards.flatMap((b) => b.pins.filter((p) => p.image?.url)),
    dir: PIN_DIR, urlBase: PIN_URL, width: PIN_WIDTH, budget: PIN_MAX_DOWNLOADS, label: "пины",
    source: (p) => p.image.url,
    apply: (p, r) => { p.image = { ...p.image, src: r?.src ?? null, width: r?.width ?? p.image.width, height: r?.height ?? p.image.height }; },
  });

// Обложки рилсов — постеры плееров на «Контенте» (самые свежие, до IG_MAX_DOWNLOADS)
const saveIgThumbs = (feed) =>
  cacheImages({
    items: feed.items.filter((i) => (i.type === "REELS" || i.type === "VIDEO") && i.thumbnail).slice(0, IG_MAX_DOWNLOADS),
    dir: IG_DIR, urlBase: IG_URL, width: IG_WIDTH, budget: IG_MAX_DOWNLOADS, label: "обложки рилсов",
    source: (i) => i.thumbnail,
    apply: (i, r) => { i.thumbnail_src = r?.src ?? null; i.thumbnail_width = r?.width ?? null; i.thumbnail_height = r?.height ?? null; },
  });

for (const platform of ["instagram", "pinterest", "youtube", "telegram"]) {
  try {
    const feed = await fetchFeed(platform);
    if (platform === "pinterest") await savePinImages(feed);
    if (platform === "instagram") await saveIgThumbs(feed);
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(path.join(DATA_DIR, `${platform}.json`), JSON.stringify(feed, null, 2));
    const count = platform === "pinterest" ? feed.boards.reduce((s, b) => s + b.pins.length, 0) : platform === "telegram" ? (feed.posts || []).length : feed.items.length;
    log(`${platform}: ${count} элементов, данные от ${feed.fetched_at}`);
  } catch (err) {
    await keepOld(platform, err.message);
  }
}
