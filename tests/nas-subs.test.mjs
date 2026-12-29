// Subtitles the NAS makes by itself (site task 850): the subs-ready and subs-bench input kinds, the tie of a text to a video of the
// build and the `subtitles` command over both. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, INBOX_KINDS } from "../workers/go/src/inbox.mjs";
import { command } from "../functions/_lib/commands.mjs";
import {
  SUBS_READY_KIND,
  SUBS_BENCH_KIND,
  SUBS_BODY_LIMIT,
  SUBS_ITEMS_MAX,
  SUBS_CUES_MAX,
  SUBS_CUE_TEXT_MAX,
  SUBS_READ,
  NAS_SOURCE,
  UNRELEASED,
  nasItems,
  nasId,
  withNasSubs,
} from "../shared/nas-subs.mjs";
import { normTitle, sameKey, inWindow } from "../shared/video-title.mjs";

const key = (n) => String(n).padStart(40, "0");
const ITEM = {
  key: key(1),
  path: "2026/Miranda and the bag.mp4",
  title: "Miranda and the bag",
  date: "2026-12-20",
  duration_s: 61.2,
  model: "small",
  language: "ru",
  quality: "ok",
  flags: [],
  words: 5,
  cues: [
    [0, 1.5, "where is my bag"],
    [1.6, 3, "here it is"],
  ],
  at: "2026-12-20T18:00:00Z",
};
const READY = { v: 1, generated_at: "2026-12-20T18:00:05Z", items: [ITEM] };
const ready = (body) => validateMessage({ body }, "minion2-nas", SUBS_READY_KIND);
const field = (patch) => ready({ ...READY, items: [{ ...ITEM, ...patch }] }).params?.field;

test("subs-ready: machine key, its own body limit, a history the edge can read in one call", () => {
  const k = INBOX_KINDS[SUBS_READY_KIND];
  assert.equal(k.sender, undefined);
  assert.equal(k.private, undefined, "behind the admin password like the drafts, read by the generic inbox too");
  assert.equal(k.limit, SUBS_BODY_LIMIT);
  assert.ok(k.history >= SUBS_READ);
});

test("subs-ready: whitelisted fields go into the database, extra ones are dropped", () => {
  const r = ready({ ...READY, token: "secret", items: [{ ...ITEM, host_path: "/volume1/video" }] });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(r.message.body), {
    v: 1,
    generated_at: "2026-12-20T18:00:05.000Z",
    items: [{ ...ITEM, at: "2026-12-20T18:00:00.000Z" }],
  });
});

test("subs-ready: a field out of format is refused with its name and the item", () => {
  assert.equal(ready({ ...READY, items: [{ ...ITEM, key: "abc" }] }).error, "inbox.subs_field_invalid");
  assert.equal(field({ key: "abc" }), "items[0].key");
  assert.equal(field({ path: "/etc/passwd" }), "items[0].path", "a path is relative to the watched folder");
  assert.equal(field({ path: "a/../../b.mp4" }), "items[0].path");
  assert.equal(field({ title: "" }), "items[0].title");
  assert.equal(field({ date: "20.12.2026" }), "items[0].date");
  assert.equal(field({ model: "large v3; rm" }), "items[0].model");
  assert.equal(field({ quality: "great" }), "items[0].quality");
  assert.equal(field({ flags: ["a b"] }), "items[0].flags");
  assert.equal(field({ words: -1 }), "items[0].words");
  assert.equal(field({ cues: [[2, 1, "the end is before the start"]] }), "items[0].cues");
  assert.equal(field({ cues: [[0, 1, "x".repeat(SUBS_CUE_TEXT_MAX + 1)]] }), "items[0].cues");
  assert.equal(field({ cues: [[0, 1, "two\nlines"]] }), "items[0].cues");
  assert.equal(field({ cues: Array.from({ length: SUBS_CUES_MAX + 1 }, (_, i) => [i, i + 1, "a"]) }), "items[0].cues");
  assert.equal(ready({ ...READY, items: [ITEM, ITEM] }).params.field, "items.key", "one video twice");
  const many = Array.from({ length: SUBS_ITEMS_MAX + 1 }, (_, i) => ({ ...ITEM, key: key(i) }));
  assert.equal(ready({ ...READY, items: many }).params.field, "items");
  assert.equal(ready({ ...READY, v: 2 }).error, "inbox.version_invalid");
});

test("subs-ready: a video with no speech is a text too — no cues, quality empty", () => {
  const r = ready({ ...READY, items: [{ ...ITEM, quality: "empty", flags: ["empty"], words: 0, cues: [] }] });
  assert.equal(r.ok, true);
});

