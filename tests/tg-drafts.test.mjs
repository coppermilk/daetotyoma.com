// Tyoma's drafts from @draft_tg: the tg-drafts input, the tg_drafts command and draft_msg_id in post_own. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, INBOX_KINDS, TG_DRAFTS_MAX, TG_DRAFT_TEXT_LIMIT } from "../workers/go/src/inbox.mjs";
import { command } from "../functions/_lib/commands.mjs";

const MSG = { msg_id: 41, at: "2026-12-11T10:00:00Z", text: "кринж про соседей", media: true, grouped_id: null };
const BODY = {
  v: 1,
  generated_at: "2026-12-11T10:05:00Z",
  messages: [MSG, { ...MSG, msg_id: 42, text: "", media: true }],
};
const check = (body) => validateMessage({ body }, "minion2-nas", "tg-drafts");

test("tg-drafts inbox: the machine key; msg_id, at, text, media, grouped_id go into the database; extra fields (author, file) are dropped", () => {
  assert.equal(INBOX_KINDS["tg-drafts"].sender, undefined, "the NAS writes with the machine key");
  const r = check({ ...BODY, messages: [{ ...MSG, from: "кто-то", file: "x.jpg" }] });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(r.message.body), {
    v: 1,
    generated_at: "2026-12-11T10:05:00.000Z",
    messages: [
      { msg_id: 41, at: "2026-12-11T10:00:00.000Z", text: "кринж про соседей", media: true, grouped_id: null },
    ],
  });
  assert.equal(check({ ...BODY, messages: [] }).ok, true, "an empty channel is not an error");
});

test("tg-drafts inbox: custom_emoji passes through with string ids; absent field stays absent", () => {
  const emoji = [{ offset: 3, length: 1, id: "5300000000000000001" }];
  const kept = (m) => JSON.parse(check({ ...BODY, messages: [m] }).message.body).messages[0];
  assert.deepEqual(kept({ ...MSG, custom_emoji: emoji }).custom_emoji, emoji);
  assert.deepEqual(kept({ ...MSG, custom_emoji: [{ offset: 0, length: 2, id: 5300000000000 }] }).custom_emoji, [
    { offset: 0, length: 2, id: "5300000000000" },
  ]);
  assert.equal("custom_emoji" in kept(MSG), false);
  assert.equal("custom_emoji" in kept({ ...MSG, custom_emoji: [] }), false);
});

test("tg-drafts inbox: a malformed custom_emoji is refused", () => {
  const bad = (custom_emoji) => check({ ...BODY, messages: [{ ...MSG, custom_emoji }] }).error;
  const ok = { offset: 0, length: 1, id: "1" };
  const code = "inbox.message_emoji_invalid";
  assert.equal(bad("x"), code);
  assert.equal(bad([{ ...ok, id: "abc" }]), code, "id: digits only");
  assert.equal(bad([{ ...ok, id: undefined }]), code);
  assert.equal(bad([{ ...ok, offset: -1 }]), code);
  assert.equal(bad([{ ...ok, length: 0 }]), code);
  assert.equal(bad([{ ...ok, offset: MSG.text.length }]), code, "runs past the text");
  assert.equal(bad(Array.from({ length: 101 }, () => ok)), code);
  assert.equal(
    check({ ...BODY, messages: [{ ...MSG, custom_emoji: Array.from({ length: 100 }, () => ok) }] }).ok,
    true,
  );
});

test("tg-drafts inbox: reply, kind, file facts and raw pass through; absent fields stay absent", () => {
  const kept = (m) => JSON.parse(check({ ...BODY, messages: [m] }).message.body).messages[0];
  const extras = {
    reply_to_msg_id: 27,
    reply_quote: "post unchanged",
    kind: "voice",
    duration: 12,
    mime: "audio/ogg",
    file_name: "a.ogg",
    size: 40960,
    raw: { media: "MessageMediaDocument", voice: true },
  };
  assert.deepEqual({ ...kept({ ...MSG, ...extras }) }, { ...kept(MSG), ...extras });
  for (const key of Object.keys(extras)) assert.equal(key in kept(MSG), false, key);
  assert.equal("reply_quote" in kept({ ...MSG, reply_quote: "" }), false, "an empty quote is no quote");
});

