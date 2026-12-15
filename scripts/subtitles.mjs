#!/usr/bin/env node
/**
 * Video subtitles: FilmCraft folders on the NAS → data/subtitles/ (index, <id>.ru.vtt and .srt). Details — docs/SUBTITLES.md.
 *
 * Runs on Tyoma's computer (the NAS is visible only from there); the site build does not depend on the NAS and reads the
 * already committed files.
 * Source for each video, by priority: <caption>.ru.srt in the project folder (subtitles from the edit), otherwise
 * транскрипция.json (faster-whisper large-v3, words with timecodes). Cutting into lines repeats the reference
 * scripts/reference/build_subtitles.py one to one: a line up to 56 characters and 5 s; a pause > 0.9 s, a new Whisper
 * segment and the end of a sentence start a new line; hallucinated credits are cut.
 *
 * The video's links are looked up by a ladder: data/subtitles/overrides.json → the folder's meta.json → the previous
 * index → the --table table (backfill) → network feeds (TikTok and YouTube from the social worker: caption and date). A
 * link found — the video is public, its files are in data/subtitles/; none — it lies in data/subtitles/_private/ (in
 * .gitignore) and waits for a link.
 *
 *   npm run subs                               sync (NAS root — FILMCRAFT_ROOT from .nas.env or the environment)
 *   npm run subs -- --dry-run --out .tmp-subs  build into another folder, do not touch data/
 *   npm run subs -- --check                    check the index and files (times grow, lines do not overlap, numbers add up)
 *   npm run subs -- --relink                   without the NAS: link _private entries to videos already out on the networks
 *   npm run subs -- --commit [--push]          after the sync — git commit of data/subtitles/ only (push is off by default)
 *   --root <path> --table <csv> --feeds <url|dir> --no-feeds
 *
 * Writes only to the repository's output folder; only reads the NAS. Does not overwrite entries with manual: true (a
 * manual .vtt edit).
 * Exit codes: 0 — all well or the NAS is unreachable (that is not an error), 1 — the check found problems or input files
 * were not read.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SOCIAL_URL } from "../shared/site.mjs";

// ---------- cutting parameters (as in the reference) ----------
export const MAX_LINE = 30; // characters per line (vertical video, narrow player)
export const MAX_CHARS = 56; // characters per cue (two lines)
export const MAX_DUR = 5.0; // seconds per cue
export const SPLIT_GAP = 0.9; // pause between words after which a cue starts anew
export const MIN_DUR = 0.6; // minimal display duration
export const TAIL = 0.12; // tail after the last word
export const MIN_WORDS_PER_SEC = 0.5;

const CREDIT_RE =
  /(субтитры\s+(сделал|создавал|подогнал|делал|предоставил)|редактор\s+субтитров|корректор\s+[а-яё]\.|dimatorzok|amara\.org|thanks for watching)/iu;
const HALLU_RE =
  /^(продолжение следует|спасибо за (просмотр|внимание|субтитры)|подписывайтесь на канал)[^\p{L}\p{N}_]*$/iu;
// words from the «Деликатное» section of AGENTS.md: only a flag for a person, the text is not changed
const SENSITIVE_RE =
  /(войн|призыв|мобилиз|(?<![\p{L}\p{N}_])тцк(?![\p{L}\p{N}_])|военком|обстрел|воздушн\w+ тревог|эвакуац|беженц|украин|росси|москал|вторжен)/giu;

const chars = (s) => [...s]; // length and slices by characters, like len() in Python
const clen = (s) => chars(s).length;

/** Rounding like Python's round(): a half goes to even. */
function roundHalfEven(x) {
  const f = Math.floor(x),
    diff = x - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}
const pad = (n, w = 2) => String(n).padStart(w, "0");
export function tsVtt(t) {
  let ms = roundHalfEven(Math.max(0, t) * 1000);
  const h = Math.floor(ms / 3600000);
  ms -= h * 3600000;
  const m = Math.floor(ms / 60000);
  ms -= m * 60000;
  const s = Math.floor(ms / 1000);
  ms -= s * 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
}
export const tsSrt = (t) => tsVtt(t).replace(".", ",");
export function parseTs(s) {
  const [h, m, rest] = s.trim().replace(",", ".").split(":");
  return Number(h) * 3600 + Number(m) * 60 + Number(rest);
}

/** Joining Whisper words: "-ля" (a hyphen right against the word) is glued to the previous word without a space. */
export function joinWords(tokens) {
  let out = "";
  for (const t of tokens) {
    if (out && /^-[\p{L}\p{N}_]/u.test(t)) out += t;
    else out += (out ? " " : "") + t;
  }
  return out;
}

/** One line if it fits, otherwise two by sense (the space closest to the middle). */
export function wrapTwoLines(text) {
  const cs = chars(text);
  if (cs.length <= MAX_LINE) return text;
  const mid = cs.length / 2;
  let best = null,
    bd = 1e9;
  cs.forEach((c, i) => {
    if (c === " ") {
      const d = Math.abs(i - mid);
      if (d < bd) {
        best = i;
        bd = d;
      }
    }
  });
  if (best === null) return text;
  return cs.slice(0, best).join("") + "\n" + cs.slice(best + 1).join("");
}

// ---------- Whisper → cues ----------
/** Words [start, end, text, segIdx, segFirst]; caption credits and hallucinations are thrown out. */
export function whisperWords(tr) {
  const out = [],
    dropped = [];
  (tr.segments || []).forEach((seg, si) => {
    const text = String(seg.text || "").trim();
    const ns = seg.no_speech_prob || 0;
    if (!text) return;
    if (CREDIT_RE.test(text)) {
      dropped.push(["credit", text]);
      return;
    }
    if (HALLU_RE.test(text) && ns > 0.5) {
      dropped.push(["hallucination", text]);
      return;
    }
    if (ns > 0.85 && (seg.avg_logprob || 0) < -0.9) {
      dropped.push(["no-speech", text]);
      return;
    }
    let ws = (seg.words || []).filter((w) => String(w.word || "").trim());
    if (!ws.length) {
      // no word-level timecodes — spread evenly over the segment
      const toks = text.trim().split(/\s+/);
      const a = seg.start,
        b = seg.end,
        step = (b - a) / Math.max(1, toks.length);
      ws = toks.map((t, i) => ({ start: a + i * step, end: a + (i + 1) * step, word: t }));
    }
    ws.forEach((w, wi) => out.push([Number(w.start), Number(w.end), String(w.word).trim(), si, wi === 0]));
  });
  return { words: out, dropped };
}

