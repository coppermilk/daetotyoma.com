#!/usr/bin/env node
// Шаг сборки (prebuild, на Cloudflare Pages и локально): фиды всех сетей от воркера social.daetotyoma.com → src/data/<сеть>.json.
// TikTok приходит в сыром формате Display API и нормализуется здесь (заголовок без хештегов, хештеги, цифры, временная обложка);
// Instagram, Pinterest, YouTube и Telegram кладутся как есть; картинки пинов скачиваются в public/images/pinterest/<id>.webp
// (у Pinterest ссылки временные), обложки роликов под плееры — в public/images/covers/<сеть>-<id>.webp (Player.astro: до нажатия
// на странице только обложка с нашего сайта, ни одного запроса к сетям). Сборку никогда не валит: если воркер недоступен, остаются прошлые данные.
// Адрес воркера — SOCIAL_URL из shared/site.mjs (data/links.json); фиды открытые, ключей не нужно. Что с данными делают страницы —
// src/lib/feeds.ts и docs/FEEDS.md.
import fs from "node:fs/promises";
import path from "node:path";
import { SOCIAL_URL } from "../shared/site.mjs";

const BASE = SOCIAL_URL;
const DATA_DIR = path.resolve("src/data");
const PIN = { dir: path.resolve("public/images/pinterest"), url: "/images/pinterest", width: 1200, quality: 78, budget: 300 };
// Обложки плееров: самые смотрибельные ролики каждой сети (в топ «Контента» попадают только они), ролики-кейсы из
// data/videos.json (события, коллаборации) и все длинные видео YouTube; уже скачанные — кэш сборки.
const COVER = { dir: path.resolve("public/images/covers"), width: 720, quality: 72, top: 40 };
const FEEDS = ["tiktok", "instagram", "pinterest", "youtube", "telegram"];

const log = (...a) => console.log("[feeds]", ...a);
const warn = (...a) => console.warn("[feeds] ⚠️", ...a);
const EMPTY = {
  tiktok: { fetched_at: null, user: null, history: [], videos: [] },
  instagram: { fetched_at: null, user: null, items: [] },
  pinterest: { fetched_at: null, user: null, boards: [] },
  youtube: { fetched_at: null, channel: null, items: [] },
  telegram: { fetched_at: null, channel: null, subscribers: null, posts: [] },
};

// ---------- TikTok: сырой формат Display API → ролики для страниц ----------
const norm = (s) => String(s || "").toLowerCase().replace(/ё/g, "е");
const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const hashtags = (text) => [...new Set((String(text || "").match(TAG_RE) || []).map(norm))];
const stripTags = (s) => String(s || "").replace(TAG_RE, "").replace(/[ \t]{2,}/g, " ").trim(); // в TikTok title — вся подпись вместе с #тегами
const firstLine = (s) => s.split("\n").map((l) => l.trim()).find(Boolean) || "";
const tiktokVideo = (v) => {
  const description = v.video_description || "";
  return {
    id: String(v.id),
    title: firstLine(stripTags(v.title)) || firstLine(stripTags(description)),
    description,
    hashtags: hashtags(`${v.title || ""} ${description}`),
    views: v.view_count ?? 0, likes: v.like_count ?? 0, comments: v.comment_count ?? 0, shares: v.share_count ?? 0,
    created_at: new Date((v.create_time || 0) * 1000).toISOString(),
    duration: v.duration ?? null,
    url: v.share_url || null,
    embed: v.embed_link || null,
    cover: v.cover_image_url || null, // временная ссылка TikTok: обложка поста в фиде постов, на страницах не используется
  };
};
const tiktokData = (feed) => {
  if (!Array.isArray(feed.videos)) throw new Error("в ответе нет videos");
  const u = feed.user;
  return {
    fetched_at: feed.fetched_at || null,
    user: u ? { name: u.display_name ?? null, followers: u.follower_count ?? null, likes: u.likes_count ?? null, videos: u.video_count ?? null } : null,
    history: Array.isArray(feed.history) ? feed.history : [],
    videos: feed.videos.map(tiktokVideo).sort((a, b) => b.created_at.localeCompare(a.created_at)),
  };
};