test("tg-drafts inbox: a malformed extra field is refused", () => {
  const bad = (extra) => check({ ...BODY, messages: [{ ...MSG, ...extra }] }).error;
  const code = "inbox.message_extras_invalid";
  assert.equal(bad({ reply_to_msg_id: 0 }), code);
  assert.equal(bad({ reply_to_msg_id: "27" }), code);
  assert.equal(bad({ kind: "gif" }), code);
  assert.equal(bad({ duration: -1 }), code);
  assert.equal(bad({ size: 1.5 }), code);
  assert.equal(bad({ mime: 5 }), code);
  assert.equal(bad({ raw: [] }), code);
  assert.equal(bad({ raw: { x: "a".repeat(1500) } }), code, "raw above the limit");
});

test("tg-drafts inbox: thirty full-size messages fit the kind's own body limit, not the common one", () => {
  const full = (i) => ({ ...MSG, msg_id: i + 1, text: "a".repeat(1000), raw: { x: "a".repeat(1400) } });
  const messages = Array.from({ length: 20 }, (_, i) => full(i));
  assert.equal(check({ ...BODY, messages }).ok, true);
  assert.equal(
    check({ ...BODY, messages: [...messages, ...messages.map((m) => ({ ...m, msg_id: m.msg_id + 100 }))] }).status,
    413,
  );
});

test("tg_drafts command: custom_emoji of the stored message reaches the role next to the glyph", async () => {
  const msg = { ...MSG, custom_emoji: [{ offset: 0, length: 1, id: "7" }] };
  const ctx = {
    callGo: async (path) =>
      path === "/api/tg-posts"
        ? { ok: true, status: 200, data: { drafts: [], decided: [] } }
        : { ok: true, status: 200, data: { history: [{ body: { messages: [msg] }, received_at: "x" }] } },
  };
  const r = await command("tg_drafts").run(ctx);
  assert.deepEqual(r.data.messages[0].custom_emoji, msg.custom_emoji);
});

test("tg-drafts inbox: limits and garbage — 400 with a reason", () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ ...MSG, msg_id: i + 1 }));
  assert.equal(check({ ...BODY, messages: many(TG_DRAFTS_MAX) }).ok, true);
  // a refusal is a code and params (shared/refusal.mjs); the site builds the phrase from them
  const refused = (messages) => {
    const { error, params } = check({ ...BODY, messages });
    return [error, params];
  };
  const at = "body.messages[0]";
  assert.deepEqual(refused(many(TG_DRAFTS_MAX + 1)), ["inbox.messages_invalid", { max: 30 }]);
  assert.deepEqual(refused([{ ...MSG, msg_id: 0 }]), ["inbox.message_id_invalid", { at }]);
  assert.deepEqual(refused([MSG, MSG]), ["inbox.message_id_repeated", {}]);
  assert.deepEqual(refused([{ ...MSG, text: "я".repeat(TG_DRAFT_TEXT_LIMIT + 1) }]), [
    "inbox.message_text_invalid",
    { at, max: TG_DRAFT_TEXT_LIMIT },
  ]);
  assert.deepEqual(refused([{ ...MSG, media: "да" }]), ["inbox.message_media_invalid", { at }]);
  assert.deepEqual(refused([{ ...MSG, grouped_id: "abc" }]), ["inbox.message_group_invalid", { at }]);
  assert.deepEqual(refused([{ ...MSG, text: "  ", media: false }]), ["inbox.message_empty", { at }]);
  assert.equal(
    validateMessage({ body: BODY }, "ifttt", "tg-drafts", "ifttt").status,
    422,
    "the IFTTT key does not fit",
  );
});

const inbox = (history) => ({
  callGo: async (path) => {
    if (path === "/api/inbox/tg-drafts?limit=1") return { ok: true, status: 200, data: { history } };
    if (path === "/api/tg-posts")
      return { ok: true, status: 200, data: { drafts: [{ draft: { msg_id: 41 } }], decided: [] } };
    // files of the messages (kind tg-draft-files) — tests/tg-draft-files.test.mjs; none here
    if (path.startsWith("/api/inbox/tg-draft-files")) return { ok: true, status: 200, data: { history: [] } };
    throw new Error(`unexpected call ${path}`);
  },
  role: { id: "audience-head", name: "a", kind: "lead" },
});
const stored = () => ({ body: JSON.parse(check(BODY).message.body), received_at: "2026-12-11T10:06:00.000Z" });

