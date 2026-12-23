/**
 * Mixing YouTube subtitles into the NAS text index (docs/SUBTITLES.md) — a pure dependency-free function (npm test checks it).
 *
 * Both sources are legitimate and both are served: an entry has a list of `tracks` — the NAS text (subtitles from the edit or
 * Whisper) and YouTube subtitles (own or automatic), if there are any. The main track — the entry's `subtitles`, `source`,
 * `cues`, `words` fields — is the most accurate one available: NAS, otherwise YouTube. A NAS entry without text gets YouTube as
 * its main track, and a channel video missing from the NAS entirely gets its own `yt-<id>` entry. So every video has text,
 * even if the sync was never run on Tyoma's computer.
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

/** One text track of a video: where it comes from, its quality and its file names (in data/subtitles/ or in build memory). */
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

/** File names of a YouTube track: as the main track — <id>.ru.vtt, as an extra to the NAS text — <id>.youtube.ru.vtt. */
const ytFiles = (id: string, primary: boolean) =>
  primary ? { vtt: `${id}.ru.vtt`, srt: `${id}.ru.srt` } : { vtt: `${id}.youtube.ru.vtt`, srt: `${id}.youtube.ru.srt` };

export function mergeYoutubeCaptions<E extends MergeableEntry>(
  entries: E[],
  captions: Record<string, CaptionItem>,
  videos: FeedVideo[] = [],
): { entries: E[]; inline: Map<string, string>; filled: number; added: number; alongside: number } {
  /** file name → text: YouTube track files that are not in data/subtitles/ */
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
    if (!v) continue; // the video is not in the public feed — not shown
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
