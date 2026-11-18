#!/usr/bin/env node
/**
 * Обложки TikTok без ключей и логина — через публичный oEmbed (https://www.tiktok.com/oembed?url=…).
 * Для каждого видео из data/videos.json, у которого обложки нет или она мелкая (уже 600px), скачивает
 * кадр-обложку TikTok в assets/covers/<tiktok_id>.jpg (9:16, до 1280px по высоте) и прописывает путь в поле cover.
 *
 *   node scripts/covers.mjs                 — только недостающие и мелкие обложки
 *   node scripts/covers.mjs --all           — заново все 16
 *   node scripts/covers.mjs <tiktok_id> …   — только указанные видео
 *
 * Запускать с компьютера: из облачной сессии tiktok.com недоступен. Старые файлы в assets/ не трогает.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const FILE = 'data/videos.json';
const DIR = 'assets/covers';
const MIN_WIDTH = 600; // уже — считаем мелкой и заменяем
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const args = process.argv.slice(2);
const all = args.includes('--all');
const only = new Set(args.filter((a) => /^\d{15,}$/.test(a)));

const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
fs.mkdirSync(DIR, { recursive: true });

async function needs(video) {
  if (only.size) return only.has(video.tiktok_id);
  if (all) return true;
  if (!video.cover || !fs.existsSync(video.cover)) return true;
  const { width = 0 } = await sharp(video.cover).metadata();
  return width < MIN_WIDTH;
}

async function fetchCover(video) {
  const api = `https://www.tiktok.com/oembed?url=${encodeURIComponent(video.url)}`;
  const res = await fetch(api, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!res.ok) throw new Error(`oEmbed ответил ${res.status}`);
  const { thumbnail_url: url, thumbnail_width: w, thumbnail_height: h } = await res.json();
  if (!url) throw new Error('в ответе oEmbed нет thumbnail_url');
  const img = await fetch(url, { headers: { 'user-agent': UA } });
  if (!img.ok) throw new Error(`картинка ответила ${img.status}`);
  const out = path.join(DIR, `${video.tiktok_id}.jpg`);
  await sharp(Buffer.from(await img.arrayBuffer()))
    .rotate()
    .resize({ height: 1280, withoutEnlargement: true })
    .jpeg({ quality: 85, mozjpeg: true })
    .toFile(out);
  return { out, w, h };
}

let done = 0, failed = 0, skipped = 0;
for (const video of data.videos) {
  if (!(await needs(video))) { skipped++; continue; }
  try {
    const { out, w, h } = await fetchCover(video);
    video.cover = out.split(path.sep).join('/');
    done++;
    console.log(`✓ ${video.tiktok_id} ${video.title} → ${video.cover} (исходник ${w}×${h})`);
  } catch (e) {
    failed++;
    console.warn(`✗ ${video.tiktok_id} ${video.title}: ${e.message}`);
  }
}
fs.writeFileSync(FILE, JSON.stringify(data, null, 1) + '\n');
console.log(`Готово: скачано ${done}, пропущено (уже есть большая) ${skipped}, не вышло ${failed}. Поле cover обновлено в ${FILE}.`);
if (done) console.log('Дальше: npm run build, проверить /sketches/, закоммитить assets/covers и data/videos.json.');
