/**
 * Субтитры роликов (текст ролика с таймкодами) — слой данных над `data/subtitles/` (docs/SUBTITLES.md).
 *
 * Индекс `data/subtitles/index.json` и файлы `<id>.ru.vtt` / `<id>.ru.srt` пишет `scripts/subtitles.mjs` из папок FilmCraft на
 * компьютере Тёмы; сборка их только читает. `id` записи — id ролика TikTok, а без него `yt-<id YouTube>`; к скетчу сборки запись
 * привязывается по id ролика в сети (TikTok или YouTube), поэтому склейка копий (src/lib/shorts.ts) остаётся единственным правилом
 * «что считать одним скетчем», а субтитры лишь подшиваются к ней. Цифр аудитории здесь нет и быть не должно (правило truth).
 */
import fs from 'node:fs';
import path from 'node:path';
import { subtitlesIndex } from './data';
import { parseVtt, type Cue } from './vtt';

export { parseVtt, parseTimestamp, transcriptText, type Cue } from './vtt';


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
  source: 'whisper' | 'editor-srt' | null;
  source_sha1: string | null;
  model: string | null;
  quality: 'ok' | 'review' | 'empty' | 'none';
  flags: string[];
  manual: boolean;
}

/** Краткая карточка субтитров у строки скетча в /admin/videos.json и у команды videos: без текста, только что есть и где лежит. */
export interface SubtitleSummary {
  id: string;
  source: SubtitleEntry['source'];
  quality: SubtitleEntry['quality'];
  flags: string[];
  cues: number;
  words: number;
  manual: boolean;
  vtt: string | null; // адрес файла под паролем админки
  srt: string | null;
}

export const SUBTITLES_DIR = path.resolve('data/subtitles');
/** Адреса файлов в сборке (под паролем админки, как и остальные выгрузки). */
export const SUBTITLES_URL = '/admin/subtitles';

export const subtitleEntries: SubtitleEntry[] = (subtitlesIndex.entries as SubtitleEntry[]).filter((e) => e.public);

const byTiktok = new Map<string, SubtitleEntry>();
const byYoutube = new Map<string, SubtitleEntry>();
for (const e of subtitleEntries) {
  if (e.tiktok_id) byTiktok.set(e.tiktok_id, e);
  if (e.youtube_id) byYoutube.set(e.youtube_id, e);
}

/** Запись по ролику сети: TikTok и YouTube — по id, у Instagram своих id в индексе нет (копия подшивается через скетч). */
export function subtitleFor(platform: string, id: string): SubtitleEntry | null {
  if (platform === 'tiktok') return byTiktok.get(String(id)) ?? null;
  if (platform === 'youtube') return byYoutube.get(String(id)) ?? null;
  return null;
}

/**
 * Запись для скетча по его копиям в сетях: TikTok (главный id), потом YouTube; из нескольких — та, у которой есть текст
 * (у ролика может быть папка-заглушка «нет файла» с одной ссылкой и настоящая папка с другой).
 */
export function subtitleForSketch(by: Partial<Record<string, { id: string } | undefined>>): SubtitleEntry | null {
  const found = [by.tiktok && subtitleFor('tiktok', by.tiktok.id), by.youtube && subtitleFor('youtube', by.youtube.id)].filter((e): e is SubtitleEntry => !!e);
  return found.find((e) => e.subtitles) ?? found[0] ?? null;
}

export function subtitleUrls(e: SubtitleEntry): { vtt: string | null; srt: string | null } {
  return e.subtitles ? { vtt: `${SUBTITLES_URL}/${e.id}.ru.vtt`, srt: `${SUBTITLES_URL}/${e.id}.ru.srt` } : { vtt: null, srt: null };
}

export function summaryOf(e: SubtitleEntry): SubtitleSummary {
  return { id: e.id, source: e.source, quality: e.quality, flags: e.flags, cues: e.cues, words: e.words, manual: e.manual, ...subtitleUrls(e) };
}

const cueMemo = new Map<string, Cue[]>();

/** Реплики записи из её .vtt (читается один раз за сборку). Нет файла — пустой список. */
export function cuesOf(e: SubtitleEntry): Cue[] {
  if (!e.subtitles) return [];
  const hit = cueMemo.get(e.id);
  if (hit) return hit;
  let cues: Cue[] = [];
  try {
    cues = parseVtt(fs.readFileSync(path.join(SUBTITLES_DIR, e.subtitles.ru.vtt), 'utf8'));
  } catch (err) {
    console.warn(`[subtitles] ${e.subtitles.ru.vtt} не прочитан: ${(err as Error).message}`);
  }
  cueMemo.set(e.id, cues);
  return cues;
}

