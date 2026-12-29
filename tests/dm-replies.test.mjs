// Replies of the people we wrote to with tg_dm (task 885): the inbox kind tg-dm-replies is private, read only through dmReplies()
// under the tg.dm_read grant; the sender's extra fields are dropped; the command tg_dm_replies is the registry's view of it.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, recordMessage, handleInbox, latestMessages, dmReplies } from "../workers/go/src/inbox.mjs";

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
  const v = send({ replies });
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
    const one = await run("tg_dm_replies", ctx(role), { from: "@Lucyhatesu" });
    assert.deepEqual(
      one.data.replies.map((r) => r.id),
      [11],
    );
    assert.equal((await run("tg_dm_replies", ctx(null), {})).ok, false);
    assert.equal((await run("tg_dm_replies", ctx({ id: "worker-x", name: "x", kind: "worker" }), {})).ok, false);
  },
);
