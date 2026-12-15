// Разрешения роли поверх прав по умолчанию (эпик №496, дизайн №2367): «роли не хватает одного действия» решается строкой в базе,
// а не кодом. Здесь — только чистые правила без сети: список действий, запретный список, сложение с правками «Доступов» и отказ
// с готовой заявкой (кодами). Хранит и проверяет их воркер go (workers/go/src/grants.mjs), в tools/list их учитывает visible() (functions/_lib/access.mjs).
// Выдаёт и снимает страница «Команда» → «Доступы» под паролем Тёмы и — по лесенке (решение Тёмы 15.12.2026, задача №697) — команды
// grant_give / grant_revoke: выдать можно только то, что есть у самого, и только своему поддереву (ladderCheck). Себе, вверх и вбок
// выдать нельзя. По умолчанию закрыто: нет строки — нет права.
import { refuse } from "./refusal.mjs";

/** Области от узкой к широкой: own — объекты, где автор сама роль; dept — её отдела; all — любые. Пустая область = самая узкая. */
export const SCOPES = Object.freeze(["own", "dept", "all"]);

/**
 * Действия, которые можно выдать. id — имя команды реестра или «команда.действие» внутри воркера (tgedit.edit: сама команда tgedit
 * только читает). scopes — допустимые области (у поста нет автора-роли, поэтому только all). Новое действие = строка здесь, его
 * название — ACTION_TITLES (functions/_lib/labels.mjs) + проверка в точке исполнения; не выданное никому, оно закрыто.
 */
export const ACTIONS = Object.freeze({
  "tgedit.edit": { scopes: ["own", "all"] },
  "tg.pin": { scopes: ["all"] },
  "tg.about": { scopes: ["all"] },
  post_text: { scopes: ["all"] },
  post_own: { scopes: ["all"] },
  post_approve: { scopes: ["all"] },
  grant_give: { scopes: ["all"] },
});

/** Нельзя выдать никому и никогда (дизайн №2367, п.7): выдача такого отклоняется при записи. Совпадение — по всему id или его префиксу до точки. */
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

/** Запретное действие: scope admin реестра, выдача и отзыв grants, токены, найм и увольнение, бриф, правила доступов, приёмка. */
export function isForbidden(action, { adminCommands = [] } = {}) {
  const head = String(action).split(".")[0];
  return FORBIDDEN.includes(head) || adminCommands.includes(head);
}

const ROLE_ID = /^[a-z][a-z0-9_-]{1,31}$/;

// A refusal is { ok: false, error, params }: a code with parameters (shared/refusal.mjs), the phrase is put together at the edge.
/** Проверка выдачи перед записью: { ok: true, scope } или { ok: false, error }. Пустая область — самая узкая из допустимых. */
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
/** Живые grants из строк базы: не отозваны и не истекли (срок проверяется при чтении, крона нет). Мусорные строки отбрасываются. */
export function liveGrants(rows, now = Date.now()) {
  return (Array.isArray(rows) ? rows : []).filter(
    (g) => g && ACTIONS[g.action] && SCOPES.includes(g.scope) && live(g, now),
  );
}

const covers = (have, want) => SCOPES.indexOf(have) >= SCOPES.indexOf(want);
/**
 * Why an action is refused — the key in `why` of decide() (and of mayAct in the worker go: no_role; turned_off — Тёма turned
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
 * Решение по действию: { ok, via: "default"|"grant", why }. По порядку: запретное — всегда нет; пауза закрывает и grants; явный запрет
 * Тёмы для этой роли (rules.roles[id][action] === false) сильнее grant; иначе allowed = право по умолчанию ИЛИ grant с областью не уже
 * нужной. byDefault — решение прав без grants (visible без расширения). why — ключ причины (DENIED), слов здесь нет.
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
 * Отказ и готовая заявка: { error, params, request } — отказ кодом «<роль> не может <действие> (<область>): причина — … . Заявка:
 * выдать «<действие>, <область>» роли <id>» и заявка, текст которой — тоже код (фразы собирает край). why — ключ причины (DENIED).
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

/** Grants для start и whois: только живые, в виде { action, scope, expires }. */
export const grantsForStart = (rows, now = Date.now()) =>
  liveGrants(rows, now).map((g) => ({ action: g.action, scope: g.scope, expires: g.expires_at || null }));

// ---------- лесенка выдачи (решение Тёмы 15.12.2026, задача №697) ----------

/** Действие «передать право дальше»: у руководителей отдела есть по умолчанию, у работников — только строкой grants. */
export const GIVE_ACTION = "grant_give";
/** Срок выдачи по умолчанию и самый длинный, в днях. */
export const GIVE_DAYS = Object.freeze({ default: 90, max: 365 });
const DAY = 86_400_000;
/** Роли, у которых есть все действия ACTIONS без строк: владелец и ceo. */
const holdsAll = (role) => role?.kind === "owner" || role?.kind === "ceo";

/** Все, кто ниже роли по цепочке reports_to (без неё самой); цикл в данных не зацикливает обход. */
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
/** Начальники роли вверх по цепочке (без неё самой). */
export function bossesOf(roles, id) {
  const byId = new Map(roles.map((r) => [r.id, r])),
    up = [];
  for (let at = byId.get(String(id))?.reports_to; at && !up.includes(at); at = byId.get(at)?.reports_to) up.push(at);
  return up;
}

/**
 * Может ли giver выдать target действие action: { ok: true, scope, expiresAt } или отказ кодом. По порядку: выдающий на связи;
 * не себе; цель ниже по цепочке (вверх и вбок — отказ); передать дальше может ceo, руководитель отдела или роль с grant_give;
 * ceo и владелец держат все ACTIONS без срока, остальные — только своё из held (живые строки выдающего): область не уже,
 * срок не длиннее. days не задан — 90 дней, но не дольше собственного срока выдающего.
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

/** Снять строку может выдавший, любой его начальник вверх и владелец; строку Тёмы (granted_by admin) — только он сам. */
export function mayRevoke({ actor, row, roles }) {
  if (actor?.state !== "active") return false;
  if (actor.kind === "owner") return true;
  return actor.id === row.granted_by || bossesOf(roles, row.granted_by).includes(actor.id);
}

/**
 * Что снимается вместе со строкой: выданное ею дальше. Строка роли R на действие A тянет за собой строки, выданные самой R на это же A;
 * снятие grant_give у R снимает всё, что R выдала. Порядок — вширь; id строк не повторяются.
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
