// Team → Commands → rights matrix (formerly «Access»): which role may call which MCP tool, and the toggles of that right. The table
// keeps no list of rights of its own: it asks the same function visible() the MCP server (mcp-server.mjs) uses to pick tools in
// tools/list and to refuse in tools/call. A right is made of three layers: the COMMANDS registry (read — everyone, write — except
// paused roles, scope admin — only Tyoma through OAuth), the role's right by token (rightOf, mcp-tokens.mjs) and Tyoma's edits
// (shared/access.mjs: role kind and a per-role exception). The edits live in the admin store and are written only from here, from
// Tyoma's session under the password: there is deliberately no registry command for it — a role must not be able to grant rights to
// itself. Inside a command there are also rules by role kind (accepting a task — a boss, hiring — Tyoma): RIGHTS
// (functions/_lib/labels.mjs) gives them in words, the page shows them as a legend.
import { COMMANDS } from "./commands.mjs";
import { OWNER, rightOf } from "./mcp-tokens.mjs";
import { hired, isFull } from "../../shared/org.mjs";
import { RIGHTS, KIND_WORDS } from "./labels.mjs";
import {
  ACCESS_KINDS,
  cleanRules,
  allows,
  kindAllows,
  isException,
  applyChanges,
  needReason,
  appendLog,
} from "../../shared/access.mjs";
import { decide, ACTIONS } from "../../shared/grants.mjs";
import { esc, href, when } from "./html.mjs";
import { roleHref } from "./nav.mjs";
import { look, av, chip } from "./tchip.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const NAMES = COMMANDS.map((c) => c.name);
const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));

/** A right by registry and sign-in, without Tyoma's edits: read — everyone; write — the write right; scope admin — only the owner through OAuth. */
export const byScope = (c, who) =>
  c.scope === "read" ||
  (who?.right === "write" && c.scope === "write") ||
  ((who?.admin === true || isFull(who)) && who.right === "write" && c.scope === "admin");
/** What the caller sees: the registry right and Tyoma's edits for its role (who.access; edits do not affect the owner). */
const ADMIN_COMMANDS = COMMANDS.filter((c) => c.scope === "admin").map((c) => c.name);
/** A permission Tyoma granted beyond the defaults (shared/grants.mjs): a registry command with an action of the same name.
 *  Forbidden, pause and Tyoma's explicit ban for this role win over a grant; the scope is checked at the point of execution in the go worker. */
export const grantedCommand = (who, c) => {
  const action = c.grant || c.name;
  return (
    !!ACTIONS[action] &&
    (who?.grants || []).some((g) => g.action === action) &&
    decide({ role: who, action, scope: "all", grants: who.grants, rules: who.access, adminCommands: ADMIN_COMMANDS }).ok
  );
};
/** The public entry (/mcp/collab, task 883): no token, so no role — it sees the commands with scope "public" and nothing else; no signed-in caller sees them. */
export const PUBLIC = Object.freeze({ id: null, name: "public", kind: "public", public: true, right: "public" });
export const visible = (who) =>
  who?.public
    ? COMMANDS.filter((c) => c.scope === "public")
    : COMMANDS.filter((c) => byScope(c, who) && (isFull(who) || allows(who?.access, who, c) || grantedCommand(who, c)));

/** Who stands behind a staff role for the MCP server — as sign-in builds it (mcp-tokens.mjs): the owner with the admin flag, a role with the rightOf right. */
export const whoOfRole = (role, rules = null) =>
  role?.kind === "owner"
    ? { ...OWNER, admin: true }
    : { id: role.id, name: role.name, kind: role.kind, state: role.state, right: rightOf(role), access: rules };

// ---------- edits store ----------

const RULES_KEY = "access:rules",
  LOG_KEY = "access:log";
const TTL = 30_000;
let cached = null; // { until, rules } — edits live in the isolate for half a minute, so the store is not read on every MCP message
/** Drop the isolate's copy of the edits (after a write and in tests). */
export const forgetAccess = () => {
  cached = null;
};

/**
 * Rights edits from the admin store. No store or record — no edits. The store did not answer — the last read copy applies; none
 * either — { locked: true }: roles only read for that time (refusing a write is better than a right Tyoma removed).
 */
