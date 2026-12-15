// Разрешения роли поверх прав по умолчанию (эпик №496, дизайн №2367, шаги 1–2): таблицы role_grants (что выдано сейчас) и grant_log
// (журнал, только дописывается). Правила — shared/grants.mjs. Выдают и снимают только запись страницы «Доступы» под паролем Тёмы
// (actor_id = admin) и лесенка команд grant_give / grant_revoke (give, takeBack: actor_id — роль, shared/grants.mjs, ladderCheck). Эти файлы читает и точка
// исполнения (mayAct), поэтому отзыв действует сразу, а не через кэш роли на сайте.
import {
  checkGrant,
  decide,
  liveGrants,
  grantsForStart,
  ladderCheck,
  mayRevoke,
  cascadeOf,
  ACTIONS,
} from "../../../shared/grants.mjs";
import { refuse, asText } from "../../../shared/refusal.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";
import { insertSystemNote } from "./board.mjs";

export const GRANTS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS role_grants (id INTEGER PRIMARY KEY AUTOINCREMENT, role_id TEXT NOT NULL, action TEXT NOT NULL, scope TEXT NOT NULL,
    granted_at TEXT NOT NULL, granted_by TEXT NOT NULL, expires_at TEXT, note TEXT NOT NULL DEFAULT '', revoked_at TEXT)`,
  "CREATE UNIQUE INDEX IF NOT EXISTS role_grants_live ON role_grants (role_id, action) WHERE revoked_at IS NULL",
  `CREATE TABLE IF NOT EXISTS grant_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, by TEXT NOT NULL, role_id TEXT NOT NULL,
    action TEXT NOT NULL, scope TEXT NOT NULL, op TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '')`,
];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const oneLine = (s, n) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);

/** Не отозванные grants роли, в том числе истёкшие (мимо них отказ называет причину «истёк»). */
const heldGrants = async (env, roleId) =>
  (
    await env.DB.prepare("SELECT * FROM role_grants WHERE role_id = ?1 AND revoked_at IS NULL")
      .bind(String(roleId))
      .all()
  ).results;
/** Живые grants роли: срок проверяется здесь, при чтении, крона нет. */
export async function grantsOf(env, roleId, now = Date.now()) {
  return liveGrants(await heldGrants(env, roleId), now);
}
/** Для whois и start: [{ action, scope, expires }]. */
export async function grantsForRole(env, roleId, now = Date.now()) {
  return grantsForStart(await grantsOf(env, roleId, now), now);
}

/**
 * Точка исполнения: может ли роль это действие в области по выданному grant. Право по умолчанию решает вызывающий (например, «роль из
 * POST_APPROVERS») и сюда не заходит; grants читаются здесь при каждом исполнении, поэтому отзыв мгновенный. Паузу и запретное решает decide().
 * Ответ { ok, why? } (why — ключ причины, DENIED в shared/grants.mjs); роли нет в базе — отказ no_role.
 */
export async function mayAct(env, roleId, action, { scope = "all", now = Date.now() } = {}) {
  const role = await env.DB.prepare("SELECT id, name, state FROM team_roles WHERE id = ?1")
    .bind(String(roleId))
    .first();
  if (!role || role.state === "fired") return { ok: false, why: "no_role" };
  return decide({ role, action, scope, grants: await heldGrants(env, roleId), now });
}

const wrote = (env, stmts) => env.DB.batch(stmts); // одна транзакция: выдача и строка журнала не расходятся

/** Выдать: запись grant и строка журнала вместе. Повторная выдача того же действия заменяет прежнюю (область и срок меняются). */
export async function grant(
  env,
  { by, role_id, action, scope, expires_at = null, note = "", reason = "" },
  now = Date.now(),
) {
  if (by !== "admin") return { status: 403, ...refuse("grants.grant_denied") };
  const target = await env.DB.prepare("SELECT id, kind FROM team_roles WHERE id = ?1 AND state != 'fired'")
    .bind(String(role_id))
    .first();
  if (!target) return { status: 404, ...refuse("grants.role_missing", { role_id: String(role_id) }) };
  if (target.kind === "owner") return { status: 400, ...refuse("grants.owner_has_all") };
  const ok = checkGrant({ roleId: role_id, action, scope, expiresAt: expires_at || null }, { now });
  if (!ok.ok) return { status: 400, ...refuse(ok.error, ok.params) };
  const at = new Date(now).toISOString(),
    why = oneLine(reason, 300);
  if (!why) return { status: 400, ...refuse("grants.reason_required") };
  await wrote(env, [
    env.DB.prepare(
      "UPDATE role_grants SET revoked_at = ?3 WHERE role_id = ?1 AND action = ?2 AND revoked_at IS NULL",
    ).bind(role_id, action, at),
    env.DB.prepare(
      "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by, expires_at, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    ).bind(role_id, action, ok.scope, at, by, expires_at || null, oneLine(note, 200)),
    env.DB.prepare(
      "INSERT INTO grant_log (ts, by, role_id, action, scope, op, reason) VALUES (?1, ?2, ?3, ?4, ?5, 'grant', ?6)",
    ).bind(at, by, role_id, action, ok.scope, why),
  ]);
  return { status: 201, grants: await grantsOf(env, role_id, now) };
}

/** Снять: отметка revoked_at и строка журнала вместе. Снять можно и запретное, если оно как-то попало в базу. */
export async function revoke(env, { by, role_id, action, reason = "" }, now = Date.now()) {
  if (by !== "admin") return { status: 403, ...refuse("grants.revoke_denied") };
  const row = await env.DB.prepare(
    "SELECT scope FROM role_grants WHERE role_id = ?1 AND action = ?2 AND revoked_at IS NULL",
  )
    .bind(String(role_id), String(action))
    .first();
  if (!row)
    return { status: 404, ...refuse("grants.not_granted", { role_id: String(role_id), action: String(action) }) };
  const at = new Date(now).toISOString();
  await wrote(env, [
    env.DB.prepare(
      "UPDATE role_grants SET revoked_at = ?3 WHERE role_id = ?1 AND action = ?2 AND revoked_at IS NULL",
    ).bind(role_id, action, at),
    env.DB.prepare(
      "INSERT INTO grant_log (ts, by, role_id, action, scope, op, reason) VALUES (?1, ?2, ?3, ?4, ?5, 'revoke', ?6)",
    ).bind(at, by, role_id, action, row.scope, oneLine(reason, 300)),
  ]);
  return { status: 200, grants: await grantsOf(env, role_id, now) };
}

const WEEK = 7 * 86_400_000;
const liveRows = async (env) =>
  (await env.DB.prepare("SELECT * FROM role_grants /* scan: small table */ WHERE revoked_at IS NULL").all()).results;
const rolesOf = async (env) =>
  (
    await env.DB.prepare(
      "SELECT id, name, kind, state, reports_to FROM team_roles /* scan: roster is small */ WHERE state != 'fired'",
    ).all()
  ).results;

/** Заметка начальнику роли о выдаче или снятии (ref — по событию, повтор не плодит дубли); без начальника заметки нет. */
async function tellBoss(env, target, text, ref, at) {
  if (!target.reports_to) return;
  await insertSystemNote(env, {
    author: say("board.author"),
    text,
    tags: `\u0434\u043b\u044f-${target.reports_to},\u043f\u0440\u0430\u0432\u0430`,
    voter: "system:board",
    ref,
    at,
  });
}

/**
 * Выдать по лесенке (команда grant_give): actor_id — роль или владелец; правила — ladderCheck. Строка заменяет прежнюю живую того же
 * действия, если выдающий вправе её снять (чужую строку Тёмы роль не заменит). Запись, журнал — одна транзакция; заметка — начальнику роли.
 */
export async function give(env, { by, role_id, action, scope, days = null, reason = "" }, now = Date.now()) {
  const roles = await rolesOf(env);
  const giver = roles.find((r) => r.id === by),
    target = roles.find((r) => r.id === role_id);
  if (!giver) return { status: 403, ...refuse("grants.give_giver_unknown") };
  if (!target) return { status: 404, ...refuse("grants.role_missing", { role_id: String(role_id) }) };
  const why = oneLine(reason, 300);
  if (!why) return { status: 400, ...refuse("grants.reason_required") };
  const rows = await liveRows(env);
  const held = rows.filter((g) => g.role_id === giver.id);
  const adminCommands = [];
  const ok = ladderCheck({ giver, target, roles, held, action, scope, days, now, adminCommands });
  if (!ok.ok) return { status: 403, ...refuse(ok.error, ok.params) };
  const old = rows.find((g) => g.role_id === target.id && g.action === action);
  if (old && !mayRevoke({ actor: giver, row: old, roles }))
    return {
      status: 403,
      ...refuse("grants.give_taken", { role_id: target.id, action: String(action), by: old.granted_by }),
    };
  const at = new Date(now).toISOString();
  await wrote(env, [
    env.DB.prepare(
      "UPDATE role_grants SET revoked_at = ?3 WHERE role_id = ?1 AND action = ?2 AND revoked_at IS NULL",
    ).bind(target.id, action, at),
    env.DB.prepare(
      "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by, expires_at, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '')",
    ).bind(target.id, action, ok.scope, at, giver.id, ok.expiresAt),
    env.DB.prepare(
      "INSERT INTO grant_log (ts, by, role_id, action, scope, op, reason) VALUES (?1, ?2, ?3, ?4, ?5, 'grant', ?6)",
    ).bind(at, giver.id, target.id, action, ok.scope, why),
  ]);
  await tellBoss(
    env,
    target,
    say("grants.note_given", {
      by: giver.id,
      role_id: target.id,
      action: String(action),
      scope: ok.scope,
      until: ok.expiresAt,
      reason: why,
    }),
    `grant:${target.id}:${action}:${at}`,
    at,
  );
  return { status: 201, grants: await grantsOf(env, target.id, now), until: ok.expiresAt };
}

/**
 * Снять по лесенке (команда grant_revoke): строку — по id (grant) или по роли и действию. Снимает выдавший, любой его начальник и владелец;
 * выданное дальше на основе этой строки снимается каскадом (cascadeOf), каждая снятая строка — в журнал.
 */
export async function takeBack(
  env,
  { by, grant: grantId = null, role_id = "", action = "", reason = "" },
  now = Date.now(),
) {
  const roles = await rolesOf(env);
  const actor = roles.find((r) => r.id === by);
  if (!actor) return { status: 403, ...refuse("grants.give_giver_unknown") };
  const why = oneLine(reason, 300);
  if (!why) return { status: 400, ...refuse("grants.reason_required") };
  const rows = await liveRows(env);
  const row = grantId
    ? rows.find((g) => g.id === Number(grantId))
    : rows.find((g) => g.role_id === String(role_id) && g.action === String(action));
  if (!row)
    return {
      status: 404,
      ...refuse("grants.not_granted", { role_id: String(role_id || grantId), action: String(action || "") }),
    };
  if (!mayRevoke({ actor, row, roles }))
    return {
      status: 403,
      ...refuse("grants.revoke_not_yours", { role_id: row.role_id, action: row.action, by: row.granted_by }),
    };
  const below = cascadeOf(rows, row),
    at = new Date(now).toISOString();
  const stmts = [row, ...below].flatMap((g, i) => [
    env.DB.prepare("UPDATE role_grants SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL").bind(g.id, at),
    env.DB.prepare(
      "INSERT INTO grant_log (ts, by, role_id, action, scope, op, reason) VALUES (?1, ?2, ?3, ?4, ?5, 'revoke', ?6)",
    ).bind(
      at,
      actor.id,
      g.role_id,
      g.action,
      g.scope,
      i === 0 ? why : asText(refuse("grants.log_cascade", { grant: row.id })),
    ),
  ]);
  await wrote(env, stmts);
  for (const g of [row, ...below]) {
    const target = roles.find((r) => r.id === g.role_id);
    if (target)
      await tellBoss(
        env,
        target,
        say("grants.note_revoked", { by: actor.id, role_id: g.role_id, action: g.action, reason: why }),
        `grant-revoke:${g.id}:${at}`,
        at,
      );
  }
  return { status: 200, revoked: [row, ...below].map((g) => ({ id: g.id, role_id: g.role_id, action: g.action })) };
}

/** Сколько прав выдано за неделю (все, в том числе рукой Тёмы): число для команды team. */
export async function grantsWeek(env, now = Date.now()) {
  const since = new Date(now - WEEK).toISOString();
  return (await grantLog(env, 300)).filter((g) => g.op === "grant" && g.ts >= since).length;
}

/** Журнал выдач, новые сверху. */
export async function grantLog(env, limit = 100) {
  return (
    await env.DB.prepare(
      "SELECT * FROM grant_log /* scan: обход первичного ключа с конца, LIMIT — читается не больше 300 строк */ ORDER BY id DESC LIMIT ?1",
    )
      .bind(Math.min(Math.max(Number(limit) || 100, 1), 300))
      .all()
  ).results;
}

/** /api/grants: GET ?role=<id> — живые grants (и action-список ACTIONS), GET ?log=1 — журнал; POST { op: grant|revoke (только admin), op: give|take (лесенка, actor_id — роль: role_id, action, scope, days, reason | grant), actor_id, role_id, action, scope, expires_at, note, reason }. */
export async function handleGrants(request, env, url) {
  if (request.method === "GET") {
    if (url.searchParams.get("log")) return json({ log: await grantLog(env, url.searchParams.get("limit")) });
    const role = url.searchParams.get("role");
    return json({ actions: ACTIONS, ...(role ? { grants: await grantsOf(env, role) } : {}) });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = await request.json().catch(() => ({}));
  if (body.op === "give" || body.op === "take") {
    const by = String(body.actor_id ?? "");
    const r =
      body.op === "give"
        ? await give(env, {
            by,
            role_id: String(body.role_id ?? ""),
            action: String(body.action ?? ""),
            scope: body.scope,
            days: body.days ?? null,
            reason: body.reason,
          })
        : await takeBack(env, {
            by,
            grant: body.grant,
            role_id: body.role_id,
            action: body.action,
            reason: body.reason,
          });
    return json(r.error ? refuse(r.error, r.params) : { ok: true, ...r, status: undefined }, r.status);
  }
  const input = {
    by: String(body.actor_id ?? ""),
    role_id: String(body.role_id ?? ""),
    action: String(body.action ?? ""),
    scope: body.scope,
    expires_at: body.expires_at,
    note: body.note,
    reason: body.reason,
  };
  const r =
    body.op === "revoke"
      ? await revoke(env, input)
      : body.op === "grant"
        ? await grant(env, input)
        : { status: 400, ...refuse("grants.op_invalid") };
  return json(r.error ? refuse(r.error, r.params) : { ok: true, grants: r.grants }, r.status);
}
