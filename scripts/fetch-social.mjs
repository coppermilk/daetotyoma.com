#!/usr/bin/env node
// Шаг сборки (prebuild): ленты Instagram и Pinterest от воркера social.daetotyoma.com → src/data/instagram.json
// и src/data/pinterest.json; картинки пинов скачиваются в public/images/pinterest/<id>.webp (у Pinterest ссылки
// на картинки временные). Сборку никогда не валит: если воркер недоступен, остаются прошлые данные.
// Адрес воркера можно подменить переменной SOCIAL_FEED_URL. Что с этими данными делать на страницах — см. docs/SOCIAL.md.

import fs from "node:fs/promises";
import path from "node:path";

const BASE = (process.env.SOCIAL_FEED_URL || "https://social.daetotyoma.com").replace(/\/$/, "");
const DATA_DIR = path.resolve("src/data");
const PIN_DIR = path.resolve("public/images/pinterest");
const PIN_URL = "/images/pinterest";
const PIN_WIDTH = 1200;
const PIN_QUALITY = 78;
const PIN_MAX_DOWNLOADS = 300;

const log = (...a) => console.log("[social]", ...a);
const warn = (...a) => console.warn("[social] ⚠️", ...a);
const empty = { instagram: { fetched_at: null, user: null, items: [] }, pinterest: { fetched_at: null, user: null, boards: [] } };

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
  const res = await fetch(`${BASE}/${platform}/feed.json`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
  return res.json();
}

// Картинки пинов: скачать, сжать в webp, подставить адрес на сайте и размеры. Уже скачанные не трогаем.
async function savePinImages(feed) {
  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    warn("пакет sharp не установлен — картинки пинов не скачаны");
    return;
  }
  await fs.mkdir(PIN_DIR, { recursive: true });
  const pins = feed.boards.flatMap((b) => b.pins.filter((p) => p.image?.url));
  let fetched = 0, cached = 0, failed = 0, budget = PIN_MAX_DOWNLOADS;
  const queue = [...pins];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const file = path.join(PIN_DIR, `${p.id}.webp`);
      const done = async () => {
        const meta = await sharp(file).metadata();
        p.image = { ...p.image, src: `${PIN_URL}/${p.id}.webp`, width: meta.width ?? p.image.width, height: meta.height ?? p.image.height };
      };
      if (await fs.stat(file).then(() => true, () => false)) { await done(); cached++; continue; }
      if (budget-- <= 0) { p.image.src = null; continue; }
      try {
        const res = await fetch(p.image.url, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await sharp(Buffer.from(await res.arrayBuffer())).rotate().resize({ width: PIN_WIDTH, withoutEnlargement: true }).webp({ quality: PIN_QUALITY }).toFile(file);
        await done();
        fetched++;
      } catch (err) {
        failed++;
        p.image.src = null;
        warn(`пин ${p.id}: ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  log(`пины: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, всего ${pins.length}`);
}

for (const platform of ["instagram", "pinterest"]) {
  try {
    const feed = await fetchFeed(platform);
    if (platform === "pinterest") await savePinImages(feed);
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(path.join(DATA_DIR, `${platform}.json`), JSON.stringify(feed, null, 2));
    const count = platform === "instagram" ? feed.items.length : feed.boards.reduce((s, b) => s + b.pins.length, 0);
    log(`${platform}: ${count} элементов, данные от ${feed.fetched_at}`);
  } catch (err) {
    await keepOld(platform, err.message);
  }
}