export function buildCues(words) {
  const cues = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    cues.push({ start: cur[0][0], end: cur[cur.length - 1][1] + TAIL, text: joinWords(cur.map((w) => w[2])) });
    cur = [];
  };
  for (const w of words) {
    if (cur.length) {
      const textNow = joinWords(cur.map((x) => x[2]));
      const prev = cur[cur.length - 1];
      const gap = w[0] - prev[1];
      const newLen = clen(joinWords([...cur.map((x) => x[2]), w[2]]));
      let brk = false;
      if (newLen > MAX_CHARS) brk = true;
      else if (w[1] - cur[0][0] > MAX_DUR) brk = true;
      else if (gap > SPLIT_GAP) brk = true;
      else if (w[4] && clen(textNow) >= 10)
        brk = true; // a new Whisper segment = a new thought
      else if (/[.?!…]$/u.test(prev[2]) && clen(textNow) >= 12) brk = true;
      else if (/[,;:—–-]$/u.test(prev[2]) && clen(textNow) >= 30) brk = true;
      if (brk) flush();
    }
    cur.push(w);
  }
  flush();
  return cues;
}

export function finalizeTiming(cues) {
  cues.forEach((c, i) => {
    const nxt = i + 1 < cues.length ? cues[i + 1].start : null;
    let end = c.end;
    if (end - c.start < MIN_DUR) end = c.start + MIN_DUR;
    if (nxt !== null) end = Math.min(end, nxt - 0.04);
    if (end <= c.start) end = c.start + 0.2;
    c.end = end;
  });
  return cues;
}

/** Cues from a Whisper transcription: words → cues → timing; sparse / dropped / repetition flags — as in the reference. */
export function cuesFromWhisper(tr) {
  const { words, dropped } = whisperWords(tr);
  const cues = finalizeTiming(buildCues(words));
  const flags = [];
  const dur = tr.duration || 0;
  if (
    cues.length &&
    dur &&
    cues.reduce((n, c) => n + c.text.split(/\s+/).filter(Boolean).length, 0) / dur < MIN_WORDS_PER_SEC
  )
    flags.push("sparse");
  if (dropped.length) flags.push("dropped:" + [...new Set(dropped.map((d) => d[0]))].sort().join(","));
  for (let i = 0; i + 2 < cues.length; i++)
    if (cues[i].text === cues[i + 1].text && cues[i].text === cues[i + 2].text) {
      flags.push("repetition");
      break;
    }
  return { cues, flags };
}

