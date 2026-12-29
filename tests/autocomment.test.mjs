// The channel's autocomment under a new video: bank rotation, one comment per video, off by default.
// Pure functions from workers/social/src/autocomment.mjs and the bank data/comment-bank.json. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { phraseOf as said, say } from "../shared/phrases/refusals.mjs";
import {
  decide,
  pickQuestion,
  pickFrame,
  remember,
  recent,
  RECENT_MAX,
  logEntry,
  commentText,
  checkText,
  addText,
  ownText,
  markWait,
  clearWait,
  HOLD_MINUTES,
  QUEUE_MAX,
  CUSTOM_MAX,
  TEXT_MAX,
} from "../workers/social/src/autocomment.mjs";

const BANK = JSON.parse(readFileSync(new URL("../data/comment-bank.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-11-25T12:00:00Z");
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const video = (id, hoursAgo = 1) => ({
  id,
  published_at: iso(NOW - hoursAgo * 3600_000),
  url: `https://www.youtube.com/shorts/${id}`,
});
const on = { ...BANK, enabled: { youtube: true, instagram: true } };

test("bank: the approved questions from #112 minus the second-person and first-person ones, unique numbers, publishing on in both networks (Tyoma's ok, #296, #300; task 746)", () => {
  const ns = BANK.questions.map((x) => x.n);
  const dropped = [2, 5, 6, 12, 14, 15, 16, 18, 20, 26, 28, 33, 37, 38, 40];
  assert.equal(ns.length, 25);
  assert.equal(new Set(ns).size, 25);
  for (const n of dropped) assert.ok(!ns.includes(n), `question ${n} is out of the bank`);
  assert.deepEqual(BANK.enabled, { youtube: true, instagram: true });
  assert.equal(BANK.repeat_days, 30);
  assert.equal(BANK.frames.length, 4, "four frames, in this order (task 746)");
  assert.equal(new Set(BANK.frames).size, BANK.frames.length);
  for (const f of BANK.frames) {
    assert.ok(f.includes("{q}"), f);
    assert.ok(!/\u0437\u0430\u043a\u0440\u0435\u043f/i.test(f), `no promise to pin: the APIs have no pinning (${f})`);
    assert.ok(
      !/\u043f\u0440\u043e\u0441\u044c\u0431/i.test(f) && !f.startsWith("\u043e\u0431\u044a\u044f\u0441\u043d\u0438"),
      `no direct ask (${f})`,
    );
  }
  assert.equal(commentText(BANK.frames[0], BANK.questions[0]), "спорим, вы знаете ответ: что тут вообще произошло?");
  const lines = BANK.frames.flatMap((f) => BANK.questions.map((q) => commentText(f, q)));
  assert.equal(lines.length, 100);
  const emoji = /\p{Extended_Pictographic}/gu;
  for (const line of lines) {
    assert.ok(line.length <= 200, line);
    assert.ok((line.match(emoji) ?? []).length <= 1, `at most one emoji: ${line}`);
  }
  // The frames speak of Tyoma in the third person: no question may say "I", "me" or "you" (Cyrillic has no \b in JS).
  const person =
    /(^|[^\p{L}])(\u044f|\u043c\u043d\u0435|\u043c\u0435\u043d\u044f|\u043c\u043e\u0451\u043c|\u0442\u044b|\u0442\u0435\u0431\u044f|\u0442\u0435\u0431\u0435)($|[^\p{L}])/iu;
  for (const q of BANK.questions) assert.ok(!person.test(q.q), `question ${q.n} speaks in the first or second person`);
});

test("flag off → dry run, nothing is published (even with the permission)", () => {
  const off = { ...BANK, enabled: { youtube: false, instagram: false } };
  const d = decide({ network: "youtube", bank: off, video: video("a"), canComment: true, now: NOW });
  assert.equal(d.action, "dry-run");
  assert.deepEqual(d.reason, { error: "socialcomment.disabled", params: { network: "youtube" } });
  assert.equal(d.question.n, 1);
});

test("empty bank → skip, even when on and permitted", () => {
  for (const bank of [{ ...on, questions: [] }, { enabled: { youtube: true } }, null]) {
    assert.equal(decide({ network: "youtube", bank, video: video("a"), canComment: true, now: NOW }).action, "skip");
  }
});

test("no comment permission → dry run with a hint on how to grant it", () => {
  const d = decide({ network: "youtube", bank: on, video: video("a"), canComment: false, now: NOW });
  assert.equal(d.action, "dry-run");
  assert.deepEqual(d.reason, {
    error: "socialcomment.no_scope",
    params: { scope: "https://www.googleapis.com/auth/youtube.force-ssl", login: "/login/youtube?comments=1" },
  });
  assert.deepEqual(
    decide({ network: "instagram", bank: on, video: video("a"), canComment: null, now: NOW }).reason.params,
    { scope: "instagram_manage_comments", login: "/login/instagram" },
  );
});

test("on and permitted → publish; TikTok and other networks never", () => {
  assert.equal(decide({ network: "youtube", bank: on, video: video("a"), canComment: true, now: NOW }).action, "post");
  assert.equal(decide({ network: "tiktok", bank: on, video: video("a"), canComment: true, now: NOW }).action, "skip");
});

test("one comment per video: after publishing, the same video is skipped", () => {
  const d = decide({ network: "youtube", bank: on, video: video("a"), canComment: true, now: NOW });
  const state = remember({}, "a", d, iso(NOW));
  const again = decide({
    network: "youtube",
    bank: on,
    state,
    video: video("a"),
    canComment: true,
    now: NOW + 3600_000,
  });
  assert.equal(again.action, "skip");
  assert.deepEqual(again.reason, { error: "socialcomment.already_commented", params: { at: iso(NOW) } });
  assert.equal(
    decide({ network: "youtube", bank: on, state, video: video("b"), canComment: true, now: NOW }).action,
    "post",
  );
});

test("an unparsable publish date gives a skip with a reason, not a publication (in the dry-run preview too)", () => {
  for (const published_at of [undefined, null, "", "вчера", "not-a-date"]) {
    const d = decide({ network: "youtube", bank: on, video: { id: "x", published_at }, canComment: true, now: NOW });
    assert.equal(d.action, "skip", `published_at=${published_at}`);
    assert.deepEqual(d.reason, {
      error: "socialcomment.no_published_at",
      params: { published_at: JSON.stringify(published_at ?? null) },
    });
    assert.equal(
      decide({
        network: "youtube",
        bank: on,
        video: { id: "x", published_at },
        canComment: true,
        now: NOW,
        maxAgeHours: Infinity,
      }).action,
      "skip",
    );
  }
});

test("old videos are not commented: turning the flag on adds nothing under old ones", () => {
  assert.equal(
    decide({ network: "youtube", bank: on, video: video("old", 24 * 10), canComment: true, now: NOW }).action,
    "skip",
  );
  assert.equal(
    decide({
      network: "youtube",
      bank: on,
      video: video("old", 24 * 10),
      canComment: true,
      now: NOW,
      maxAgeHours: Infinity,
    }).action,
    "post",
  );
});

test("rotation: no question repeats within 30 days (a video every 2 days for 90 days; the bank has 25, a daily video would run it dry)", () => {
  let state = {};
  const last = new Map();
  for (let day = 0; day < 90; day += 2) {
    const now = NOW + day * DAY;
    const d = decide({
      network: "youtube",
      bank: on,
      state,
      video: { id: `v${day}`, published_at: iso(now) },
      canComment: true,
      now,
      holdMinutes: 0,
    });
    assert.equal(d.action, "post", `day ${day}: ${d.reason}`);
    if (last.has(d.question.n))
      assert.ok(
        now - last.get(d.question.n) >= 30 * DAY,
        `question ${d.question.n} repeated after ${(now - last.get(d.question.n)) / DAY} days`,
      );
    last.set(d.question.n, now);
    state = remember(state, `v${day}`, d, iso(now));
  }
});

test("rotation: the bank ran out before 30 days → skip; the oldest comes back first", () => {
  const small = {
    ...on,
    questions: [
      { n: 1, q: "а?" },
      { n: 2, q: "б?" },
    ],
  };
  const used = { 1: iso(NOW - 31 * DAY), 2: iso(NOW - 40 * DAY) };
  assert.equal(pickQuestion(small, used, NOW).n, 2);
  assert.equal(pickQuestion(small, { 1: iso(NOW - DAY), 2: iso(NOW - 2 * DAY) }, NOW), null);
  assert.equal(
    decide({
      network: "youtube",
      bank: small,
      state: { used: { 1: iso(NOW - DAY), 2: iso(NOW - 2 * DAY) } },
      video: video("a"),
      canComment: true,
      now: NOW,
    }).action,
    "skip",
  );
});

test("rotation is per network: one network's memory does not use up another's questions", () => {
  const yt = remember({}, "a", { question: { n: 1 } }, iso(NOW));
  assert.equal(
    decide({ network: "youtube", bank: on, state: yt, video: video("b"), canComment: true, now: NOW }).question.n,
    3,
  );
  assert.equal(
    decide({ network: "instagram", bank: on, state: {}, video: video("b"), canComment: true, now: NOW }).question.n,
    1,
  );
});

test("a question removed from the bank: rotation goes by numbers, not positions", () => {
  const cut = { ...on, questions: on.questions.filter((x) => x.n !== 1) };
  assert.equal(pickQuestion(cut, {}, NOW).n, 3);
  assert.equal(pickQuestion(cut, { 3: iso(NOW) }, NOW).n, 4);
});

test("log: dry run and error give a clear line with the video, the text and the reason", () => {
  const d = decide({ network: "youtube", bank: BANK, video: video("a"), canComment: false, now: NOW });
  const e = logEntry({ network: "youtube", video: video("a"), decision: d, at: iso(NOW) });
  assert.equal(e.platform, "autocomment");
  assert.equal(e.ok, true);
  assert.equal(e.items, 0);
  assert.match(
    e.note,
    /youtube · https:\/\/www\.youtube\.com\/shorts\/a · пробный режим · «спорим, вы знаете ответ: что тут вообще произошло\?» \(вопрос 1\)/,
  );
  // the worker writes the log row itself: the reason in it is a phrase, not a code
  assert.match(
    e.note,
    / · нет права https:\/\/www\.googleapis\.com\/auth\/youtube\.force-ssl: вход заново \/login\/youtube\?comments=1$/,
  );
  const bad = logEntry({
    network: "youtube",
    video: video("a"),
    decision: { ...d, action: "post" },
    at: iso(NOW),
    error: "403",
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "403");
  const refused = logEntry({
    network: "youtube",
    video: video("a"),
    decision: { ...d, action: "post" },
    at: iso(NOW),
    error: { error: "socialcomment.network_unsupported", params: { network: "youtube" } },
  });
  assert.deepEqual(
    [refused.ok, refused.error, refused.params],
    [false, "socialcomment.network_unsupported", { network: "youtube" }],
  );
});

// ---------- an own text of a role (task 746): the registry command autocomment_text ----------

const decideFor = (state, over = {}) =>
  decide({ network: "youtube", bank: on, state, video: video("a"), canComment: true, now: NOW, ...over });

test("own text: checkText trims, and refuses empty, too long, control characters and not strings", () => {
  assert.deepEqual(checkText("  hello 🤔  "), { ok: true, text: "hello 🤔" });
  assert.deepEqual(checkText("family 👨‍👩‍👧 together").ok, true, "the emoji joiner is not a control character");
  for (const bad of ["", "   ", null, undefined, 5, {}])
    assert.deepEqual(checkText(bad).reason, { error: "socialcomment.text_empty", params: {} }, String(bad));
  for (const bad of ["a\nb", "a\tb", "a\u0000b", "a\u2028b", "a\u202eb", "a\u200bb", "a\ufeffb", "a\ud800b"])
    assert.deepEqual(checkText(bad).reason, { error: "socialcomment.text_chars", params: {} }, JSON.stringify(bad));
  assert.equal(checkText("y".repeat(TEXT_MAX)).ok, true);
  assert.equal(checkText("😀".repeat(TEXT_MAX)).ok, true, "the length is in characters, not in code units");
  assert.deepEqual(checkText("y".repeat(TEXT_MAX + 1)).reason, {
    error: "socialcomment.text_too_long",
    params: { max: TEXT_MAX },
  });
});

test("own text: addText puts it into the queue (up to 5) or on a named video; refusals leave the memory as it was", () => {
  let state = {};
  for (let i = 1; i <= QUEUE_MAX; i++) {
    const r = addText(state, { network: "youtube", text: `text ${i}` }, iso(NOW));
    assert.equal(r.ok, true);
    assert.equal(r.where, "queue");
    assert.equal(r.queued, i);
    state = r.state;
  }
  assert.deepEqual(addText(state, { network: "youtube", text: "sixth" }, iso(NOW)).reason, {
    error: "socialcomment.text_queue_full",
    params: { max: QUEUE_MAX },
  });
  assert.deepEqual(
    addText({ queue: [{ text: "a", at: iso(NOW) }] }, { network: "youtube", text: "a" }, iso(NOW)).reason,
    {
      error: "socialcomment.text_duplicate",
      params: {},
    },
  );
  // a named video is not blocked by a full queue
  const v = addText(state, { network: "youtube", text: "for the video", video_id: "abcDEF_-123" }, iso(NOW));
  assert.equal(v.ok, true);
  assert.equal(v.where, "video");
  assert.equal(v.state.queue.length, QUEUE_MAX);
  assert.equal(v.state.custom["abcDEF_-123"].text, "for the video");
  // a second text for the same video replaces the first
  const again = addText(v.state, { network: "youtube", text: "newer", video_id: "abcDEF_-123" }, iso(NOW + 1000));
  assert.equal(again.state.custom["abcDEF_-123"].text, "newer");
  // bad video id, unsupported network, already commented
  for (const video_id of ["a b", "x/y", "\u044f", "a".repeat(65), 5])
    assert.deepEqual(addText({}, { network: "youtube", text: "x", video_id }, iso(NOW)).reason, {
      error: "socialcomment.text_video_id",
      params: {},
    });
  assert.equal(
    addText({}, { network: "tiktok", text: "x" }, iso(NOW)).reason.error,
    "socialcomment.network_unsupported",
  );
  const done = { done: { a: { at: iso(NOW - DAY) } } };
  assert.deepEqual(addText(done, { network: "youtube", text: "x", video_id: "a" }, iso(NOW)).reason, {
    error: "socialcomment.text_commented",
    params: { at: iso(NOW - DAY) },
  });
});

test("own text: named videos are capped, the oldest drop out", () => {
  let state = {};
  for (let i = 0; i < CUSTOM_MAX + 3; i++)
    state = addText(state, { network: "youtube", text: `t${i}`, video_id: `v${i}` }, iso(NOW + i * 1000)).state;
  assert.equal(Object.keys(state.custom).length, CUSTOM_MAX);
  assert.ok(!state.custom.v0 && state.custom[`v${CUSTOM_MAX + 2}`]);
});

test("own text goes first: the video's own, then the head of the queue, then the bank", () => {
  const state = { queue: [{ text: "queue", at: iso(NOW) }], custom: { a: { text: "own", at: iso(NOW) } } };
  assert.deepEqual(ownText(state, "a"), { text: "own", source: "video" });
  assert.deepEqual(ownText(state, "b"), { text: "queue", source: "queue" });
  assert.equal(ownText({}, "a"), null);
  const d = decideFor(state);
  assert.deepEqual([d.action, d.source, d.text, d.question], ["post", "video", "own", undefined]);
  const q = decideFor(state, { video: video("b") });
  assert.deepEqual([q.action, q.source, q.text], ["post", "queue", "queue"]);
  const bank = decideFor({});
  assert.deepEqual([bank.action, bank.source], ["post", "bank"]);
  assert.equal(bank.text, commentText(BANK.frames[0], BANK.questions[0]));
});

test("own text works with an empty bank, but the flag and the right still decide", () => {
  const state = { queue: [{ text: "own", at: iso(NOW) }] };
  const empty = { ...on, questions: [] };
  assert.equal(decideFor(state, { bank: empty }).action, "post");
  assert.equal(decideFor({}, { bank: empty }).action, "skip");
  const off = decideFor(state, { bank: { ...on, enabled: { youtube: false } } });
  assert.deepEqual([off.action, off.text], ["dry-run", "own"]);
  const noRight = decideFor(state, { canComment: false });
  assert.deepEqual([noRight.action, noRight.text], ["dry-run", "own"]);
});

test("remember: an own text leaves the queue or the video, the bank text moves the question and the frame", () => {
  const state = {
    queue: [
      { text: "first", at: iso(NOW) },
      { text: "second", at: iso(NOW) },
    ],
    custom: { a: { text: "own", at: iso(NOW) }, z: { text: "other", at: iso(NOW) } },
    waiting: { a: iso(NOW), b: iso(NOW) },
    used: { 4: iso(NOW - DAY) },
  };
  const viaQueue = remember(state, "b", { source: "queue", text: "first" }, iso(NOW), { comment_id: "c1" });
  assert.deepEqual(viaQueue.queue, [{ text: "second", at: iso(NOW) }]);
  assert.deepEqual(viaQueue.done.b, { at: iso(NOW), source: "queue", comment_id: "c1" });
  assert.deepEqual(Object.keys(viaQueue.waiting), ["a"]);
  assert.deepEqual(viaQueue.used, state.used, "an own text uses up no bank question");
  const viaVideo = remember(state, "a", { source: "video", text: "own" }, iso(NOW));
  assert.deepEqual(Object.keys(viaVideo.custom), ["z"]);
  assert.equal(viaVideo.queue.length, 2);
  const viaBank = remember(state, "b", { source: "bank", question: { n: 7 }, frame: 2 }, iso(NOW));
  assert.deepEqual([viaBank.used[7], viaBank.last_frame, viaBank.done.b.n, viaBank.done.b.frame], [iso(NOW), 2, 7, 2]);
  assert.equal(viaBank.queue.length, 2, "the bank text does not touch the queue");
});

test("recent: the latest commented videos newest first, each with where its text came from; the comment id stays inside", () => {
  let state = {};
  state = remember(state, "old", { source: "bank", question: { n: 7 }, frame: 2 }, iso(NOW - 2 * DAY), {
    comment_id: "c0",
  });
  state = remember(state, "mid", { source: "queue", text: "first" }, iso(NOW - DAY), { comment_id: "c1" });
  state = remember(state, "new", { source: "video", text: "own" }, iso(NOW), { comment_id: "c2" });
  assert.deepEqual(recent(state), [
    { id: "new", at: iso(NOW), source: "video" },
    { id: "mid", at: iso(NOW - DAY), source: "queue" },
    { id: "old", at: iso(NOW - 2 * DAY), source: "bank", n: 7, frame: 2 },
  ]);
  assert.deepEqual(recent({ done: { legacy: { at: iso(NOW) } } }), [{ id: "legacy", at: iso(NOW), source: "bank" }]);
  assert.deepEqual(recent({}), []);
  for (let i = 0; i < RECENT_MAX + 5; i++)
    state = remember(state, `v${i}`, { source: "bank", question: { n: 1 } }, iso(NOW + (i + 1) * 60_000));
  const shown = recent(state);
  assert.equal(shown.length, RECENT_MAX);
  assert.equal(shown[0].id, `v${RECENT_MAX + 4}`);
});

test("frames: they go round, one never comes twice in a row, and the bank frame has no promise to pin", () => {
  let state = {};
  const seen = [];
  for (let i = 0; i < BANK.frames.length * 2; i++) {
    const d = decideFor(state, { video: video(`v${i}`, 2), holdMinutes: 0 });
    assert.equal(d.action, "post");
    seen.push(d.frame);
    state = remember(state, `v${i}`, d, iso(NOW));
  }
  seen.forEach((f, i) => i && assert.notEqual(f, seen[i - 1], `frame ${f} twice in a row`));
  assert.deepEqual(new Set(seen).size, BANK.frames.length);
  assert.deepEqual(pickFrame({ frames: ["only {q}"] }, { last_frame: 0 }), { i: 0, frame: "only {q}" });
  assert.deepEqual(pickFrame({}, {}), { i: 0, frame: "{q}" }, "no frames in the bank: the bare question");
  assert.equal(commentText("a $& {q}", { q: "b $&" }), "a $& b $&", "a question with $ is not a replace pattern");
});

test("wait: with no own text the bank's comment waits 30 minutes from the video's publication, an own text does not", () => {
  const at = (min) => ({ video: { id: "a", published_at: iso(NOW - min * 60_000) } });
  const early = decideFor({}, at(5));
  assert.equal(early.action, "wait");
  assert.deepEqual(early.reason, { error: "socialcomment.waiting_text", params: { minutes: HOLD_MINUTES, left: 25 } });
  assert.equal(early.text, undefined, "no text goes to the journal while waiting");
  assert.equal(decideFor({}, at(HOLD_MINUTES - 1)).action, "wait");
  assert.equal(decideFor({}, at(HOLD_MINUTES)).action, "post");
  assert.equal(decideFor({}, at(45)).action, "post");
  assert.equal(decideFor({ queue: [{ text: "own", at: iso(NOW) }] }, at(1)).action, "post", "own text: at once");
  assert.equal(decideFor({}, { ...at(1), holdMinutes: 0 }).action, "post");
  // flag off or no right: the dry run is shown at once, nothing waits
  assert.equal(decideFor({}, { ...at(1), canComment: false }).action, "dry-run");
});

test("waiting marks: the first moment stays, clearing is exact", () => {
  const w = markWait({}, "a", iso(NOW));
  assert.equal(markWait(w, "a", iso(NOW + 1000)).waiting.a, iso(NOW));
  assert.deepEqual(clearWait(w, "a").waiting, {});
  assert.equal(clearWait({}, "a") !== null, true);
  assert.equal(clearWait(w, "zzz"), w);
});

test("log: an own text and a wait are written clearly; a wait has no text", () => {
  const own = decideFor({ queue: [{ text: "own text", at: iso(NOW) }] });
  const e = logEntry({ network: "youtube", video: video("a"), decision: own, at: iso(NOW) });
  assert.equal(
    e.note,
    `youtube · ${video("a").url} · ${say("socialcomment.mode_posted")} · ${say("socialcomment.note_own", { text: "own text", source: say("socialcomment.source_queue") })} · ${said(own.reason)}`,
  );
  const wait = decideFor({}, { video: { id: "a", published_at: iso(NOW - 5 * 60_000) } });
  const w = logEntry({ network: "youtube", video: video("a"), decision: wait, at: iso(NOW) });
  assert.equal(
    w.note,
    `youtube · ${video("a").url} · ${say("socialcomment.mode_waiting")} · ${said({ error: "socialcomment.waiting_text", params: { minutes: 30, left: 25 } })}`,
  );
  assert.equal(w.items, 0);
});