export async function loadAccess(env, { fresh = false } = {}) {
  if (!env?.ADMIN_KV) return cleanRules(null);
  if (!fresh && cached && Date.now() < cached.until) return cached.rules;
  try {
    const rules = cleanRules(await env.ADMIN_KV.get(RULES_KEY, "json"), NAMES);
    cached = { until: Date.now() + TTL, rules };
    return rules;
  } catch (e) {
    console.warn(`доступы: правки прав не прочитаны (${e?.message || e})`);
    return cached?.rules || { locked: true, rev: 0, roles: {}, kinds: {} };
  }
}
/** The edits log: newest first. Not read — an empty list with a mark. */
export async function readAccessLog(env) {
  try {
    const log = await env?.ADMIN_KV?.get(LOG_KEY, "json");
    return { log: Array.isArray(log) ? log : [], ok: true };
  } catch {
    return { log: [], ok: false };
  }
}
async function store(env, rules, entries) {
  const { log } = await readAccessLog(env);
  await env.ADMIN_KV.put(RULES_KEY, JSON.stringify(rules));
  await env.ADMIN_KV.put(LOG_KEY, JSON.stringify(appendLog(log, entries)));
  cached = { until: Date.now() + TTL, rules };
}

// ---------- model ----------

// the names of the groups are read when the model is built: the language of the request
const SCOPES = [
  ["read", "access.scopeGroupRead"],
  ["write", "access.scopeGroupWrite"],
  ["admin", "access.scopeGroupAdmin"],
];
const KIND_ORDER = { owner: 0, ceo: 1, lead: 2, worker: 3, controller: 4, service: 5 };
/** [id, name]: the name is read each time it is asked for (the language of the request). */
const named = (id, key) => Object.defineProperty([id], 1, { enumerable: true, get: () => t(key) });
/** Row sets of the matrix: differences are open, the rest collapsed. */
export const SETS = [
  named("diff", "access.setDiff"),
  named("same", "access.setSame"),
  named("owner", "access.setOwner"),
];

/**
 * The access matrix: columns — Tyoma and the hired agents (by department from the database, the lead first in a department), rows —
 * MCP tools. cells[j] — the cell of column j: can — whether the role may call the tool, exactly as the server decides; lock — why the
 * cell cannot be toggled ("owner" — Tyoma can do everything, "tema" — a Tyoma-only command, "pause" — the role is paused); exc — an
 * exception that differs from the role kind. kinds — role kinds present among the columns, with their shared toggle. Humans without
 * a token have no column.
 */
export function accessModel({ roles = [], departments = [], rules = null } = {}) {
  const order = new Map((departments || []).map((d, i) => [d.id, i]));
  const deptName = new Map((departments || []).map((d) => [d.id, d.name]));
  const owner = (roles || []).find((r) => r.kind === "owner") || OWNER;
  const agents = (roles || [])
    .filter((r) => r.kind !== "owner" && r.mode !== "human" && hired(r))
    .sort(
      (a, b) =>
        (order.get(a.dept) ?? 99) - (order.get(b.dept) ?? 99) ||
        (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) ||
        String(a.name).localeCompare(String(b.name), "ru"),
    );
  const cols = [
    { ...owner, name: t("access.ownerName"), dept_name: "" },
    ...agents.map((r) => ({ ...r, dept_name: deptName.get(r.dept) || "" })),
  ];
  const sees = cols.map((r) => new Set(visible(whoOfRole(r, rules)).map((c) => c.name)));
  const kinds = ACCESS_KINDS.filter((k) => agents.some((r) => r.kind === k)).map((k) => ({
    id: k,
    label: KIND_WORDS[k],
    n: agents.filter((r) => r.kind === k).length,
  }));
  const rows = COMMANDS.filter((c) => c.scope !== "public").map((c) => {
    const cells = cols.map((r, j) => {
      const lock =
        r.kind === "owner" || (r.kind === "ceo" && r.state === "active")
          ? "owner"
          : c.scope === "admin"
            ? "tema"
            : c.scope === "write" && r.state === "paused"
              ? "pause"
              : null;
      return { can: sees[j].has(c.name), lock, exc: !lock && isException(rules, r, c.name) };
    });
    const kindCells = kinds.map((k) => kindAllows(rules, k.id, c.name));
    const set =
      c.scope === "admin" ? "owner" : cells.every((x) => x.lock || x.can) && kindCells.every(Boolean) ? "same" : "diff";
    return { name: c.name, title: c.title || "", scope: c.scope, set, cells, kindCells };
  });
  const groups = SCOPES.map(([scope, key]) => ({
    scope,
    label: t(key),
    tools: rows
      .filter((r) => r.scope === scope)
      .map((r) => ({ name: r.name, title: r.title, can: r.cells.map((x) => x.can) })),
  })).filter((g) => g.tools.length);
  return {
    cols,
    kinds,
    rows,
    groups,
    tools: rows.length,
    counts: sees.map((s) => s.size),
    rev: rules?.rev || 0,
    locked: !!rules?.locked,
  };
}