// ---------- SRT from the edit → cues ----------
export function parseSrt(raw) {
  const text = raw.replace(/^﻿/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const cues = [];
  for (const block of text.trim().split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    if (lines.length < 2) continue;
    const i = /^\d+$/.test(lines[0].trim()) ? 1 : 0;
    const m = lines[i].match(/(\S+)\s*-->\s*(\S+)/);
    if (!m) continue;
    cues.push({
      start: parseTs(m[1]),
      end: parseTs(m[2]),
      text: lines
        .slice(i + 1)
        .map((l) => l.trim())
        .join(" "),
    });
  }
  return cues;
}

export function vttText(cues) {
  const parts = ["WEBVTT", "Kind: subtitles", "Language: ru", ""];
  cues.forEach((c, i) => parts.push(String(i + 1), `${tsVtt(c.start)} --> ${tsVtt(c.end)}`, wrapTwoLines(c.text), ""));
  return parts.join("\n");
}
export function srtText(cues) {
  const parts = [];
  cues.forEach((c, i) => parts.push(String(i + 1), `${tsSrt(c.start)} --> ${tsSrt(c.end)}`, wrapTwoLines(c.text), ""));
  return "﻿" + parts.join("\r\n");
}

// ---------- YouTube subtitles → cues (the fallback source when there is no NAS text; docs/SUBTITLES.md) ----------
const decodeEntities = (t) =>
  t
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
const TS_TAG = /<(\d\d:\d\d:\d\d\.\d{3}|\d\d:\d\d\.\d{3})>/;

/**
 * WebVTT blocks: { start, end, lines[] } (raw lines, tags not stripped). A block starts with a time line, not with an
 * empty line: YouTube puts a line of a single space under the time, and splitting by empty lines would tear the text
 * from its time.
 */
function vttBlocks(raw) {
  const out = [];
  const lines = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const ts = (x) => parseTs(x.length <= 9 ? `00:${x}` : x);
  let cur = null;
  lines.forEach((line, i) => {
    const m = line.match(/^\s*(\d[\d:.]*)\s*-->\s*(\d[\d:.]*)/);
    if (m) {
      cur = { start: ts(m[1]), end: ts(m[2]), lines: [] };
      out.push(cur);
      return;
    }
    if (!cur || line.trim() === "") return;
    if (/^\d+$/.test(line.trim()) && /-->/.test(lines[i + 1] || "")) return; // number of the next block
    cur.lines.push(line);
  });
  return out;
}

/**
 * YouTube subtitles (the captions.download answer, tfmt=vtt) → cues by the site's rules.
 * Automatic ones (asr) come as a "running line": each block has the previous line without tags and a new one with a
 * timecode for each word (<00:00:01.230><c> word</c>). We take only lines with timecodes — that way there are no
 * repeats — get words with times and cut them with the same buildCues/finalizeTiming as Whisper. Tyoma's own subtitles
 * (standard) and files without word-level timecodes are taken as they are (a repeat of the previous line at the start
 * of a block is dropped).
 */
export function cuesFromYoutubeVtt(raw) {
  const blocks = vttBlocks(String(raw || ""));
  const timed = blocks.some((b) => b.lines.some((l) => TS_TAG.test(l)));
  if (timed) {
    const words = [];
    for (const b of blocks) {
      for (const line of b.lines) {
        if (!TS_TAG.test(line)) continue;
        // "word<ts><c> word</c><ts><c> word</c>": the first word from the block start, each next one from its own timecode
        const parts = line.split(/<(\d\d:\d\d:\d\d\.\d{3}|\d\d:\d\d\.\d{3})>/);
        let t = b.start;
        const seq = [];
        for (let i = 0; i < parts.length; i++) {
          if (i % 2 === 1) {
            t = parseTs(parts[i].length <= 9 ? `00:${parts[i]}` : parts[i]);
            continue;
          }
          const text = decodeEntities(parts[i].replace(/<[^>]+>/g, "")).trim();
          for (const w of text.split(/\s+/).filter(Boolean)) seq.push([t, w]);
        }
        seq.forEach(([start, w], i) =>
          words.push([start, i + 1 < seq.length ? seq[i + 1][0] : b.end, w, words.length, words.length === 0]),
        );
      }
    }
    // a word ends no later than the next one starts (the running line stretches the block end to the next word)
    for (let i = 0; i + 1 < words.length; i++) if (words[i][1] > words[i + 1][0]) words[i][1] = words[i + 1][0];
    return finalizeTiming(buildCues(words));
  }
  const cues = [];
  let last = "";
  for (const b of blocks) {
    let lines = b.lines.map((l) => decodeEntities(l.replace(/<[^>]+>/g, "")).trim()).filter(Boolean);
    if (lines.length && lines[0] === last) lines = lines.slice(1);
    if (!lines.length || b.end - b.start < 0.05) continue;
    last = lines[lines.length - 1];
    cues.push({ start: b.start, end: b.end, text: lines.join(" ") });
  }
  return finalizeTiming(cues);
}

/** A YouTube subtitles entry for the build: cues, words, quality, flags and ready .vtt/.srt texts. */
export function youtubeCaptionEntry(item, seconds = null) {
  const cues = cuesFromYoutubeVtt(item.vtt);
  const words = wordCount(cues);
  const flags = [];
  if (cues.length && seconds && words / seconds < MIN_WORDS_PER_SEC) flags.push("sparse");
  const sens = sensitiveWords(cues);
  if (sens.length) flags.push("sensitive:" + sens.join(","));
  if (!cues.length) flags.push("empty");
  return {
    source: item.kind === "asr" ? "youtube-asr" : "youtube",
    language: item.language || null,
    updated: item.updated || null,
    quality: !cues.length ? "empty" : flags.includes("sparse") ? "review" : "ok",
    flags,
    cues: cues.map((c) => ({
      start: Math.round(c.start * 1000) / 1000,
      end: Math.round(c.end * 1000) / 1000,
      text: c.text,
    })),
    words,
    vtt: vttText(cues),
    srt: srtText(cues),
  };
}

export const sensitiveWords = (cues) =>
  [...new Set(cues.flatMap((c) => [...c.text.matchAll(SENSITIVE_RE)].map((m) => m[0].toLowerCase())))].sort();
export const wordCount = (cues) => cues.reduce((n, c) => n + c.text.split(/\s+/).filter(Boolean).length, 0);

// ---------- video links ----------
export const tiktokIdOf = (url) => (String(url || "").match(/\/video\/(\d+)/) || [])[1] || null;
export const youtubeIdOf = (url) =>
  (String(url || "").match(/[?&]v=([\w-]{11})/) ||
    String(url || "").match(/(?:shorts|embed|live)\/([\w-]{11})/) ||
    String(url || "").match(/youtu\.be\/([\w-]{11})/) ||
    [])[1] || null;
const TAG_RE = /#[\p{L}\p{N}_]+/gu;
/** Video caption → comparison key: without hashtags, handles and links, lowercase, ё = е, only letters and digits. */
// Latin letters that look like Russian ones (they occur in captions: «пришeл» with a Latin e) are read as Russian inside
// Russian words
const HOMO = { a: "а", e: "е", o: "о", p: "р", c: "с", x: "х", y: "у", k: "к", m: "м", t: "т", h: "н", b: "в" };
const fixHomoglyphs = (w) => (/[а-яё]/.test(w) && /[a-z]/.test(w) ? w.replace(/[aeopcxykmthb]/g, (c) => HOMO[c]) : w);
export const normTitle = (s) =>
  String(s || "")
    .replace(TAG_RE, " ")
    .replace(/@\S+|https?:\/\/\S+/g, " ")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .map(fixHomoglyphs)
    .join(" ");
const hashtagsOf = (s) => [...new Set(String(s || "").match(TAG_RE) || [])];
const dayDiff = (a, b) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000);

/**
 * A video in a network feed by caption and date: the keys match (or one is the start of the other, at least 12
 * characters) and it was published from the project day minus 1 to plus 14 days (a video comes out a few days after the
 * edit). Of several — the nearest by date.
 */
export function matchFeedItem(items, titles, date, skip = () => false) {
  const keys = [...new Set(titles.map(normTitle).filter((k) => k.length >= 4))];
  let best = null;
  for (const it of items) {
    if (!it.key || skip(it)) continue;
    const hit = keys.some(
      (k) =>
        k === it.key || (Math.min(k.length, it.key.length) >= 12 && (k.startsWith(it.key) || it.key.startsWith(k))),
    );
    if (!hit) continue;
    const d = it.date && date ? dayDiff(date, it.date) : 0;
    if (it.date && date && (d < -1 || d > 14)) continue;
    const exact = keys.includes(it.key) ? 0 : 1;
    const score = exact * 100 + Math.abs(d);
    if (!best || score < best.score) best = { ...it, score };
  }
  return best;
}

