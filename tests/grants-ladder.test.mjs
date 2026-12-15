// The rights grant ladder: a role may grant only what it has and only downward; revoking cascades.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ladderCheck, subtreeOf, bossesOf, cascadeOf, mayRevoke, GIVE_ACTION } from "../shared/grants.mjs";
import { give, takeBack, grantsOf, grantLog, grantsWeek } from "../workers/go/src/grants.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import { fromText } from "../shared/refusal.mjs";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const DAY = 86_400_000;
const at = (days) => new Date(NOW + days * DAY).toISOString();

// admin → boss(ceo) → lead-a → w1, w2 · boss → lead-b → w3
const TREE = [
  ["admin", "owner", null],
  ["boss", "ceo", "admin"],
  ["lead-a", "lead", "boss"],
  ["lead-b", "lead", "boss"],
  ["w1", "worker", "lead-a"],
  ["w2", "worker", "lead-a"],
  ["w3", "worker", "lead-b"],
];
const ROLES = TREE.map(([id, kind, reports_to]) => ({ id, name: id, kind, reports_to, state: "active" }));
const by = (id) => ROLES.find((r) => r.id === id);

async function seeded() {
  const env = await migratedEnv();
  await env.DB.prepare("DELETE FROM team_roles").run();
  for (const r of ROLES)
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at) VALUES (?1, ?1, ?2, ?3, 'active', ?4, ?4)",
    )
      .bind(r.id, r.kind, r.reports_to, at(-30))
      .run();
  return env;
}
const give1 = (env, g, role_id, action = "post_text", extra = {}) =>
  give(env, { by: g, role_id, action, scope: "all", reason: "для канала", ...extra }, NOW);

test("tree: subtree and bosses by reports_to, a cycle does not loop the walk", () => {
  assert.deepEqual([...subtreeOf(ROLES, "lead-a")].sort(), ["w1", "w2"]);
  assert.deepEqual([...subtreeOf(ROLES, "boss")].sort(), ["lead-a", "lead-b", "w1", "w2", "w3"]);
  assert.deepEqual(bossesOf(ROLES, "w1"), ["lead-a", "boss", "admin"]);
  const loop = [
    { id: "a", reports_to: "b" },
    { id: "b", reports_to: "a" },
  ];
  assert.deepEqual([...subtreeOf(loop, "a")], ["b"]);
  assert.deepEqual(bossesOf(loop, "a"), ["b", "a"]);
});

test("ceo grants any action from ACTIONS down the chain, 90 days by default", () => {
  const r = ladderCheck({ giver: by("boss"), target: by("w3"), roles: ROLES, action: "tg.pin", now: NOW });
  assert.deepEqual([r.ok, r.scope, r.expiresAt], [true, "all", at(90)]);
});

test("to oneself, upward and sideways: refused by code", () => {
  const ask = (giver, target) =>
    ladderCheck({ giver: by(giver), target: by(target), roles: ROLES, action: "post_text", now: NOW }).error;
  assert.equal(ask("boss", "boss"), "grants.give_self");
  assert.equal(ask("lead-a", "boss"), "grants.give_not_below", "upward");
  assert.equal(ask("lead-a", "lead-b"), "grants.give_not_below", "sideways");
  assert.equal(ask("lead-a", "w3"), "grants.give_not_below", "another subtree");
  assert.equal(ask("boss", "admin"), "grants.give_not_below", "no grants to the owner");
});

test("nobody grants forbidden or unknown actions, ceo included", () => {
  for (const action of ["team_hire", "board_archive", "tokens_report", "role_brief"])
    assert.equal(
      ladderCheck({ giver: by("boss"), target: by("w1"), roles: ROLES, action, now: NOW }).error,
      "grants.action_forbidden",
    );
  assert.equal(
    ladderCheck({ giver: by("boss"), target: by("w1"), roles: ROLES, action: "nope", now: NOW }).error,
    "grants.action_unknown",
  );
});

test("a department lead grants only what it holds: a missing action, a narrower scope or a longer term is refused", () => {
  const held = [{ id: 1, role_id: "lead-a", action: "tgedit.edit", scope: "own", expires_at: at(10) }];
  const ask = (o) => ladderCheck({ giver: by("lead-a"), target: by("w1"), roles: ROLES, held, now: NOW, ...o });
  assert.equal(ask({ action: "post_text" }).error, "grants.give_not_held");
  assert.equal(ask({ action: "tgedit.edit", scope: "all" }).error, "grants.give_wider");
  assert.equal(ask({ action: "tgedit.edit", scope: "own", days: 30 }).error, "grants.give_longer");
  const fine = ask({ action: "tgedit.edit", scope: "own", days: 5 });
  assert.deepEqual([fine.ok, fine.expiresAt], [true, at(5)]);
  const capped = ask({ action: "tgedit.edit", scope: "own" });
  assert.equal(capped.expiresAt, at(10), "without days the term is not longer than its own");
  assert.equal(ask({ action: "tgedit.edit", scope: "own", days: 0 }).error, "grants.give_days_invalid");
  assert.equal(ask({ action: "tgedit.edit", scope: "own", days: 400 }).error, "grants.give_days_invalid");
});