/** Which cells the page showed as toggles: row sets (shown) and one column (only: "r:<id>" | "k:<kind>") or all. */
export function shownCells(m, { shown = ["diff"], only = "" } = {}) {
  const out = [];
  for (const row of m.rows) {
    if (row.set === "owner" || !shown.includes(row.set)) continue;
    m.kinds.forEach((k, i) => {
      if (!only || only === `k:${k.id}`)
        out.push({ key: `k:${k.id}:${row.name}`, level: "kind", id: k.id, cmd: row.name, was: row.kindCells[i] });
    });
    m.cols.forEach((r, j) => {
      if (!row.cells[j].lock && (!only || only === `r:${r.id}`))
        out.push({ key: `r:${r.id}:${row.name}`, level: "role", id: r.id, cmd: row.name, was: row.cells[j].can });
    });
  }
  return out;
}

// ---------- writing ----------

const cleanReason = (s) =>
  String(s || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);

/**
 * Save what is checked on the page. form — FormData of the matrix form: rev (the edits version the page was opened with), shown and
 * only (what was shown), c — checked cells, reason. Only what differs from what was shown changes; turning on a write command
 * requires a reason. Returns { ok, text }.
 */
export async function saveAccess({ env, form, roles = [], departments = [], by = "Тёма", now = new Date() }) {
  if (!env?.ADMIN_KV) return { ok: false, text: t("access.noStoreSave") };
  const rules = await loadAccess(env, { fresh: true });
  if (rules.locked) return { ok: false, text: t("access.lockedSave") };
  if (String(form.get("rev") ?? "") !== String(rules.rev)) return { ok: false, text: t("access.staleRev") };
  const m = accessModel({ roles, departments, rules });
  const shown = String(form.get("shown") || "diff")
    .split(",")
    .filter((s) => SETS.some(([id]) => id === s));
  const checked = new Set(form.getAll("c").map(String));
  const changes = shownCells(m, { shown, only: String(form.get("col") || "") })
    .filter((x) => checked.has(x.key) !== x.was)
    .map((x) => ({ level: x.level, id: x.id, cmd: x.cmd, now: !x.was }));
  if (!changes.length) return { ok: true, text: t("access.noChanges") };
  const reason = cleanReason(form.get("reason"));
  const ask = needReason(changes, (cmd) => BY_NAME.get(cmd)?.scope);
  if (ask.length && reason.length < 3) {
    const list = ask
      .slice(0, 3)
      .map((ch) => t("access.needReasonItem", { cmd: ch.cmd, name: nameOf(m, ch) }))
      .join(", ");
    return {
      ok: false,
      text: t("access.needReason", {
        list: ask.length > 3 ? t("access.needReasonMore", { list, count: ask.length - 3 }) : list,
      }),
    };
  }
  const kindOf = (id) => roles.find((r) => r.id === id)?.kind || null;
  const res = applyChanges(rules, changes, { kindOf, by, at: now.toISOString(), reason });
  if (!res.entries.length) return { ok: true, text: t("access.noChanges") };
  await store(env, res.rules, res.entries);
  return { ok: true, text: t("access.saved", { n: res.entries.length }) };
}

