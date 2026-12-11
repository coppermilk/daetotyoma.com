/**
 * Субтитры роликов (текст ролика с таймкодами) — слой данных над `data/subtitles/` (docs/SUBTITLES.md).
 *
 * Индекс `data/subtitles/index.json` и файлы `<id>.ru.vtt` / `<id>.ru.srt` пишет `scripts/subtitles.mjs` из папок FilmCraft на
 * компьютере Тёмы; сборка их только читает. `id` записи — id ролика TikTok, а без него `yt-<id YouTube>`; к скетчу сборки запись
 * привязывается по id ролика в сети (TikTok или YouTube), поэтому склейка копий (src/lib/shorts.ts) остаётся единственным правилом
 * «что считать одним скетчем», а субтитры лишь подшиваются к ней. Цифр аудитории здесь нет и быть не должно (правило truth).
 *
 * Второй источник — субтитры YouTube: воркер social скачивает субтитры канала, шаг сборки scripts/fetch-feeds.mjs режет их на реплики
 * в src/data/youtube-captions.json, а src/lib/subtitles-merge.ts подмешивает их сюда. Отдаются оба (список tracks у записи); основной
 * текст — с NAS, а если его нет — YouTube.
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
  source: "whisper" | "editor-srt" | "youtube" | "youtube-asr" | null; // youtube* — субтитры YouTube, когда текста с NAS нет
  source_sha1: string | null;
  model: string | null;
  quality: "ok" | "review" | "empty" | "none";
  flags: string[];
  manual: boolean;
  tracks: Track[]; // все дорожки текста (основная первой): NAS и YouTube, если есть оба
}

/** Краткая карточка субтитров у строки скетча в /admin/videos.json и у команды videos: без текста, только что есть и где лежит. */
export interface SubtitleSummary {
  id: string;
  source: SubtitleEntry["source"];
  quality: SubtitleEntry["quality"];
  flags: string[];
  cues: number;
  words: number;
  manual: boolean;
  vtt: string | null; // адрес файла основной дорожки под паролем админки
  srt: string | null;
  tracks: {
    source: string | null;
    quality: string;
    cues: number;
    words: number;
    primary: boolean;
    vtt: string;
    srt: string;
  }[]; // все дорожки с адресами
}

export const SUBTITLES_DIR = path.resolve("data/subtitles");
/** Адреса файлов в сборке (под паролем админки, как и остальные выгрузки). */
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
/** Файлы дорожек YouTube (в data/subtitles/ их нет): имя файла → текст. */
const inlineFiles = merged.inline;

export const subtitleEntries: SubtitleEntry[] = merged.entries;
/** Когда воркер последний раз собирал субтитры YouTube и что сказал (для /admin/subtitles.json). */
export const youtubeCaptionsStatus = { fetched_at: captionsFeed.fetched_at, status: captionsFeed.status };

const byTiktok = new Map<string, SubtitleEntry>();
const byYoutube = new Map<string, SubtitleEntry>();
for (const e of subtitleEntries) {
  if (e.tiktok_id) byTiktok.set(e.tiktok_id, e);
  if (e.youtube_id) byYoutube.set(e.youtube_id, e);
}

/** Запись по ролику сети: TikTok и YouTube — по id, у Instagram своих id в индексе нет (копия подшивается через скетч). */
export function subtitleFor(platform: string, id: string): SubtitleEntry | null {
  if (platform === "tiktok") return byTiktok.get(String(id)) ?? null;
  if (platform === "youtube") return byYoutube.get(String(id)) ?? null;
  return null;
}

/**
 * Запись для скетча по его копиям в сетях: TikTok (главный id), потом YouTube; из нескольких — та, у которой есть текст
 * (у ролика может быть папка-заглушка «нет файла» с одной ссылкой и настоящая папка с другой).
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

/** Дорожки записи с адресами файлов (основная первой). */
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

/** Реплики файла дорожки по имени (читается один раз за сборку). Нет файла — пустой список. */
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

/** Реплики основной дорожки записи. */
export const cuesOf = (e: SubtitleEntry): Cue[] => (e.subtitles ? cuesOfFile(e.subtitles.ru.vtt) : []);

/** Содержимое файла субтитров записи по имени (<id>.ru.vtt или .srt): текст YouTube из памяти сборки, остальное — из data/subtitles/. */
export function subtitleFile(name: string): string {
  return inlineFiles.get(path.basename(name)) ?? fs.readFileSync(path.join(SUBTITLES_DIR, path.basename(name)), "utf8");
}
