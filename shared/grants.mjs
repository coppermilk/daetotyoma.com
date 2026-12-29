// Role grants on top of default rights: "a role lacks one action" is solved by a database row, not by code. Only pure rules
// without network live here: the action list, the forbidden list, combining with the «Доступы» edits and a refusal with a ready
// request (as codes). The go worker stores and checks them (workers/go/src/grants.mjs); visible() accounts for them in
// tools/list (functions/_lib/access.mjs). Grants are given and revoked by the «Команда» → «Доступы» page behind Tyoma's
// password and — by the ladder — by the grant_give / grant_revoke commands: one may give only what one holds, and only to one's
// own subtree (ladderCheck). Not to oneself, not up, not sideways. Closed by default: no row — no right.
import { refuse } from "./refusal.mjs";

/** Scopes from narrow to wide: own — objects authored by the role itself; dept — its department's; all — any. An empty scope = the narrowest. */
export const SCOPES = Object.freeze(["own", "dept", "all"]);

/**
 * Actions that can be granted. id — a registry command name or "command.action" inside the worker (tgedit.edit: the tgedit
 * command itself only reads). scopes — allowed scopes (a post has no author role, hence only all). A new action = a line here,
 * its title in ACTION_TITLES (functions/_lib/labels.mjs) + a check at the point of execution; granted to no one, it is closed.
 */
export const ACTIONS = Object.freeze({
  "tgedit.edit": { scopes: ["own", "all"] },
  "tg.pin": { scopes: ["all"] },
  "tg.about": { scopes: ["all"] },
  "tg.dm": { scopes: ["all"] },
  "tg.dm_read": { scopes: ["all"] },
  post_text: { scopes: ["all"] },
  post_own: { scopes: ["all"] },
  post_approve: { scopes: ["all"] },
  poll: { scopes: ["all"] },
  grant_give: { scopes: ["all"] },
  // Drive reading beyond the reach the reports_to tree gives (shared/drive.mjs): own — the role's folder, dept — plus everyone below, all — the whole Drive
  drive_read: { scopes: ["own", "dept", "all"] },
  drive_search: { scopes: ["own", "dept", "all"] },
});

/** Can never be granted to anyone: such a grant is rejected on write. A match is by the whole id or its prefix up to the dot. */
export const FORBIDDEN = Object.freeze([
  "grants",
  "team_hire",
  "team_state",
  "team_update",
  "role_brief",
  "team_brief",
  "team_skills",
  "team_dept",
  "tokens_report",
  "access",
  "board_archive",
  "wake",
  "wake_test",
]);

/** A forbidden action: registry scope admin, giving and revoking grants, tokens, hiring and firing, the brief, access rules, acceptance. */
export function isForbidden(action, { adminCommands = [] } = {}) {
  const head = String(action).split(".")[0];
  return FORBIDDEN.includes(head) || adminCommands.includes(head);
}

const ROLE_ID = /^[a-z][a-z0-9_-]{1,31}$/;

// A refusal is { ok: false, error, params }: a code with parameters (shared/refusal.mjs), the phrase is put together at the edge.
/** Check of a grant before writing: { ok: true, scope } or { ok: false, error }. An empty scope — the narrowest allowed. */
export function checkGrant({ roleId, action, scope, expiresAt = null }, { adminCommands = [], now = Date.now() } = {}) {
  if (!ROLE_ID.test(String(roleId))) return { ok: false, ...refuse("grants.role_id_invalid") };
  if (isForbidden(action, { adminCommands }))
    return { ok: false, ...refuse("grants.action_forbidden", { action: String(action) }) };
  const def = ACTIONS[action];
  if (!def)
    return {
      ok: false,
      ...refuse("grants.action_unknown", { action: String(action), actions: Object.keys(ACTIONS).join(", ") }),
    };
  const sc = scope === undefined || scope === null || scope === "" ? def.scopes[0] : String(scope);
  if (!SCOPES.includes(sc) || !def.scopes.includes(sc))
    return {
      ok: false,
      ...refuse("grants.scope_invalid", { scope: sc, action: String(action), scopes: def.scopes.join(", ") }),
    };
  if (expiresAt !== null && expiresAt !== undefined && !(Date.parse(expiresAt) > now))
    return { ok: false, ...refuse("grants.expires_invalid") };
  return { ok: true, scope: sc };
}

