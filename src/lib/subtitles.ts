/**
 * Video subtitles (a video's text with timecodes) — a data layer over `data/subtitles/` (docs/SUBTITLES.md).
 *
 * The index `data/subtitles/index.json` and the `<id>.ru.vtt` / `<id>.ru.srt` files are written by `scripts/subtitles.mjs` from
 * FilmCraft folders on Tyoma's computer; the build only reads them. An entry's `id` is the TikTok video id, or `yt-<YouTube id>`
 * without one; an entry is tied to a build sketch by the video's network id (TikTok or YouTube), so the merge of copies
 * (src/lib/shorts.ts) stays the only rule of "what counts as one sketch" and subtitles are merely attached to it. There are no
 * audience numbers here and there must not be (the truth rule).
 *
 * The second source is YouTube subtitles: the social worker downloads the channel's subtitles, the scripts/fetch-feeds.mjs build
 * step cuts them into cues in src/data/youtube-captions.json, and src/lib/subtitles-merge.ts mixes them in here. Both are served
 * (an entry's tracks list); the main text is from the NAS, or YouTube if there is none.
 */
import fs from "node:fs";
import path from "node:path";
import { subtitlesIndex } from "./data";
import { parseVtt, type Cue } from "./vtt";
import { mergeYoutubeCaptions, type CaptionItem, type FeedVideo, type Track } from "./subtitles-merge";

export { parseVtt, parseTimestamp, transcriptText, type Cue } from "./vtt";

export interface SubtitleEntry {
  id: string;
  folder: string;
  title: string;
  signature: string;
  hashtags: string[];
  date: string;
  tiktok_id: string | null;
  tiktok_url: string | null;
  youtube_id: string | null;
  youtube_url: string | null;
  public: boolean;
  youtube_access: string | null;
  duration_s: number | null;
  note: string | null;
  subtitles: { ru: { vtt: string; srt: string } } | null;
  cues: number;
  words: number;
  source: "whisper" | "editor-srt" | "youtube" | "youtube-asr" | null; // youtube* — YouTube subtitles when there is no NAS text
  source_sha1: string | null;
  model: string | null;
  quality: "ok" | "review" | "empty" | "none";
  flags: string[];
  manual: boolean;
  tracks: Track[]; // all text tracks (main first): NAS and YouTube if both exist
}

/** A short subtitle card for a sketch row in /admin/videos.json and the `videos` command: no text, only what exists and where. */
export interface SubtitleSummary {
  id: string;
  source: SubtitleEntry["source"];
  quality: SubtitleEntry["quality"];
  flags: string[];
  cues: number;
  words: number;
  manual: boolean;
  vtt: string | null; // address of the main track file behind the admin password
  srt: string | null;
  tracks: {
    source: string | null;
    quality: string;
    cues: number;
    words: number;
    primary: boolean;
    vtt: string;
    srt: string;
  }[]; // all tracks with addresses
}

export const SUBTITLES_DIR = path.resolve("data/subtitles");
/** File addresses in the build (behind the admin password, like the other exports). */
export const SUBTITLES_URL = "/admin/subtitles";

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
const captionsFeed = readJson<{ fetched_at: string | null; status: unknown; items: Record<string, CaptionItem> }>(
  path.resolve("src/data/youtube-captions.json"),
  { fetched_at: null, status: null, items: {} },
);
const youtubeVideos = readJson<{ items?: FeedVideo[] }>(path.resolve("src/data/youtube.json"), {}).items ?? [];
const merged = mergeYoutubeCaptions(
  (subtitlesIndex.entries as SubtitleEntry[]).filter((e) => e.public),
  captionsFeed.items,
  youtubeVideos,
);
if (merged.filled || merged.added || merged.alongside)
  console.log(
    `[subtitles] текст YouTube: основной у ${merged.filled + merged.added} (новых роликов ${merged.added}), рядом с текстом NAS у ${merged.alongside}`,
  );
/** YouTube track files (not in data/subtitles/): file name → text. */
const inlineFiles = merged.inline;

