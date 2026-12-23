// Video subtitles (docs/SUBTITLES.md): the Node port of the cutting gives the same files as the reference scripts/reference/build_subtitles.py
// (fixtures/subtitles/whisper.json — synthetic Whisper transcripts and the reference output), parsing the build's .vtt matches the index,
// matching new videos to feeds works on real captions, and data/subtitles/ passes the check. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  cuesFromWhisper,
  vttText,
  srtText,
  parseSrt,
  wrapTwoLines,
  joinWords,
  tsVtt,
  normTitle,
  matchFeedItem,
  check,
  wordCount,
} from "../scripts/subtitles.mjs";
import { parseVtt, transcriptText } from "../src/lib/vtt.ts";

const root = new URL("../", import.meta.url);
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/subtitles/whisper.json", import.meta.url), "utf8"));
const OUT = path.join(root.pathname, "data", "subtitles");
const index = JSON.parse(fs.readFileSync(path.join(OUT, "index.json"), "utf8"));

test("Whisper → cues splitting matches the reference byte for byte (vtt and srt), the same flags and quality", () => {
  for (const [name, c] of Object.entries(fixture.cases)) {
    const { cues, flags } = cuesFromWhisper(c.transcript);
    assert.equal(cues.length, c.cues, `${name}: cue count`);
    assert.equal(wordCount(cues), c.words, `${name}: word count`);
    if (c.vtt) {
      assert.equal(vttText(cues), c.vtt, `${name}: .vtt`);
      assert.equal(srtText(cues), c.srt, `${name}: .srt`);
    } else assert.equal(cues.length, 0, `${name}: a reference without a file — there must be no cues`);
    // "empty" and "sensitive:" are set by the whole entry (buildEntry), not by the cutting
    const own = (f) => f !== "empty" && !f.startsWith("sensitive:");
    assert.deepEqual(flags.filter(own), c.flags.filter(own), `${name}: flags`);
    if (c.flags.includes("empty")) assert.equal(cues.length, 0, `${name}: the reference marked it empty`);
  }
  assert.ok(Object.keys(fixture.cases).length >= 8);
});

test("small rules: wrapping two lines in the middle, joining «-ля», timecode, rounding half to even", () => {
  assert.equal(wrapTwoLines("короткая строка"), "короткая строка");
  assert.equal(
    wrapTwoLines("Тёма. Да, я научил эту сироту манерами не оскорблять"),
    "Тёма. Да, я научил эту сироту\nманерами не оскорблять",
  );
  assert.equal(joinWords(["О", "-ля", "-ля", "и", "всё"]), "О-ля-ля и всё");
  assert.equal(tsVtt(3661.5), "01:01:01.500");
  assert.equal(tsVtt(0.0005), "00:00:00.000"); // 0.5 ms → to even, like round() in Python
  assert.equal(tsVtt(0.0015), "00:00:00.002");
});

test("all .vtt files of the build parse and agree with the index; the video text is one line without breaks", () => {
  const withText = index.entries.filter((e) => e.subtitles);
  assert.ok(withText.length >= 170, "the backfill has more than 170 videos with text");
  for (const e of withText) {
    const raw = fs.readFileSync(path.join(OUT, e.subtitles.ru.vtt), "utf8");
    const cues = parseVtt(raw);
    assert.equal(cues.length, e.cues, `${e.id}: cues in the file and in the index`);
    assert.deepEqual(
      cues.map((c) => c.text),
      parseSrt(raw.replace(/^WEBVTT[\s\S]*?\n\n/, ""))
        .map((c) => c.text.replace(/ /g, " "))
        .map((t, i) => (cues[i].text.includes("\n") ? cues[i].text : t)),
      `${e.id}: the site and the script parse the same`,
    );
    for (let i = 1; i < cues.length; i++)
      assert.ok(cues[i].start >= cues[i - 1].end - 1e-6, `${e.id}: cues ${i} and ${i + 1} overlap`);
    const text = transcriptText(cues);
    assert.ok(
      !text.includes("\n") && text.split(/\s+/).length === e.words,
      `${e.id}: words in the text ${text.split(/\s+/).length}, in the index ${e.words}`,
    );
  }
  assert.ok(
    index.entries.every((e) => e.public && !("stats" in e) && !("video_file" in e)),
    "public index: only public entries, without numbers and NAS files",
  );
});

test("the data/subtitles/ check (like npm run subs -- --check) has no problems", () => {
  const r = check(OUT);
  assert.deepEqual(r.problems, []);
  assert.equal(r.entries, index.count);
});