// ---------- Pinterest: картинки пинов скачать, сжать в webp, подставить адрес на сайте; уже скачанные — кэш сборки ----------
async function savePinImages(feed) {
  const pins = (feed.boards || []).flatMap((b) => (b.pins || []).filter((p) => p.image?.url));
  if (!pins.length) return;
  let sharp;
  try { sharp = (await import("sharp")).default; } catch { warn("пакет sharp не установлен — пины не скачаны"); return; }
  await fs.mkdir(PIN.dir, { recursive: true });
  let fetched = 0, cached = 0, failed = 0, budget = PIN.budget;
  const queue = [...pins];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const file = path.join(PIN.dir, `${p.id}.webp`);
      const done = async () => { const m = await sharp(file).metadata(); p.image = { ...p.image, src: `${PIN.url}/${p.id}.webp`, width: m.width ?? p.image.width, height: m.height ?? p.image.height }; };
      if (await fs.stat(file).then(() => true, () => false)) { await done(); cached++; continue; }
      if (budget-- <= 0) { p.image.src = null; continue; }
      try {
        const res = await fetch(p.image.url, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await sharp(Buffer.from(await res.arrayBuffer())).rotate().resize({ width: PIN.width, withoutEnlargement: true }).webp({ quality: PIN.quality }).toFile(file);
        await done(); fetched++;
      } catch (err) { failed++; p.image.src = null; warn(`пин ${p.id}: ${err.message}`); }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  log(`пины: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, всего ${pins.length}`);
}

// ---------- инсайты аккаунта Instagram: закрытый адрес воркера под паролем админки (его же сборка использует для постов и ссылок) ----------
async function igAccount() {
  if (!process.env.DASHBOARD_PASSWORD) { log("instagram: без DASHBOARD_PASSWORD инсайты аккаунта не читаются"); return null; }
  try {
    const auth = `Basic ${Buffer.from(`admin:${process.env.DASHBOARD_PASSWORD}`).toString("base64")}`;
    const res = await fetch(`${BASE}/instagram/account.json`, { headers: { Authorization: auth }, signal: AbortSignal.timeout(20000) });
    if (res.status === 404) return null; // ещё не синхронизированы
    if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
    return (await res.json()).account ?? null;
  } catch (err) { warn(`instagram: инсайты аккаунта не прочитаны (${err.message})`); return null; }
}

// ---------- все фиды ----------
const feedUrl = (p) => `${BASE}/${p}/feed.json`;
const count = (p, d) => (p === "tiktok" ? d.videos.length : p === "pinterest" ? d.boards.reduce((s, b) => s + b.pins.length, 0) : p === "telegram" ? (d.posts || []).length : (d.items || []).length);
await fs.mkdir(DATA_DIR, { recursive: true });
for (const platform of FEEDS) {
  const file = path.join(DATA_DIR, `${platform}.json`);
  try {
    const res = await fetch(feedUrl(platform), { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
    let data = await res.json();
    if (platform === "tiktok") data = tiktokData(data);
    if (platform === "instagram") data.account = await igAccount(); // закрытые инсайты аккаунта — по паролю, только для /admin/data.json
    if (platform === "pinterest") await savePinImages(data);
    await fs.writeFile(file, JSON.stringify(data, null, 2));
    log(`${platform}: ${count(platform, data)} элементов, данные от ${data.fetched_at}`);
  } catch (err) {
    warn(`${platform}: ${err.message} — оставляю прошлые данные`);
    try { await fs.access(file); } catch { await fs.writeFile(file, JSON.stringify(EMPTY[platform], null, 2)); }
  }
}

// ---------- субтитры YouTube: запасной источник текста роликов (docs/SUBTITLES.md) ----------
// Воркер раз в ночь скачивает субтитры публичных роликов (/youtube/captions.json); здесь они режутся на реплики по тем же правилам,
// что текст с NAS (scripts/subtitles.mjs), и кладутся в src/data/youtube-captions.json. Сайт берёт их только для роликов, у которых
// нет текста в data/subtitles/. Воркер недоступен — остаются прошлые.
{
  const file = path.join(DATA_DIR, "youtube-captions.json");
  try {
    const { youtubeCaptionEntry } = await import("./subtitles.mjs");
    const res = await fetch(`${BASE}/youtube/captions.json`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
    const raw = await res.json();
    let seconds = {};
    try { seconds = Object.fromEntries((JSON.parse(await fs.readFile(path.join(DATA_DIR, "youtube.json"), "utf8")).items || []).map((v) => [v.id, v.seconds ?? null])); } catch { /* нет фида — без длительности */ }
    const items = {};
    for (const [id, it] of Object.entries(raw.items || {})) if (it?.vtt) items[id] = youtubeCaptionEntry(it, seconds[id] ?? null);
    await fs.writeFile(file, JSON.stringify({ fetched_at: raw.fetched_at ?? null, status: raw.status ?? null, items }));
    const withText = Object.values(items).filter((x) => x.cues.length).length;
    log(`youtube-captions: ${withText} роликов с текстом${raw.status?.ok === false ? ` (воркер: ${raw.status.error})` : ""}`);
  } catch (err) {
    warn(`youtube-captions: ${err.message} — оставляю прошлые данные`);
    try { await fs.access(file); } catch { await fs.writeFile(file, JSON.stringify({ fetched_at: null, status: null, items: {} })); }
  }
}

// ---------- обложки роликов под плееры (Player.astro) ----------
async function saveCovers() {
  let sharp;
  try { sharp = (await import("sharp")).default; } catch { warn("пакет sharp не установлен — обложки роликов не скачаны"); return; }
  const read = async (p) => { try { return JSON.parse(await fs.readFile(path.join(DATA_DIR, `${p}.json`), "utf8")); } catch { return null; } };
  const views = (x) => Number(x?.views) || 0;
  const byViews = (list) => [...list].sort((a, b) => views(b) - views(a));
  let cases = [];
  try { const vj = JSON.parse(await fs.readFile(path.resolve("data/videos.json"), "utf8")); cases = [...vj.videos, ...(vj.collabs ?? [])].map((v) => String(v.tiktok_id)); } catch { /* без кейсов */ }
  const want = new Map(); // ключ сеть-id → адрес картинки
  const add = (net, id, url) => { if (id && url && /^https:\/\//.test(url) && !want.has(`${net}-${id}`)) want.set(`${net}-${id}`, url); };
  const tt = (await read("tiktok"))?.videos ?? [];
  for (const v of tt.filter((v) => cases.includes(String(v.id)))) add("tiktok", v.id, v.cover);
  for (const v of byViews(tt).slice(0, COVER.top)) add("tiktok", v.id, v.cover);
  for (const i of byViews((await read("instagram"))?.items ?? []).slice(0, COVER.top)) add("instagram", i.shortcode, i.thumbnail);
  const yt = (await read("youtube"))?.items ?? [];
  const ytCover = (i) => i.thumbnail || `https://i.ytimg.com/vi/${i.id}/hqdefault.jpg`;
  for (const i of yt.filter((i) => !i.short)) add("youtube", i.id, ytCover(i));
  for (const i of byViews(yt.filter((i) => i.short)).slice(0, COVER.top)) add("youtube", i.id, ytCover(i));
  if (!want.size) return;
  await fs.mkdir(COVER.dir, { recursive: true });
  let fetched = 0, cached = 0, failed = 0;
  const queue = [...want];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [key, url] = job;
      const file = path.join(COVER.dir, `${key}.webp`);
      if (await fs.stat(file).then(() => true, () => false)) { cached++; continue; }
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await sharp(Buffer.from(await res.arrayBuffer())).rotate().resize({ width: COVER.width, withoutEnlargement: true }).webp({ quality: COVER.quality }).toFile(file);
        fetched++;
      } catch (err) { failed++; if (failed <= 5) warn(`обложка ${key}: ${err.message}`); }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  log(`обложки роликов: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, всего ${want.size}`);
}
await saveCovers();
