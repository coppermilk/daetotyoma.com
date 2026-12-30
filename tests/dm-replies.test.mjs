// Replies of the people we wrote to with tg_dm (task 885): the inbox kind tg-dm-replies is private, read only through dmReplies()
// under the tg.dm_read grant; the sender's extra fields are dropped; the command tg_dm_replies is the registry's view of it.
// The file carries our side of each chat too (sent), so a role reads a whole conversation and tg_dm does not repeat an answer.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, recordMessage, handleInbox, latestMessages, dmReplies } from "../workers/go/src/inbox.mjs";
import { addEdit } from "../workers/go/src/tgedits.mjs";
import { chatsOf, lastWord } from "../shared/dm.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const ROLE = "audience-head";
const REPLY = { from: "@LucyHatesU", id: 11, at: "2026-12-29T10:00:00Z", text: "  thanks!\n\nwrite me   later  " };
const send = (body) =>
  validateMessage({ body: { v: 1, generated_at: "2026-12-29T10:05:00Z", ...body } }, "minion2", "tg-dm-replies");
const give = (env, action = "tg.dm_read") =>
  env.DB.prepare(
    "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by) VALUES (?1, ?2, 'all', '2026-12-01T00:00:00Z', 'admin')",
  )
    .bind(ROLE, action)
    .run();
/** A migrated database with the role hired (a grant of a role that is not in the database is a refusal no_role). */
async function hired() {
  const env = await migratedEnv();
  await env.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at, mode) VALUES (?1, ?1, 'lead', 'admin', 'active', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'agent')",
  )
    .bind(ROLE)
    .run();
  return env;
}
async function stored(env, replies) {
  const v = send(Array.isArray(replies) ? { replies } : replies);
  assert.equal(v.ok, true, JSON.stringify(v));
  await recordMessage(env, v.message);
}

test("tg-dm-replies: only from, id, at and text are kept; the text is folded and cut at 1000 characters", () => {
  const v = send({ replies: [{ ...REPLY, name: "Lucy", user_id: 5, photo: "x", text: `${"a ".repeat(800)}` }] });
  assert.equal(v.ok, true);
  const [r] = JSON.parse(v.message.body).replies;
  assert.deepEqual(Object.keys(r).sort(), ["at", "from", "id", "text"]);
  assert.equal(r.from, "@lucyhatesu");
  assert.equal(r.text.length, 1000);
  assert.ok(r.text.endsWith("…"));
});

test("tg-dm-replies: a reply without text, with a bad @username or too many replies is refused", () => {
  assert.equal(send({ replies: [{ ...REPLY, text: "  " }] }).error, "inbox.dm_text_empty");
  assert.equal(send({ replies: [{ ...REPLY, from: "lucy" }] }).error, "inbox.dm_from_invalid");
  assert.equal(send({ replies: Array.from({ length: 101 }, () => REPLY) }).error, "inbox.dm_replies_invalid");
});

test(
  "tg-dm-replies: without the tg.dm_read grant a role gets a refusal with a request, not the replies",
  { skip },
  async () => {
    const env = await hired();
    await stored(env, [REPLY]);
    const no = await dmReplies(env, ROLE);
    assert.equal(no.status, 403);
    assert.equal(no.replies, undefined);
    assert.ok(no.request, "a ready request comes with the refusal");
    await give(env, "tg.dm"); // sending is not reading
    assert.equal((await dmReplies(env, ROLE)).status, 403);
  },
);

test(
  "tg-dm-replies: with the grant the reply of the addressee is visible; Tyoma (admin) reads without one",
  { skip },
  async () => {
    const env = await hired();
    await stored(env, [REPLY]);
    await give(env);
    const got = await dmReplies(env, ROLE);
    assert.equal(got.status, 200);
    assert.deepEqual(
      got.replies.map((r) => [r.from, r.text]),
      [["@lucyhatesu", "thanks! write me later"]],
    );
    assert.equal((await dmReplies(env, "admin")).replies.length, 1);
  },
);

test("tg-dm-replies: no file yet — a coded refusal, not an empty list", { skip }, async () => {
  const env = await hired();
  await give(env);
  const none = await dmReplies(env, ROLE);
  assert.equal(none.status, 404);
  assert.equal(none.error, "inbox.dm_replies_missing");
});

