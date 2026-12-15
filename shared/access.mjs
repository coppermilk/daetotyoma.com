// Edits of role rights on MCP tools. What a role may do by default is decided by the command registry
// (functions/_lib/commands.mjs: read — everyone, write — everyone except paused roles, scope admin — Tyoma only); here are only
// Tyoma's EDITS on top of that: "turn a command off for a role kind" and "an exception for one role". The edits live in the
// admin store, not in code, and change only from the «Команда» → «Доступы» page in Tyoma's session: there is deliberately no
// registry command that writes them — otherwise a role could grant rights to itself. Pure functions without network; tests
// check them.

/** Role kinds that have a shared switch. The edits never apply to the owner (Tyoma). */
export const ACCESS_KINDS = Object.freeze(["ceo", "lead", "worker", "controller", "service"]);
// a kind of role in words (KIND_WORDS) — functions/_lib/labels.mjs, phrases of the admin catalog
/** How many lines of the edit log are kept. */
export const ACCESS_LOG_MAX = 300;

const ROLE_ID = /^[a-z][a-z0-9_-]{1,31}$/;
const own = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : {});

/**
 * Stored → { rev, roles: { role id: { command: true|false } }, kinds: { kind: { command: false } } }. Foreign keys, unknown
 * commands (names — registry names) and values of the wrong type are dropped: a corrupt record must neither grant nor take a right.
 */
export function cleanRules(raw, names = null) {
  const known = names ? new Set(names) : null;
  const take = (src, okKey, denyOnly) => {
    const out = {};
    for (const [key, map] of Object.entries(own(src))) {
      if (!okKey(key)) continue;
      const m = {};
      for (const [cmd, v] of Object.entries(own(map)))
        if (typeof v === "boolean" && (!known || known.has(cmd)) && (!denyOnly || v === false)) m[cmd] = v;
      if (Object.keys(m).length) out[key] = m;
    }
    return out;
  };
  return {
    rev: Number.isInteger(raw?.rev) && raw.rev > 0 ? raw.rev : 0,
    roles: take(raw?.roles, (k) => ROLE_ID.test(k), false),
    kinds: take(raw?.kinds, (k) => ACCESS_KINDS.includes(k), true),
  };
}

/** What a role kind says about a command: "off for the kind" or "allowed" by default. */
export const kindAllows = (rules, kind, cmd) => rules?.kinds?.[kind]?.[cmd] !== false;

/**
 * The edits' decision for a role: its exception, else its kind, else "allowed". rules.locked — the edits were not read (the
 * store did not answer and there is no earlier copy): meanwhile roles only read. This is not the whole right: pause and
 * "Tyoma only" are decided by the registry (access.mjs, visible).
 */
export function allows(rules, who, c) {
  if (rules?.locked) return c.scope === "read";
  const mine = rules?.roles?.[who?.id]?.[c.name];
  return typeof mine === "boolean" ? mine : kindAllows(rules, who?.kind, c.name);
}

/** A role exception that differs from its kind: the matrix marks such a cell with a dot. */
export const isException = (rules, role, cmd) =>
  typeof rules?.roles?.[role?.id]?.[cmd] === "boolean" &&
  rules.roles[role.id][cmd] !== kindAllows(rules, role.kind, cmd);

/**
 * Apply changes: changes — [{ level: "kind" | "role", id, cmd, now }], kindOf(id) — the role's kind. Kinds first, then roles: a
 * role cell that matches its kind after the kind edit does not become an exception. Returns the new edits (rev + 1) and log
 * lines — only where the stored record actually changed.
 * @param {any} rules
 * @param {any[]} changes
 * @param {{ kindOf?: (id: string) => string | null, by?: string, at?: string, reason?: string, undoOf?: number | null }} [opts]
 */
export function applyChanges(
  rules,
  changes,
  { kindOf = () => null, by = "Тёма", at = new Date().toISOString(), reason = "", undoOf = null } = {},
) {
  const next = {
    rev: (rules?.rev || 0) + 1,
    roles: structuredClone(own(rules?.roles)),
    kinds: structuredClone(own(rules?.kinds)),
  };
  const put = (box, key, cmd, v) => {
    if (v === undefined) {
      if (box[key]) {
        delete box[key][cmd];
        if (!Object.keys(box[key]).length) delete box[key];
      }
    } else (box[key] ||= {})[cmd] = v;
  };
  const entries = [];
  const note = (e) =>
    entries.push({
      id: `${next.rev}.${entries.length + 1}`,
      at,
      by,
      ...e,
      ...(reason ? { reason } : {}),
      ...(undoOf ? { undo_of: undoOf } : {}),
    });
  for (const ch of changes) {
    if (ch.level !== "kind" || !ACCESS_KINDS.includes(ch.id)) continue;
    const was = kindAllows(next, ch.id, ch.cmd);
    if (was === !!ch.now) continue;
    put(next.kinds, ch.id, ch.cmd, ch.now ? undefined : false);
    note({ level: "kind", target: ch.id, cmd: ch.cmd, was, now: !!ch.now });
  }
  for (const ch of changes) {
    if (ch.level !== "role" || !ROLE_ID.test(String(ch.id))) continue;
    const kind = kindOf(ch.id),
      before = next.roles[ch.id]?.[ch.cmd];
    const after = !!ch.now === kindAllows(next, kind, ch.cmd) ? undefined : !!ch.now;
    if (before === after) continue;
    const was = allows(rules, { id: ch.id, kind }, { name: ch.cmd, scope: "" });
    put(next.roles, ch.id, ch.cmd, after);
    note({ level: "role", target: ch.id, cmd: ch.cmd, was, now: !!ch.now });
  }
  return { rules: entries.length ? next : { ...next, rev: rules?.rev || 0 }, entries };
}

/** Changes that need a reason: turning on a write command (for a role or a kind) — «Дать роли X право на Y?». */
export const needReason = (changes, scopeOf) => changes.filter((ch) => ch.now && scopeOf(ch.cmd) === "write");

/** The log after a write: new lines on top, an undo marks the original line, the tail is trimmed. */
export function appendLog(log, entries) {
  const undone = new Set(entries.map((e) => e.undo_of).filter(Boolean));
  const old = (Array.isArray(log) ? log : []).map((e) => (undone.has(e.id) ? { ...e, undone: true } : e));
  return [...[...entries].reverse(), ...old].slice(0, ACCESS_LOG_MAX);
}