test("a worker passes rights on only with grant_give; a paused role does not grant", () => {
  const held = [{ id: 1, role_id: "w1", action: "post_text", scope: "all", expires_at: null }];
  const w1 = { ...by("w1") };
  const tree = [...ROLES, { id: "w1-helper", kind: "worker", reports_to: "w1", state: "active" }];
  const ask = (heldRows, giver = w1) =>
    ladderCheck({ giver, target: tree.at(-1), roles: tree, held: heldRows, action: "post_text", now: NOW });
  assert.equal(ask(held).error, "grants.give_no_regrant");
  const both = [...held, { id: 2, role_id: "w1", action: GIVE_ACTION, scope: "all", expires_at: null }];
  assert.equal(ask(both).ok, true);
  assert.equal(ask(both, { ...w1, state: "paused" }).error, "grants.give_giver_inactive");
});

test("the granter, its boss and the owner may revoke; others, those below and peers may not", () => {
  const row = { id: 1, role_id: "w1", action: "post_text", granted_by: "lead-a" };
  const may = (id) => mayRevoke({ actor: by(id), row, roles: ROLES });
  assert.deepEqual(["lead-a", "boss", "admin"].map(may), [true, true, true]);
  assert.deepEqual(["w1", "w2", "lead-b"].map(may), [false, false, false]);
  assert.equal(
    mayRevoke({ actor: by("boss"), row: { ...row, granted_by: "admin" }, roles: ROLES }),
    false,
    "Tyoma's row is only his",
  );
});

test("cascade: what was granted on a row goes with it; revoking grant_give revokes everything the role granted", () => {
  const rows = [
    { id: 1, role_id: "lead-a", action: "post_text", granted_by: "boss" },
    { id: 2, role_id: "w1", action: "post_text", granted_by: "lead-a" },
    { id: 3, role_id: "w1", action: "tg.pin", granted_by: "lead-a" },
    { id: 4, role_id: "lead-a", action: GIVE_ACTION, granted_by: "boss" },
  ];
  assert.deepEqual(
    cascadeOf(rows, rows[0]).map((r) => r.id),
    [2],
  );
  assert.deepEqual(
    cascadeOf(rows, rows[3]).map((r) => r.id),
    [2, 3],
  );
});

test("go: ceo grants, the log and a note to the boss are written, the weekly count goes to team", async () => {
  const env = await seeded();
  const r = await give1(env, "boss", "w1");
  assert.equal(r.status, 201);
  assert.equal((await grantsOf(env, "w1", NOW))[0].granted_by, "boss");
  assert.equal((await grantsOf(env, "w1", NOW))[0].expires_at, at(90));
  const [entry] = await grantLog(env);
  assert.deepEqual(
    [entry.by, entry.role_id, entry.action, entry.scope, entry.op],
    ["boss", "w1", "post_text", "all", "grant"],
  );
  assert.equal(entry.reason, "для канала");
  const notes = (await env.DB.prepare("SELECT text, tags FROM board_notes WHERE tags LIKE ?1").bind("%lead-a%").all())
    .results;
  assert.equal(notes.length, 1, "the note goes to the role's boss, lead-a");
  assert.match(notes[0].text, /boss/);
  assert.equal(await grantsWeek(env, NOW), 1);
  assert.equal(await grantsWeek(env, NOW + 8 * DAY), 0);
});

test("go: refusals for oneself, upward, sideways, another subtree, no reason, more than held", async () => {
  const env = await seeded();
  const code = async (p) => (await p).error;
  assert.equal(await code(give1(env, "boss", "boss")), "grants.give_self");
  assert.equal(await code(give1(env, "lead-a", "boss")), "grants.give_not_below");
  assert.equal(await code(give1(env, "lead-a", "w3")), "grants.give_not_below");
  assert.equal(await code(give1(env, "lead-a", "w1")), "grants.give_not_held");
  assert.equal(await code(give1(env, "boss", "w1", "post_text", { reason: " " })), "grants.reason_required");
  assert.equal(await code(give1(env, "boss", "w1", "team_hire")), "grants.action_forbidden");
  assert.equal(await code(give1(env, "nobody", "w1")), "grants.give_giver_unknown");
  assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM role_grants").first()).n, 0, "a refusal writes nothing");
  assert.equal((await grantLog(env)).length, 0);
});