test("tg-dm-replies: the generic inbox reads neither list nor open this kind", { skip }, async () => {
  const env = await hired();
  await stored(env, [REPLY]);
  assert.ok(!(await latestMessages(env)).some((k) => k.kind === "tg-dm-replies"));
  const url = new URL("https://go/api/inbox/tg-dm-replies");
  const res = await handleInbox(new Request(url), env, url, ["api", "inbox", "tg-dm-replies"]);
  assert.equal(res.status, 404);
  assert.ok(!JSON.stringify(await res.json()).includes("thanks"));
});

test(
  "tg_dm_replies: the command passes the grant check to the worker, filters by from, and refuses without a role",
  { skip },
  async () => {
    const env = await hired();
    await stored(env, [REPLY, { ...REPLY, from: "@other_person", id: 12, text: "hi" }]);
    await give(env);
    const { run, context } = await import("../functions/_lib/commands.mjs");
    const ctx = (role) =>
      Object.assign(context({}, new Request("https://daetotyoma.com/mcp"), { actor: "mcp", role }), {
        callGo: async (path) => {
          const u = new URL(`https://go${path}`);
          const out = await dmReplies(env, u.searchParams.get("actor_id"));
          const { status, ...body } = out;
          return { ok: status < 300, status, data: body };
        },
      });
    const role = { id: ROLE, name: ROLE, kind: "lead" };
    const all = await run("tg_dm_replies", ctx(role), {});
    assert.equal(all.ok, true, all.error);
    assert.equal(all.data.total, 2);
    assert.equal(all.data.whole, false, "a file without our side says so");
    assert.ok(all.data.note, "and warns that half a conversation is not all of it");
    const one = await run("tg_dm_replies", ctx(role), { from: "@Lucyhatesu" });
    assert.deepEqual(
      one.data.chats.map((c) => [c.with, c.waiting_for, c.messages.map((m) => m.id)]),
      [["@lucyhatesu", null, [11]]],
    );
    assert.equal((await run("tg_dm_replies", ctx(null), {})).ok, false);
    assert.equal((await run("tg_dm_replies", ctx({ id: "worker-x", name: "x", kind: "worker" }), {})).ok, false);
  },
);

const OURS = { to: "@LucyHatesU", id: 12, at: "2026-12-29T10:02:00Z", text: "see you on the 6th" };
// as the inbox stores them: the name in lower case
const THEIRS = { ...REPLY, from: "@lucyhatesu", text: "thanks! write me later" };
const THEIRS_LATER = { ...THEIRS, id: 14, at: "2026-12-29T11:00:00Z", text: "ok" };

test("tg-dm-replies: our side of a chat is kept next to the replies; a message without text passes only as media", () => {
  const v = send({
    replies: [REPLY, { ...REPLY, id: 13, text: "", media: true }],
    sent: [{ ...OURS, name: "Tyoma", user_id: 1 }],
    cut: ["@LucyHatesU", "@lucyhatesu"],
  });
  assert.equal(v.ok, true, JSON.stringify(v));
  const body = JSON.parse(v.message.body);
  assert.deepEqual(body.sent, [
    { to: "@lucyhatesu", id: 12, at: "2026-12-29T10:02:00.000Z", text: "see you on the 6th" },
  ]);
  assert.deepEqual(body.replies[1], {
    from: "@lucyhatesu",
    id: 13,
    at: "2026-12-29T10:00:00.000Z",
    text: "",
    media: true,
  });
  assert.deepEqual(body.cut, ["@lucyhatesu"]);
  assert.equal("sent" in JSON.parse(send({ replies: [REPLY] }).message.body), false, "no sent stays no sent");
  assert.equal(send({ replies: [], sent: [{ ...OURS, to: "lucy" }] }).error, "inbox.dm_to_invalid");
  assert.equal(send({ replies: [], sent: "x" }).error, "inbox.dm_sent_invalid");
  assert.equal(send({ replies: [], sent: [{ ...OURS, text: "" }] }).error, "inbox.dm_text_empty");
  assert.equal(send({ replies: [], cut: ["lucy"] }).error, "inbox.dm_cut_invalid");
});