test("linking to feeds: a caption from the .mp4 name finds the video by key and date, foreign and distant ones do not", () => {
  const feed = [
    {
      id: "7709914477419924758",
      key: normTitle("Драко всё ещё ходит на кружок #волдеморт #гарриПоттер #скетч #комедия"),
      date: "2026-11-19T16:05:57.000Z",
    },
    {
      id: "7706186049112722710",
      key: normTitle("Дедушка тоже начинал с плана 👍 #мотивация #дедушка #скетч #комедия"),
      date: "2026-11-09T16:13:00.000Z",
    },
    { id: "1", key: normTitle("Дедушка тоже начинал с плана"), date: "2025-11-09T16:13:00.000Z" }, // a year ago — not it
  ];
  assert.equal(
    matchFeedItem(
      feed,
      ["Драко всё ещё ходит на кружок #волдеморт #гарриПоттер #скетч #комедия", "Драко всё ещё ходит на кружок"],
      "2026-11-14",
    )?.id,
    "7709914477419924758",
  );
  assert.equal(
    matchFeedItem(
      feed,
      ["Дедушка тоже начинал с плана 👍 #мотивация #дедушка #скетч #комедия", "Лопату, кстати, так и не нашли"],
      "2026-11-07",
    )?.id,
    "7706186049112722710",
  );
  assert.equal(matchFeedItem(feed, ["Маньяк всё ещё ждёт вторую галочку"], "2026-11-12"), null);
  assert.equal(
    matchFeedItem(feed, ["Драко всё ещё ходит на кружок"], "2026-12-20"),
    null,
    "the video came out long before the folder — not it",
  );
  assert.equal(normTitle("Через год Гарри пришёл заранее. #дамблдор #гарриПоттер"), "через год гарри пришел заранее");
  assert.equal(
    normTitle("Через год Гарри пришeл заранее"),
    "через год гарри пришел заранее",
    "a Latin e inside a Russian word",
  );
  assert.equal(normTitle("feat. ГАНС"), "feat ганс", "Latin words are left alone");
});

// ---------- fallback source: YouTube subtitles ----------
import { cuesFromYoutubeVtt, youtubeCaptionEntry } from "../scripts/subtitles.mjs";
import { mergeYoutubeCaptions } from "../src/lib/subtitles-merge.ts";
import { pickCaptionTrack, captionQueue } from "../workers/social/src/lib.mjs";

// this is how captions.download serves automatic subtitles: a rolling line, the new line has a timecode for every word
const ASR = `WEBVTT
Kind: captions
Language: ru

00:00:00.160 --> 00:00:02.270 align:start position:0%
 
Тёма<00:00:00.640><c> что</c><00:00:00.880><c> у</c><00:00:01.000><c> тебя</c><00:00:01.300><c> на</c><00:00:01.500><c> руке</c>

00:00:02.270 --> 00:00:02.280 align:start position:0%
Тёма что у тебя на руке
 

00:00:02.280 --> 00:00:05.110 align:start position:0%
Тёма что у тебя на руке
я<00:00:02.600><c> записался</c><00:00:03.100><c> в</c><00:00:03.200><c> кулинарный</c><00:00:03.900><c> кружок</c>

00:00:06.400 --> 00:00:08.000 align:start position:0%
я записался в кулинарный кружок
пожирателей<00:00:07.100><c> смерти</c>
`;
const STANDARD = `WEBVTT

00:00:00.000 --> 00:00:02.000
Тёма, что у тебя на руке?

00:00:02.000 --> 00:00:04.500
Я записался в кулинарный
кружок Пожирателей смерти
`;

test("YouTube asr: a rolling line without repeats, words with timecodes are split by the site rules", () => {
  const cues = cuesFromYoutubeVtt(ASR);
  const text = cues.map((c) => c.text).join(" ");
  assert.equal(
    text,
    "Тёма что у тебя на руке я записался в кулинарный кружок пожирателей смерти",
    "every word exactly once",
  );
  assert.ok(cues.length >= 2, "a pause over 0.9 s before «пожирателей» starts a new cue");
  assert.equal(cues[0].start, 0.16);
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].start >= cues[i - 1].end, "cues do not overlap");
  for (const c of cues) assert.ok([...c.text].length <= 56);
  const e = youtubeCaptionEntry({ kind: "asr", language: "ru", updated: "2026-11-20T00:00:00Z", vtt: ASR }, 8);
  assert.equal(e.source, "youtube-asr");
  assert.equal(e.quality, "ok");
  assert.equal(e.words, 13);
  assert.ok(e.vtt.startsWith("WEBVTT\nKind: subtitles\nLanguage: ru") && e.srt.startsWith("﻿1\r\n"));
});

test("YouTube standard: Tyoma's own subtitles are taken as is", () => {
  const cues = cuesFromYoutubeVtt(STANDARD);
  assert.deepEqual(
    cues.map((c) => c.text),
    ["Тёма, что у тебя на руке?", "Я записался в кулинарный кружок Пожирателей смерти"],
  );
  assert.equal(youtubeCaptionEntry({ kind: "standard", vtt: STANDARD }).source, "youtube");
  assert.equal(youtubeCaptionEntry({ kind: "asr", vtt: "WEBVTT\n\n" }).quality, "empty");
});

