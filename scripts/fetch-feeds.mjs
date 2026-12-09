#!/usr/bin/env node
// Шаг сборки (prebuild, на Cloudflare Pages и локально): фиды всех сетей от воркера social.daetotyoma.com → src/data/<сеть>.json.
// TikTok приходит в сыром формате Display API и нормализуется здесь (заголовок без хештегов, хештеги, цифры, временная обложка);
// Instagram, Pinterest, YouTube и Telegram кладутся как есть; картинки пинов скачиваются в public/images/pinterest/<id>.webp
// (у Pinterest ссылки временные); обложки роликов TikTok, Instagram и YouTube — в public/images/covers/<сеть>-<id>.webp (кадр на месте
// плеера, сам плеер открывается по нажатию: решение Тёмы 09.12.2026, №576). Сборку никогда не валит: если воркер недоступен, остаются прошлые данные.
// Адрес воркера — SOCIAL_URL из shared/site.mjs (data/links.json); фиды открытые, ключей не нужно. Что с данными делают страницы —
// src/lib/feeds.ts и docs/FEEDS.md.
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { SOCIAL_URL } from "../shared/site.mjs";

const BASE = SOCIAL_URL;
const DATA_DIR = path.resolve("src/data");
// covers — обложки качаются только у стольких самых свежих пинов (как было до полного фида: 50 свежих), у остальных image.src
// null, если файла ещё нет: на сайте показывается один пин (топ «Контента», пин-видео — виджетом без обложки), а 180+ обложек по
// 1200px раздули бы сборку; уже скачанные остаются из кэша
const PIN = { dir: path.resolve("public/images/pinterest"), url: "/images/pinterest", width: 1200, quality: 78, budget: 300, covers: 50 };
// Обложки роликов: один формат на сеть-невидимку — 9:16 (скетчи) или 16:9 (длинные видео YouTube), webp, чтобы первый экран не тяжелел.
// budget — сколько новых обложек за сборку (самые просматриваемые первыми); нет файла — Player.astro остаётся родным iframe сети.
const COVER = { dir: path.resolve("public/images/covers"), quality: 70, budget: 300, size: { "9/16": [400, 711], "16/9": [640, 360] } };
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
  const all = (feed.boards || []).flatMap((b) => (b.pins || []).filter((p) => p.image?.url));
  if (!all.length) return;
  const fresh = new Set([...new Set(all.map((p) => String(p.id)))].map((id) => all.find((p) => String(p.id) === id))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))).slice(0, PIN.covers).map((p) => String(p.id)));
  const exists = async (p) => fs.stat(path.join(PIN.dir, `${p.id}.webp`)).then(() => true, () => false);
  const pins = [];
  let skipped = 0;
  for (const p of all) {
    if (fresh.has(String(p.id)) || (await exists(p))) pins.push(p);
    else { p.image.src = null; skipped++; }
  }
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
  log(`пины: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, без обложки (не из ${PIN.covers} свежих) ${skipped}, всего ${all.length}`);
}

// ---------- обложки роликов: кадр скачать, обрезать под формат плеера, сжать в webp; уже скачанные — кэш сборки ----------
// Ссылка на обложку у TikTok и Instagram временная: у TikTok при неудаче берётся свежая из oEmbed (открытый, без ключа), у Instagram
// второго источника нет — такой ролик остаётся родным плеером. YouTube: maxresdefault, при отсутствии hqdefault.
const TT_PROFILE = (() => { try { return JSON.parse(fsSync.readFileSync("data/links.json", "utf8")).tiktok || ""; } catch { return ""; } })();
async function ttOembed(v) {
  const page = v.url || (TT_PROFILE ? `${TT_PROFILE}/video/${v.id}` : "");
  if (!page) return null;
  const res = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(page)}`, { signal: AbortSignal.timeout(15000) });
  return res.ok ? (await res.json()).thumbnail_url || null : null;
}
async function saveCovers(platform, data) {
  const jobs = platform === "tiktok"
    ? data.videos.map((v) => ({ key: `tiktok-${v.id}`, views: v.views, ratio: "9/16", urls: [v.cover, () => ttOembed(v)] }))
    : platform === "instagram"
      ? (data.items || []).filter((i) => i.shortcode && (i.type === "REELS" || i.type === "VIDEO"))
        .map((i) => ({ key: `instagram-${i.shortcode}`, views: i.views ?? 0, ratio: "9/16", urls: [i.thumbnail] }))
      : (data.items || []).map((v) => ({ key: `youtube-${v.id}`, views: v.views ?? 0, ratio: v.short ? "9/16" : "16/9",
        urls: [`https://i.ytimg.com/vi/${v.id}/maxresdefault.jpg`, v.thumbnail || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`] }));
  if (!jobs.length) return;
  let sharp;
  try { sharp = (await import("sharp")).default; } catch { warn("пакет sharp не установлен — обложки не скачаны"); return; }
  await fs.mkdir(COVER.dir, { recursive: true });
  const queue = jobs.sort((a, b) => (b.views || 0) - (a.views || 0));
  let fetched = 0, cached = 0, failed = 0, budget = COVER.budget;
  const worker = async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      const file = path.join(COVER.dir, `${j.key}.webp`);
      if (await fs.stat(file).then(() => true, () => false)) { cached++; continue; }
      if (budget-- <= 0) continue;
      let done = false, last = "";
      for (const u of j.urls) {
        try {
          const url = typeof u === "function" ? await u() : u;
          if (!url) continue;
          const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const [w, h] = COVER.size[j.ratio];
          await sharp(Buffer.from(await res.arrayBuffer())).rotate().resize({ width: w, height: h, fit: "cover", position: "centre" }).webp({ quality: COVER.quality }).toFile(file);
          done = true; break;
        } catch (err) { last = err.message; }
      }
      if (done) fetched++; else { failed++; if (last) warn(`обложка ${j.key}: ${last}`); }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  log(`обложки ${platform}: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, всего роликов ${jobs.length}`);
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
    if (platform === "tiktok" || platform === "instagram" || platform === "youtube") await saveCovers(platform, data);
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

// ---------- ручные решения по склейке со страницы скетча (docs/ANNOUNCE.md, «Ручные правки») ----------
// Кнопки «Склеить с…» и «Разделить» в админке пишут решения в хранилище сайта; сайт отдаёт их открытым /merge-overrides.json.
// Здесь они кладутся в src/data/merge-overrides.json, а склейка (src/lib/shorts.ts) складывает их с файлом репозитория
// data/merge_overrides.json. Сайт недоступен — остаётся прошлый файл: решения не теряются из-за одной неудачной сборки.
{
  const file = path.join(DATA_DIR, "merge-overrides.json");
  try {
    const { SITE_URL } = await import("../shared/site.mjs");
    const res = await fetch(`${SITE_URL}/merge-overrides.json`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`сайт ответил ${res.status}`);
    const raw = await res.json();
    if (!Array.isArray(raw.merge) || !Array.isArray(raw.split)) throw new Error("в ответе нет merge и split");
    await fs.writeFile(file, JSON.stringify({ fetched_at: raw.generated_at ?? null, merge: raw.merge, split: raw.split }, null, 1));
    log(`merge-overrides: склеек ${raw.merge.length}, разделений ${raw.split.length}`);
  } catch (err) {
    warn(`merge-overrides: ${err.message} — оставляю прошлые решения`);
    try { await fs.access(file); } catch { await fs.writeFile(file, JSON.stringify({ fetched_at: null, merge: [], split: [] })); }
  }
}
