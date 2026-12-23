// Comments under channel posts: the public t.me/s/ page does not show the comment count, the userbot minion2
// sees it (Telethon: replies of a post) and sends the file outbox/tg-comments.json to the inbox (kind tg-comments); the telegram
// command puts the number into each post's comments. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, INBOX_KINDS } from "../workers/go/src/inbox.mjs";
import { command } from "../functions/_lib/commands.mjs";

const BODY = { v: 1, generated_at: "2026-11-27T09:00:00Z", discussion: true, posts: { 1175: 2, 1170: 0 } };
const FEED = {
  channel: "da_eto_tyoma",
  subscribers: 287,
  posts: [
    { id: 1175, links: [] },
    { id: 1170, links: [] },
    { id: 900, links: [] },
  ],
};

test("tg-comments entry: a machine key, only discussion and per-post counts go to the database; garbage in the counts gives 400 with a reason", () => {
  assert.equal(INBOX_KINDS["tg-comments"].sender, undefined, "the NAS writes with a machine key");
  const ok = validateMessage({ body: { ...BODY, extra: "x" } }, "minion2-nas", "tg-comments");
  assert.equal(ok.ok, true);
  assert.deepEqual(JSON.parse(ok.message.body), {
    v: 1,
    generated_at: "2026-11-27T09:00:00.000Z",
    discussion: true,
    posts: { 1175: 2, 1170: 0 },
  });
  for (const posts of [{ 1175: -1 }, { 1175: 1.5 }, { abc: 1 }, { 1175: "2" }, { 1175: 1e300 }, []]) {
    const r = validateMessage({ body: { ...BODY, posts } }, "minion2-nas", "tg-comments");
    assert.equal(r.status, 400, JSON.stringify(posts));
    // a refusal is a code (shared/refusal.mjs): not an object — one, junk in the count — another
    assert.equal(r.error, Array.isArray(posts) ? "inbox.posts_invalid" : "inbox.post_count_invalid");
  }
  assert.equal(
    validateMessage({ body: { ...BODY, discussion: "yes" } }, "minion2-nas", "tg-comments").error,
    "inbox.discussion_invalid",
  );
  assert.equal(
    validateMessage({ body: BODY }, "ifttt", "tg-comments", "ifttt").status,
    422,
    "the IFTTT key cannot write this kind",
  );
});

const ctx = (inbox) => ({
  callSocial: async () => ({ ok: true, status: 200, data: structuredClone(FEED) }),
  callGo: async (path) => {
    assert.equal(path, "/api/inbox/tg-comments?limit=1");
    return inbox;
  },
});

test("telegram: a post's comments come from the last tg-comments; a post outside the counts is null; where and when the counts last changed is in comments_source", async () => {
  const inbox = {
    ok: true,
    status: 200,
    data: {
      kind: "tg-comments",
      history: [{ body: BODY, received_at: "2026-11-27T09:05:00.000Z", project: "minion2-nas" }],
    },
  };
  const r = await command("telegram").run(ctx(inbox), {});
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.data.posts.map((p) => p.comments),
    [2, 0, null],
  );
  assert.equal(r.data.totals.comments, 2);
  assert.deepEqual(r.data.comments_source, {
    discussion: true,
    changed_at: "2026-11-27T09:00:00Z",
    received_at: "2026-11-27T09:05:00.000Z",
    posts: 2,
    note: null,
  });
});

test("telegram: no discussion chat — posts get null and a reason in words", async () => {
  const body = { ...BODY, discussion: false, posts: {} };
  const r = await command("telegram").run(
    ctx({ ok: true, status: 200, data: { history: [{ body, received_at: "2026-11-27T09:05:00.000Z" }] } }),
    {},
  );
  assert.deepEqual(
    r.data.posts.map((p) => p.comments),
    [null, null, null],
  );
  assert.match(r.data.comments_source.note, /обсуждения/);
});

