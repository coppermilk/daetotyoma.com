// Разрешения ролей (эпик №496, дизайн №2367): по умолчанию закрыто, роль не выдаёт себе, запретное не выдаётся, срок и отзыв.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGrant, decide, refusal, liveGrants, ACTIONS } from "../shared/grants.mjs";
import { visible, grantedCommand } from "../functions/_lib/access.mjs";
import { grant, revoke, grantsOf, mayAct, grantLog } from "../workers/go/src/grants.mjs";
import { migratedEnv } from "./setup/d1.mjs";

const role = { id: "worker-1", name: "Работник", kind: "worker", state: "active" };
const NOW = Date.parse("2026-12-08T10:00:00Z");
const future = "2026-12-20T00:00:00Z",
  past = "2026-12-01T00:00:00Z";

test("закрыто по умолчанию: без строки нет права, новое действие не выдано никому", () => {
  for (const action of Object.keys(ACTIONS))
    assert.deepEqual(decide({ role, action, grants: [] }), { ok: false, why: "нет grant" });
});

test("grant открывает действие в своей области и шире, но не уже нужной", () => {
  const g = [{ action: "tgedit.edit", scope: "own" }];
  assert.equal(decide({ role, action: "tgedit.edit", scope: "own", grants: g }).ok, true);
  assert.equal(decide({ role, action: "tgedit.edit", scope: "all", grants: g }).why, "область");
  assert.equal(
    decide({ role, action: "tgedit.edit", scope: "own", grants: [{ action: "tgedit.edit", scope: "all" }] }).ok,
    true,
  );
});

test("пауза закрывает и grants; явный запрет Тёмы для роли сильнее grant; истёкший не действует", () => {
  const g = [{ action: "post_text", scope: "all" }];
  assert.equal(
    decide({ role: { ...role, state: "paused" }, action: "post_text", scope: "all", grants: g }).why,
    "пауза",
  );
  assert.equal(
    decide({
      role,
      action: "post_text",
      scope: "all",
      grants: g,
      rules: { roles: { "worker-1": { post_text: false } } },
    }).why,
    "правка Тёмы",
  );
  assert.equal(
    decide({
      role,
      action: "post_text",
      scope: "all",
      grants: [{ ...g[0], expires_at: "2026-12-01T00:00:00Z" }],
      now: NOW,
    }).why,
    "истёк",
  );
});

test("запретное не выдаётся: ни при записи, ни при проверке", () => {
  for (const action of ["team_hire", "team_update", "grants", "tokens_report", "role_brief", "board_archive"]) {
    // a refusal is a code and parameters (shared/refusal.mjs); the site puts the phrase together
    const { error, params } = checkGrant({ roleId: "worker-1", action });
    assert.deepEqual([error, params], ["grants.action_forbidden", { action }]);
    assert.equal(decide({ role, action, grants: [{ action, scope: "all" }], byDefault: true }).why, "запретное");
  }
  assert.equal(checkGrant({ roleId: "worker-1", action: "unknown_thing" }).error, "grants.action_unknown");
  assert.equal(checkGrant({ roleId: "worker-1", action: "post_text", scope: "own" }).error, "grants.scope_invalid");
  assert.equal(checkGrant({ roleId: "worker-1", action: "tgedit.edit" }).scope, "own", "пустая область — самая узкая");
  assert.equal(
    checkGrant({ roleId: "worker-1", action: "post_text", expiresAt: past }, { now: NOW }).error,
    "grants.expires_invalid",
  );
});

test("отказ называет причину и даёт готовую заявку", () => {
  const r = refusal({ role, action: "tgedit.edit", scope: "own", why: "нет grant", boss: "site-lead" });
  assert.match(
    r.text,
    /Работник не может tgedit\.edit \(own\): причина — нет grant\. Заявка: Выдать «tgedit\.edit, own» роли worker-1/,
  );
  assert.deepEqual(r.request.tags, ["заявка", "для-site-lead"]);
  assert.equal(r.request.kind, "question");
});

test("visible(): grant добавляет команду роли, у которой её нет по виду; запрет и пауза — нет", () => {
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

test("go: выдаёт только Тёма, выдача и журнал — вместе, отзыв мгновенный, срок при чтении", async () => {
  const env = await migratedEnv();
  const id = (
    await env.DB.prepare("SELECT id FROM team_roles WHERE kind != 'owner' AND state != 'fired' LIMIT 1").first()
  ).id;
  const base = { role_id: id, action: "post_text", scope: "all", reason: "нужен для канала" };
  assert.equal((await grant(env, { ...base, by: id }, NOW)).status, 403, "роль не выдаёт себе");
  assert.equal(
    (await grant(env, { ...base, by: "admin", reason: "" }, NOW)).status,
    400,
    "без причины журнал не пишется",
  );
  assert.equal((await grant(env, { ...base, by: "admin", action: "team_hire" }, NOW)).status, 400);
  assert.equal((await mayAct(env, id, "post_text", { now: NOW })).ok, false);
  assert.equal((await grant(env, { ...base, by: "admin", expires_at: "2026-12-09T00:00:00Z" }, NOW)).status, 201);
  assert.equal((await mayAct(env, id, "post_text", { now: NOW })).ok, true);
  assert.equal((await mayAct(env, id, "post_text", { now: Date.parse("2026-12-10T00:00:00Z") })).why, "истёк");
  assert.equal((await revoke(env, { by: id, role_id: id, action: "post_text" }, NOW)).status, 403);
  assert.equal((await revoke(env, { by: "admin", role_id: id, action: "post_text" }, NOW)).status, 200);
  assert.deepEqual(await grantsOf(env, id, NOW), []);
  assert.deepEqual(
    (await grantLog(env)).map((l) => l.op),
    ["revoke", "grant"],
  );
  assert.equal((await revoke(env, { by: "admin", role_id: id, action: "post_text" }, NOW)).status, 404);
});

test("go: повторная выдача заменяет прежнюю — живая строка одна", async () => {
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