const BENCH = {
  v: 1,
  generated_at: "2026-12-20T10:00:00Z",
  watch: "/data/_Outbox",
  found: true,
  videos: 12,
  missing: 3,
  done: 9,
  failed: [{ path: "a/b.mp4", error: "decode" }],
  cpu: "Intel(R) Celeron(R) J4125 CPU @ 2.00GHz",
  cores: 4,
  ram_mb: 7800,
  ram_free_mb: 5200,
  runs: [
    { model: "small", file: "b.mp4", duration_s: 61.2, seconds: 140, ratio: 2.29, error: null },
    { model: "large-v3", file: "b.mp4", duration_s: 61.2, seconds: null, ratio: null, error: "skipped: memory" },
  ],
  chosen: "small",
  reason: "large-v3-memory",
};
const bench = (body) => validateMessage({ body }, "minion2-nas", SUBS_BENCH_KIND);

test("subs-bench: the measurement is kept as numbers and short names, anything else is dropped", () => {
  const r = bench({ ...BENCH, env: { TOKEN: "x" } });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(r.message.body), {
    ...BENCH,
    generated_at: "2026-12-20T10:00:00.000Z",
    dirs: [],
    alike: [],
  });
});

test("subs-bench: the watched folder is missing — the names of the folders around it reach the site", () => {
  const r = bench({
    v: 1,
    watch: "/data/_Outbox",
    found: false,
    dirs: ["bots", "Outbox video"],
    alike: ["Outbox video"],
  });
  assert.equal(r.ok, true);
  const body = JSON.parse(r.message.body);
  assert.deepEqual([body.found, body.dirs, body.alike], [false, ["bots", "Outbox video"], ["Outbox video"]]);
  assert.deepEqual([body.videos, body.cores, body.chosen], [null, null, null], "not measured stays null, not 0");
});

test("subs-bench: junk is refused with the field", () => {
  const f = (patch) => bench({ ...BENCH, ...patch }).params?.field;
  assert.equal(f({ found: "yes" }), "found");
  assert.equal(f({ dirs: Array.from({ length: 51 }, (_, i) => `d${i}`) }), "dirs");
  assert.equal(f({ cores: -1 }), "cores");
  assert.equal(f({ runs: [{ model: "small", ratio: -1 }] }), "runs[0].ratio");
  assert.equal(f({ runs: [{ model: "" }] }), "runs[0].model");
  assert.equal(f({ failed: [{ path: "a" }] }), "failed[0].failed");
  assert.equal(f({ chosen: "the big one" }), "chosen");
});

test("the caption rule is one for the sync script and the NAS texts", () => {
  assert.equal(normTitle("Miranda & the BAG! #sketch @someone https://x.test/1"), "miranda the bag");
  assert.equal(sameKey("miranda the bag", "miranda the bag"), true);
  assert.equal(
    sameKey("miranda the bag part two", "miranda the bag"),
    true,
    "one starts the other, 12 characters at least",
  );
  assert.equal(sameKey("miranda", "miranda the bag"), false, "a short start is not enough");
  assert.equal(inWindow("2026-12-20", "2026-12-19"), true);
  assert.equal(inWindow("2026-12-20", "2027-01-03"), true);
  assert.equal(inWindow("2026-12-20", "2027-01-04"), false);
  assert.equal(inWindow("2026-12-20", "2026-12-18"), false);
});

const entry = (patch) => ({
  id: "777",
  title: "Miranda and the bag",
  signature: "Miranda and the bag #sketch",
  date: "2026-12-23",
  tiktok_id: "777",
  youtube_id: null,
  duration_s: 61,
  sketch: "s1",
  source: "youtube-asr",
  quality: "ok",
  flags: [],
  manual: false,
  cues: [{ start: 0, end: 1, text: "where is my back" }],
  words: 4,
  vtt: "/admin/subtitles/777.ru.vtt",
  srt: "/admin/subtitles/777.ru.srt",
  tracks: [{ source: "youtube-asr", quality: "ok", flags: [], cues: 1, words: 4, primary: true }],
  text: "where is my back",
  ...patch,
});
const message = (items, received_at = "2026-12-20T18:00:10.000Z") => ({ body: { v: 1, items }, received_at });

test("nasItems: a video once, the newest message wins", () => {
  const older = message(
    [
      { ...ITEM, words: 1 },
      { ...ITEM, key: key(2), title: "Old one", words: 2, at: "2026-12-18T00:00:00Z" },
    ],
    "2026-12-19T00:00:00.000Z",
  );
  const newer = message([{ ...ITEM, words: 5 }]);
  const items = nasItems([newer, older]);
  assert.deepEqual(
    items.map((i) => [i.key, i.words]),
    [
      [key(1), 5],
      [key(2), 2],
    ],
  );
  assert.deepEqual(nasItems([]), []);
  assert.deepEqual(nasItems(null), []);
});

test("withNasSubs: a video that is out gets the NAS text as a second track; the text it had stays the main one", () => {
  const r = withNasSubs([entry()], [ITEM]);
  assert.deepEqual([r.linked, r.waiting, r.entries.length], [1, 0, 1]);
  const [e] = r.entries;
  assert.equal(e.source, "youtube-asr");
  assert.deepEqual(
    e.tracks.map((t) => [t.source, t.primary]),
    [
      ["youtube-asr", true],
      [NAS_SOURCE, false],
    ],
  );
  assert.equal(e.tracks[1].text, "where is my bag here it is");
  assert.deepEqual(e.tracks[1].cues_list[1], { start: 1.6, end: 3, text: "here it is" });
});

