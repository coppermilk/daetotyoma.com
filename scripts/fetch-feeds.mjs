#!/usr/bin/env node
// Build step (prebuild, on Cloudflare Pages and locally): the feeds of all networks from the social.daetotyoma.com worker
// → src/data/<network>.json. TikTok comes in the raw Display API format and is normalized here (title without hashtags,
// hashtags, numbers, temporary cover); Instagram, Pinterest, YouTube and Telegram are stored as they are; pin images are
// downloaded to public/images/pinterest/<id>.webp (Pinterest links are temporary); TikTok video covers go to
// public/images/tiktok/<id>.webp, for VideoObject. Never fails the build: if the worker is down, the previous data stays.
// The worker address is SOCIAL_URL from shared/site.mjs (data/links.json); the feeds are open, no keys needed. What the
// pages do with the data — src/lib/feeds.ts and docs/FEEDS.md.
import { buildAuth } from "./build-auth.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { SOCIAL_URL } from "../shared/site.mjs";

const BASE = SOCIAL_URL;
const DATA_DIR = path.resolve("src/data");
// covers — covers are downloaded only for this many of the freshest pins (50), the others get image.src null if the file
// is not there yet: the site shows one pin (the «Контент» top, a video pin as a widget without a cover), and 180+ covers
// at 1200px would bloat the build; those already downloaded stay from the cache
const PIN = {
  dir: path.resolve("public/images/pinterest"),
  url: "/images/pinterest",
  width: 1200,
  quality: 78,
  budget: 300,
  covers: 50,
};
// TikTok video covers for JSON-LD (VideoObject.thumbnailUrl): cover_image_url links are temporary, so we download our own
// images to public/images/tiktok/<id>.webp (build cache); not downloaded — thumb null, and the video does not go into
// the markup (src/lib/seo.ts)
const TT = { dir: path.resolve("public/images/tiktok"), url: "/images/tiktok", width: 480, quality: 78, budget: 300 };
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

// ---------- TikTok: raw Display API format → videos for the pages ----------
const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/ё/g, "е");
const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const hashtags = (text) => [...new Set((String(text || "").match(TAG_RE) || []).map(norm))];
const stripTags = (s) =>
  String(s || "")
    .replace(TAG_RE, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim(); // in TikTok, title is the whole caption together with the #tags
const firstLine = (s) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) || "";
const tiktokVideo = (v) => {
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
    cover: v.cover_image_url || null, // temporary TikTok link: the post cover in the posts feed, not used on the pages
  };
};
const tiktokData = (feed) => {
  if (!Array.isArray(feed.videos)) throw new Error("в ответе нет videos");
  const u = feed.user;
  return {
    fetched_at: feed.fetched_at || null,
    user: u
      ? {
          name: u.display_name ?? null,
          followers: u.follower_count ?? null,
          likes: u.likes_count ?? null,
          videos: u.video_count ?? null,
        }
      : null,
    history: Array.isArray(feed.history) ? feed.history : [],
    videos: feed.videos.map(tiktokVideo).sort((a, b) => b.created_at.localeCompare(a.created_at)),
  };
};