/** TikTok and YouTube feeds in one shape {id, key, date, title, url}: from src/data/*.json after prebuild, from the worker's raw feeds or by address. */
export async function loadFeeds(source, log = () => {}) {
  const feeds = { tiktok: [], youtube: [] };
  const readJson = async (p) => {
    try {
      return JSON.parse(await fs.promises.readFile(p, "utf8"));
    } catch {
      return null;
    }
  };
  const fetchJson = async (u) => {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const isUrl = /^https?:\/\//.test(source);
  const tt = isUrl
    ? await fetchJson(`${source.replace(/\/$/, "")}/tiktok/feed.json`)
    : await readJson(path.join(source, "tiktok.json"));
  const yt = isUrl
    ? await fetchJson(`${source.replace(/\/$/, "")}/youtube/feed.json`)
    : await readJson(path.join(source, "youtube.json"));
  for (const v of tt?.videos || []) {
    const title = `${v.title || ""} ${v.description || v.video_description || ""}`.trim();
    const date = v.created_at || (v.create_time ? new Date(v.create_time * 1000).toISOString() : null);
    feeds.tiktok.push({
      id: String(v.id),
      key: normTitle(v.description || v.video_description || v.title),
      key2: normTitle(v.title),
      date,
      title,
      url: `https://www.tiktok.com/@da_eto_tyoma/video/${v.id}`,
    });
  }
  for (const v of yt?.items || yt?.videos || []) {
    feeds.youtube.push({
      id: String(v.id),
      key: normTitle(v.title),
      date: v.published_at || v.published || null,
      title: v.title || "",
      url: `https://www.youtube.com/watch?v=${v.id}`,
    });
  }
  // for TikTok the caption (description) is the main key, the short title a fallback
  feeds.tiktok = feeds.tiktok.flatMap((it) => (it.key2 && it.key2 !== it.key ? [it, { ...it, key: it.key2 }] : [it]));
  log(`фиды: TikTok ${tt ? feeds.tiktok.length : "—"}, YouTube ${yt ? feeds.youtube.length : "—"} (${source})`);
  return feeds;
}

// ---------- NAS walk ----------
const sha1 = (buf) => crypto.createHash("sha1").update(buf).digest("hex");
const readJsonFile = (p) => JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
const listDirs = (p, re = /./) =>
  fs
    .readdirSync(p, { withFileTypes: true })
    .filter((e) => e.isDirectory() && re.test(e.name))
    .map((e) => e.name)
    .sort();

/** Every project folder <year>/q<N>/<MMDD - Title> with its contents (without reading the video). */
export function scanRoot(root) {
  const folders = [];
  for (const y of listDirs(root, /^\d{4}$/))
    for (const q of listDirs(path.join(root, y)))
      for (const name of listDirs(path.join(root, y, q))) {
        const dir = path.join(root, y, q, name);
        const files = fs.readdirSync(dir);
        folders.push({ rel: `${y}\\${q}\\${name}`, year: y, name, dir, files });
      }
  return folders;
}

function readTable(csvPath) {
  if (!csvPath) return new Map();
  const raw = fs.readFileSync(csvPath, "utf8").replace(/^﻿/, "");
  const rows = parseCsv(raw);
  const head = rows.shift() || [];
  const map = new Map();
  for (const r of rows) {
    const row = Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]));
    if (row["Папка FilmCraft"]) map.set(row["Папка FilmCraft"].replace(/\//g, "\\"), row);
  }
  return map;
}
function parseCsv(text) {
  const rows = [];
  let row = [],
    cell = "",
    q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
      continue;
    }
    if (c === '"') q = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x !== ""));
}

const num = (v) => {
  const x = Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(x) && String(v ?? "").trim() !== "" ? x : null;
};

/**
 * One project folder → an entry draft and its cues (without writing to disk and without the final id: assignIds gives it
 * when all entries are known). `taken` — which network video ids already belong to other folders: a feed video that is
 * already someone's and has text is a duplicate copy of the same sketch, it gets no link; if it belongs to a placeholder
 * without text — we take it, and the placeholder merges into this entry.
 */