test("withNasSubs: the build has no text of the video — the NAS text becomes its text and the gap closes", () => {
  const hole = entry({
    source: null,
    quality: "none",
    flags: ["no-transcript"],
    cues: [],
    words: 0,
    text: "",
    tracks: [],
  });
  const [e] = withNasSubs([hole], [ITEM]).entries;
  assert.deepEqual([e.source, e.quality, e.words, e.model], [NAS_SOURCE, "ok", 5, "small"]);
  assert.deepEqual(e.flags, []);
  assert.equal(e.cues.length, 2);
  assert.equal(e.tracks[0].primary, true);
  assert.equal(e.tiktok_id, "777", "the video's own fields stay");
});

test("withNasSubs: a text whose video is not out waits as an entry of its own, marked unreleased", () => {
  const r = withNasSubs([entry({ title: "Another sketch", signature: "Another sketch" })], [ITEM]);
  assert.deepEqual([r.linked, r.waiting, r.entries.length], [0, 1, 2]);
  const [w] = r.entries;
  assert.deepEqual([w.id, w.pending, w.source, w.path], [nasId(ITEM), true, NAS_SOURCE, ITEM.path]);
  assert.ok(w.flags.includes(UNRELEASED));
  assert.deepEqual([w.tiktok_id, w.youtube_id, w.vtt], [null, null, null]);
});

test("withNasSubs: the same caption outside the days window is another video; one entry takes one text", () => {
  const late = withNasSubs([entry({ date: "2027-02-01" })], [ITEM]);
  assert.deepEqual([late.linked, late.waiting], [0, 1]);
  const remake = { ...ITEM, key: key(2), date: "2026-12-22", at: "2026-12-22T10:00:00Z" };
  const two = withNasSubs([entry()], [remake, ITEM]);
  assert.deepEqual(
    [two.linked, two.waiting],
    [1, 1],
    "the older file took the entry, the newer waits for its own video",
  );
  assert.equal(two.entries[0].id, nasId(remake));
});

const BUILD = {
  generated_at: "2026-12-24T00:00:00.000Z",
  count: 2,
  with_text: 1,
  words: 4,
  entries: [
    entry(),
    entry({ id: "888", tiktok_id: "888", title: "Another sketch", signature: "", date: "2026-11-01" }),
  ],
};
const ctxWith = (history, calls = []) => ({
  assets: async (path) => (path === "/admin/subtitles.json" ? BUILD : null),
  callGo: async (path) => {
    calls.push(path);
    return history === null ? { ok: false, status: 502, error: "down" } : { ok: true, status: 200, data: { history } };
  },
});

test("subtitles: a fresh video of the NAS is found by a word of its text before any build", async () => {
  const calls = [];
  const waiting = {
    ...ITEM,
    key: key(3),
    title: "The new one",
    path: "The new one.mp4",
    cues: [[0, 2, "a brand new joke"]],
  };
  const r = await command("subtitles").run(ctxWith([message([waiting, ITEM])], calls), { q: "brand new" });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, [`/api/inbox/${SUBS_READY_KIND}?limit=${SUBS_READ}`]);
  assert.deepEqual(r.data.nas, { linked: 1, waiting: 1 });
  assert.equal(r.data.matched, 1);
  const [e] = r.data.entries;
  assert.deepEqual(
    [e.id, e.pending, e.source, e.model, e.path],
    [nasId(waiting), true, NAS_SOURCE, "small", "The new one.mp4"],
  );
  assert.deepEqual(e.hits, [{ source: NAS_SOURCE, start: 0, end: 2, text: "a brand new joke" }]);
});

test("subtitles: the NAS track of a video that is out is searched and, with text=true, given whole", async () => {
  const r = await command("subtitles").run(ctxWith([message([ITEM])]), { q: "my bag", text: true });
  assert.equal(r.data.matched, 1);
  const [e] = r.data.entries;
  assert.equal(e.id, "777");
  assert.deepEqual(e.hits, [{ source: NAS_SOURCE, start: 0, end: 1.5, text: "where is my bag" }]);
  assert.equal(e.text, "where is my back", "the main text stays the build's");
  assert.deepEqual(e.other, [
    {
      source: NAS_SOURCE,
      text: "where is my bag here it is",
      lines: [
        { start: 0, end: 1.5, text: "where is my bag" },
        { start: 1.6, end: 3, text: "here it is" },
      ],
    },
  ]);
  assert.equal("cues_list" in e.tracks[1], false, "a card carries no text");
});

test("subtitles: the inbox does not answer — the build's texts are served as before, nas is null", async () => {
  for (const ctx of [ctxWith(null), { assets: ctxWith([]).assets }]) {
    const r = await command("subtitles").run(ctx, {});
    assert.equal(r.ok, true);
    assert.equal(r.data.nas, null);
    assert.equal(r.data.matched, 2);
  }
});
