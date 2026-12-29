// Role grants on top of the default rights: the tables role_grants (what is granted now) and grant_log
// (the log, append-only). Rules — shared/grants.mjs: rights go top-down — ceo and the owner hold every action without a row,
// any other role holds its row only while its boss holds the action too (effectiveGrants), on every read. Grants are given and taken only by the rights matrix page under Tyoma's password
// (actor_id = admin) and by the grant_give / grant_revoke command ladder (give, takeBack: actor_id — a role, shared/grants.mjs, ladderCheck). The point of
// enforcement (mayAct) reads these tables too, so a revocation takes effect at once, not through the site's role cache.
import {
  checkGrant,
  decide,
  liveGrants,
  grantsForStart,
  ladderCheck,
  mayRevoke,
  cascadeOf,
  orphansOf,
  effectiveGrants,
  bossCheck,
  liftPlan,
  holdsAll,
  ACTIONS,
} from "../../../shared/grants.mjs";
import { driveAccess } from "../../../shared/drive.mjs";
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

const liveRows = async (env) =>
  (await env.DB.prepare("SELECT * FROM role_grants /* scan: small table */ WHERE revoked_at IS NULL").all()).results;
const rolesOf = async (env) =>
  (
    await env.DB.prepare(
      "SELECT id, name, kind, state, reports_to FROM team_roles /* scan: roster is small */ WHERE state != 'fired'",
    ).all()
  ).results;

/**
 * A role's grants as they work now (effectiveGrants): ceo and the owner — every action by rule; others — their live rows,
 * narrowed by what the chain above holds. The expiry is checked here, on read; there is no cron. No such role — nothing.
 */
export async function grantsOf(env, roleId, now = Date.now()) {
  const roles = await rolesOf(env);
  const role = roles.find((r) => r.id === String(roleId));
  return role ? effectiveGrants({ role, roles, rows: await liveRows(env), now }) : [];
}
/**
 * For the rights page: what works now (grantsOf) and, after it, the role's live rows that do not — the chain above lacks the action —
 * marked blocked: "boss", so Tyoma sees the row and can revoke it or give the right to the boss.
 */
export async function grantsShown(env, roleId, now = Date.now()) {
  const roles = await rolesOf(env);
  const role = roles.find((r) => r.id === String(roleId));
  if (!role) return [];
  const rows = await liveRows(env);
  const works = effectiveGrants({ role, roles, rows, now });
  const blocked = liveGrants(rows, now).filter((g) => g.role_id === role.id && !works.some((w) => w.id === g.id));
  return [...works, ...blocked.map((g) => ({ ...g, blocked: "boss" }))];
}
/**
 * Who holds what, for the grant_list command: every role that holds all by rule (holds_all) or has a live row, each row as it works
 * now — scope and term narrowed by the chain above (given — the scope of the row when it is wider), by — who gave it, blocked: "boss"
 * when the role's boss lacks the action. role — only this role (also when it has no row). rows and blocked — the totals.
 */
export async function grantsMap(env, { role = "" } = {}, now = Date.now()) {
  const roles = await rolesOf(env);
  const rows = await liveRows(env);
  const live = liveGrants(rows, now);
  const list = roles
    .filter((r) => !role || r.id === role)
    .map((r) => {
      const works = holdsAll(r) ? [] : effectiveGrants({ role: r, roles, rows, now });
      const mine = holdsAll(r) ? [] : live.filter((g) => g.role_id === r.id);
      return {
        id: r.id,
        kind: r.kind,
        reports_to: r.reports_to ?? null,
        state: r.state,
        ...(holdsAll(r) ? { holds_all: true } : {}),
        grants: mine.map((g) => {
          const now_ = works.find((w) => w.id === g.id);
          return {
            id: g.id,
            action: g.action,
            scope: now_?.scope ?? g.scope,
            ...(now_ && now_.scope !== g.scope ? { given: g.scope } : {}),
            expires: (now_ ? now_.expires_at : g.expires_at) || null,
            by: g.granted_by,
            ...(now_ ? {} : { blocked: "boss" }),
          };
        }),
      };
    })
    .filter((r) => role || r.holds_all || r.grants.length);
  const all = list.flatMap((r) => r.grants);
  return { roles: list, rows: all.length, blocked: all.filter((g) => g.blocked).length };
}
/** What a role that holds every action by rule gets in the short form: one line instead of a line per action. */
export const HOLDS_ALL = Object.freeze([{ action: "*", scope: "all", expires: null }]);
/**
 * For whois and start: [{ action, scope, expires }]. brief — the short form for the role's own reading (catchup): ceo and the owner
 * get the single HOLDS_ALL line; whois keeps the full list, the registry matches commands against it by action.
 */
