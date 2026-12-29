// Subtitles the NAS makes on its own (task 850): a bot there transcribes a finished video that has no subtitles next to it and
// puts the text into its outbox; nas-update forwards it to the inbox of the go worker (kinds subs-ready and subs-bench). Here is
// the one description of those two bodies for both sides: the worker cleans what it stores (cleanSubsReady, cleanSubsBench), the
// edge reads the stored history and ties a text to a video of the build by the caption rule of the subtitle sync
// (shared/video-title.mjs). A text whose video is not out yet stays behind the admin password like the rest of the inbox and is
// shown only by the `subtitles` command, marked as waiting; nothing here reaches a public page.
import { normTitle, sameKey, inWindow, dayDiff, KEY_MIN } from "./video-title.mjs";

export const SUBS_READY_KIND = "subs-ready",
  SUBS_BENCH_KIND = "subs-bench";
/** One file of the outbox holds the newest texts; the limit of the body is the same number in nas-update (report.py, OUTBOX_LIMITS). */
export const SUBS_BODY_LIMIT = 64_000,
  SUBS_ITEMS_MAX = 30,
  SUBS_CUES_MAX = 400,
  SUBS_CUE_TEXT_MAX = 200,
  SUBS_PATH_MAX = 300,
  SUBS_TITLE_MAX = 200,
  SUBS_FLAGS_MAX = 12,
  /** How many messages of the kind the worker keeps, and how many of the newest the edge reads at a call: one message already
   *  holds the newest SUBS_ITEMS_MAX videos, the ones before it carry the videos that have left the file since. */
  SUBS_HISTORY = 20,
  SUBS_READ = 5;
export const SUBS_QUALITIES = ["ok", "review", "empty"];
/** The source name of such a text among the tracks of a video. */
export const NAS_SOURCE = "whisper-nas";
/** A text of a video that is not out yet carries this flag. */
export const UNRELEASED = "unreleased";

const KEY_RE = /^[0-9a-f]{40}$/;
const WORD_RE = /^[A-Za-z0-9._:-]{1,40}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const iso = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const seconds = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 86_400;
const count = (v, max = 1_000_000) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const line = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v);
const bad = (field, at = null) => ({ ok: false, field, at });

/** One cue [start, end, text]: the times grow, the text is one line. */
function cleanCue(c) {
  if (!Array.isArray(c) || c.length !== 3) return null;
  const [start, end, text] = c;
  if (!seconds(start) || !seconds(end) || end < start) return null;
  if (!line(text, SUBS_CUE_TEXT_MAX)) return null;
  return [start, end, text];
}

/**
 * The body of subs-ready: { generated_at, items: [{ key, path, title, date, duration_s, model, language, quality, flags, words,
 * cues, at }] }. The time of the file is generated_at, as in the other outbox files: nas-update leaves it out of the file's
 * fingerprint, so a rewrite with nothing new is not sent again.
 * Only these fields are kept. → { ok: true, body } | { ok: false, field, at } (at — which item).
 */
export function cleanSubsReady(body) {
  const list = Array.isArray(body?.items) ? body.items : null;
  if (!list || list.length > SUBS_ITEMS_MAX) return bad("items");
  const items = [];
  for (const [i, it] of list.entries()) {
    const at = `items[${i}]`;
    if (!isObject(it) || !KEY_RE.test(String(it.key ?? ""))) return bad("key", at);
    if (!line(it.path, SUBS_PATH_MAX) || it.path.startsWith("/") || it.path.split("/").includes(".."))
      return bad("path", at);
    if (!line(it.title, SUBS_TITLE_MAX)) return bad("title", at);
    if (!DAY_RE.test(String(it.date ?? "")) || Number.isNaN(Date.parse(it.date))) return bad("date", at);
    if (it.duration_s != null && !seconds(it.duration_s)) return bad("duration_s", at);
    if (!WORD_RE.test(String(it.model ?? ""))) return bad("model", at);
    if (!WORD_RE.test(String(it.language ?? ""))) return bad("language", at);
    if (!SUBS_QUALITIES.includes(it.quality)) return bad("quality", at);
    const flags = it.flags ?? [];
    if (!Array.isArray(flags) || flags.length > SUBS_FLAGS_MAX || !flags.every((f) => WORD_RE.test(String(f))))
      return bad("flags", at);
    if (!count(it.words)) return bad("words", at);
    if (!Array.isArray(it.cues) || it.cues.length > SUBS_CUES_MAX) return bad("cues", at);
    const cues = it.cues.map(cleanCue);
    if (cues.includes(null)) return bad("cues", at);
    items.push({
      key: it.key,
      path: it.path,
      title: it.title,
      date: it.date,
      duration_s: it.duration_s ?? null,
      model: it.model,
      language: it.language,
      quality: it.quality,
      flags: flags.map(String),
      words: it.words,
      cues,
      at: iso(it.at),
    });
  }
  if (new Set(items.map((it) => it.key)).size !== items.length) return bad("key", "items");
  return { ok: true, body: { generated_at: iso(body.generated_at), items } };
}