test("telegram: counts not received yet or the inbox unavailable — posts are still returned, comments null, the reason in note", async () => {
  const none = await command("telegram").run(ctx({ ok: true, status: 200, data: { history: [] } }), {});
  assert.equal(none.ok, true);
  assert.deepEqual(
    none.data.posts.map((p) => p.comments),
    [null, null, null],
  );
  assert.match(none.data.comments_source.note, /ещё не приходил/);
  const down = await command("telegram").run(ctx({ ok: false, status: 503, data: null }), {});
  assert.equal(down.ok, true);
  assert.equal(down.data.totals.comments, null);
  assert.match(down.data.comments_source.note, /недоступн/);
});

const TEXTS = {
  v: 1,
  generated_at: "2026-12-10T09:00:00Z",
  comments: [
    {
      post: 1185,
      id: 7,
      at: "2026-12-10T08:00:00Z",
      text: "  открылось\n с телефона ",
      reply_to: null,
      author: "Иван",
      user_id: 5,
      photo: "x.jpg",
    },
    { post: 1185, id: 9, at: "2026-12-10T08:05:00Z", text: "долго, провайдер", reply_to: 7, username: "ivan" },
    { post: 1170, id: 3, at: "2026-12-09T08:05:00Z", text: "ок", reply_to: null },
  ],
};

test("tg-comment-texts entry: only post, id, at, text, reply_to go to the database — author and photo are dropped, long text is cut with «…»", () => {
  const r = validateMessage(
    { body: { ...TEXTS, comments: [...TEXTS.comments, { post: 1, id: 1, text: "я".repeat(600) }] } },
    "minion2-nas",
    "tg-comment-texts",
  );
  assert.equal(r.ok, true);
  const got = JSON.parse(r.message.body).comments;
  assert.deepEqual(got[0], {
    post: 1185,
    id: 7,
    at: "2026-12-10T08:00:00.000Z",
    text: "открылось с телефона",
    reply_to: null,
  });
  assert.deepEqual(Object.keys(got[1]), ["post", "id", "at", "text", "reply_to"]);
  assert.equal(got[3].text.length, 500);
  assert.ok(got[3].text.endsWith("…"));
  assert.equal(got[3].at, null);
  assert.doesNotMatch(r.message.body, /Иван|ivan|user_id|photo/);
});

test("tg-comment-texts entry: limits of 200 comments and 30 posts; empty text and garbage ids give 400 with a reason", () => {
  const mk = (n, post = () => 1) => ({
    ...TEXTS,
    comments: Array.from({ length: n }, (_, i) => ({ post: post(i), id: i + 1, text: "a" })),
  });
  assert.equal(validateMessage({ body: mk(200) }, "minion2-nas", "tg-comment-texts").ok, true);
  const tooMany = validateMessage({ body: mk(201) }, "minion2-nas", "tg-comment-texts");
  assert.deepEqual([tooMany.error, tooMany.params], ["inbox.comments_invalid", { max: 200 }]);
  assert.equal(validateMessage({ body: mk(30, (i) => i + 1) }, "minion2-nas", "tg-comment-texts").ok, true);
  const tooWide = validateMessage({ body: mk(31, (i) => i + 1) }, "minion2-nas", "tg-comment-texts");
  assert.deepEqual([tooWide.error, tooWide.params], ["inbox.comments_too_many_posts", { max: 30 }]);
  for (const c of [
    { post: 1, id: 1, text: "   " },
    { post: "x", id: 1, text: "a" },
    { post: 1, id: 0, text: "a" },
    { post: 1, id: 1, text: "a", reply_to: -1 },
    { post: 1, id: 1, text: 5 },
  ])
    assert.equal(
      validateMessage({ body: { ...TEXTS, comments: [c] } }, "minion2-nas", "tg-comment-texts").status,
      400,
      JSON.stringify(c),
    );
  assert.equal(validateMessage({ body: TEXTS }, "ifttt", "tg-comment-texts", "ifttt").status, 422);
});