test("tg_drafts: messages as they came, used — which msg_id posts already took; nothing came yet — a reason", async () => {
  const r = await command("tg_drafts").run(inbox([stored()]), {});
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.data.messages.map((m) => [m.msg_id, m.media, m.used]),
    [
      [41, true, true],
      [42, true, false],
    ],
  );
  assert.match(command("tg_drafts").summary(r.data), /Сообщений в @draft_tg: 2, с медиа 2, уже в постах 1/);
  assert.equal((await command("tg_drafts").run(inbox([]), {})).code, "tg_drafts_missing");
});

test("post_own: draft_msg_id must be in the last @draft_tg file; a text-only draft is accepted and marked draft_media: false — the write is refused only for a foreign id", async () => {
  const sent = [];
  const withPost = (history) => ({
    ...inbox(history),
    callGo: async (path, init) => {
      if (init?.method === "POST") {
        sent.push(JSON.parse(init.body));
        return { ok: true, status: 201, data: { draft: { id: "own-1", rev: "r" } } };
      }
      return inbox(history).callGo(path);
    },
  });
  const run = (history, id) =>
    command("post_own").run(withPost(history), {
      text: "пост",
      basis: "основание длиннее двадцати знаков",
      draft_msg_id: id,
    });
  assert.equal((await run([stored()], 999)).code, "draft_msg_missing");
  assert.equal(sent.length, 0, "a foreign id is refused before the write");
  const noMedia = { body: { ...stored().body, messages: [{ ...MSG, media: false }] }, received_at: "x" };
  assert.equal((await run([noMedia], 41)).ok, true, "a text-only draft is taken");
  assert.equal(sent[0].draft_msg_id, 41);
  assert.equal(sent[0].draft_media, false, "the worker is told there is nothing to attach");
  assert.equal((await run([stored()], 41)).ok, true);
  assert.equal("draft_media" in sent[1], false, "a media draft carries no mark");
  assert.equal((await run([], 41)).code, "tg_drafts_missing");
});

test("post_text: a photo older than the last @draft_tg file is taken when the site has its picture, main or further frame", async () => {
  const sent = [];
  const ctx = {
    ...inbox([stored()]),
    callGo: async (path, init) => {
      if (init?.method === "POST") {
        sent.push(JSON.parse(init.body));
        return { ok: true, status: 200, data: { draft: { id: "own-1", rev: "r" } } };
      }
      if (path.startsWith("/api/inbox/tg-draft-files"))
        return { ok: true, status: 200, data: { history: [{ body: { msg_id: 12, file_id: "faaaaaaaaaa" } }] } };
      return inbox([stored()]).callGo(path);
    },
  };
  const run = (photo) => command("post_text").run(ctx, { id: "own-1", rev: "r", ...photo });
  assert.equal((await run({ draft_msg_id: 12 })).ok, true);
  assert.equal(sent[0].draft_msg_id, 12);
  assert.equal((await run({ draft_msg_id: 41, draft_more: [12] })).ok, true);
  assert.deepEqual(sent[1].draft_more, [12]);
  // neither in the file nor among the pictures: still refused before the write
  assert.equal((await run({ draft_msg_id: 13 })).code, "draft_msg_missing");
  assert.equal(sent.length, 2);
});

test("tg_drafts: a skipped message is used and carries the reason; a post taken from a text-only draft marks it used too", async () => {
  const go = {
    ...inbox([stored()]),
    callGo: async (path) =>
      path === "/api/tg-posts"
        ? {
            ok: true,
            status: 200,
            data: {
              drafts: [{ draft_msg_id: 41 }],
              decided: [],
              skipped_drafts: [{ msg_id: 42, reason: "duplicate of post 1170", by: "admin", at: "x" }],
            },
          }
        : inbox([stored()]).callGo(path),
  };
  const r = await command("tg_drafts").run(go, {});
  assert.deepEqual(
    r.data.messages.map((m) => [m.msg_id, m.used, m.skipped]),
    [
      [41, true, undefined],
      [42, true, "duplicate of post 1170"],
    ],
  );
});
