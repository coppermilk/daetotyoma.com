// The rights grant ladder: a role may grant only what it has and only downward; revoking cascades.
// Rights go top-down: ceo holds every action, a role below holds a right only while its boss holds it too.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ladderCheck,
  subtreeOf,
  bossesOf,
  cascadeOf,
  mayRevoke,
  GIVE_ACTION,
  ACTIONS,
  holding,
  effectiveGrants,
  bossCheck,
  orphansOf,
  liftPlan,
} from "../shared/grants.mjs";
import {
  give,
  takeBack,
  grant,
  revoke,
  mayAct,
  grantsOf,
  grantsForRole,
  grantLog,
  grantsWeek,
  liftGrants,
  grantsMap,
  grantsShown,
  HOLDS_ALL,
  LIFT_BY,
} from "../workers/go/src/grants.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import { migrate } from "../workers/go/src/schema.mjs";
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

test("ceo grants any action from ACTIONS to a role right below it, 90 days by default", () => {
  for (const action of Object.keys(ACTIONS)) {
    const r = ladderCheck({ giver: by("boss"), target: by("lead-b"), roles: ROLES, action, scope: "all", now: NOW });
    assert.deepEqual([r.ok, r.scope, r.expiresAt], [true, "all", at(90)], action);
  }
});

