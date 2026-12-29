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

/**
 * Roles that hold an action without a row, by id: the channel's editor decides on posts and writes them. The go worker's lists
 * (POST_APPROVERS, POLL_CREATORS, TEXT_CREATORS) are these ids plus Tyoma.
 */
export const DEFAULT_HOLDERS = Object.freeze({
  post_text: ["audience-head"],
  post_approve: ["audience-head"],
  post_own: ["audience-head"],
  poll: ["audience-head"],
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
  boss: ["grants.denied_boss", "grants.request_boss"],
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
/** Roles that hold all ACTIONS without rows and without a term: the owner and ceo. */
export const holdsAll = (role) => role?.kind === "owner" || role?.kind === "ceo";

const widest = (action) => ACTIONS[action].scopes.at(-1);
const narrower = (a, b) => (SCOPES.indexOf(a) <= SCOPES.indexOf(b) ? a : b);
/** The earlier of two terms; null — no term. */
const sooner = (a, b) => (!a ? b || null : !b ? a : Date.parse(a) <= Date.parse(b) ? a : b);

/**
 * The scope a role holds without a row, or null: ceo and the owner — the widest of every action; the default holders by id;
 * a department lead passes rights on and reads its department's Drive folders; everyone reads its own folder.
 */
export function heldByRule(role, action) {
  if (!role || !ACTIONS[action]) return null;
  if (holdsAll(role) || DEFAULT_HOLDERS[action]?.includes(role.id)) return widest(action);
  if (action === GIVE_ACTION) return role.kind === "lead" ? "all" : null;
  if (action === "drive_read" || action === "drive_search") return role.kind === "lead" ? "dept" : "own";
  return null;
}

/**
 * What the chain above lets a role hold: its boss's own holding. A role without a boss (the top of the chain) has no limit; the
 * boss lacks the action, is not in the roster (fired) or the chain loops — null: nothing passes through a broken chain.
 */
function ceiling(ctx, seen) {
  if (!ctx.role?.reports_to) return { scope: widest(ctx.action), expires_at: null };
  const boss = ctx.roles.find((r) => r.id === ctx.role.reports_to);
  if (!boss || seen.has(boss.id)) return null;
  return holding({ ...ctx, role: boss }, new Set([...seen, ctx.role.id]));
}

/**
 * Whether a role holds an action and how: { scope, expires_at, via: "rule" | "grant" } or null. Its own part is the wider of the
 * rule (heldByRule) and its live row; the chain above narrows it — no wider and no longer than the boss holds, and nothing at
 * all when the boss lacks the action. So a role below never holds what a role above it does not. rows — the live rows of the
 * whole team (a row of another role is read only for the chain). A paused boss still holds: a pause stops acting, not holding.
 * @param {{ role: object, action: string, roles?: object[], rows?: object[], now?: number }} ctx
 * @returns {{ scope: string, expires_at: string | null, via: string } | null}
 */
export function holding(ctx, seen = new Set()) {
  const { role, action, roles = [], rows = [], now = Date.now() } = ctx;
  if (!role || !ACTIONS[action]) return null;
  if (holdsAll(role)) return { scope: widest(action), expires_at: null, via: "rule" };
  const rule = heldByRule(role, action);
  const row = liveGrants(rows, now).find((g) => g.role_id === role.id && g.action === action);
  const own =
    rule && (!row || covers(rule, row.scope))
      ? { scope: rule, expires_at: null, via: "rule" }
      : row
        ? { scope: row.scope, expires_at: row.expires_at || null, via: "grant" }
        : null;
  if (!own) return null;
  const top = ceiling({ role, action, roles, rows, now }, seen);
  if (!top) return null;
  return { scope: narrower(own.scope, top.scope), expires_at: sooner(own.expires_at, top.expires_at), via: own.via };
}

/**
 * A role's grants as they work now: ceo and the owner — every action in its widest scope, without a row (rule: true); others —
 * their live rows narrowed by the chain above (scope and term), a row whose action the boss lacks is left out.
 * @param {{ role: object, roles?: object[], rows?: object[], now?: number }} o
 */
export function effectiveGrants({ role, roles = [], rows = [], now = Date.now() }) {
  if (!role) return [];
  if (holdsAll(role))
    return Object.keys(ACTIONS).map((action) => ({
      id: null,
      role_id: role.id,
      action,
      scope: widest(action),
      granted_at: null,
      granted_by: null,
      expires_at: null,
      note: "",
      revoked_at: null,
      rule: true,
    }));
  return liveGrants(rows, now)
    .filter((g) => g.role_id === role.id)
    .flatMap((g) => {
      const top = ceiling({ role, action: g.action, roles, rows, now }, new Set());
      return top
        ? [{ ...g, scope: narrower(g.scope, top.scope), expires_at: sooner(g.expires_at || null, top.expires_at) }]
        : [];
    });
}

/**
 * Whether a role may be given `action` in `scope` until `expiresAt` (null — no term) by the chain above it: its boss must hold
 * the action, no narrower and no shorter. { ok: true } or a coded refusal that names the boss — the right goes to the boss first.
 * @param {{ target: object, roles: object[], rows?: object[], action: string, scope: string, expiresAt?: string | null, now?: number }} o
 * @returns {{ ok: boolean, until?: string | null, error?: string, params?: Record<string, string | number> }}
 */
export function bossCheck({ target, roles, rows = [], action, scope, expiresAt = null, now = Date.now() }) {
  if (!target?.reports_to) return { ok: true, until: null };
  const boss = roles.find((r) => r.id === target.reports_to);
  const above = boss ? holding({ role: boss, action, roles, rows, now }) : null;
  if (!above || !covers(above.scope, scope))
    return {
      ok: false,
      ...refuse("grants.boss_lacks", {
        boss: String(target.reports_to),
        role_id: String(target.id),
        action: String(action),
        scope: String(scope),
      }),
    };
  if (above.expires_at && (!expiresAt || Date.parse(expiresAt) > Date.parse(above.expires_at)))
    return {
      ok: false,
      until: above.expires_at,
      ...refuse("grants.boss_shorter", { boss: boss.id, action: String(action), until: above.expires_at }),
    };
  return { ok: true, until: above.expires_at };
}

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
 * grant_give may pass rights on; the giver gives only what it holds (holding: ceo and the owner — everything, without a term):
 * scope no wider, duration no longer; and the target's own boss must hold the action too (bossCheck) — rights go down level by
 * level, so a giver higher up gives to the boss first. days not set — 90 days, but no longer than the chain above holds it.
 * rows — the live rows of the whole team; held (the giver's rows) is read when rows is not given.
 * @param {{ giver: object, target: object, roles: object[], rows?: object[], held?: object[], action: string, scope?: string, days?: number|null, now?: number, adminCommands?: string[] }} o
 */
export function ladderCheck({
  giver,
  target,
  roles,
  rows,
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
  if (holdsAll(target)) return { ok: false, ...refuse("grants.ceo_has_all") };
  const ctx = { roles, rows: rows ?? held, now };
  if (!holding({ ...ctx, role: giver, action: GIVE_ACTION })) return { ok: false, ...refuse("grants.give_no_regrant") };
  const own = holding({ ...ctx, role: giver, action });
  if (!own) return { ok: false, ...refuse("grants.give_not_held", { action: String(action) }) };
  if (!covers(own.scope, shape.scope))
    return { ok: false, ...refuse("grants.give_wider", { action: String(action), scope: own.scope }) };
  if (own.expires_at && Date.parse(own.expires_at) < Date.parse(asked)) {
    if (span !== null) return { ok: false, ...refuse("grants.give_longer", { until: own.expires_at }) };
    return ladderBoss({ ...ctx, target, action, scope: shape.scope, expiresAt: own.expires_at, clip: true });
  }
  return ladderBoss({ ...ctx, target, action, scope: shape.scope, expiresAt: asked, clip: span === null });
}

/** The last step of ladderCheck: the target's boss holds the action; a term the boss holds shorter is cut to it when days was not set. */
function ladderBoss({ target, roles, rows, action, scope, expiresAt, clip, now }) {
  const top = bossCheck({ target, roles, rows, action, scope, expiresAt, now });
  if (top.ok) return { ok: true, scope, expiresAt };
  if (clip && top.error === "grants.boss_shorter") return { ok: true, scope, expiresAt: top.until };
  return { ok: false, error: top.error, params: top.params };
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

/**
 * The rows that lose their ground when `row` is revoked: once its role no longer holds the action (no rule gives it), nobody
 * below may hold it either — every live row of that action in the role's subtree. The role still holds it by rule — nothing.
 */
export function orphansOf(rows, row, roles, now = Date.now()) {
  const role = roles.find((r) => r.id === row.role_id);
  if (!role) return [];
  const rest = rows.filter((r) => r.id !== row.id);
  if (holding({ role, action: row.action, roles, rows: rest, now })) return [];
  const below = subtreeOf(roles, role.id);
  return rest.filter((r) => !r.revoked_at && r.action === row.action && below.has(r.role_id));
}

/**
 * The rows the bosses lack for what the roles below them hold — the one-time fix that brings old rows under the top-down rule
 * without taking a working right away: for each live row, every boss up to ceo that does not hold the action as widely and as
 * long gets it, [{ role_id, action, scope, expires_at, granted_by }] (one entry per boss and action: the widest scope, the
 * longest term; granted_by — who gave the row being widened, null for a new one).
 */
export function liftPlan({ roles, rows, now = Date.now() }) {
  const byId = new Map(roles.map((r) => [r.id, r]));
  const want = new Map();
  const later = (a, b) => (!a || !b ? null : Date.parse(a) >= Date.parse(b) ? a : b);
  const wider = (a, b) => (SCOPES.indexOf(a) >= SCOPES.indexOf(b) ? a : b);
  const fresh = liveGrants(rows, now);
  for (const g of fresh) {
    const seen = new Set([g.role_id]);
    for (
      let boss = byId.get(byId.get(g.role_id)?.reports_to);
      boss && !seen.has(boss.id);
      boss = byId.get(boss.reports_to)
    ) {
      seen.add(boss.id);
      if (holdsAll(boss)) break;
      const rule = heldByRule(boss, g.action);
      if (rule && covers(rule, g.scope)) continue;
      const key = `${boss.id}\n${g.action}`;
      const row = want.get(key) ?? fresh.find((r) => r.role_id === boss.id && r.action === g.action);
      const term = g.expires_at || null;
      if (
        row &&
        covers(row.scope, g.scope) &&
        (!row.expires_at || (term && Date.parse(row.expires_at) >= Date.parse(term)))
      )
        continue;
      want.set(key, {
        role_id: boss.id,
        action: g.action,
        scope: row ? wider(row.scope, g.scope) : g.scope,
        expires_at: row ? later(row.expires_at || null, term) : term,
        granted_by: row?.granted_by ?? null, // a widened row stays with whoever gave it
      });
    }
  }
  return [...want.values()];
}