const live = (g, now) => !g.revoked_at && (!g.expires_at || Date.parse(g.expires_at) > now);
/** Live grants from database rows: not revoked and not expired (expiry is checked on read, there is no cron). Junk rows are dropped. */
export function liveGrants(rows, now = Date.now()) {
  return (Array.isArray(rows) ? rows : []).filter(
    (g) => g && ACTIONS[g.action] && SCOPES.includes(g.scope) && live(g, now),
  );
}

const covers = (have, want) => SCOPES.indexOf(have) >= SCOPES.indexOf(want);
/**
 * Why an action is refused — the key in `why` of decide() (and of mayAct in the worker go: no_role; turned_off — Tyoma turned
 * the action off for the role), and the two codes refusal() says it with: the refusal itself and the text of the ready
 * request. The reason is part of the phrase, so each reason has codes of its own.
 */
const DENIED = {
  forbidden: ["grants.denied_forbidden", "grants.request_forbidden"],
  paused: ["grants.denied_paused", "grants.request_paused"],
  turned_off: ["grants.denied_turned_off", "grants.request_turned_off"],
  no_grant: ["grants.denied_no_grant", "grants.request_no_grant"],
  scope: ["grants.denied_scope", "grants.request_scope"],
  expired: ["grants.denied_expired", "grants.request_expired"],
  no_role: ["grants.denied_no_role", "grants.request_no_role"],
};

/**
 * Decision on an action: { ok, via: "default"|"grant", why }. In order: forbidden — always no; pause closes grants too; Tyoma's
 * explicit ban for this role (rules.roles[id][action] === false) beats a grant; otherwise allowed = the default right OR a grant
 * with a scope no narrower than needed. byDefault — the rights decision without grants (visible without extension). why — the
 * reason key (DENIED); no words here.
 */
export function decide({
  role,
  action,
  scope = "own",
  grants = [],
  rules = null,
  byDefault = false,
  now = Date.now(),
  adminCommands = [],
}) {
  if (isForbidden(action, { adminCommands })) return { ok: false, why: "forbidden" };
  if (role?.state === "paused") return { ok: false, why: "paused" };
  if (rules?.roles?.[role?.id]?.[action] === false) return { ok: false, why: "turned_off" };
  if (byDefault) return { ok: true, via: "default" };
  const mine = (Array.isArray(grants) ? grants : []).filter((g) => g.action === action);
  if (!mine.length) return { ok: false, why: "no_grant" };
  const fresh = mine.filter((g) => live(g, now));
  if (!fresh.length) return { ok: false, why: "expired" };
  return fresh.some((g) => covers(g.scope, scope)) ? { ok: true, via: "grant" } : { ok: false, why: "scope" };
}

/**
 * A refusal and a ready request: { error, params, request } — a coded refusal "<role> cannot <action> (<scope>): reason — … .
 * Request: grant "<action>, <scope>" to role <id>" and a request whose text is a code too (the edge builds the phrases). why —
 * the reason key (DENIED).
 * @param {{ role?: { id?: string, name?: string } | null, action: string, scope?: string, why: string, boss?: string | null }} o
 */
export function refusal({ role, action, scope = "own", why, boss = null }) {
  const [denied, asked] = DENIED[why] ?? DENIED.no_grant;
  const values = { action: String(action), scope: String(scope), role_id: String(role?.id) };
  return {
    ...refuse(denied, { name: String(role?.name || role?.id), ...values }),
    request: {
      kind: "question",
      tags: ["заявка", ...(boss ? [`для-${boss}`] : [])],
      text: refuse(asked, values),
    },
  };
}

/** Grants for start and whois: live ones only, as { action, scope, expires }. */
export const grantsForStart = (rows, now = Date.now()) =>
  liveGrants(rows, now).map((g) => ({ action: g.action, scope: g.scope, expires: g.expires_at || null }));

// ---------- the grant ladder ----------

/** The "pass a right on" action: department leads have it by default, workers only through a grants row. */
export const GIVE_ACTION = "grant_give";
/** Default and maximum grant duration, in days. */
export const GIVE_DAYS = Object.freeze({ default: 90, max: 365 });
const DAY = 86_400_000;
/** Roles that hold all ACTIONS without rows: the owner and ceo. */
const holdsAll = (role) => role?.kind === "owner" || role?.kind === "ceo";