test("rights go down level by level: ceo does not skip a lead that lacks the action", () => {
  const ask = (rows) =>
    ladderCheck({ giver: by("boss"), target: by("w3"), roles: ROLES, rows, action: "tg.pin", now: NOW });
  const refused = ask([]);
  assert.deepEqual(
    [refused.error, refused.params],
    ["grants.boss_lacks", { boss: "lead-b", role_id: "w3", action: "tg.pin", scope: "all" }],
  );
  const lead = { id: 1, role_id: "lead-b", action: "tg.pin", scope: "all", expires_at: at(30) };
  const fine = ask([lead]);
  assert.deepEqual([fine.ok, fine.expiresAt], [true, at(30)], "without days the term is cut to the lead's");
  const longer = ladderCheck({
    giver: by("boss"),
    target: by("w3"),
    roles: ROLES,
    rows: [lead],
    action: "tg.pin",
    days: 60,
    now: NOW,
  });
  assert.deepEqual(
    [longer.error, longer.params],
    ["grants.boss_shorter", { boss: "lead-b", action: "tg.pin", until: at(30) }],
  );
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
  const held = [
    { id: 1, role_id: "w1", action: "post_text", scope: "all", expires_at: null },
    { id: 9, role_id: "lead-a", action: "post_text", scope: "all", expires_at: null },
  ];
  const w1 = { ...by("w1") };
  const tree = [...ROLES, { id: "w1-helper", kind: "worker", reports_to: "w1", state: "active" }];
  const ask = (heldRows, giver = w1) =>
    ladderCheck({ giver, target: tree.at(-1), roles: tree, rows: heldRows, action: "post_text", now: NOW });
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
  const skipped = await give1(env, "boss", "w1");
  assert.deepEqual([skipped.status, skipped.error], [403, "grants.boss_lacks"], "the lead first");
  await env.DB.prepare(
    "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by, expires_at, note) VALUES ('lead-a', 'post_text', 'all', ?1, 'admin', NULL, '')",
  )
    .bind(at(-1))
    .run();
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
  for (const id of ["lead-a", "w1"])
    await env.DB.prepare(
      "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by, expires_at, note) VALUES (?2, 'post_text', 'all', ?1, 'admin', NULL, '')",
    )
      .bind(at(-1), id)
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

// ---------- top-down: ceo holds everything, nobody below holds what its boss lacks ----------

const row = (role_id, action, scope = "all", extra = {}) => ({
  id: `${role_id}/${action}`,
  role_id,
  action,
  scope,
  expires_at: null,
  revoked_at: null,
  granted_by: "boss",
  ...extra,
});
const put = (env, role_id, action, scope = "all", expires_at = null, granted_by = "admin") =>
  env.DB.prepare(
    "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by, expires_at, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '')",
  )
    .bind(role_id, action, scope, at(-1), granted_by, expires_at)
    .run();
const rank = (scope) => ["own", "dept", "all"].indexOf(scope);

test("ceo and the owner hold every action in its widest scope, without a row and without a term", () => {
  for (const id of ["admin", "boss"]) {
    const mine = effectiveGrants({ role: by(id), roles: ROLES, rows: [], now: NOW });
    assert.deepEqual(mine.map((g) => g.action).sort(), Object.keys(ACTIONS).sort(), id);
    for (const g of mine) {
      assert.deepEqual([g.scope, g.expires_at, g.rule], [ACTIONS[g.action].scopes.at(-1), null, true], g.action);
      assert.deepEqual(holding({ role: by(id), action: g.action, roles: ROLES, rows: [], now: NOW }), {
        scope: g.scope,
        expires_at: null,
        via: "rule",
      });
    }
  }
});

test("a row works only while the boss holds the action: no wider and no longer than the boss", () => {
  const mine = (rows) => effectiveGrants({ role: by("w1"), roles: ROLES, rows, now: NOW });
  const own = row("w1", "tgedit.edit", "all");
  assert.deepEqual(mine([own]), [], "the lead lacks it");
  assert.equal(holding({ role: by("w1"), action: "tgedit.edit", roles: ROLES, rows: [own], now: NOW }), null);
  const narrowed = mine([own, row("lead-a", "tgedit.edit", "own", { expires_at: at(10) })]);
  assert.deepEqual(
    narrowed.map((g) => [g.action, g.scope, g.expires_at]),
    [["tgedit.edit", "own", at(10)]],
  );
  assert.deepEqual(mine([own, row("lead-a", "tgedit.edit", "all", { expires_at: at(-1) })]), [], "the lead's expired");
  assert.deepEqual(mine([own, row("lead-b", "tgedit.edit", "all")]), [], "another lead's row does not count");
  assert.equal(mine([own, row("lead-a", "tgedit.edit", "all")])[0].scope, "all");
});

test("a broken chain passes nothing: a boss missing from the roster or a loop", () => {
  const orphan = { id: "lost", name: "lost", kind: "worker", reports_to: "gone", state: "active" };
  const rows = [row("lost", "tg.pin")];
  assert.deepEqual(effectiveGrants({ role: orphan, roles: [...ROLES, orphan], rows, now: NOW }), []);
  const loop = [
    { id: "a", kind: "worker", reports_to: "b", state: "active" },
    { id: "b", kind: "worker", reports_to: "a", state: "active" },
  ];
  const both = [row("a", "tg.pin"), row("b", "tg.pin")];
  assert.equal(holding({ role: loop[0], action: "tg.pin", roles: loop, rows: both, now: NOW }), null);
  const top = { id: "solo", kind: "worker", reports_to: null, state: "active" };
  assert.equal(
    holding({ role: top, action: "tg.pin", roles: [top], rows: [row("solo", "tg.pin")], now: NOW }).scope,
    "all",
  );
});

test("invariant: whatever rows exist, a role never holds an action wider or longer than its boss", () => {
  const scopes = (action) => ACTIONS[action].scopes;
  const terms = [null, at(5), at(40), at(-3)];
  let checked = 0;
  // deterministic sweep: every role gets a row for every action, scope and term chosen by a counter
  for (let seed = 0; seed < 40; seed++) {
    const rows = [];
    let n = seed;
    for (const r of ROLES.slice(2))
      for (const action of Object.keys(ACTIONS)) {
        n = (n * 7 + 3) % 101;
        if (n % 3 === 0) continue;
        rows.push(
          row(r.id, action, scopes(action)[n % scopes(action).length], { expires_at: terms[n % terms.length] }),
        );
      }
    for (const r of ROLES.slice(2))
      for (const action of Object.keys(ACTIONS)) {
        const mine = holding({ role: r, action, roles: ROLES, rows, now: NOW });
        if (!mine) continue;
        const above = holding({ role: by(r.reports_to), action, roles: ROLES, rows, now: NOW });
        assert.ok(above, `${r.id} holds ${action}, ${r.reports_to} does not (seed ${seed})`);
        assert.ok(rank(mine.scope) <= rank(above.scope), `${r.id} ${action}: wider than the boss (seed ${seed})`);
        assert.ok(
          !above.expires_at || (mine.expires_at && Date.parse(mine.expires_at) <= Date.parse(above.expires_at)),
          `${r.id} ${action}: longer than the boss (seed ${seed})`,
        );
        checked++;
      }
  }
  assert.ok(checked > 100, `the sweep reached ${checked} holdings`);
});

test("bossCheck: the boss holds the action first — a missing action, a narrower scope, a shorter term", () => {
  const ask = (rows, o = {}) =>
    bossCheck({ target: by("w1"), roles: ROLES, rows, action: "tgedit.edit", scope: "own", now: NOW, ...o });
  assert.equal(ask([]).error, "grants.boss_lacks");
  assert.equal(ask([row("lead-a", "tgedit.edit", "own")], { scope: "all" }).error, "grants.boss_lacks");
  const short = [row("lead-a", "tgedit.edit", "all", { expires_at: at(10) })];
  assert.equal(ask(short).error, "grants.boss_shorter", "no term is longer than the boss's");
  assert.equal(ask(short, { expiresAt: at(11) }).error, "grants.boss_shorter");
  assert.deepEqual(ask(short, { expiresAt: at(9) }), { ok: true, until: at(10) });
  assert.equal(bossCheck({ target: by("lead-a"), roles: ROLES, action: "tg.pin", scope: "all", now: NOW }).ok, true);
});

test("orphansOf: revoking a boss's row takes the same action from everyone below; a right held by rule stays", () => {
  const rows = [row("lead-a", "tg.pin"), row("w1", "tg.pin"), row("w2", "tg.pin"), row("w3", "tg.pin")];
  assert.deepEqual(
    orphansOf(rows, rows[0], ROLES, NOW).map((r) => r.role_id),
    ["w1", "w2"],
  );
  const drive = [row("lead-a", "drive_read", "all"), row("w1", "drive_read", "dept")];
  assert.deepEqual(orphansOf(drive, drive[0], ROLES, NOW), [], "a lead reads its department by rule");
});

test("go: ceo acts without a row and sees every action; a pause still stops it", async () => {
  const env = await seeded();
  for (const action of Object.keys(ACTIONS))
    assert.deepEqual(await mayAct(env, "boss", action, { now: NOW }), { ok: true, via: "grant" }, action);
  assert.equal((await grantsForRole(env, "boss", NOW)).length, Object.keys(ACTIONS).length, "whois: the full list");
  assert.deepEqual(await grantsForRole(env, "boss", NOW, { brief: true }), HOLDS_ALL, "catchup: one line");
  assert.deepEqual(await grantsForRole(env, "w1", NOW, { brief: true }), []);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM role_grants").first()).n, 0, "no row was written");
  await env.DB.prepare("UPDATE team_roles SET state = 'paused' WHERE id = 'boss'").run();
  assert.equal((await mayAct(env, "boss", "tg.pin", { now: NOW })).why, "paused");
  assert.equal((await mayAct(env, "nobody", "tg.pin", { now: NOW })).why, "no_role");
});

test("go: a row whose boss lacks the action does not work, and says why", async () => {
  const env = await seeded();
  await put(env, "w1", "tg.pin");
  assert.deepEqual(await mayAct(env, "w1", "tg.pin", { now: NOW }), { ok: false, why: "boss" });
  assert.deepEqual(await grantsOf(env, "w1", NOW), []);
  await put(env, "lead-a", "tg.pin", "all", at(10));
  assert.equal((await mayAct(env, "w1", "tg.pin", { now: NOW })).ok, true);
  assert.equal((await grantsOf(env, "w1", NOW))[0].expires_at, at(10), "no longer than the lead's");
  assert.equal((await mayAct(env, "w1", "tg.pin", { now: NOW + 11 * DAY })).why, "boss", "the lead's row expired");
  // moved under a lead that lacks the action: the right stops on the next call
  await env.DB.prepare("UPDATE team_roles SET reports_to = 'lead-b' WHERE id = 'w1'").run();
  assert.equal((await mayAct(env, "w1", "tg.pin", { now: NOW })).why, "boss");
});

test("go: the page under the password follows the same order — the boss first, ceo needs no row", async () => {
  const env = await seeded();
  const ask = (role_id, extra = {}) =>
    grant(env, { by: "admin", role_id, action: "tg.pin", scope: "all", reason: "pin the weekly post", ...extra }, NOW);
  assert.deepEqual([(await ask("boss")).status, (await ask("boss")).error], [400, "grants.ceo_has_all"]);
  const skipped = await ask("w1");
  assert.deepEqual([skipped.status, skipped.error], [409, "grants.boss_lacks"]);
  assert.equal((await ask("lead-a", { expires_at: at(10) })).status, 201);
  assert.equal((await ask("w1")).error, "grants.boss_shorter");
  assert.equal((await ask("w1", { expires_at: at(20) })).error, "grants.boss_shorter");
  assert.equal((await ask("w1", { expires_at: at(5) })).status, 201);
  assert.equal((await give1(env, "admin", "boss", "tg.pin")).error, "grants.ceo_has_all", "the ladder refuses it too");
});

test("go: revoking a boss's row takes the right from everyone below, whoever gave it", async () => {
  const env = await seeded();
  await put(env, "lead-a", "tg.pin");
  await put(env, "w1", "tg.pin", "all", null, "admin");
  assert.equal((await give1(env, "boss", "w2", "tg.pin")).status, 201);
  await put(env, "lead-a", "tg.about");
  await put(env, "w1", "tg.about");
  assert.equal(
    (await revoke(env, { by: "admin", role_id: "lead-a", action: "tg.pin", reason: "not needed" }, NOW)).status,
    200,
  );
  for (const id of ["lead-a", "w1", "w2"])
    assert.deepEqual(
      (await grantsOf(env, id, NOW)).map((g) => g.action),
      ["tg.about"].filter(() => id !== "w2"),
      id,
    );
  const gone = (await grantLog(env)).filter((l) => l.op === "revoke");
  assert.deepEqual(gone.map((l) => l.role_id).sort(), ["lead-a", "w1", "w2"]);
  assert.equal(fromText(gone.find((l) => l.role_id === "w1").reason).error, "grants.log_cascade");
});

test("liftPlan: a boss gets what a role below already holds — the widest scope, the longest term, up to ceo", () => {
  const rows = [
    row("w1", "tg.pin", "all", { expires_at: at(20) }),
    row("w2", "tg.pin", "all", { expires_at: at(50) }),
    row("w3", "tgedit.edit", "own"),
    row("lead-b", "tgedit.edit", "own", { expires_at: at(5), granted_by: "admin" }),
    row("w1", "drive_read", "dept"),
    row("w2", "drive_search", "all"),
    row("w1", "post_text", "all", { expires_at: at(-1) }),
  ];
  const plan = liftPlan({ roles: ROLES, rows, now: NOW });
  assert.deepEqual(plan.map((g) => [g.role_id, g.action, g.scope, g.expires_at, g.granted_by]).sort(), [
    ["lead-a", "drive_search", "all", null, null],
    ["lead-a", "tg.pin", "all", at(50), null],
    ["lead-b", "tgedit.edit", "own", null, "admin"],
  ]);
  assert.deepEqual(liftPlan({ roles: ROLES, rows: [row("lead-a", "tg.pin"), row("w1", "tg.pin")], now: NOW }), []);
});

test("go: the one-time lift keeps every working right and is repeatable; migrate runs it", async () => {
  const env = await seeded();
  await put(env, "w1", "tg.pin", "all", at(20));
  await put(env, "w3", "tgedit.edit", "all");
  await put(env, "lead-b", "tgedit.edit", "own", at(5), "admin");
  assert.equal((await mayAct(env, "w1", "tg.pin", { now: NOW })).why, "boss");
  const lifted = await liftGrants(env, NOW);
  assert.deepEqual(lifted.map((g) => `${g.role_id}:${g.action}`).sort(), ["lead-a:tg.pin", "lead-b:tgedit.edit"]);
  assert.equal((await mayAct(env, "w1", "tg.pin", { now: NOW })).ok, true);
  assert.equal((await mayAct(env, "w3", "tgedit.edit", { scope: "all", now: NOW })).ok, true);
  const [leadA] = await grantsOf(env, "lead-a", NOW);
  assert.deepEqual([leadA.action, leadA.scope, leadA.expires_at, leadA.granted_by], ["tg.pin", "all", at(20), "boss"]);
  const [leadB] = await grantsOf(env, "lead-b", NOW);
  assert.deepEqual(
    [leadB.scope, leadB.expires_at, leadB.granted_by],
    ["all", null, "admin"],
    "a widened row keeps its giver",
  );
  const log = await grantLog(env);
  assert.deepEqual(
    log.map((l) => [l.by, l.op, fromText(l.reason).error]),
    [
      [LIFT_BY, "grant", "grants.log_lifted"],
      [LIFT_BY, "grant", "grants.log_lifted"],
    ],
  );
  assert.deepEqual(await liftGrants(env, NOW), [], "nothing left to lift");
  assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM role_grants WHERE revoked_at IS NULL").first()).n, 4);
  // migrate() on a database of the previous schema version runs the same fix
  await put(env, "w2", "tg.about");
  await env.DB.prepare("UPDATE meta SET v = 'previous' WHERE k = 'schema:version'").run();
  await migrate(env);
  assert.equal((await mayAct(env, "w2", "tg.about", { now: Date.now() })).ok, true);
});

test("go: who holds what — ceo by rule, rows as they work now, a blocked row marked; the rights page sees the same", async () => {
  const env = await seeded();
  await put(env, "lead-a", "tgedit.edit", "own", at(10));
  await put(env, "w1", "tgedit.edit", "all");
  await put(env, "w3", "tg.pin");
  const map = await grantsMap(env, {}, NOW);
  assert.deepEqual([map.rows, map.blocked], [3, 1]);
  assert.deepEqual(
    map.roles.map((r) => [r.id, r.holds_all === true, r.grants.length]),
    [
      ["admin", true, 0],
      ["boss", true, 0],
      ["lead-a", false, 1],
      ["w1", false, 1],
      ["w3", false, 1],
    ],
  );
  const [w1] = map.roles.find((r) => r.id === "w1").grants;
  assert.deepEqual(
    [w1.action, w1.scope, w1.given, w1.expires, w1.by, w1.blocked],
    ["tgedit.edit", "own", "all", at(10), "admin", undefined],
    "narrowed to the lead's scope and term",
  );
  assert.equal(map.roles.find((r) => r.id === "w3").grants[0].blocked, "boss");
  assert.deepEqual(
    (await grantsMap(env, { role: "w2" }, NOW)).roles.map((r) => [r.id, r.grants.length]),
    [["w2", 0]],
    "one role is listed even without rows",
  );
  assert.deepEqual((await grantsMap(env, { role: "ghost" }, NOW)).roles, []);
  const shown = await grantsShown(env, "w3", NOW);
  assert.deepEqual(
    shown.map((g) => [g.action, g.blocked]),
    [["tg.pin", "boss"]],
  );
  assert.equal(
    (await grantsShown(env, "boss", NOW)).every((g) => g.rule),
    true,
  );
});