export function buildEntry(
  folder,
  { meta = {}, row = {}, override = {}, previous = null, feeds = null, taken = new Map() },
) {
  const { rel, name, dir, files } = folder;
  const mm = name.match(/^(\d\d)(\d\d)/);
  const folderDate = mm ? `${folder.year}-${mm[1]}-${mm[2]}` : "";
  const title = meta.title || row["Название"] || previous?.title || name.split(" - ").slice(1).join(" - ") || name;
  const date = meta.date_local || row["Дата"] || previous?.date || folderDate;
  const mp4 = files.filter((f) => /\.mp4$/i.test(f) && f !== "transition.mp4").sort()[0] || null;
  const signature =
    meta.signature ||
    row["Подпись (с хештегами)"] ||
    previous?.signature ||
    (mp4 ? mp4.replace(/\.mp4$/i, "") : "") ||
    title;
  const hashtags =
    Array.isArray(meta.hashtags) && meta.hashtags.length
      ? meta.hashtags
      : previous?.hashtags?.length
        ? previous.hashtags
        : hashtagsOf(signature);

  // link ladder: overrides → meta → table → previous index → feeds
  let ttId =
    override.tiktok_id ||
    tiktokIdOf(meta.tiktok?.url || meta.tiktok_url) ||
    meta.tiktok_id ||
    tiktokIdOf(row["TikTok"]) ||
    previous?.tiktok_id ||
    null;
  let ytId =
    override.youtube_id ||
    youtubeIdOf(row["YouTube"]) ||
    meta.youtube_id ||
    youtubeIdOf(meta.youtube?.url) ||
    previous?.youtube_id ||
    null;
  let ttUrl = row["TikTok"] || (previous?.tiktok_id === ttId ? previous?.tiktok_url : null) || null;
  let ytUrl = row["YouTube"] || (previous?.youtube_id === ytId ? previous?.youtube_url : null) || null;
  let ytAccess = (row["Доступ на YouTube"] || meta.youtube?.privacy || previous?.youtube_access || "").toLowerCase();
  const found = [],
    absorbs = [];
  const owner = (net, id) => {
    const t = taken.get(`${net}:${id}`);
    return t && t.folder !== rel ? t : null;
  };
  const pick = (net, items) => {
    const m = matchFeedItem(items, [signature, title], date, (it) => owner(net, it.id)?.hasText);
    if (!m) return null;
    const o = owner(net, m.id);
    if (o) absorbs.push(o.folder);
    found.push(net);
    return m;
  };
  if (feeds) {
    if (!ttId) {
      const m = pick("tiktok", feeds.tiktok);
      if (m) {
        ttId = m.id;
        ttUrl = m.url;
      }
    }
    if (!ytId) {
      const m = pick("youtube", feeds.youtube);
      if (m) {
        ytId = m.id;
        ytUrl = m.url;
        ytAccess = "public";
      }
    } else if (!ytAccess && feeds.youtube.some((it) => it.id === ytId)) ytAccess = "public"; // the video is visible in the channel's open feed
  }
  if (ttId && !ttUrl) ttUrl = `https://www.tiktok.com/@da_eto_tyoma/video/${ttId}`;
  if (ytId && !ytUrl) ytUrl = `https://www.youtube.com/watch?v=${ytId}`;
  const ttView = String(meta.tiktok?.who_can_view || "").toLowerCase();
  let isPublic = Boolean((ttId && (ttView === "everyone" || ttView === "")) || ytAccess === "public");
  if (!ttId && !ytId) isPublic = false;
  if (typeof override.public === "boolean") isPublic = override.public;
  if (override.hide) isPublic = false;

  // text source
  const srts = files.filter((f) => f.endsWith(".ru.srt")).sort();
  const trName = files.includes("транскрипция.json") ? "транскрипция.json" : null;
  const flags = [];
  let source = null,
    srcHash = null,
    cues = [];
  let model = null;
  if (files.includes("transcript-model.json")) {
    try {
      model = readJsonFile(path.join(dir, "transcript-model.json")).model ?? null;
    } catch {
      model = null;
    }
  }
  if (srts.length) {
    const buf = fs.readFileSync(path.join(dir, srts[0]));
    source = "editor-srt";
    srcHash = sha1(buf);
    cues = parseSrt(buf.toString("utf8"));
  } else if (trName) {
    const buf = fs.readFileSync(path.join(dir, trName));
    source = "whisper";
    srcHash = sha1(buf);
    const built = cuesFromWhisper(JSON.parse(buf.toString("utf8")));
    cues = built.cues;
    flags.push(...built.flags);
  } else flags.push("no-transcript");

  const sens = sensitiveWords(cues);
  if (sens.length) flags.push("sensitive:" + sens.join(","));
  if (source && !cues.length) flags.push("empty");
  const quality = flags.includes("no-transcript")
    ? "none"
    : flags.includes("empty")
      ? "empty"
      : flags.includes("sparse")
        ? "review"
        : "ok";
  const entry = {
    id: ttId || (ytId ? `yt-${ytId}` : `nas-${date}-${name.slice(0, 4)}`),
    folder: rel,
    title,
    signature,
    hashtags,
    date,
    tiktok_id: ttId,
    tiktok_url: ttUrl,
    youtube_id: ytId,
    youtube_url: ytUrl,
    public: isPublic,
    youtube_access: ytAccess || null,
    duration_s: meta.youtube?.duration_s ?? num(row["Длительность, с"]) ?? previous?.duration_s ?? null,
    note: override.hide ? "скрыт в overrides.json" : row["Примечание"] || previous?.note || null,
    subtitles: null,
    cues: cues.length,
    words: wordCount(cues),
    source,
    source_sha1: srcHash,
    model,
    quality,
    flags,
    manual: Boolean(previous?.manual),
  };
  return { entry, cues, found, absorbs };
}

/** Cues from the entry's saved .vtt (a manual edit or linking without the NAS). */
const cuesFromFile = (out, e) => {
  const p = e?.subtitles ? path.join(out, e.subtitles.ru.vtt) : null;
  return p && fs.existsSync(p) ? parseSrt(fs.readFileSync(p, "utf8").replace(/^WEBVTT[\s\S]*?\n\n/, "")) : [];
};

/** Network video ids → owner folder from the previous index (for merging placeholders and guarding against duplicates). */
function takenMap(entries) {
  const m = new Map();
  for (const e of entries) {
    for (const [net, id] of [
      ["tiktok", e.tiktok_id],
      ["youtube", e.youtube_id],
    ])
      if (id) {
        const prev = m.get(`${net}:${id}`);
        if (!prev || (!prev.hasText && e.subtitles))
          m.set(`${net}:${id}`, { folder: e.folder, hasText: Boolean(e.subtitles) });
      }
  }
  return m;
}

/**
 * Final layout: placeholders absorbed by an entry with text go away (their links move to it); ids without repeats (entries
 * with text first — they get the "clean" id); file paths by publicity.
 */
