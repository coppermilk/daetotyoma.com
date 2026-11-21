/**
 * Подмешивание субтитров YouTube к индексу текста с NAS (docs/SUBTITLES.md) — чистая функция без зависимостей (её проверяет npm test).
 *
 * Приоритет источников: текст с NAS (субтитры из монтажа, Whisper) главнее; субтитры YouTube (свои или автоматические) берутся,
 * только когда у ролика текста с NAS нет — запись с NAS без текста получает текст YouTube, а ролик канала, которого на NAS нет совсем,
 * получает свою запись `yt-<id>`. Так сайт знает текст новых роликов, даже если на компьютере Тёмы синхронизация не запускалась.
 */
export interface CaptionItem {
  source: 'youtube' | 'youtube-asr';
  language: string | null;
  updated: string | null;
  quality: 'ok' | 'review' | 'empty';
  flags: string[];
  cues: { start: number; end: number; text: string }[];
  words: number;
  vtt: string;
  srt: string;
}
export interface FeedVideo { id: string; title?: string; published_at?: string | null; seconds?: number | null; url?: string }

export interface MergeableEntry {
  id: string; folder: string; title: string; signature: string; hashtags: string[]; date: string;
  tiktok_id: string | null; tiktok_url: string | null; youtube_id: string | null; youtube_url: string | null;
  public: boolean; youtube_access: string | null; duration_s: number | null; note: string | null;
  subtitles: { ru: { vtt: string; srt: string } } | null; cues: number; words: number;
  source: string | null; source_sha1: string | null; model: string | null; quality: string; flags: string[]; manual: boolean;
}

const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const stripTags = (s: string) => s.replace(TAG_RE, '').replace(/\s+/g, ' ').trim();

export function mergeYoutubeCaptions<E extends MergeableEntry>(entries: E[], captions: Record<string, CaptionItem>, videos: FeedVideo[] = []):
  { entries: E[]; inline: Map<string, { vtt: string; srt: string }>; filled: number; added: number } {
  const inline = new Map<string, { vtt: string; srt: string }>();
  const usable = (c: CaptionItem | undefined): c is CaptionItem => !!c && c.cues.length > 0;
  const withText = (c: CaptionItem, e: E): E => {
    inline.set(e.id, { vtt: c.vtt, srt: c.srt });
    return { ...e, subtitles: { ru: { vtt: `${e.id}.ru.vtt`, srt: `${e.id}.ru.srt` } }, cues: c.cues.length, words: c.words, source: c.source,
      source_sha1: null, model: c.language ? `youtube:${c.language}` : 'youtube', quality: c.quality, flags: c.flags, manual: false };
  };
  let filled = 0, added = 0;
  const known = new Set<string>();
  const out = entries.map((e) => {
    if (e.youtube_id) known.add(e.youtube_id);
    const c = e.youtube_id ? captions[e.youtube_id] : undefined;
    if (e.subtitles || !usable(c)) return e;
    filled++;
    return withText(c, e);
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
    const title = v.title || '';
    const base = {
      id, folder: '', title: stripTags(title) || title, signature: title, hashtags: [...new Set(title.match(TAG_RE) || [])], date: (v.published_at || '').slice(0, 10),
      tiktok_id: null, tiktok_url: null, youtube_id: ytId, youtube_url: `https://www.youtube.com/watch?v=${ytId}`,
      public: true, youtube_access: 'public', duration_s: v.seconds ?? null, note: 'текст с YouTube: на NAS ещё не синхронизирован',
      subtitles: null, cues: 0, words: 0, source: null, source_sha1: null, model: null, quality: 'none', flags: [], manual: false,
    } as unknown as E;
    out.push(withText(c, base));
    added++;
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { entries: out, inline, filled, added };
}