export async function grantsForRole(env, roleId, now = Date.now(), { brief = false } = {}) {
  const rows = await grantsOf(env, roleId, now);
  return brief && rows.length && rows.every((g) => g.rule) ? [...HOLDS_ALL] : grantsForStart(rows, now);
}

/**
 * The point of enforcement: may the role perform this action in this scope. A default right by id is decided by the caller (e.g. "a role from
 * POST_APPROVERS"); the roster and the rows are read here on every execution, so a revocation — the role's own or its boss's — is instant. Pause and
 * forbidden actions are decided by decide(). The answer is { ok, why? } (why — the reason key, DENIED in shared/grants.mjs): no role in the database —
 * no_role; the role has a row but its boss does not hold the action — boss.
 */
export async function mayAct(env, roleId, action, { scope = "all", now = Date.now() } = {}) {
  const roles = await rolesOf(env);
  const role = roles.find((r) => r.id === String(roleId));
  if (!role) return { ok: false, why: "no_role" };
  const rows = await liveRows(env);
  const mine = rows.filter((g) => g.role_id === role.id);
  const works = effectiveGrants({ role, roles, rows, now });
  const stale = mine.filter((g) => g.expires_at && Date.parse(g.expires_at) <= now); // kept for the reason "expired"
  const verdict = decide({ role, action, scope, grants: [...works, ...stale], now });
  if (!verdict.ok && verdict.why === "no_grant" && mine.some((g) => g.action === action))
    return { ok: false, why: "boss" };
  return verdict;
}

const wrote = (env, stmts) => env.DB.batch(stmts); // one transaction: the grant and the log row do not diverge