/** Everyone below the role along the reports_to chain (excluding itself); a cycle in the data does not loop the walk. */
export function subtreeOf(roles, id) {
  const below = new Set(),
    queue = [String(id)];
  while (queue.length) {
    const head = queue.shift();
    for (const r of roles)
      if (r.reports_to === head && !below.has(r.id) && r.id !== String(id)) (below.add(r.id), queue.push(r.id));
  }
  return below;
}
/** The role's bosses up the chain (excluding itself). */
export function bossesOf(roles, id) {
  const byId = new Map(roles.map((r) => [r.id, r])),
    up = [];
  for (let at = byId.get(String(id))?.reports_to; at && !up.includes(at); at = byId.get(at)?.reports_to) up.push(at);
  return up;
}

/**
 * Whether giver may grant `action` to target: { ok: true, scope, expiresAt } or a coded refusal. In order: the giver is active;
 * not to itself; the target is below in the chain (up and sideways — refused); ceo, a department lead or a role with
 * grant_give may pass rights on; ceo and the owner hold all ACTIONS without expiry, others only what they hold (held — the
 * giver's live rows): scope no wider, duration no longer. days not set — 90 days, but no longer than the giver's own term.
 * @param {{ giver: object, target: object, roles: object[], held?: object[], action: string, scope?: string, days?: number|null, now?: number, adminCommands?: string[] }} o
 */
export function ladderCheck({
  giver,
  target,
  roles,
  held = [],
  action,
  scope,
  days = null,
  now = Date.now(),
  adminCommands = [],
}) {
  if (giver?.state !== "active") return { ok: false, ...refuse("grants.give_giver_inactive") };
  if (giver.id === target?.id) return { ok: false, ...refuse("grants.give_self") };
  const span = days === null || days === undefined ? null : Number(days);
  if (span !== null && !(Number.isInteger(span) && span >= 1 && span <= GIVE_DAYS.max))
    return { ok: false, ...refuse("grants.give_days_invalid", { max: GIVE_DAYS.max }) };
  const asked = new Date(now + (span ?? GIVE_DAYS.default) * DAY).toISOString();
  const shape = checkGrant({ roleId: target?.id, action, scope, expiresAt: asked }, { adminCommands, now });
  if (!shape.ok) return shape;
  if (!subtreeOf(roles, giver.id).has(target.id))
    return { ok: false, ...refuse("grants.give_not_below", { role_id: target.id }) };
  if (!holdsAll(giver) && giver.kind !== "lead" && !liveGrants(held, now).some((g) => g.action === GIVE_ACTION))
    return { ok: false, ...refuse("grants.give_no_regrant") };
  if (holdsAll(giver)) return { ok: true, scope: shape.scope, expiresAt: asked };
  const own = liveGrants(held, now).find((g) => g.action === action);
  if (!own) return { ok: false, ...refuse("grants.give_not_held", { action: String(action) }) };
  if (!covers(own.scope, shape.scope))
    return { ok: false, ...refuse("grants.give_wider", { action: String(action), scope: own.scope }) };
  if (own.expires_at && Date.parse(own.expires_at) < Date.parse(asked)) {
    if (span !== null) return { ok: false, ...refuse("grants.give_longer", { until: own.expires_at }) };
    return { ok: true, scope: shape.scope, expiresAt: own.expires_at };
  }
  return { ok: true, scope: shape.scope, expiresAt: asked };
}

/** A row may be revoked by its giver, any boss above the giver and the owner; Tyoma's row (granted_by admin) — only by him. */
export function mayRevoke({ actor, row, roles }) {
  if (actor?.state !== "active") return false;
  if (actor.kind === "owner") return true;
  return actor.id === row.granted_by || bossesOf(roles, row.granted_by).includes(actor.id);
}

/**
 * What is revoked together with a row: whatever was passed on through it. Role R's row for action A takes with it the rows R
 * itself gave for the same A; revoking R's grant_give revokes everything R gave. Breadth-first order; row ids do not repeat.
 */
export function cascadeOf(rows, row) {
  const out = [],
    seen = new Set([row.id]),
    queue = [row];
  while (queue.length) {
    const head = queue.shift();
    for (const r of rows)
      if (
        !seen.has(r.id) &&
        !r.revoked_at &&
        r.granted_by === head.role_id &&
        (r.action === head.action || head.action === GIVE_ACTION)
      )
        (seen.add(r.id), out.push(r), queue.push(r));
  }
  return out;
}