async function saveTikTokCovers(data) {
  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    warn("пакет sharp не установлен — обложки TikTok не скачаны");
    return;
  }
  await fs.mkdir(TT.dir, { recursive: true });
  let fetched = 0,
    cached = 0,
    failed = 0,
    budget = TT.budget;
  const queue = data.videos.filter((v) => v.id);
  const worker = async () => {
    for (let v = queue.shift(); v; v = queue.shift()) {
      const file = path.join(TT.dir, `${v.id}.webp`);
      v.thumb = null;
      if (
        await fs.stat(file).then(
          () => true,
          () => false,
        )
      ) {
        v.thumb = `${TT.url}/${v.id}.webp`;
        cached++;
        continue;
      }
      if (!v.cover || budget-- <= 0) continue;
      try {
        const res = await fetch(v.cover, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await sharp(Buffer.from(await res.arrayBuffer()))
          .rotate()
          .resize({ width: TT.width, withoutEnlargement: true })
          .webp({ quality: TT.quality })
          .toFile(file);
        v.thumb = `${TT.url}/${v.id}.webp`;
        fetched++;
      } catch (err) {
        failed++;
        warn(`обложка TikTok ${v.id}: ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  log(`обложки TikTok: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, всего роликов ${data.videos.length}`);
}

// ---------- Pinterest: download pin images, compress to webp, put in the site address; downloaded ones — build cache ----------
async function savePinImages(feed) {
  const all = (feed.boards || []).flatMap((b) => (b.pins || []).filter((p) => p.image?.url));
  if (!all.length) return;
  const fresh = new Set(
    [...new Set(all.map((p) => String(p.id)))]
      .map((id) => all.find((p) => String(p.id) === id))
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
      .slice(0, PIN.covers)
      .map((p) => String(p.id)),
  );
  const exists = async (p) =>
    fs.stat(path.join(PIN.dir, `${p.id}.webp`)).then(
      () => true,
      () => false,
    );
  const pins = [];
  let skipped = 0;
  for (const p of all) {
    if (fresh.has(String(p.id)) || (await exists(p))) pins.push(p);
    else {
      p.image.src = null;
      skipped++;
    }
  }
  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    warn("пакет sharp не установлен — пины не скачаны");
    return;
  }
  await fs.mkdir(PIN.dir, { recursive: true });
  let fetched = 0,
    cached = 0,
    failed = 0,
    budget = PIN.budget;
  const queue = [...pins];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const file = path.join(PIN.dir, `${p.id}.webp`);
      const done = async () => {
        const m = await sharp(file).metadata();
        p.image = {
          ...p.image,
          src: `${PIN.url}/${p.id}.webp`,
          width: m.width ?? p.image.width,
          height: m.height ?? p.image.height,
        };
      };
      if (
        await fs.stat(file).then(
          () => true,
          () => false,
        )
      ) {
        await done();
        cached++;
        continue;
      }
      if (budget-- <= 0) {
        p.image.src = null;
        continue;
      }
      try {
        const res = await fetch(p.image.url, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await sharp(Buffer.from(await res.arrayBuffer()))
          .rotate()
          .resize({ width: PIN.width, withoutEnlargement: true })
          .webp({ quality: PIN.quality })
          .toFile(file);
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
  log(
    `пины: скачано ${fetched}, из кэша ${cached}, не вышло ${failed}, без обложки (не из ${PIN.covers} свежих) ${skipped}, всего ${all.length}`,
  );
}

// ---------- Instagram account insights: a closed worker address behind the admin password (the build uses it for posts and links too) ----------
async function igAccount() {
  const auth = buildAuth();
  if (!auth) {
    log("instagram: без ключа сборки (BUILD_KEY) или DASHBOARD_PASSWORD инсайты аккаунта не читаются");
    return null;
  }
  try {
    const res = await fetch(`${BASE}/instagram/account.json`, {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 404) return null; // not synced yet
    if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
    return (await res.json()).account ?? null;
  } catch (err) {
    warn(`instagram: инсайты аккаунта не прочитаны (${err.message})`);
    return null;
  }
}

// ---------- all feeds ----------
// BUILD_OFFLINE=1 (CI, src/lib/snapshot.ts): no network at all — every request below fails at once, so the script keeps what is
// already on disk or writes the empty placeholders, and the build renders from the committed snapshot data/truth.json.
if (process.env.BUILD_OFFLINE === "1") {
  log("BUILD_OFFLINE=1: фиды не запрашиваются, сборка идёт на том, что лежит на диске");
  globalThis.fetch = async () => {
    throw new Error("сеть выключена (BUILD_OFFLINE=1)");
  };
}
const feedUrl = (p) => `${BASE}/${p}/feed.json`;
const count = (p, d) =>
  p === "tiktok"
    ? d.videos.length
    : p === "pinterest"
      ? d.boards.reduce((s, b) => s + b.pins.length, 0)
      : p === "telegram"
        ? (d.posts || []).length
        : (d.items || []).length;
await fs.mkdir(DATA_DIR, { recursive: true });
for (const platform of FEEDS) {
  const file = path.join(DATA_DIR, `${platform}.json`);
  try {
    const res = await fetch(feedUrl(platform), { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
    let data = await res.json();
    if (platform === "tiktok") {
      data = tiktokData(data);
      await saveTikTokCovers(data);
    }
    if (platform === "instagram") data.account = await igAccount(); // closed account insights — by password, only for /admin/data.json
    if (platform === "pinterest") await savePinImages(data);
    await fs.writeFile(file, JSON.stringify(data, null, 2));
    log(`${platform}: ${count(platform, data)} элементов, данные от ${data.fetched_at}`);
  } catch (err) {
    warn(`${platform}: ${err.message} — оставляю прошлые данные`);
    try {
      await fs.access(file);
    } catch {
      await fs.writeFile(file, JSON.stringify(EMPTY[platform], null, 2));
    }
  }
}

// ---------- YouTube subtitles: the fallback source of video text (docs/SUBTITLES.md) ----------
// The worker downloads the subtitles of public videos once a night (/youtube/captions.json); here they are cut into lines
// by the same rules as the NAS text (scripts/subtitles.mjs) and stored in src/data/youtube-captions.json. The site uses
// them only for videos that have no text in data/subtitles/. Worker down — the previous ones stay.
{
  const file = path.join(DATA_DIR, "youtube-captions.json");
  try {
    const { youtubeCaptionEntry } = await import("./subtitles.mjs");
    const res = await fetch(`${BASE}/youtube/captions.json`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`воркер ответил ${res.status}`);
    const raw = await res.json();
    let seconds = {};
    try {
      seconds = Object.fromEntries(
        (JSON.parse(await fs.readFile(path.join(DATA_DIR, "youtube.json"), "utf8")).items || []).map((v) => [
          v.id,
          v.seconds ?? null,
        ]),
      );
    } catch {
      /* no feed — no duration */
    }
    const items = {};
    for (const [id, it] of Object.entries(raw.items || {}))
      if (it?.vtt) items[id] = youtubeCaptionEntry(it, seconds[id] ?? null);
    await fs.writeFile(file, JSON.stringify({ fetched_at: raw.fetched_at ?? null, status: raw.status ?? null, items }));
    const withText = Object.values(items).filter((x) => x.cues.length).length;
    log(
      `youtube-captions: ${withText} роликов с текстом${raw.status?.ok === false ? ` (воркер: ${raw.status.error})` : ""}`,
    );
  } catch (err) {
    warn(`youtube-captions: ${err.message} — оставляю прошлые данные`);
    try {
      await fs.access(file);
    } catch {
      await fs.writeFile(file, JSON.stringify({ fetched_at: null, status: null, items: {} }));
    }
  }
}

// ---------- merge overrides from the sketch page (docs/ANNOUNCE.md, «Ручные правки») ----------
// The «Склеить с…» and «Разделить» buttons in the admin write decisions to the site's storage; the site serves them openly
// as /merge-overrides.json. Here they are stored in src/data/merge-overrides.json, and the merge (src/lib/shorts.ts) adds
// them to the repository file data/merge_overrides.json. Site down — the previous file stays: decisions are not lost to
// one failed build.
{
  const file = path.join(DATA_DIR, "merge-overrides.json");
  try {
    const { SITE_URL } = await import("../shared/site.mjs");
    const res = await fetch(`${SITE_URL}/merge-overrides.json`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`сайт ответил ${res.status}`);
    const raw = await res.json();
    if (!Array.isArray(raw.merge) || !Array.isArray(raw.split)) throw new Error("в ответе нет merge и split");
    await fs.writeFile(
      file,
      JSON.stringify({ fetched_at: raw.generated_at ?? null, merge: raw.merge, split: raw.split }, null, 1),
    );
    log(`merge-overrides: склеек ${raw.merge.length}, разделений ${raw.split.length}`);
  } catch (err) {
    warn(`merge-overrides: ${err.message} — оставляю прошлые решения`);
    try {
      await fs.access(file);
    } catch {
      await fs.writeFile(file, JSON.stringify({ fetched_at: null, merge: [], split: [] }));
    }
  }
}
