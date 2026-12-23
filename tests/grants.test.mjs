// Role permissions: closed by default, a role does not grant itself, forbidden rights are not granted, expiry and revoking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGrant, decide, refusal, liveGrants, ACTIONS } from "../shared/grants.mjs";
import { visible, grantedCommand } from "../functions/_lib/access.mjs";
import { grant, revoke, grantsOf, mayAct, grantLog } from "../workers/go/src/grants.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import { refuse } from "../shared/refusal.mjs";
import { phraseOf } from "../shared/phrases/refusals.mjs";

const role = { id: "worker-1", name: "Работник", kind: "worker", state: "active" };
const NOW = Date.parse("2026-12-08T10:00:00Z");
const future = "2026-12-20T00:00:00Z",
  past = "2026-12-01T00:00:00Z";

test("closed by default: no row, no right; a new action is granted to nobody", () => {
  for (const action of Object.keys(ACTIONS))
    assert.deepEqual(decide({ role, action, grants: [] }), { ok: false, why: "no_grant" });
});

test("a grant opens an action in its scope and wider, but not narrower than needed", () => {
  const g = [{ action: "tgedit.edit", scope: "own" }];
  assert.equal(decide({ role, action: "tgedit.edit", scope: "own", grants: g }).ok, true);
  assert.equal(decide({ role, action: "tgedit.edit", scope: "all", grants: g }).why, "scope");
  assert.equal(
    decide({ role, action: "tgedit.edit", scope: "own", grants: [{ action: "tgedit.edit", scope: "all" }] }).ok,
    true,
  );
});

test("a pause closes grants too; Tyoma's explicit ban for a role beats a grant; an expired one does not work", () => {
  const g = [{ action: "post_text", scope: "all" }];
  assert.equal(
    decide({ role: { ...role, state: "paused" }, action: "post_text", scope: "all", grants: g }).why,
    "paused",
  );
  assert.equal(
    decide({
      role,
      action: "post_text",
      scope: "all",
      grants: g,
      rules: { roles: { "worker-1": { post_text: false } } },
    }).why,
    "turned_off",
  );
  assert.equal(
    decide({
      role,
      action: "post_text",
      scope: "all",
      grants: [{ ...g[0], expires_at: "2026-12-01T00:00:00Z" }],
      now: NOW,
    }).why,
    "expired",
  );
});

test("the forbidden is not granted: neither on write nor on check", () => {
  for (const action of ["team_hire", "team_update", "grants", "tokens_report", "role_brief", "board_archive"]) {
    // a refusal is a code and parameters (shared/refusal.mjs); the site puts the phrase together
    const { error, params } = checkGrant({ roleId: "worker-1", action });
    assert.deepEqual([error, params], ["grants.action_forbidden", { action }]);
    assert.equal(decide({ role, action, grants: [{ action, scope: "all" }], byDefault: true }).why, "forbidden");
  }
  assert.equal(checkGrant({ roleId: "worker-1", action: "unknown_thing" }).error, "grants.action_unknown");
  assert.equal(checkGrant({ roleId: "worker-1", action: "post_text", scope: "own" }).error, "grants.scope_invalid");
  assert.equal(
    checkGrant({ roleId: "worker-1", action: "tgedit.edit" }).scope,
    "own",
    "an empty scope is the narrowest",
  );
  assert.equal(
    checkGrant({ roleId: "worker-1", action: "post_text", expiresAt: past }, { now: NOW }).error,
    "grants.expires_invalid",
  );
});

test("the refusal names the reason and gives a ready request", () => {
  const r = refusal({ role, action: "tgedit.edit", scope: "own", why: "no_grant", boss: "site-lead" });
  // a refusal and the text of the request are codes with parameters (shared/refusal.mjs); the site puts the phrases together
  const values = { action: "tgedit.edit", scope: "own", role_id: "worker-1" };
  assert.deepEqual([r.error, r.params], ["grants.denied_no_grant", { name: "Работник", ...values }]);
  assert.match(
    phraseOf(r),
    /Работник не может tgedit\.edit \(own\): причина — нет grant\. Заявка: Выдать «tgedit\.edit, own» роли worker-1/,
  );
  assert.deepEqual(r.request.text, refuse("grants.request_no_grant", values));
  assert.equal(
    phraseOf(r.request.text),
    "Нужно право: Выдать «tgedit.edit, own» роли worker-1. Причина отказа: нет grant. Что мешает работе — допиши одной строкой.",
  );
  assert.deepEqual(r.request.tags, ["заявка", "для-site-lead"]);
  assert.equal(r.request.kind, "question");
  // every reason decide() and mayAct() give has its words in both phrases
  const words = {
    forbidden: "запретное",
    paused: "пауза",
    turned_off: "правка Тёмы",
    no_grant: "нет grant",
    scope: "область",
    expired: "истёк",
    no_role: "нет такой роли",
  };
  for (const [why, word] of Object.entries(words)) {
    const x = refusal({ role, action: "post_text", scope: "all", why });
    assert.equal(x.error, `grants.denied_${why}`);
    assert.equal(
      phraseOf(x),
      `Работник не может post_text (all): причина — ${word}. Заявка: Выдать «post_text, all» роли worker-1.`,
    );
    assert.equal(
      phraseOf(x.request.text),
      `Нужно право: Выдать «post_text, all» роли worker-1. Причина отказа: ${word}. Что мешает работе — допиши одной строкой.`,
    );
    assert.deepEqual(x.request.tags, ["заявка"]);
  }
});