function assignIds(built) {
  const absorbed = new Set(built.flatMap((b) => b.absorbs));
  const byFolder = new Map(built.map((b) => [b.entry.folder, b]));
  for (const b of built)
    for (const f of b.absorbs) {
      const stub = byFolder.get(f)?.entry;
      if (!stub) continue;
      const e = b.entry;
      if (!e.tiktok_id && stub.tiktok_id) {
        e.tiktok_id = stub.tiktok_id;
        e.tiktok_url = stub.tiktok_url;
      }
      if (!e.youtube_id && stub.youtube_id) {
        e.youtube_id = stub.youtube_id;
        e.youtube_url = stub.youtube_url;
        e.youtube_access = stub.youtube_access;
      }
      e.duration_s ??= stub.duration_s;
      if (e.tiktok_id || e.youtube_access === "public") e.public = e.public || !e.note?.startsWith("скрыт");
      e.id = e.tiktok_id || (e.youtube_id ? `yt-${e.youtube_id}` : e.id);
    }
  const kept = built.filter(
    (b) => !absorbed.has(b.entry.folder) || built.some((x) => x.entry.folder === b.entry.folder && x.absorbs.length),
  );
  const used = new Set();
  const order = [...kept].sort(
    (a, b) =>
      Number(!b.cues.length) - Number(!a.cues.length) ||
      (a.entry.date < b.entry.date ? -1 : a.entry.date > b.entry.date ? 1 : 0),
  );
  for (const b of order) {
    const base = b.entry.id;
    let id = base,
      n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    b.entry.id = id;
    const prefix = b.entry.public ? "" : "_private/";
    b.entry.subtitles = b.cues.length ? { ru: { vtt: `${prefix}${id}.ru.vtt`, srt: `${prefix}${id}.ru.srt` } } : null;
  }
  return { kept, absorbed: [...absorbed] };
}

// ---------- reading/writing the output folder ----------
const pack = (items, generated) => ({
  generated,
  language: "ru",
  source:
    "Субтитры роликов: папки FilmCraft на NAS → scripts/subtitles.mjs (docs/SUBTITLES.md). Цифры аудитории здесь не хранятся — они только в src/lib/truth.ts.",
  count: items.length,
  entries: items,
});
const readIndex = (p) => {
  try {
    return readJsonFile(p).entries || [];
  } catch {
    return [];
  }
};
const byDate = (a, b) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0;

export function loadOutput(out) {
  const entries = [...readIndex(path.join(out, "index.json")), ...readIndex(path.join(out, "_private", "index.json"))];
  return { byFolder: new Map(entries.map((e) => [e.folder, e])), entries };
}

function report(entries) {
  const count = (arr) =>
    Object.fromEntries([...arr.reduce((m, k) => m.set(String(k), (m.get(String(k)) || 0) + 1), new Map())]);
  const sens = entries.filter((e) => e.flags.some((f) => f.startsWith("sensitive:")));
  const L = [
    `Папок проектов: ${entries.length}`,
    `С субтитрами: ${entries.filter((e) => e.subtitles).length}`,
    `Публичных (идут на сайт): ${entries.filter((e) => e.public && e.subtitles).length}`,
    `Не для публики (в _private): ${entries.filter((e) => !e.public && e.subtitles).length}`,
    `Источник: ${JSON.stringify(count(entries.map((e) => e.source)))}`,
    `Качество: ${JSON.stringify(count(entries.map((e) => e.quality)))}`,
    `Реплик всего: ${entries.reduce((n, e) => n + e.cues, 0)}; слов: ${entries.reduce((n, e) => n + e.words, 0)}`,
    "",
    "--- без субтитров / пустые / на проверку:",
    ...entries
      .filter((e) => e.quality !== "ok")
      .map((e) => `  [${e.quality}] ${e.folder}  flags=${JSON.stringify(e.flags)}  public=${e.public}`),
    "",
    "--- не публичные (ждут ссылку, закрытые копии или скрыты):",
    ...entries
      .filter((e) => !e.public)
      .map((e) => `  ${e.folder}  yt=${e.youtube_access} tt=${Boolean(e.tiktok_id)} note=${e.note}`),
    "",
    "--- чувствительные слова (Деликатное): проверить Тёме",
    ...sens.map((e) => `  ${e.folder}: ${e.flags.find((f) => f.startsWith("sensitive:")).slice(10)}`),
  ];
  return L.join("\n") + "\n";
}

/** Writes entries and files to out; touches only what changed. Returns a summary. */
function writeOut(out, entries, writes, prev) {
  const stats = {
    created: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    new_entries: 0,
    changed_entries: 0,
    dropped_entries: 0,
  };
  fs.mkdirSync(path.join(out, "_private"), { recursive: true });
  for (const [relPath, text] of writes) {
    const p = path.join(out, relPath);
    const old = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
    if (old === text) {
      stats.unchanged++;
      continue;
    }
    fs.writeFileSync(p, text, "utf8");
    if (old === null) stats.created++;
    else stats.updated++;
  }
  for (const sub of ["", "_private"]) {
    const dir = path.join(out, sub);
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (/\.ru\.(vtt|srt)$/.test(f) && !writes.has(sub ? `${sub}/${f}` : f)) {
        fs.unlinkSync(path.join(dir, f));
        stats.removed++;
      }
    }
  }
  const now = new Map(entries.map((e) => [e.folder, e]));
  for (const e of entries) {
    const p = prev.byFolder.get(e.folder);
    if (!p) stats.new_entries++;
    else if (JSON.stringify(p) !== JSON.stringify(e)) stats.changed_entries++;
  }
  for (const f of prev.byFolder.keys()) if (!now.has(f)) stats.dropped_entries++;
  const changed = Boolean(
    stats.created ||
    stats.updated ||
    stats.removed ||
    stats.new_entries ||
    stats.changed_entries ||
    stats.dropped_entries,
  );
  const indexPath = path.join(out, "index.json");
  if (changed || !fs.existsSync(indexPath)) {
    const generated = new Date().toISOString().slice(0, 19);
    fs.writeFileSync(
      indexPath,
      JSON.stringify(
        pack(
          entries.filter((e) => e.public),
          generated,
        ),
        null,
        1,
      ) + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(out, "_private", "index.json"),
      JSON.stringify(
        pack(
          entries.filter((e) => !e.public),
          generated,
        ),
        null,
        1,
      ) + "\n",
      "utf8",
    );
    fs.writeFileSync(path.join(out, "_private", "report.txt"), report(entries), "utf8");
  }
  return { stats, changed };
}

