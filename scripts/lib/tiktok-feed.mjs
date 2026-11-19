// Лента TikTok → данные для страниц: нормализация роликов, подборки по правилам (tiktok-rules.json), обложки в webp.
// Используется шагом сборки scripts/fetch-tiktok.mjs (раньше — плагином Netlify).
import fs from "node:fs/promises";
import path from "node:path";

const norm = (s) => String(s || "").toLowerCase().replace(/ё/g, "е");
const TAG_RE = /#[\p{L}\p{N}_]+/gu;

export const hashtags = (text) => [...new Set((String(text || "").match(TAG_RE) || []).map(norm))];

// Заголовок без хештегов: в TikTok поле title — это вся подпись, вместе с #снейп #скетч #комедия.
const stripTags = (s) => String(s || "").replace(TAG_RE, "").replace(/[ \t]{2,}/g, " ").trim();
const firstLine = (s) => s.split("\n").map((l) => l.trim()).find(Boolean) || "";

export function normalizeVideo(v, coversUrl) {
  const description = v.video_description || "";
  return {
    id: String(v.id),
    title: firstLine(stripTags(v.title)) || firstLine(stripTags(description)),
    description,
    hashtags: hashtags(`${v.title || ""} ${description}`),
    views: v.view_count ?? 0,
    likes: v.like_count ?? 0,
    comments: v.comment_count ?? 0,
    shares: v.share_count ?? 0,
    created_at: new Date((v.create_time || 0) * 1000).toISOString(),
    duration: v.duration ?? null,
    url: v.share_url || null,
    embed: v.embed_link || null,
    cover: null,
    cover_width: null,
    cover_height: null,
    _coverSource: v.cover_image_url || null,
    _coverPublic: `${coversUrl}/${v.id}.webp`,
  };
}

function matches(video, rule) {
  const tags = new Set(video.hashtags);
  const any = (rule.any || []).map(norm);
  const all = (rule.all || []).map(norm);
  const none = (rule.none || []).map(norm);
  if (any.length && !any.some((t) => tags.has(t))) return false;
  if (all.length && !all.every((t) => tags.has(t))) return false;
  return !none.some((t) => tags.has(t));
}

export const SORTS = {
  views: (a, b) => b.views - a.views,
  likes: (a, b) => b.likes - a.likes,
  date: (a, b) => b.created_at.localeCompare(a.created_at),
};

// total — сколько роликов подошло под правило до limit (для подписи «N видео» на странице).
export function buildCollections(videos, rules) {
  return (rules.collections || []).map((rule) => {
    const all = videos.filter((v) => matches(v, rule)).sort(SORTS[rule.sort] || SORTS.views);
    const list = rule.limit ? all.slice(0, rule.limit) : all;
    return { id: rule.id, title: rule.title, total: all.length, videos: list };
  });
}

const MONTH = 30 * 24 * 3600 * 1000;

// Обложки: из кэша сборки, если свежие; иначе скачать по ссылке TikTok (она временная) и сжать.
export async function saveCovers(videos, dir, { width = 540, quality = 72, log = console.log, warn = console.warn } = {}) {
  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    warn("пакет sharp не установлен (npm i -D sharp) — обложки не обработаны");
    return;
  }
  await fs.mkdir(dir, { recursive: true });
  let fetched = 0;
  let cached = 0;
  const queue = [...videos];
  const worker = async () => {
    for (let v = queue.shift(); v; v = queue.shift()) {
      const file = path.join(dir, `${v.id}.webp`);
      const stat = await fs.stat(file).catch(() => null);
      const useFile = async () => {
        const meta = await sharp(file).metadata();
        v.cover = v._coverPublic;
        v.cover_width = meta.width ?? null;
        v.cover_height = meta.height ?? null;
      };
      if (stat && (Date.now() - stat.mtimeMs < MONTH || !v._coverSource)) {
        await useFile();
        cached++;
        continue;
      }
      if (!v._coverSource) continue;
      try {
        const res = await fetch(v._coverSource);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const info = await sharp(buf).rotate().resize({ width, withoutEnlargement: true }).webp({ quality }).toFile(file);
        v.cover = v._coverPublic;
        v.cover_width = info.width;
        v.cover_height = info.height;
        fetched++;
      } catch (err) {
        if (stat) {
          await useFile(); // старая обложка лучше, чем никакой
          cached++;
        } else {
          warn(`обложка ${v.id}: ${err.message}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  log(`обложки: скачано ${fetched}, из кэша ${cached}, всего роликов ${videos.length}`);
}

export async function buildData(feed, rules, { coversDir, coversUrl, ...opts }) {
  const videos = (feed.videos || []).map((v) => normalizeVideo(v, coversUrl)).sort(SORTS.date);
  // Обложки качаем только для роликов, которые попали в подборки (на странице их ~16, а в ленте могут быть сотни).
  const collections = buildCollections(videos, rules);
  const shown = new Set(collections.flatMap((c) => c.videos.map((v) => v.id)));
  await saveCovers(videos.filter((v) => shown.has(v.id)), coversDir, opts);
  for (const v of videos) {
    delete v._coverSource;
    delete v._coverPublic;
  }
  const u = feed.user;
  return {
    fetched_at: feed.fetched_at || null,
    user: u ? { name: u.display_name ?? null, followers: u.follower_count ?? null, likes: u.likes_count ?? null, videos: u.video_count ?? null } : null,
    totals: { views: videos.reduce((s, v) => s + v.views, 0), likes: videos.reduce((s, v) => s + v.likes, 0) },
    collections,
    videos,
  };
}