/** Roll back a log line with one press: the cell returns to «before», a new line referring to the original goes into the log. */
export async function undoAccess({ env, id, roles = [], by = "Тёма", now = new Date() }) {
  if (!env?.ADMIN_KV) return { ok: false, text: t("access.noStore") };
  const [rules, { log }] = await Promise.all([loadAccess(env, { fresh: true }), readAccessLog(env)]);
  if (rules.locked) return { ok: false, text: t("access.lockedUndo") };
  const e = log.find((x) => x.id === String(id));
  if (!e) return { ok: false, text: t("access.noLogLine") };
  if (e.undone) return { ok: false, text: t("access.alreadyUndone") };
  const res = applyChanges(rules, [{ level: e.level, id: e.target, cmd: e.cmd, now: e.was }], {
    kindOf: (rid) => roles.find((r) => r.id === rid)?.kind || null,
    by,
    at: now.toISOString(),
    reason: `откат правки от ${dm(e.at)}`,
    undoOf: e.id,
  });
  if (!res.entries.length) return { ok: true, text: t("access.nothingToUndo") };
  await store(env, res.rules, res.entries);
  const name =
    e.level === "kind" ? KIND_WORDS[e.target] || e.target : roles.find((r) => r.id === e.target)?.name || e.target;
  return {
    ok: true,
    text: e.was ? t("access.undoneCan", { cmd: e.cmd, name }) : t("access.undoneCannot", { cmd: e.cmd, name }),
  };
}

// ---------- markup ----------

const dm = when; // one date format: html.mjs
const nameOf = (m, ch) =>
  ch.level === "kind" ? KIND_WORDS[ch.id] || ch.id : m.cols.find((r) => r.id === ch.id)?.name || ch.id;
const SCOPE_WORD = { read: "access.scopeRead", write: "access.scopeWrite", admin: "access.onlyTema" };
const scopeWord = (scope) => (Object.hasOwn(SCOPE_WORD, scope) ? t(SCOPE_WORD[scope]) : undefined);

/** Departments of consecutive columns: [name, how many columns] — for the header row above the names. */
function deptSpans(cols) {
  const out = [];
  for (const c of cols) {
    const last = out[out.length - 1];
    if (last && last[0] === c.dept_name) last[1]++;
    else out.push([c.dept_name, 1]);
  }
  return out;
}

const pageUrl = ({ open = [], col = "" } = {}) => {
  const q = new URLSearchParams();
  if (open.length) q.set("open", open.join(","));
  if (col) q.set("col", col);
  const s = q.toString();
  return `${href("team.commands.access")}${s ? `?${s}` : ""}`;
};

/** A toggle cell: a checkbox labelled «role · command» (the state is read from the checkbox itself: checked — allowed). */
const box = (key, on, label, extra = "") =>
  `<input type="checkbox" name="c" value="${esc(key)}"${on ? " checked" : ""} aria-label="${esc(label)}"${extra}>`;
/** A locked cell: [class, word in the cell, why] — read when the matrix is drawn. */
const lockOf = (lock) =>
  ({
    owner: ["ac-on", t("access.lockOwnerWord"), t("access.lockOwner")],
    tema: ["ac-lock", "", t("access.lockTema")],
    pause: ["ac-pause", "", t("access.lockPause")],
  })[lock];

/**
 * Markup of the matrix. open — which collapsed row sets are expanded ("same", "owner"); only — one column ("r:<id>" | "k:<kind>"):
 * so the matrix becomes a list for one role (on a phone — the only view); log — the edits log.
 */