test("go: a lead passes on its own rights, no wider and no longer", async () => {
  const env = await seeded();
  await give1(env, "boss", "lead-a", "tgedit.edit", { scope: "own", days: 10 });
  assert.equal((await give1(env, "lead-a", "w1", "tgedit.edit", { scope: "all" })).error, "grants.give_wider");
  assert.equal(
    (await give1(env, "lead-a", "w1", "tgedit.edit", { scope: "own", days: 20 })).error,
    "grants.give_longer",
  );
  assert.equal((await give1(env, "lead-a", "w1", "tgedit.edit", { scope: "own" })).status, 201);
  assert.equal((await grantsOf(env, "w1", NOW))[0].expires_at, at(10));
});

test("go: a role does not replace Tyoma's row; the granter replaces its own row", async () => {
  const env = await seeded();
  await env.DB.prepare(
    "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by, expires_at, note) VALUES ('w1', 'post_text', 'all', ?1, 'admin', NULL, '')",
  )
    .bind(at(-1))
    .run();
  assert.equal((await give1(env, "boss", "w1")).error, "grants.give_taken");
  assert.equal(
    (await takeBack(env, { by: "boss", role_id: "w1", action: "post_text", reason: "хочу" }, NOW)).error,
    "grants.revoke_not_yours",
  );
  assert.equal(
    (await takeBack(env, { by: "admin", role_id: "w1", action: "post_text", reason: "сам" }, NOW)).status,
    200,
  );
  assert.equal((await give1(env, "boss", "w1")).status, 201);
  assert.equal((await give1(env, "boss", "w1", "post_text", { days: 5 })).status, 201);
  assert.equal((await grantsOf(env, "w1", NOW)).length, 1);
});

test("go: cascading revoke: a boss revokes from a lead and what the lead passed on goes too", async () => {
  const env = await seeded();
  await give1(env, "boss", "lead-a", "post_text");
  await give1(env, "lead-a", "w1", "post_text");
  await give1(env, "lead-a", "w2", "post_text");
  await give1(env, "boss", "lead-a", "tg.pin");
  await give1(env, "lead-a", "w1", "tg.pin");
  assert.equal(
    (await takeBack(env, { by: "w1", role_id: "lead-a", action: "post_text", reason: "хочу" }, NOW)).error,
    "grants.revoke_not_yours",
  );
  const r = await takeBack(
    env,
    { by: "boss", role_id: "lead-a", action: "post_text", reason: "перераспределили" },
    NOW,
  );
  assert.equal(r.status, 200);
  assert.deepEqual(r.revoked.map((x) => x.role_id).sort(), ["lead-a", "w1", "w2"]);
  assert.deepEqual(
    (await grantsOf(env, "w1", NOW)).map((g) => g.action),
    ["tg.pin"],
    "w1 keeps tg.pin",
  );
  const log = (await grantLog(env)).filter((l) => l.op === "revoke");
  assert.equal(log.length, 3);
  assert.equal(fromText(log.find((l) => l.role_id === "w2").reason).error, "grants.log_cascade");
  assert.equal(
    (await takeBack(env, { by: "boss", role_id: "w2", action: "post_text", reason: "ещё раз" }, NOW)).error,
    "grants.not_granted",
  );
});

test("go: revoking grant_give revokes everything the role granted; revoking by row id works too", async () => {
  const env = await seeded();
  await give1(env, "boss", "lead-a", "post_text");
  await give1(env, "boss", "lead-a", GIVE_ACTION);
  await give1(env, "lead-a", "w1", "post_text");
  const id = (
    await env.DB.prepare("SELECT id FROM role_grants WHERE role_id = 'lead-a' AND action = ?1")
      .bind(GIVE_ACTION)
      .first()
  ).id;
  const r = await takeBack(env, { by: "boss", grant: id, reason: "лишнее" }, NOW);
  assert.deepEqual(r.revoked.map((x) => x.role_id).sort(), ["lead-a", "w1"]);
  assert.equal((await grantsOf(env, "lead-a", NOW)).length, 1, "lead-a keeps post_text");
});

test("go: ceo does not grant to itself and nobody grants admin rights", async () => {
  const env = await seeded();
  assert.equal((await give1(env, "boss", "boss", "tg.pin")).error, "grants.give_self");
  for (const action of ["tokens_report", "team_state", "grants", "wake"])
    assert.equal((await give1(env, "boss", "w1", action)).error, "grants.action_forbidden", action);
});