export const BENCH_DIRS_MAX = 50,
  BENCH_RUNS_MAX = 8,
  BENCH_FAILED_MAX = 10,
  BENCH_NAME_MAX = 120;
const names = (v) =>
  v == null
    ? []
    : Array.isArray(v) && v.length <= BENCH_DIRS_MAX && v.every((n) => line(n, BENCH_NAME_MAX))
      ? v.map(String)
      : null;
const countOrNull = (v, max) => v == null || count(v, max);

/**
 * The body of subs-bench: what the NAS is and how fast it transcribes. Only numbers, names of folders and short codes are kept:
 * { generated_at, watch, found, dirs, alike, videos, missing, done, failed, cpu, cores, ram_mb, ram_free_mb, runs, chosen, reason }.
 */
export function cleanSubsBench(body) {
  if (!line(body?.watch, SUBS_PATH_MAX)) return bad("watch");
  if (typeof body.found !== "boolean") return bad("found");
  const dirs = names(body.dirs),
    alike = names(body.alike);
  if (!dirs) return bad("dirs");
  if (!alike) return bad("alike");
  for (const f of ["videos", "missing", "done"]) if (!countOrNull(body[f])) return bad(f);
  if (body.cpu != null && !line(body.cpu, BENCH_NAME_MAX)) return bad("cpu");
  if (!countOrNull(body.cores, 4096)) return bad("cores");
  if (!countOrNull(body.ram_mb, 100_000_000)) return bad("ram_mb");
  if (!countOrNull(body.ram_free_mb, 100_000_000)) return bad("ram_free_mb");
  const runsIn = body.runs ?? [];
  if (!Array.isArray(runsIn) || runsIn.length > BENCH_RUNS_MAX) return bad("runs");
  const runs = [];
  for (const [i, r] of runsIn.entries()) {
    const at = `runs[${i}]`;
    if (!isObject(r) || !WORD_RE.test(String(r.model ?? ""))) return bad("model", at);
    if (r.file != null && !line(r.file, SUBS_PATH_MAX)) return bad("file", at);
    for (const f of ["duration_s", "seconds"]) if (r[f] != null && !(seconds(r[f]) || count(r[f]))) return bad(f, at);
    if (r.ratio != null && !(typeof r.ratio === "number" && Number.isFinite(r.ratio) && r.ratio >= 0))
      return bad("ratio", at);
    if (r.error != null && !line(r.error, BENCH_NAME_MAX)) return bad("error", at);
    runs.push({
      model: r.model,
      file: r.file ?? null,
      duration_s: r.duration_s ?? null,
      seconds: r.seconds ?? null,
      ratio: r.ratio ?? null,
      error: r.error ?? null,
    });
  }
  const failedIn = body.failed ?? [];
  if (!Array.isArray(failedIn) || failedIn.length > BENCH_FAILED_MAX) return bad("failed");
  const failed = [];
  for (const [i, f] of failedIn.entries()) {
    if (!isObject(f) || !line(f.path, SUBS_PATH_MAX) || !line(f.error, BENCH_NAME_MAX))
      return bad("failed", `failed[${i}]`);
    failed.push({ path: f.path, error: f.error });
  }
  if (body.chosen != null && !WORD_RE.test(String(body.chosen))) return bad("chosen");
  if (body.reason != null && !WORD_RE.test(String(body.reason))) return bad("reason");
  return {
    ok: true,
    body: {
      generated_at: iso(body.generated_at),
      watch: body.watch,
      found: body.found,
      dirs,
      alike,
      videos: body.videos ?? null,
      missing: body.missing ?? null,
      done: body.done ?? null,
      failed,
      cpu: body.cpu ?? null,
      cores: body.cores ?? null,
      ram_mb: body.ram_mb ?? null,
      ram_free_mb: body.ram_free_mb ?? null,
      runs,
      chosen: body.chosen ?? null,
      reason: body.reason ?? null,
    },
  };
}

