// The channel's autocomment under a new video: bank rotation, one comment per video, off by default.
// Pure functions from workers/social/src/autocomment.mjs and the bank data/comment-bank.json. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decide, pickQuestion, remember, logEntry, commentText } from "../workers/social/src/autocomment.mjs";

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

test("bank: the 38 approved questions from #112 without 20 and 33, unique numbers, publishing on in both networks (Tyoma's ok, #296, #300)", () => {
  const ns = BANK.questions.map((x) => x.n);
  assert.equal(ns.length, 38);
  assert.equal(new Set(ns).size, 38);
  assert.ok(!ns.includes(20) && !ns.includes(33));
  assert.deepEqual(BANK.enabled, { youtube: true, instagram: true });
  assert.equal(BANK.repeat_days, 30);
  assert.match(BANK.frame, /^объясни тёме 🤔 \{q\} — лучшее объяснение закреплю$/);
  assert.equal(
    commentText(BANK, BANK.questions[0]),
    "объясни тёме 🤔 что тут вообще произошло? — лучшее объяснение закреплю",
  );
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
  const state = remember({}, "a", d.question, iso(NOW));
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

test("rotation: no question repeats within 30 days (a video every day for 90 days)", () => {
  let state = {};
  const last = new Map();
  for (let day = 0; day < 90; day++) {
    const now = NOW + day * DAY;
    const d = decide({
      network: "youtube",
      bank: on,
      state,
      video: { id: `v${day}`, published_at: iso(now) },
      canComment: true,
      now,
    });
    assert.equal(d.action, "post", `day ${day}: ${d.reason}`);
    if (last.has(d.question.n))
      assert.ok(
        now - last.get(d.question.n) >= 30 * DAY,
        `question ${d.question.n} repeated after ${(now - last.get(d.question.n)) / DAY} days`,
      );
    last.set(d.question.n, now);
    state = remember(state, `v${day}`, d.question, iso(now));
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
  const yt = remember({}, "a", { n: 1 }, iso(NOW));
  assert.equal(
    decide({ network: "youtube", bank: on, state: yt, video: video("b"), canComment: true, now: NOW }).question.n,
    2,
  );
  assert.equal(
    decide({ network: "instagram", bank: on, state: {}, video: video("b"), canComment: true, now: NOW }).question.n,
    1,
  );
});

test("a question removed from the bank: rotation goes by numbers, not positions", () => {
  const cut = { ...on, questions: on.questions.filter((x) => x.n !== 1) };
  assert.equal(pickQuestion(cut, {}, NOW).n, 2);
  assert.equal(pickQuestion(cut, { 2: iso(NOW) }, NOW).n, 3);
});

test("log: dry run and error give a clear line with the video, the text and the reason", () => {
  const d = decide({ network: "youtube", bank: BANK, video: video("a"), canComment: false, now: NOW });
  const e = logEntry({ network: "youtube", video: video("a"), decision: d, at: iso(NOW) });
  assert.equal(e.platform, "autocomment");
  assert.equal(e.ok, true);
  assert.equal(e.items, 0);
  assert.match(
    e.note,
    /youtube · https:\/\/www\.youtube\.com\/shorts\/a · пробный режим · «объясни тёме 🤔 что тут вообще произошло\? — лучшее объяснение закреплю» \(вопрос 1\)/,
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
