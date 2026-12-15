// An agent does not call a role that is not active: @<id>, the tag для-<id>, a task assignee and ask to a role
// that is paused, planned or departed — refusal 422 "write to its boss", the note is not written; Tyoma passes, the wake
// does not wake a paused role (workers/go/src/team.mjs, unreachableProblem). Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { createNote, setPlan } from "../workers/go/src/board.mjs";
import { createAsk } from "../workers/go/src/ask.mjs";
import { tokenHash } from "../workers/go/src/team.mjs";

let env;
const client = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
beforeEach(async () => {
  env = await migratedEnv();
  env.WAKE_DRY_RUN = "1";
  env.WAKE_QUIET = "off";
  const at = new Date().toISOString();
  for (const [id, name, kind, state, boss] of [
    ["strateg", "Стратег", "ceo", "active", "admin"],
    ["site-lead", "Тимлид сайта", "lead", "active", "strateg"],
    ["dev", "Разработчик", "worker", "active", "site-lead"],
    ["sleeper", "Спящий", "worker", "paused", "site-lead"],
    ["ghost", "Призрак", "worker", "fired", null],
    ["future", "Будущий", "worker", "planned", "site-lead"],
  ]) {
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, reports_to, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
    )
      .bind(id, name, kind, boss, state, await tokenHash(`dt_${id}`), at)
      .run();
  }
});
const post = (from, body) => createNote(env, { board: "admin", actor_id: from, ...body }, client(from));
const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM board_notes").first()).n;

test("@<id> of a paused role: 422 with the «write to the boss» hint, the note is not written", async () => {
  const r = await post("dev", { kind: "note", text: "Нужен взгляд @sleeper на это" });
  assert.equal(r.status, 422);
  assert.deepEqual(r.body, { error: "team.role_unreachable_paused", params: { id: "sleeper", boss: "site-lead" } });
  assert.equal(await count(), 0);
});

test("the для-<id> tag: paused, planned and fired — 422; a role without a boss points to strateg", async () => {
  const p = await post("dev", { kind: "question", tags: "заявка,для-sleeper", text: "вопрос" });
  assert.equal(p.status, 422);
  const f = await post("dev", { kind: "question", tags: "заявка,для-future", text: "вопрос" });
  assert.deepEqual(f.body, { error: "team.role_unreachable_planned", params: { id: "future", boss: "site-lead" } });
  const g = await post("dev", { kind: "question", tags: "заявка,для-ghost", text: "вопрос" });
  assert.equal(g.status, 422);
  assert.deepEqual(g.body, { error: "team.role_unreachable_fired", params: { id: "ghost", boss: "strateg" } });
  assert.equal(await count(), 0);
});

test("a task with a paused assignee — 422; a live assignee and a dead id in the text work as before", async () => {
  const task = {
    kind: "task",
    text: "сделать",
    due: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10),
    expect: "готово",
    metric: "м · 0 · 1",
    estimate: "1 прогон",
  };
  const bad = await post("site-lead", { ...task, assignee: "sleeper" });
  assert.equal(bad.status, 422);
  const ok = await post("site-lead", { ...task, assignee: "dev" });
  assert.equal(ok.status, 201);
  const mail = await post("dev", { kind: "note", text: "пишу на адрес me@example.com и @nobody" }); // not a role — not a refusal
  assert.equal(mail.status, 201);
});

test("changing the assignee to a paused role: board_plan — 422; Tyoma passes", async () => {
  const t = await post("site-lead", {
    kind: "task",
    assignee: "dev",
    text: "сделать",
    due: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10),
    expect: "готово",
    metric: "м · 0 · 1",
    estimate: "1 прогон",
  });
  assert.equal(t.status, 201);
  const r = await setPlan(env, t.body.note.id, { actor_id: "site-lead", assignee: "sleeper" });
  assert.equal(r.status, 422);
  assert.deepEqual([r.body.error, r.body.params.id], ["team.role_unreachable_paused", "sleeper"]);
  const owner = await setPlan(env, t.body.note.id, { actor_id: "admin", assignee: "sleeper" });
  assert.notEqual(owner.status, 422);
});

test("ask to a paused, planned or fired role — 422; Tyoma passes the same notes, a paused role gets no events", async () => {
  for (const to of ["sleeper", "future", "ghost"]) {
    const r = await createAsk(env, { actor_id: "dev", voter: "agent:dev", to, text: "вопрос" }, client("dev"));
    assert.equal(r.status, 422, to);
  }
  assert.equal(await count(), 0);
  const owner = await post("admin", { kind: "note", text: "Тёма зовёт @sleeper" });
  assert.equal(owner.status, 201);
  assert.equal(
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM board_wakes WHERE role = 'sleeper'").first()).n,
    0,
    "the wake does not pile up for a paused role",
  );
});