export function accessBody({ m, error = "", open = [], only = "", log = [], logOk = true, base = "/admin/dashboard" }) {
  const agents = m.cols.filter((c) => c.kind !== "owner");
  const one = only
    ? only.startsWith("k:")
      ? m.kinds.find((k) => `k:${k.id}` === only)
      : agents.find((r) => `r:${r.id}` === only)
    : null;
  const sel = one ? only : "";
  const showKind = (k) => !sel || sel === `k:${k.id}`,
    showRole = (r) => !sel || sel === `r:${r.id}`;
  const cols = m.cols.map((c, j) => ({ c, j })).filter(({ c }) => (c.kind === "owner" ? !sel : showRole(c)));
  const kinds = m.kinds.map((k, i) => ({ k, i })).filter(({ k }) => showKind(k));
  const span = 1 + kinds.length + cols.length;
  const paused = agents.filter((c) => c.state === "paused");
  const diffs = m.rows.filter((r) => r.set === "diff").length;
  const intro = `<p class="muted ac-intro">${t("access.intro", { paused: paused.length ? ` ${t("access.introPaused", { names: paused.map((c) => esc(c.name)).join(", ") })}` : "" })}</p>`;
  // column choice: on a large screen — a list, on a phone — role chips (the matrix does not fit there)
  const opt = (v, label) => `<option value="${esc(v)}"${sel === v ? " selected" : ""}>${esc(label)}</option>`;
  const picker = `<form method="get" action="${href("team.commands.access")}" class="ac-pick">${open.length ? `<input type="hidden" name="open" value="${esc(open.join(","))}">` : ""}<label class="fld"><span>${t("access.show")}</span><select name="col" data-ac-pick><option value="">${t("access.allRoles")}</option><optgroup label="${t("access.kindsGroup")}">${m.kinds.map((k) => opt(`k:${k.id}`, `${k.label} · ${k.n}`)).join("")}</optgroup><optgroup label="${t("access.rolesGroup")}">${agents.map((r) => opt(`r:${r.id}`, r.name)).join("")}</optgroup></select></label><button type="submit" class="ghost">${t("access.show")}</button></form>`;
  const find = `<label class="fld ac-find"><span>${t("access.filter")}</span><input type="search" data-ac-find placeholder="${t("access.filterPlaceholder")}" autocomplete="off" spellcheck="false"></label>`;
  const chips = sel
    ? ""
    : `<nav class="ac-roles m-only" aria-label="${t("access.pickRole")}"><p class="muted">${t("access.phoneHint")}</p><div>${agents.map((r) => chip(look(r), r.name, { tag: "a", attrs: ` href="${pageUrl({ open, col: `r:${r.id}` })}"` })).join("")}</div><p class="muted">${t("access.phoneKinds")}</p><div>${m.kinds.map((k) => `<a class="chip" href="${pageUrl({ open, col: `k:${k.id}` })}">${esc(k.label)} · ${k.n}</a>`).join("")}</div></nav>`;

  // header: departments, names (avatar and name), how many it may
  const depts = sel
    ? ""
    : `<tr class="ac-dept"><th class="ac-tool"></th>${kinds.length ? `<th colspan="${kinds.length}">${t("access.kindsHead")}</th>` : ""}${deptSpans(
        cols.map((x) => x.c),
      )
        .map(([name, n]) => `<th colspan="${n}">${esc(name)}</th>`)
        .join("")}</tr>`;
  const kindHead = (k) =>
    `<th scope="col" class="ac-kind" title="${t("access.kindTitle", { kind: esc(k.label), n: k.n })}"><span class="ac-vn">${esc(k.label)}</span></th>`;
  const roleHead = (c, j) => {
    const title = `${c.name}${c.kind !== "owner" ? ` · ${KIND_WORDS[c.kind] || c.kind}` : ""}${c.state === "paused" ? ` · ${t("access.paused")}` : ""}${c.has_token === false && c.kind !== "owner" ? ` · ${t("access.noKey")}` : ""} · ${t("access.canOf", { count: m.counts[j], total: m.tools })}`;
    const inner = `${av(look(c), "xs")}<span class="ac-vn">${esc(c.name)}</span>`;
    return `<th scope="col" title="${esc(title)}"${c.state === "paused" ? ' class="ac-paused"' : ""}>${c.kind === "owner" ? `<span class="ac-h">${inner}</span>` : `<a class="ac-h" href="${roleHref(c.id, { tab: "org" })}">${inner}</a>`}</th>`;
  };
  const names = `<tr class="ac-names"><th scope="col" class="ac-tool">${t("access.commandHead")}</th>${kinds.map(({ k }) => kindHead(k)).join("")}${cols.map(({ c, j }) => roleHead(c, j)).join("")}</tr>`;
  // «may, of N»: data-rest — how many «yes» are outside the page's checkboxes (locks and collapsed rows), the script adds the checked ones
  const shown = ["diff", ...open.filter((s) => s === "same")];
  const rest = (j) => m.rows.filter((r) => r.cells[j].can && (r.cells[j].lock || !shown.includes(r.set))).length;
  const counts = `<tr class="ac-count"><th scope="row" class="ac-tool">${t("access.canOfHead", { total: m.tools })}</th>${kinds.map(() => "<td></td>").join("")}${cols.map(({ j }) => `<td data-rest="${rest(j)}">${m.counts[j]}</td>`).join("")}</tr>`;

  const rowHtml = (row) =>
    `<tr data-ac-row="${esc(`${row.name} ${row.title}`.toLowerCase())}"><th scope="row" class="ac-tool"><code>${esc(row.name)}</code><small>${esc(row.title)} · ${scopeWord(row.scope)}</small></th>${kinds.map(({ k, i }) => (row.set === "owner" ? `<td class="ac-lock" title="${lockOf("tema")[2]}"><span class="sr-only">${t("access.onlyTema")}</span></td>` : `<td class="ac-k">${box(`k:${k.id}:${row.name}`, row.kindCells[i], `${k.label} · ${row.name}`, ` data-kind="${k.id}" data-scope="${row.scope}"`)}</td>`)).join("")}${cols
      .map(({ c, j }) => {
        const x = row.cells[j];
        if (x.lock) {
          const [cls, word, why] = lockOf(x.lock);
          return `<td class="${cls}" title="${esc(`${c.name} · ${row.name}: ${why}`)}">${word || `<span class="sr-only">${esc(why)}</span>`}</td>`;
        }
        return `<td class="ac-c${x.exc ? " ac-x" : ""}"${x.exc ? ` title="${t("access.exceptionTitle")}"` : ""}>${box(`r:${c.id}:${row.name}`, x.can, `${c.name} · ${row.name}`, ` data-of="${esc(c.kind)}" data-scope="${row.scope}"${x.exc ? " data-exc" : ""}`)}</td>`;
      })
      .join("")}</tr>`;
  const bodyOf = (set, label) => {
    const rows = m.rows.filter((r) => r.set === set),
      isOpen = set === "diff" || open.includes(set);
    const toggle =
      set === "diff"
        ? ""
        : ` · <a href="${pageUrl({ open: isOpen ? open.filter((s) => s !== set) : [...open, set], col: sel })}#ac-${set}">${isOpen ? t("access.collapse") : t("access.expand")}</a>`;
    const head = `<tr class="ac-group" id="ac-${set}"><th colspan="${span}" scope="rowgroup">${esc(label)} · ${rows.length}${toggle}</th></tr>`;
    const empty =
      set === "diff" && !rows.length
        ? `<tr><td colspan="${span}" class="ac-none">${t("access.noDiffRow")}</td></tr>`
        : "";
    return `<tbody data-set="${set}">${head}${empty}${isOpen ? rows.map(rowHtml).join("") : ""}</tbody>`;
  };
  const table = `<div class="${sel ? "" : "scroll wide "}ac-wrap" tabindex="0" role="region" aria-label="${t("access.matrixLabel")}"><table class="ac-table${sel ? " one" : ""}" data-ac-grid><thead>${depts}${names}${counts}</thead>${SETS.map(([set, label]) => bodyOf(set, label)).join("")}</table></div>`;
  const bar = `<div class="savebar" hidden><span class="what" role="status">${t("access.unsaved")}</span><p class="ac-ask" data-ac-ask hidden></p><label class="fld ac-reason"><span>${t("access.reason")}</span><input name="reason" maxlength="300" placeholder="${t("access.reasonPlaceholder")}" data-ac-reason></label><button type="reset" class="ghost">${t("access.cancel")}</button><button type="submit">${t("access.save")}</button></div><noscript><label class="fld"><span>${t("access.reasonNoscript")}</span><input name="reason" maxlength="300"></label><button type="submit">${t("access.save")}</button></noscript>`;
  // no differences and nothing expanded — an empty matrix is not drawn: one phrase and a «show» button
  const nothing = !diffs && !sel && !open.length && !m.locked;
  const quiet = `<div class="empty"><b>${t("access.noDiff")}</b><span>${t("access.noDiffText")}</span><br><a class="btn ghost" href="${pageUrl({ open: ["same"], col: sel })}#ac-same">${t("access.showMatrix")}</a></div>`;
  const form = nothing
    ? quiet
    : m.locked
      ? `<div class="alert bad" role="alert"><b>${t("access.lockedTitle")}</b><p>${t("access.lockedText")}</p></div>${table}`
      : `<form method="post" action="${base}/access/save" data-guard data-ac class="ac-form"><input type="hidden" name="rev" value="${m.rev}"><input type="hidden" name="shown" value="${shown.join(",")}"><input type="hidden" name="col" value="${esc(sel)}">${table}${bar}</form>`;
  const head = one
    ? `<p class="ac-one"><a class="back" href="${pageUrl({ open })}">${t("access.backAll")}</a> ${sel.startsWith("k:") ? `<span class="chip">${t("access.kindChip", { kind: esc(one.label) })} · ${one.n}</span>` : chip(look(one), one.name, { tag: "a", size: "md", attrs: ` href="${roleHref(one.id)}"` })}</p>`
    : "";

  // the edits log: who, when, which right, before and after; a line can be rolled back
  const target = (e) =>
    e.level === "kind"
      ? `<span class="chip">${t("access.kindChip", { kind: esc(KIND_WORDS[e.target] || e.target) })}</span>`
      : (() => {
          const r = m.cols.find((c) => c.id === e.target);
          return r
            ? chip(look(r), r.name, { tag: "a", attrs: ` href="${roleHref(r.id)}"` })
            : `<span class="chip">${esc(e.target)}</span>`;
        })();
  const word = (v) => (v ? t("access.can") : t("access.cannot"));
  const logRows = log
    .slice(0, 30)
    .map(
      (e) =>
        `<li${e.undone ? ' class="undone"' : ""}><span class="mono">${esc(dm(e.at))}</span> · ${esc(e.by || t("access.ownerName"))} · ${target(e)} · <code>${esc(e.cmd)}</code>: ${word(e.was)} → <b>${word(e.now)}</b>${e.reason ? ` · <span class="muted">${esc(e.reason)}</span>` : ""}${e.undone ? ` · <span class="muted">${t("access.undoneMark")}</span>` : e.undo_of ? "" : `<form method="post" action="${base}/access/undo"><input type="hidden" name="id" value="${esc(e.id)}"><button type="submit" class="ghost">${t("access.undo")}</button></form>`}</li>`,
    )
    .join("");
  const journal = `<section class="card" aria-label="${t("access.logLabel")}"><h2>${t("access.log")}</h2>${!logOk ? `<p class="muted">${t("access.logUnread")}</p>` : log.length ? `<ol class="ac-log">${logRows}</ol>${log.length > 30 ? `<p class="muted">${t("access.logShown", { shown: 30, total: log.length })}</p>` : ""}` : `<p class="muted">${t("access.logEmpty")}</p>`}</section>`;
  const legend = `<dl class="ac-legend">${Object.entries(RIGHTS)
    .map(([kind, text]) => `<dt>${esc(kind)}</dt><dd>${esc(text)}</dd>`)
    .join("")}</dl>`;
  return `${error ? `<p class="msg">${esc(error)}</p>` : ""}${intro}${head}
<div class="ac-bar${sel ? "" : " m-hide"}">${nothing ? "" : find}${picker}</div>${chips}
<section class="card ac-card${sel ? "" : " m-hide"}" aria-label="${t("access.cardLabel")}">${form}<p class="muted ac-key"><span class="ac-dot" aria-hidden="true"></span> ${t("access.keyException")} · <span class="ac-lock" aria-hidden="true"></span> ${t("access.onlyTema")} · <span class="ac-pause" aria-hidden="true"></span> ${t("access.keyPause")} · ${t("access.keyDiffs", { count: diffs })} · ${t("access.keyHint")}</p></section>
${journal}
<section class="card" aria-label="${t("access.rights")}"><h2>${t("access.rights")}</h2><p class="muted">${t("access.rightsText")}</p>${legend}</section>`;
}
