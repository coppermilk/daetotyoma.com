/**
 * Подмешивание субтитров YouTube к индексу текста с NAS (docs/SUBTITLES.md) — чистая функция без зависимостей (её проверяет npm test).
 *
 * Оба источника законные и отдаются оба (решение Тёмы): у записи список дорожек `tracks` — текст с NAS (субтитры из монтажа или
 * Whisper) и субтитры YouTube (свои или автоматические), если они есть. Основная дорожка — поля `subtitles`, `source`, `cues`, `words`
 * записи — самая точная из имеющихся: NAS, иначе YouTube. Запись с NAS без текста получает основной дорожкой YouTube, а ролик канала,
 * которого на NAS нет совсем, — свою запись `yt-<id>`. Так текст есть у каждого ролика, даже если на компьютере Тёмы синхронизация
 * не запускалась.
 */
export interface CaptionItem {
  source: "youtube" | "youtube-asr";
  language: string | null;
  updated: string | null;
  quality: "ok" | "review" | "empty";
  flags: string[];
  cues: { start: number; end: number; text: string }[];
  words: number;
  vtt: string;
  srt: string;
}
export interface FeedVideo {
  id: string;
  title?: string;
  published_at?: string | null;
  seconds?: number | null;
  url?: string;
}

/** Одна дорожка текста ролика: откуда, какого качества и имена её файлов (в data/subtitles/ или в памяти сборки). */
export interface Track {
  source: string | null;
  quality: string;
  flags: string[];
  cues: number;
  words: number;
  vtt: string;
  srt: string;
  primary: boolean;
}

export interface MergeableEntry {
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
  source: string | null;
  source_sha1: string | null;
  model: string | null;
  quality: string;
  flags: string[];
  manual: boolean;
  tracks?: Track[];
}

const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const stripTags = (s: string) => s.replace(TAG_RE, "").replace(/\s+/g, " ").trim();

/** Имена файлов дорожки YouTube: основная — <id>.ru.vtt, дополнительная к тексту с NAS — <id>.youtube.ru.vtt. */
const ytFiles = (id: string, primary: boolean) =>
  primary ? { vtt: `${id}.ru.vtt`, srt: `${id}.ru.srt` } : { vtt: `${id}.youtube.ru.vtt`, srt: `${id}.youtube.ru.srt` };

export function mergeYoutubeCaptions<E extends MergeableEntry>(
  entries: E[],
  captions: Record<string, CaptionItem>,
  videos: FeedVideo[] = [],
): { entries: E[]; inline: Map<string, string>; filled: number; added: number; alongside: number } {
  /** имя файла → текст: файлы дорожек YouTube, которых нет в data/subtitles/ */
  const inline = new Map<string, string>();
  const usable = (c: CaptionItem | undefined): c is CaptionItem => !!c && c.cues.length > 0;
  const ytTrack = (c: CaptionItem, id: string, primary: boolean): Track => {
    const f = ytFiles(id, primary);
    inline.set(f.vtt, c.vtt);
    inline.set(f.srt, c.srt);
    return { source: c.source, quality: c.quality, flags: c.flags, cues: c.cues.length, words: c.words, ...f, primary };
  };
  const nasTrack = (e: E): Track[] =>
    e.subtitles
      ? [
          {
            source: e.source,
            quality: e.quality,
            flags: e.flags,
            cues: e.cues,
            words: e.words,
            vtt: e.subtitles.ru.vtt,
            srt: e.subtitles.ru.srt,
            primary: true,
          },
        ]
      : [];
  const asPrimary = (c: CaptionItem, e: E): E => {
    const t = ytTrack(c, e.id, true);
    return {
      ...e,
      subtitles: { ru: { vtt: t.vtt, srt: t.srt } },
      cues: t.cues,
      words: t.words,
      source: c.source,
      source_sha1: null,
      model: c.language ? `youtube:${c.language}` : "youtube",
      quality: c.quality,
      flags: c.flags,
      manual: false,
      tracks: [t],
    };
  };
  let filled = 0,
    added = 0,
    alongside = 0;
  const known = new Set<string>();
  const out = entries.map((e) => {
    if (e.youtube_id) known.add(e.youtube_id);
    const c = e.youtube_id ? captions[e.youtube_id] : undefined;
    if (!usable(c)) return { ...e, tracks: nasTrack(e) };
    if (e.subtitles) {
      alongside++;
      return { ...e, tracks: [...nasTrack(e), ytTrack(c, e.id, false)] };
    }
    filled++;
    return asPrimary(c, e);
  });
  const ids = new Set(out.map((e) => e.id));
  const feed = new Map(videos.map((v) => [v.id, v]));
  for (const [ytId, c] of Object.entries(captions)) {
    if (known.has(ytId) || !usable(c)) continue;
    const v = feed.get(ytId);
    if (!v) continue; // ролика нет в публичном фиде — не показываем
    const id = `yt-${ytId}`;
    if (ids.has(id)) continue;
    ids.add(id);
    const title = v.title || "";
    const base = {
      id,
      folder: "",
      title: stripTags(title) || title,
      signature: title,
      hashtags: [...new Set(title.match(TAG_RE) || [])],
      date: (v.published_at || "").slice(0, 10),
      tiktok_id: null,
      tiktok_url: null,
      youtube_id: ytId,
      youtube_url: `https://www.youtube.com/watch?v=${ytId}`,
      public: true,
      youtube_access: "public",
      duration_s: v.seconds ?? null,
      note: "текст с YouTube: на NAS ещё не синхронизирован",
      subtitles: null,
      cues: 0,
      words: 0,
      source: null,
      source_sha1: null,
      model: null,
      quality: "none",
      flags: [],
      manual: false,
    } as unknown as E;
    out.push(asPrimary(c, base));
    added++;
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { entries: out, inline, filled, added, alongside };
}