/**
 * The texts the NAS has sent, each video once: history — the stored messages of subs-ready, newest first (the worker's order);
 * a video is its key, the newest message wins (a text made again replaces the old one). → items, newest first.
 */
export function nasItems(history) {
  const seen = new Map();
  for (const m of history || [])
    for (const it of m?.body?.items || [])
      if (it?.key && !seen.has(it.key)) seen.set(it.key, { ...it, received_at: m.received_at ?? null });
  return [...seen.values()].sort((a, b) => String(b.at ?? b.date).localeCompare(String(a.at ?? a.date)));
}

const cueLines = (cues) => (cues || []).map(([start, end, text]) => ({ start, end, text }));
const textOf = (cues) => (cues || []).map((c) => c[2]).join(" ");

/** The id a text has in the `subtitles` command while its video is not out: nas-<the first 12 characters of the key>. */
export const nasId = (item) => `nas-${String(item.key).slice(0, 12)}`;

/** A track of a build entry made of a NAS text: the shape of the entry's other tracks (cues — the count, cues_list — the lines). */
export const nasTrack = (item) => ({
  source: NAS_SOURCE,
  model: item.model,
  quality: item.quality,
  flags: item.flags || [],
  cues: (item.cues || []).length,
  words: item.words,
  vtt: null,
  srt: null,
  primary: false,
  text: textOf(item.cues),
  cues_list: cueLines(item.cues),
});

/** An entry of its own for a text whose video is not among the build's entries: not out yet, or its caption differs. */
export const nasEntry = (item) => ({
  id: nasId(item),
  title: item.title,
  date: item.date,
  tiktok_id: null,
  youtube_id: null,
  duration_s: item.duration_s,
  sketch: null,
  source: NAS_SOURCE,
  model: item.model,
  quality: item.quality,
  flags: [...(item.flags || []), UNRELEASED],
  manual: false,
  cues: cueLines(item.cues),
  words: item.words,
  vtt: null,
  srt: null,
  tracks: [],
  text: textOf(item.cues),
  path: item.path,
  pending: true,
});

/**
 * Ties the NAS texts to the build's entries by the rule of the subtitle sync: the caption keys match (or one starts the other,
 * 12 characters at least) and the video came out from a day before the file's date to 14 days after it; of several entries — the
 * nearest by date, an exact caption first. An entry takes one text: a second track next to the text it has, or its only text
 * when the build has none. A text with no entry stays one of its own (nasEntry).
 * → { entries, linked, waiting }: the entries with the tracks added, then the waiting texts, and the two counts.
 */
export function withNasSubs(entries, items) {
  const out = (entries || []).map((e) => ({ ...e, tracks: [...(e.tracks || [])] }));
  const keys = out.map((e) => [...new Set([e.title, e.signature].map(normTitle).filter((k) => k.length >= KEY_MIN))]);
  const taken = new Set();
  const waiting = [];
  let linked = 0;
  // older texts choose first, so a remake of a sketch does not take the text of the original
  for (const item of [...(items || [])].reverse()) {
    const key = normTitle(item.title);
    let best = null;
    if (key.length >= KEY_MIN)
      for (const [i, e] of out.entries()) {
        if (taken.has(i) || !keys[i].some((k) => sameKey(k, key)) || !inWindow(item.date, e.date)) continue;
        const score = (keys[i].includes(key) ? 0 : 100) + (e.date ? Math.abs(dayDiff(item.date, e.date)) : 50);
        if (!best || score < best.score) best = { i, score };
      }
    if (!best) {
      waiting.push(nasEntry(item));
      continue;
    }
    taken.add(best.i);
    linked++;
    const e = out[best.i];
    const track = nasTrack(item);
    if (e.source && e.quality !== "none") e.tracks.push(track);
    // the build has no text of this video at all: the NAS text is its text, not a second track
    else
      out[best.i] = {
        ...e,
        source: NAS_SOURCE,
        model: item.model,
        quality: item.quality,
        flags: [...(e.flags || []).filter((f) => f !== "no-transcript"), ...track.flags],
        cues: track.cues_list,
        words: item.words,
        text: track.text,
        tracks: [{ ...track, primary: true }, ...e.tracks],
      };
  }
  return { entries: [...waiting.reverse(), ...out], linked, waiting: waiting.length };
}