test("merge: both tracks are given, NAS is the main one; YouTube becomes the main one where there is no NAS, and adds videos missing on NAS", () => {
  const cap = (t) => ({
    source: "youtube-asr",
    language: "ru",
    updated: null,
    quality: "ok",
    flags: [],
    cues: [{ start: 0, end: 1, text: t }],
    words: t.split(" ").length,
    vtt: `WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\n${t}\n`,
    srt: t,
  });
  const nas = (id, yt, withText) => ({
    id,
    folder: id,
    title: id,
    signature: id,
    hashtags: [],
    date: "2026-11-01",
    tiktok_id: id,
    tiktok_url: null,
    youtube_id: yt,
    youtube_url: null,
    public: true,
    youtube_access: "public",
    duration_s: 60,
    note: null,
    subtitles: withText ? { ru: { vtt: `${id}.ru.vtt`, srt: `${id}.ru.srt` } } : null,
    cues: withText ? 5 : 0,
    words: withText ? 20 : 0,
    source: withText ? "whisper" : null,
    source_sha1: null,
    model: null,
    quality: withText ? "ok" : "none",
    flags: withText ? [] : ["no-transcript"],
    manual: false,
  });
  const r = mergeYoutubeCaptions(
    [nas("111", "AAAAAAAAAAA", true), nas("222", "BBBBBBBBBBB", false)],
    {
      AAAAAAAAAAA: cap("не должно быть основным"),
      BBBBBBBBBBB: cap("текст с ютуба"),
      CCCCCCCCCCC: cap("новый ролик"),
      DDDDDDDDDDD: cap("нет в фиде"),
    },
    [{ id: "CCCCCCCCCCC", title: "Новый ролик #скетч", published_at: "2026-11-20T16:00:00Z", seconds: 60 }],
  );
  const by = Object.fromEntries(r.entries.map((e) => [e.id, e]));
  assert.equal(by["111"].source, "whisper", "the main text comes from NAS");
  assert.deepEqual(
    by["111"].tracks.map((t) => [t.source, t.primary, t.vtt]),
    [
      ["whisper", true, "111.ru.vtt"],
      ["youtube-asr", false, "111.youtube.ru.vtt"],
    ],
    "both exist — both are given",
  );
  assert.ok(r.inline.get("111.youtube.ru.vtt").includes("не должно быть основным"));
  assert.equal(by["222"].source, "youtube-asr");
  assert.deepEqual(
    by["222"].tracks.map((t) => [t.source, t.primary, t.vtt]),
    [["youtube-asr", true, "222.ru.vtt"]],
  );
  assert.ok(r.inline.get("222.ru.vtt").includes("текст с ютуба"));
  assert.equal(r.alongside, 1);
  assert.equal(by["yt-CCCCCCCCCCC"].title, "Новый ролик");
  assert.deepEqual(by["yt-CCCCCCCCCCC"].hashtags, ["#скетч"]);
  assert.equal(by["yt-DDDDDDDDDDD"], undefined, "the video is not in the public feed — not shown");
  assert.equal(r.filled, 1);
  assert.equal(r.added, 1);
});

test("worker: an own track beats an automatic one, Russian beats the rest, drafts are skipped", () => {
  const t = (id, kind, language, extra = {}) => ({
    id,
    snippet: { trackKind: kind, language, status: "serving", isDraft: false, ...extra },
  });
  assert.equal(pickCaptionTrack([t("a", "asr", "ru"), t("s", "standard", "ru")]).id, "s");
  assert.equal(pickCaptionTrack([t("en", "standard", "en"), t("a", "asr", "ru")]).id, "a");
  assert.equal(pickCaptionTrack([t("d", "standard", "ru", { isDraft: true }), t("a", "asr", "ru")]).id, "a");
  assert.equal(pickCaptionTrack([]), null);
});

test("worker: queue — new unchecked first, then fresh ones without text; finished old ones are left alone", () => {
  const now = Date.parse("2026-11-21T03:10:00Z");
  const v = (id, days) => ({ id, published_at: new Date(now - days * 86_400_000).toISOString() });
  const videos = [
    v("old-ok", 200),
    v("new", 1),
    v("fresh-none", 3),
    v("fresh-asr", 5),
    v("older-new", 100),
    v("fresh-checked-now", 2),
  ];
  const state = {
    items: {
      "old-ok": { status: "ok", kind: "asr", checked_at: "2026-10-01T00:00:00Z" },
      "fresh-none": { status: "none", checked_at: "2026-11-19T00:00:00Z" },
      "fresh-asr": { status: "ok", kind: "asr", checked_at: "2026-11-18T00:00:00Z" },
      "fresh-checked-now": { status: "none", checked_at: "2026-11-21T02:00:00Z" },
    },
  };
  assert.deepEqual(
    captionQueue(videos, state, now).map((x) => x.id),
    ["new", "older-new", "fresh-none", "fresh-asr"],
  );
  assert.deepEqual(
    captionQueue(videos, state, now, { limit: 1 }).map((x) => x.id),
    ["new"],
  );
});
