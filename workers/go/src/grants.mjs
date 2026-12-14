// Разрешения роли поверх прав по умолчанию (эпик №496, дизайн №2367, шаги 1–2): таблицы role_grants (что выдано сейчас) и grant_log
// (журнал, только дописывается). Правила — shared/grants.mjs. Выдают и снимают только запись страницы «Доступы» под паролем Тёмы
// (actor_id = admin): ролевой токен до этого маршрута не доходит, а команды реестра для выдачи нет. Эти файлы читает и точка
// исполнения (mayAct), поэтому отзыв действует сразу, а не через кэш роли на сайте.
import { checkGrant, decide, liveGrants, grantsForStart, ACTIONS } from "../../../shared/grants.mjs";
import { refuse } from "../../../shared/refusal.mjs";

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

/** /api/grants: GET ?role=<id> — живые grants (и action-список ACTIONS), GET ?log=1 — журнал; POST { op: grant|revoke, actor_id, role_id, action, scope, expires_at, note, reason }. */
export async function handleGrants(request, env, url) {
  if (request.method === "GET") {
    if (url.searchParams.get("log")) return json({ log: await grantLog(env, url.searchParams.get("limit")) });
    const role = url.searchParams.get("role");
    return json({ actions: ACTIONS, ...(role ? { grants: await grantsOf(env, role) } : {}) });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = await request.json().catch(() => ({}));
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