/** Entries → file texts by their paths. */
function filesOf(kept) {
  const writes = new Map();
  for (const { entry, cues } of kept)
    if (entry.subtitles) {
      writes.set(entry.subtitles.ru.vtt, vttText(cues));
      writes.set(entry.subtitles.ru.srt, srtText(cues));
    }
  return writes;
}

/**
 * Sync: NAS folders → entries → files in out. Writes only what changed; does not overwrite manual entries (their cues
 * come from the previous .vtt, only links and publicity are updated).
 */
export function sync({ folders, out, table = new Map(), overrides = {}, feeds = null, log = () => {} }) {
  const prev = loadOutput(out);
  const taken = takenMap(prev.entries);
  const built = [];
  for (const f of folders) {
    // a project folder is one with text, video or an entry in the previous index ("no transcription" gaps stay visible);
    // service folders are skipped
    const isProject =
      f.files.includes("транскрипция.json") ||
      f.files.some((x) => x.endsWith(".ru.srt") || /\.mp4$/i.test(x)) ||
      prev.byFolder.has(f.rel);
    if (!isProject) continue;
    let meta = {};
    if (f.files.includes("meta.json")) {
      try {
        meta = readJsonFile(path.join(f.dir, "meta.json"));
      } catch (e) {
        log(`⚠️ ${f.rel}: meta.json не читается (${e.message})`);
      }
    }
    const previous = prev.byFolder.get(f.rel) || null;
    const ctx = { meta, row: table.get(f.rel) || {}, override: overrides[f.rel] || {}, previous, feeds, taken };
    if (previous?.manual) {
      const b = buildEntry(
        { ...f, files: f.files.filter((x) => x !== "транскрипция.json" && !x.endsWith(".ru.srt")) },
        ctx,
      );
      const cues = cuesFromFile(out, previous);
      b.cues = cues;
      b.entry = {
        ...b.entry,
        cues: cues.length,
        words: wordCount(cues),
        source: previous.source,
        source_sha1: previous.source_sha1,
        model: previous.model,
        quality: previous.quality,
        flags: previous.flags,
        manual: true,
      };
      built.push(b);
    } else built.push(buildEntry(f, ctx));
  }
  const { kept, absorbed } = assignIds(built);
  const entries = kept.map((b) => b.entry).sort(byDate);
  const { stats, changed } = writeOut(out, entries, filesOf(kept), prev);
  return {
    entries,
    stats,
    changed,
    absorbed,
    linked: kept.filter((b) => b.found.length).map((b) => `${b.entry.folder} → ${b.found.join(", ")}`),
    waiting: entries.filter((e) => !e.public && e.subtitles).map((e) => e.folder),
    flaggedSens: entries
      .filter((e) => e.flags.some((x) => x.startsWith("sensitive:")))
      .map((e) => [
        e.folder,
        e.flags
          .find((x) => x.startsWith("sensitive:"))
          .slice(10)
          .split(","),
      ]),
  };
}

/**
 * Without the NAS: entries without links are matched against the feeds — a video that came out gets a link and becomes
 * public, a "no file" placeholder of the same video merges with it. Text comes from the already saved .vtt,
 * transcriptions are not reread.
 */
export function relink({ out, overrides = {}, feeds, log = () => {} }) {
  const prev = loadOutput(out);
  const taken = takenMap(prev.entries);
  const built = prev.entries.map((e) => {
    const f = { rel: e.folder, year: e.folder.slice(0, 4), name: e.folder.split("\\").pop(), dir: out, files: [] };
    const b = buildEntry(f, { override: overrides[e.folder] || {}, previous: e, feeds, taken });
    const cues = cuesFromFile(out, e);
    b.cues = cues;
    b.entry = { ...e, ...pickLinks(b.entry), cues: cues.length, words: wordCount(cues) };
    return b;
  });
  const { kept, absorbed } = assignIds(built);
  const entries = kept.map((b) => b.entry).sort(byDate);
  const { stats, changed } = writeOut(out, entries, filesOf(kept), prev);
  const was = new Map(prev.entries.map((e) => [e.folder, e]));
  const moved = entries
    .filter((e) => was.get(e.folder)?.id !== e.id || was.get(e.folder)?.public !== e.public)
    .map((e) => `${e.folder}: ${was.get(e.folder)?.id} → ${e.id}${e.public ? " (публичный)" : ""}`);
  for (const m of moved) log(`relink: ${m}`);
  for (const a of absorbed) log(`relink: заглушка слита с роликом: ${a}`);
  if (!changed) log("relink: изменений нет");
  return { moved, absorbed, changed, stats };
}
const pickLinks = (e) => ({
  id: e.id,
  tiktok_id: e.tiktok_id,
  tiktok_url: e.tiktok_url,
  youtube_id: e.youtube_id,
  youtube_url: e.youtube_url,
  public: e.public,
  youtube_access: e.youtube_access,
  note: e.note,
});

/** Check of the output folder: files in place, times grow, cues do not overlap and are not empty, numbers match the index. */
export function check(out) {
  const problems = [];
  const entries = readIndex(path.join(out, "index.json"));
  if (!entries.length) problems.push("index.json пуст или не читается");
  for (const e of entries) {
    if (!e.public) problems.push(`${e.id}: непубличная запись в публичном индексе`);
    if (!e.subtitles) {
      if (e.cues) problems.push(`${e.id}: cues=${e.cues}, а файлов нет`);
      continue;
    }
    for (const f of [e.subtitles.ru.vtt, e.subtitles.ru.srt])
      if (!fs.existsSync(path.join(out, f))) problems.push(`${e.id}: нет файла ${f}`);
    if (e.subtitles.ru.vtt.startsWith("_private/")) problems.push(`${e.id}: публичная запись ссылается на _private/`);
    const vp = path.join(out, e.subtitles.ru.vtt);
    if (!fs.existsSync(vp)) continue;
    const cues = parseSrt(fs.readFileSync(vp, "utf8").replace(/^WEBVTT[\s\S]*?\n\n/, ""));
    if (cues.length !== e.cues) problems.push(`${e.id}: в индексе ${e.cues} реплик, в файле ${cues.length}`);
    cues.forEach((c, i) => {
      if (!c.text.trim()) problems.push(`${e.id}: реплика ${i + 1} пустая`);
      if (!(c.end > c.start)) problems.push(`${e.id}: реплика ${i + 1} с нулевой длительностью`);
      if (i && c.start < cues[i - 1].end - 1e-6) problems.push(`${e.id}: реплики ${i} и ${i + 1} пересекаются`);
    });
  }
  const files = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => /\.ru\.(vtt|srt)$/.test(f)) : [];
  const referenced = new Set(entries.flatMap((e) => (e.subtitles ? [e.subtitles.ru.vtt, e.subtitles.ru.srt] : [])));
  for (const f of files) if (!referenced.has(f)) problems.push(`лишний файл без записи в индексе: ${f}`);
  return { problems, entries: entries.length, files: files.length };
}