test("visible(): a grant adds a command to a role that lacks it by kind; a ban and a pause do not", () => {
  const rules = { roles: {}, kinds: { worker: { post_text: false } } };
  const who = { ...role, right: "write", access: rules };
  assert.equal(
    visible(who).some((c) => c.name === "post_text"),
    false,
  );
  const granted = { ...who, grants: [{ action: "post_text", scope: "all" }] };
  assert.equal(
    visible(granted).some((c) => c.name === "post_text"),
    true,
  );
  assert.equal(
    visible({ ...granted, state: "paused", right: "read" }).some((c) => c.name === "post_text"),
    false,
  );
  assert.equal(
    visible({ ...granted, access: { ...rules, roles: { "worker-1": { post_text: false } } } }).some(
      (c) => c.name === "post_text",
    ),
    false,
  );
  assert.equal(
    grantedCommand({ ...who, grants: [{ action: "team_hire", scope: "all" }] }, { name: "team_hire" }),
    false,
  );
});

test("go: only Tyoma grants, the grant and the log go together, a revoke is instant, expiry on read", async () => {
  const env = await migratedEnv();
  const id = (
    await env.DB.prepare("SELECT id FROM team_roles WHERE kind != 'owner' AND state != 'fired' LIMIT 1").first()
  ).id;
  const base = { role_id: id, action: "post_text", scope: "all", reason: "нужен для канала" };
  assert.equal((await grant(env, { ...base, by: id }, NOW)).status, 403, "a role does not grant to itself");
  assert.equal(
    (await grant(env, { ...base, by: "admin", reason: "" }, NOW)).status,
    400,
    "without a reason the log is not written",
  );
  assert.equal((await grant(env, { ...base, by: "admin", action: "team_hire" }, NOW)).status, 400);
  assert.equal((await mayAct(env, id, "post_text", { now: NOW })).ok, false);
  assert.equal((await grant(env, { ...base, by: "admin", expires_at: "2026-12-09T00:00:00Z" }, NOW)).status, 201);
  assert.equal((await mayAct(env, id, "post_text", { now: NOW })).ok, true);
  assert.equal((await mayAct(env, id, "post_text", { now: Date.parse("2026-12-10T00:00:00Z") })).why, "expired");
  assert.equal((await revoke(env, { by: id, role_id: id, action: "post_text" }, NOW)).status, 403);
  assert.equal((await revoke(env, { by: "admin", role_id: id, action: "post_text" }, NOW)).status, 200);
  assert.deepEqual(await grantsOf(env, id, NOW), []);
  assert.deepEqual(
    (await grantLog(env)).map((l) => l.op),
    ["revoke", "grant"],
  );
  assert.equal((await revoke(env, { by: "admin", role_id: id, action: "post_text" }, NOW)).status, 404);
});

test("go: a repeated grant replaces the old one — one live row", async () => {
  const env = await migratedEnv();
  const id = (
    await env.DB.prepare("SELECT id FROM team_roles WHERE kind != 'owner' AND state != 'fired' LIMIT 1").first()
  ).id;
  await grant(env, { by: "admin", role_id: id, action: "tgedit.edit", scope: "own", reason: "раз" }, NOW);
  await grant(env, { by: "admin", role_id: id, action: "tgedit.edit", scope: "all", reason: "два" }, NOW);
  const g = await grantsOf(env, id, NOW);
  assert.equal(g.length, 1);
  assert.equal(g[0].scope, "all");
  assert.equal(liveGrants(g, NOW).length, 1);
});