/** Grant: the grant record and the log row together. Granting the same action again replaces the previous one (scope and expiry change). */
export async function grant(
  env,
  { by, role_id, action, scope, expires_at = null, note = "", reason = "" },
  now = Date.now(),
) {
  if (by !== "admin") return { status: 403, ...refuse("grants.grant_denied") };
  const roles = await rolesOf(env);
  const target = roles.find((r) => r.id === String(role_id));
  if (!target) return { status: 404, ...refuse("grants.role_missing", { role_id: String(role_id) }) };
  if (target.kind === "owner") return { status: 400, ...refuse("grants.owner_has_all") };
  if (target.kind === "ceo") return { status: 400, ...refuse("grants.ceo_has_all") };
  const ok = checkGrant({ roleId: role_id, action, scope, expiresAt: expires_at || null }, { now });
  if (!ok.ok) return { status: 400, ...refuse(ok.error, ok.params) };
  // top-down: the role's boss holds the action first, no narrower and no shorter
  const top = bossCheck({
    target,
    roles,
    rows: await liveRows(env),
    action,
    scope: ok.scope,
    expiresAt: expires_at || null,
    now,
  });
  if (!top.ok) return { status: 409, ...refuse(top.error, top.params) };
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

/** The rows that go with a revoked one: what was granted on its basis (cascadeOf) and what the roles below can no longer hold (orphansOf). */
function goesWith(rows, row, roles, now) {
  const seen = new Set([row.id]);
  return [...cascadeOf(rows, row), ...orphansOf(rows, row, roles, now)].filter(
    (g) => !seen.has(g.id) && seen.add(g.id),
  );
}
/** The statements of one revocation: the mark on each row and its log line; the rows that went with the first one say so. */
const revokeAll = (env, list, by, at, why) =>
  list.flatMap((g, i) => [
    env.DB.prepare("UPDATE role_grants SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL").bind(g.id, at),
    env.DB.prepare(
      "INSERT INTO grant_log (ts, by, role_id, action, scope, op, reason) VALUES (?1, ?2, ?3, ?4, ?5, 'revoke', ?6)",
    ).bind(
      at,
      by,
      g.role_id,
      g.action,
      g.scope,
      i === 0 ? why : asText(refuse("grants.log_cascade", { grant: list[0].id })),
    ),
  ]);

/**
 * Revoke: the revoked_at mark and the log row together. A forbidden action can be revoked too, if it somehow got into the database. What stood on the
 * row goes with it (goesWith): a right the role no longer holds cannot stay with the roles below it.
 */
export async function revoke(env, { by, role_id, action, reason = "" }, now = Date.now()) {
  if (by !== "admin") return { status: 403, ...refuse("grants.revoke_denied") };
  const rows = await liveRows(env);
  const row = rows.find((g) => g.role_id === String(role_id) && g.action === String(action));
  if (!row)
    return { status: 404, ...refuse("grants.not_granted", { role_id: String(role_id), action: String(action) }) };
  const at = new Date(now).toISOString();
  await wrote(
    env,
    revokeAll(env, [row, ...goesWith(rows, row, await rolesOf(env), now)], by, at, oneLine(reason, 300)),
  );
  return { status: 200, grants: await grantsOf(env, role_id, now) };
}

const WEEK = 7 * 86_400_000;

/** A note to the role's boss about a grant or revocation (ref per event, a repeat makes no duplicates); no boss — no note. */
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
 * Grant by the ladder (the grant_give command): actor_id — a role or the owner; rules — ladderCheck. The row replaces the previous live one of the same
 * action if the granter may revoke it (a role cannot replace a row Tyoma granted). Record and log are one transaction; the note goes to the role's boss.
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
  const adminCommands = [];
  const ok = ladderCheck({ giver, target, roles, rows, action, scope, days, now, adminCommands });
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
 * Revoke by the ladder (the grant_revoke command): a row by id (grant) or by role and action. Revoked by the granter, any of their bosses and the owner;
 * what was granted further on the basis of this row is revoked in cascade (cascadeOf), each revoked row goes to the log.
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
  const below = goesWith(rows, row, roles, now),
    at = new Date(now).toISOString();
  await wrote(env, revokeAll(env, [row, ...below], actor.id, at, why));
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

/** Who the log names for a row the migration wrote. */
export const LIFT_BY = "system";
/**
 * The one-time fix for the top-down rule (liftPlan): a boss that lacks what a role below it holds gets the same row, so no working right stops when the
 * rule starts. A new row is ceo's to manage (granted_by — ceo, else Tyoma), a widened one stays with its giver; the log line is the system's and names the reason by code. Repeatable:
 * a second run finds nothing to lift. Returns the rows written.
 */
export async function liftGrants(env, now = Date.now()) {
  const roles = await rolesOf(env);
  const plan = liftPlan({ roles, rows: await liveRows(env), now });
  if (!plan.length) return [];
  const giver = roles.find((r) => r.kind === "ceo")?.id ?? "admin";
  const at = new Date(now).toISOString();
  await wrote(
    env,
    plan.flatMap((g) => [
      env.DB.prepare(
        "UPDATE role_grants SET revoked_at = ?3 WHERE role_id = ?1 AND action = ?2 AND revoked_at IS NULL",
      ).bind(g.role_id, g.action, at),
      env.DB.prepare(
        "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by, expires_at, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '')",
      ).bind(g.role_id, g.action, g.scope, at, g.granted_by ?? giver, g.expires_at),
      env.DB.prepare(
        "INSERT INTO grant_log (ts, by, role_id, action, scope, op, reason) VALUES (?1, ?2, ?3, ?4, ?5, 'grant', ?6)",
      ).bind(at, LIFT_BY, g.role_id, g.action, g.scope, asText(refuse("grants.log_lifted"))),
    ]),
  );
  return plan;
}

/** How many rights were granted in a week (all, Tyoma's included): a number for the team command. */
export async function grantsWeek(env, now = Date.now()) {
  const since = new Date(now - WEEK).toISOString();
  return (await grantLog(env, 300)).filter((g) => g.op === "grant" && g.ts >= since).length;
}

/** Grant log, newest first. */
export async function grantLog(env, limit = 100) {
  return (
    await env.DB.prepare(
      "SELECT * FROM grant_log /* scan: обход первичного ключа с конца, LIMIT — читается не больше 300 строк */ ORDER BY id DESC LIMIT ?1",
    )
      .bind(Math.min(Math.max(Number(limit) || 100, 1), 300))
      .all()
  ).results;
}

/**
 * The Drive reach of a role for the document commands (shared/drive.mjs): { read, search, write } — "*" or role ids. The roster and the live
 * grants are read here on every call, so a revoked grant or a moved role changes the answer at once. No such role — { ok: false }.
 */
export async function driveReach(env, roleId, now = Date.now()) {
  const roles = await rolesOf(env);
  const role = roles.find((r) => r.id === String(roleId));
  if (!role) return { ok: false, ...refuse("grants.role_missing", { role_id: String(roleId) }) };
  return { ok: true, ...driveAccess({ role, roles, grants: await grantsOf(env, role.id, now), now }) };
}

/** /api/grants: GET ?role=<id> — live grants (and the ACTIONS list), GET ?log=1 — the log, GET ?drive=<role> — the Drive reach of a role (driveReach); POST { op: grant|revoke (admin only), op: give|take (ladder, actor_id — a role: role_id, action, scope, days, reason | grant), actor_id, role_id, action, scope, expires_at, note, reason }. */
export async function handleGrants(request, env, url) {
  if (request.method === "GET") {
    if (url.searchParams.get("log")) return json({ log: await grantLog(env, url.searchParams.get("limit")) });
    const drive = url.searchParams.get("drive");
    if (drive) {
      const r = await driveReach(env, drive);
      return json(r, r.ok ? 200 : 404);
    }
    const role = url.searchParams.get("role");
    if (url.searchParams.get("map")) return json({ ok: true, ...(await grantsMap(env, { role: role || "" })) });
    return json({ actions: ACTIONS, ...(role ? { grants: await grantsShown(env, role) } : {}) });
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