// ---------- run ----------
function parseArgs(argv) {
  const a = { flags: new Set(), opts: {} };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (!x.startsWith("--")) continue;
    const k = x.slice(2);
    if (["dry-run", "check", "relink", "commit", "push", "no-feeds", "help"].includes(k)) a.flags.add(k);
    else a.opts[k] = argv[++i];
  }
  return a;
}
function loadEnvFile(p) {
  try {
    for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no file — fine */
  }
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const args = parseArgs(process.argv.slice(2));
  const log = (...m) => console.log("[subs]", ...m);
  if (args.flags.has("help")) {
    console.log(
      fs
        .readFileSync(fileURLToPath(import.meta.url), "utf8")
        .split("*/")[0]
        .replace(/^\/\*\*?/, ""),
    );
    return;
  }
  const out = path.resolve(args.opts.out || path.join(root, "data", "subtitles"));
  const outIsRepo = out === path.join(root, "data", "subtitles");
  if (args.flags.has("dry-run") && outIsRepo) {
    console.error("[subs] --dry-run требует --out <папка вне data/>");
    process.exit(1);
  }

  if (args.flags.has("check")) {
    const r = check(out);
    for (const p of r.problems) console.log("[subs] ✗", p);
    log(`проверка: записей ${r.entries}, файлов ${r.files}, проблем ${r.problems.length}`);
    process.exit(r.problems.length ? 1 : 0);
  }

  let overrides = {};
  try {
    overrides = readJsonFile(path.join(root, "data", "subtitles", "overrides.json")).folders || {};
  } catch {
    overrides = {};
  }
  const feedSource =
    args.opts.feeds ||
    (fs.existsSync(path.join(root, "src", "data", "youtube.json")) ? path.join(root, "src", "data") : SOCIAL_URL);
  const feeds = args.flags.has("no-feeds") ? null : await loadFeeds(feedSource, log);

  if (args.flags.has("relink")) {
    if (!feeds) {
      console.error("[subs] --relink без фидов невозможен");
      process.exit(1);
    }
    const r = relink({ out, overrides, feeds, log });
    if (r.changed) {
      const c = check(out);
      for (const p of c.problems) console.log("[subs] ✗", p);
      if (c.problems.length) process.exit(1);
    }
    if (args.flags.has("commit") && r.changed && outIsRepo)
      commit(root, `Субтитры: ссылки найдены у ${r.moved.length}`, args.flags.has("push"), log);
    return;
  }

  loadEnvFile(path.join(root, ".nas.env"));
  const nas = args.opts.root || process.env.FILMCRAFT_ROOT || "";
  if (!nas) {
    log("корень FilmCraft не задан: FILMCRAFT_ROOT в .nas.env или --root <путь>; ничего не делаю");
    return;
  }
  if (!fs.existsSync(nas)) {
    log(`NAS недоступен (${nas}); субтитры не обновлены, сборка от этого не зависит`);
    return;
  }
  let folders;
  try {
    folders = scanRoot(nas);
  } catch (e) {
    log(`NAS не читается (${e.message}); ничего не делаю`);
    return;
  }
  log(`папок проектов: ${folders.length} (${nas})`);
  const table = readTable(args.opts.table);
  const r = sync({ folders, out, table, overrides, feeds, log });
  for (const l of r.linked) log(`ссылка найдена: ${l}`);
  for (const w of r.waiting) log(`ждёт ссылку: ${w}`);
  for (const [rel, s] of r.flaggedSens) log(`Деликатное, проверить Тёме: ${rel} — ${s.join(", ")}`);
  const s = r.stats;
  if (!r.changed) log("изменений нет");
  else
    log(
      `записей ${r.entries.length} (новых ${s.new_entries}, изменённых ${s.changed_entries}); файлов создано ${s.created}, обновлено ${s.updated}, удалено ${s.removed}, без изменений ${s.unchanged}`,
    );
  const c = check(out);
  for (const p of c.problems) console.log("[subs] ✗", p);
  if (c.problems.length) process.exit(1);
  if (args.flags.has("commit") && r.changed && outIsRepo)
    commit(root, `Субтитры: +${s.new_entries}, обновлено ${s.changed_entries}`, args.flags.has("push"), log);
}

function commit(root, message, push, log) {
  const git = (...a) =>
    execFileSync("git", a, { cwd: root, stdio: ["ignore", "pipe", "inherit"] })
      .toString()
      .trim();
  git("add", "--", "data/subtitles");
  if (!git("diff", "--cached", "--name-only", "--", "data/subtitles")) {
    log("git: нечего коммитить");
    return;
  }
  git("commit", "-m", message, "--", "data/subtitles");
  log(`git: ${message}`);
  if (push) {
    git("push");
    log("git: push");
  } else log("git: push не делаю (флаг --push); деплой идёт из main по явной команде Тёмы");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error("[subs] ошибка:", e.message);
    process.exit(1);
  });
}