export const subtitleEntries: SubtitleEntry[] = merged.entries;
/** When the worker last collected YouTube subtitles and what it said (for /admin/subtitles.json). */
export const youtubeCaptionsStatus = { fetched_at: captionsFeed.fetched_at, status: captionsFeed.status };

const byTiktok = new Map<string, SubtitleEntry>();
const byYoutube = new Map<string, SubtitleEntry>();
for (const e of subtitleEntries) {
  if (e.tiktok_id) byTiktok.set(e.tiktok_id, e);
  if (e.youtube_id) byYoutube.set(e.youtube_id, e);
}

/** The entry for a network video: TikTok and YouTube by id; Instagram has no ids in the index (its copy is attached via the sketch). */
export function subtitleFor(platform: string, id: string): SubtitleEntry | null {
  if (platform === "tiktok") return byTiktok.get(String(id)) ?? null;
  if (platform === "youtube") return byYoutube.get(String(id)) ?? null;
  return null;
}

/**
 * The entry for a sketch by its network copies: TikTok (the main id), then YouTube; of several, the one that has text
 * (a video may have a "no file" stub folder with one link and a real folder with another).
 */
export function subtitleForSketch(by: Partial<Record<string, { id: string } | undefined>>): SubtitleEntry | null {
  const found = [
    by.tiktok && subtitleFor("tiktok", by.tiktok.id),
    by.youtube && subtitleFor("youtube", by.youtube.id),
  ].filter((e): e is SubtitleEntry => !!e);
  return found.find((e) => e.subtitles) ?? found[0] ?? null;
}

export function subtitleUrls(e: SubtitleEntry): { vtt: string | null; srt: string | null } {
  return e.subtitles
    ? { vtt: `${SUBTITLES_URL}/${e.id}.ru.vtt`, srt: `${SUBTITLES_URL}/${e.id}.ru.srt` }
    : { vtt: null, srt: null };
}

/** The entry's tracks with file addresses (main first). */
export const tracksOf = (e: SubtitleEntry) =>
  (e.tracks ?? []).map((t) => ({
    source: t.source,
    quality: t.quality,
    flags: t.flags,
    cues: t.cues,
    words: t.words,
    primary: t.primary,
    vtt: `${SUBTITLES_URL}/${t.vtt}`,
    srt: `${SUBTITLES_URL}/${t.srt}`,
    file: t.vtt,
  }));

export function summaryOf(e: SubtitleEntry): SubtitleSummary {
  return {
    id: e.id,
    source: e.source,
    quality: e.quality,
    flags: e.flags,
    cues: e.cues,
    words: e.words,
    manual: e.manual,
    ...subtitleUrls(e),
    tracks: tracksOf(e).map(({ source, quality, cues, words, primary, vtt, srt }) => ({
      source,
      quality,
      cues,
      words,
      primary,
      vtt,
      srt,
    })),
  };
}

const cueMemo = new Map<string, Cue[]>();

/** Cues of a track file by name (read once per build). No file — an empty list. */
export function cuesOfFile(name: string): Cue[] {
  const hit = cueMemo.get(name);
  if (hit) return hit;
  let cues: Cue[] = [];
  try {
    cues = parseVtt(subtitleFile(name));
  } catch (err) {
    console.warn(`[subtitles] ${name} не прочитан: ${(err as Error).message}`);
  }
  cueMemo.set(name, cues);
  return cues;
}

/** Cues of the entry's main track. */
export const cuesOf = (e: SubtitleEntry): Cue[] => (e.subtitles ? cuesOfFile(e.subtitles.ru.vtt) : []);

/** Content of an entry's subtitle file by name (<id>.ru.vtt or .srt): YouTube text from build memory, the rest from data/subtitles/. */
export function subtitleFile(name: string): string {
  return inlineFiles.get(path.basename(name)) ?? fs.readFileSync(path.join(SUBTITLES_DIR, path.basename(name)), "utf8");
}