test("tg_comments: with post — the post's comments by id, without the author; without post — posts with counts; nothing received yet — a reason", async () => {
  const body = JSON.parse(validateMessage({ body: TEXTS }, "minion2-nas", "tg-comment-texts").message.body);
  const c = (data) => ({
    callGo: async (path) => {
      assert.equal(path, "/api/inbox/tg-comment-texts?limit=1");
      return { ok: true, status: 200, data };
    },
  });
  const one = await command("tg_comments").run(c({ history: [{ body, received_at: "2026-12-10T09:05:00.000Z" }] }), {
    post: 1185,
  });
  assert.equal(one.ok, true);
  assert.deepEqual(
    one.data.comments.map((x) => [x.id, x.reply_to]),
    [
      [7, null],
      [9, 7],
    ],
  );
  assert.deepEqual(Object.keys(one.data.comments[0]), ["id", "at", "text", "reply_to"]);
  const all = await command("tg_comments").run(c({ history: [{ body, received_at: "x" }] }), {});
  assert.deepEqual(all.data.posts, [
    { post: 1185, comments: 2 },
    { post: 1170, comments: 1 },
  ]);
  assert.match((await command("tg_comments").run(c({ history: [] }), {})).error, /ещё не приходили/);
});

const HISTORY = {
  v: 1,
  generated_at: "2026-12-24T10:00:00Z",
  complete: true,
  part: 1,
  of: 2,
  posts: [
    {
      id: 700,
      at: "2025-12-02T09:00:00Z",
      text: "a post",
      media: true,
      views: 1200,
      forwards: 3,
      comments: null,
      reactions: [
        { emoji: "❤", count: 40 },
        { custom: "5368324170671202286", count: 2 },
        { paid: true, count: 5 },
      ],
      author: "x",
    },
  ],
};

test("tg-history-N entry: all six parts are kinds, a post keeps only its own fields and counts, the author is dropped", () => {
  for (const n of [1, 6]) assert.equal(validateMessage({ body: HISTORY }, "minion2-nas", `tg-history-${n}`).ok, true);
  assert.equal(validateMessage({ body: HISTORY }, "minion2-nas", "tg-history-7").status, 422);
  const r = validateMessage({ body: HISTORY }, "minion2-nas", "tg-history-1");
  const got = JSON.parse(r.message.body);
  assert.deepEqual(Object.keys(got.posts[0]), [
    "id",
    "at",
    "text",
    "media",
    "views",
    "forwards",
    "comments",
    "reactions",
  ]);
  assert.equal(got.posts[0].comments, null);
  assert.equal(got.posts[0].at, "2025-12-02T09:00:00.000Z");
  assert.deepEqual([got.part, got.of, got.complete], [1, 2, true]);
  assert.doesNotMatch(r.message.body, /author/);
});

test("tg-history-N entry: bad part, flag, ids, counts and reactions give 400 with a reason", () => {
  const post = HISTORY.posts[0];
  const code = (body) => validateMessage({ body }, "minion2-nas", "tg-history-1").error;
  assert.equal(code({ ...HISTORY, part: 3 }), "inbox.history_part_invalid");
  assert.equal(code({ ...HISTORY, of: 7 }), "inbox.history_part_invalid");
  assert.equal(code({ ...HISTORY, complete: "yes" }), "inbox.history_complete_invalid");
  assert.equal(
    code({ ...HISTORY, posts: Array.from({ length: 201 }, (_, i) => ({ id: i + 1, text: "", media: false })) }),
    "inbox.history_posts_invalid",
  );
  assert.equal(code({ ...HISTORY, posts: [post, post] }), "inbox.history_post_id_repeated");
  for (const [field, value, expected] of [
    ["id", 0, "inbox.history_post_id_invalid"],
    ["text", 5, "inbox.history_post_text_invalid"],
    ["media", "y", "inbox.history_post_media_invalid"],
    ["views", -1, "inbox.history_post_count_invalid"],
    ["forwards", 1.5, "inbox.history_post_count_invalid"],
    ["reactions", [{ count: 1 }], "inbox.history_post_reactions_invalid"],
    ["reactions", [{ emoji: "❤", count: -1 }], "inbox.history_post_reactions_invalid"],
  ])
    assert.equal(code({ ...HISTORY, posts: [{ ...post, [field]: value }] }), expected, `${field}=${value}`);
  assert.equal(validateMessage({ body: { ...HISTORY, posts: [] } }, "minion2-nas", "tg-history-1").ok, true);
});