test("chatsOf: one conversation per person, messages oldest first, and whose move it is", () => {
  const { whole, chats } = chatsOf({
    replies: [THEIRS_LATER, THEIRS, { from: "@other_person", id: 5, at: "2026-12-28T09:00:00Z", text: "hi" }],
    sent: [
      { ...OURS, to: "@lucyhatesu" },
      { to: "@other_person", id: 6, at: "2026-12-28T09:05:00Z", text: "hello" },
    ],
    cut: ["@other_person"],
  });
  assert.equal(whole, true);
  assert.deepEqual(
    chats.map((c) => [c.with, c.last_from, c.waiting_for, c.cut, c.messages.map((m) => `${m.from}:${m.id}`)]),
    [
      ["@lucyhatesu", "them", "us", false, ["them:11", "us:12", "them:14"]],
      ["@other_person", "us", "them", true, ["them:5", "us:6"]],
    ],
  );
  // the same second: Telegram's message number settles the order
  const tie = chatsOf({
    replies: [{ from: "@a_person", id: 2, at: "2026-12-29T10:00:00Z", text: "b" }],
    sent: [{ to: "@a_person", id: 1, at: "2026-12-29T10:00:00Z", text: "a" }],
  });
  assert.deepEqual(
    tie.chats[0].messages.map((m) => m.id),
    [1, 2],
  );
  assert.deepEqual(chatsOf(null), { whole: false, chats: [] });
});

test("lastWord: the file and the journal together say who wrote last", () => {
  const file = { replies: [THEIRS], sent: [{ ...OURS, to: "@lucyhatesu" }] };
  assert.deepEqual(lastWord(file, "@LucyHatesU"), { from: "us", at: OURS.at });
  assert.equal(lastWord({ ...file, replies: [...file.replies, THEIRS_LATER] }, "@lucyhatesu").from, "them");
  assert.equal(lastWord(file, "@nobody_here"), null);
  assert.deepEqual(lastWord(null, "@nobody_here", "2026-12-30T00:00:00Z"), { from: "us", at: "2026-12-30T00:00:00Z" });
  // a tg_dm queued after their newest message is on its way: the last word is ours although the file does not show it yet
  assert.equal(lastWord({ replies: [THEIRS_LATER] }, "@lucyhatesu", "2026-12-29T11:30:00Z").from, "us");
  assert.equal(lastWord({ replies: [THEIRS_LATER] }, "@lucyhatesu", "2026-12-29T09:00:00Z").from, "them");
});

test(
  "tg_dm: Tyoma answered in Telegram himself — a role's message into that chat is refused until the person writes again or the role says followup",
  { skip },
  async () => {
    const env = await hired();
    await give(env, "tg.dm");
    const dm = (extra = {}) =>
      addEdit(env, {
        action: "dm",
        actor_id: ROLE,
        to: "@lucyhatesu",
        text: "Hello again",
        basis: "a reply to the person about the January date",
        ...extra,
      });
    await stored(env, { replies: [REPLY], sent: [OURS] });
    const held = await dm();
    assert.deepEqual([held.status, held.error], [409, "tgedits.dm_last_is_ours"]);
    assert.deepEqual(held.params, { to: "@lucyhatesu", at: "2026-12-29T10:02:00.000Z" });
    await stored(env, { replies: [REPLY, THEIRS_LATER], sent: [OURS] });
    const sent = await dm();
    assert.ok(sent.edit, JSON.stringify(sent));
    // our own message is on its way now: a second one needs a word from the role
    assert.equal((await dm()).error, "tgedits.dm_last_is_ours");
    assert.ok((await dm({ followup: true })).edit);
  },
);

test("tg_dm_replies: a file with both sides is a whole conversation with the move named", { skip }, async () => {
  const env = await hired();
  await stored(env, { replies: [REPLY], sent: [OURS] });
  await give(env);
  const { run, context } = await import("../functions/_lib/commands.mjs");
  const ctx = Object.assign(
    context({}, new Request("https://daetotyoma.com/mcp"), {
      actor: "mcp",
      role: { id: ROLE, name: ROLE, kind: "lead" },
    }),
    {
      callGo: async (path) => {
        const { status, ...body } = await dmReplies(env, new URL(`https://go${path}`).searchParams.get("actor_id"));
        return { ok: status < 300, status, data: body };
      },
    },
  );
  const got = await run("tg_dm_replies", ctx, {});
  assert.equal(got.ok, true, got.error);
  assert.deepEqual([got.data.whole, got.data.note, got.data.total, got.data.waiting_for_us], [true, undefined, 2, 0]);
  assert.deepEqual(
    got.data.chats[0].messages.map((m) => [m.from, m.text]),
    [
      ["them", "thanks! write me later"],
      ["us", "see you on the 6th"],
    ],
  );
  assert.equal(got.data.chats[0].waiting_for, "them");
});
