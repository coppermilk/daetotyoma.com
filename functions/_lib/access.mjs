// «Команда» → «Команды» → «Матрица прав» (бывш. «Доступы»): кто из ролей какой инструмент MCP может вызвать и переключатели этого права (просьба Тёмы 29.11.2026,
// задача №272; переключатели — этап 6в плана рефакторинга админки, решение 01.12.2026). Таблица не держит своего списка прав: она
// спрашивает ту же функцию visible(), которой сервер MCP (mcp-server.mjs) отбирает инструменты в tools/list и отказывает в
// tools/call. Право складывается из трёх слоёв: реестр COMMANDS (чтение — все, запись — кроме ролей на паузе, scope admin — только
// Тёма через OAuth), право роли по токену (rightOf, mcp-tokens.mjs) и правки Тёмы (shared/access.mjs: вид ролей и исключение роли).
// Правки лежат в хранилище админки и пишутся только отсюда, из сессии Тёмы под паролем: команды реестра для этого нет нарочно —
// роль не должна уметь выдать права себе. Внутри команды есть и правила по виду роли (принять задачу — руководитель, нанять — Тёма):
// их словами даёт RIGHTS (functions/_lib/labels.mjs), страница показывает их легендой.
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

/** Право по реестру и по входу, без правок Тёмы: чтение — все; запись — право write; scope admin — только владелец через OAuth. */
export const byScope = (c, who) =>
  c.scope === "read" ||
  (who?.right === "write" && c.scope === "write") ||
  ((who?.admin === true || isFull(who)) && who.right === "write" && c.scope === "admin");
/** Что видит вызывающий: право по реестру и правки Тёмы для его роли (who.access; владельца правки не касаются). */
const ADMIN_COMMANDS = COMMANDS.filter((c) => c.scope === "admin").map((c) => c.name);
/** Разрешение, выданное Тёмой сверх прав по умолчанию (эпик №496, shared/grants.mjs): команда реестра с действием того же имени.
 *  Запретное, пауза и явный запрет Тёмы для этой роли сильнее выданного; область проверяет точка исполнения в воркере go. */
export const grantedCommand = (who, c) => {
  const action = c.grant || c.name;
  return (
    !!ACTIONS[action] &&
    (who?.grants || []).some((g) => g.action === action) &&
    decide({ role: who, action, scope: "all", grants: who.grants, rules: who.access, adminCommands: ADMIN_COMMANDS }).ok
  );
};
export const visible = (who) =>
  COMMANDS.filter((c) => byScope(c, who) && (isFull(who) || allows(who?.access, who, c) || grantedCommand(who, c)));

/** Кто за ролью штата для сервера MCP — как его собирает вход (mcp-tokens.mjs): владелец — с флагом admin, роль — с правом rightOf. */
export const whoOfRole = (role, rules = null) =>
  role?.kind === "owner"
    ? { ...OWNER, admin: true }
    : { id: role.id, name: role.name, kind: role.kind, state: role.state, right: rightOf(role), access: rules };

// ---------- хранилище правок ----------

const RULES_KEY = "access:rules",
  LOG_KEY = "access:log";
const TTL = 30_000;
let cached = null; // { until, rules } — правки живут в изоляте полминуты, чтобы не читать хранилище на каждое сообщение MCP
/** Сбросить копию правок в изоляте (после записи и в тестах). */
export const forgetAccess = () => {
  cached = null;
};

/**
 * Правки прав из хранилища админки. Нет хранилища или записи — правок нет. Хранилище не ответило — действует последняя прочитанная
 * копия; нет и её — { locked: true }: роли на это время только читают (отказ в записи лучше, чем снятое Тёмой право).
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
/** Журнал правок: новые сверху. Не прочитался — пустой список с пометкой. */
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

// ---------- модель ----------

// the names of the groups are read when the model is built: the language of the request
const SCOPES = [
  ["read", "access.scopeGroupRead"],
  ["write", "access.scopeGroupWrite"],
  ["admin", "access.scopeGroupAdmin"],
];
const KIND_ORDER = { owner: 0, ceo: 1, lead: 2, worker: 3, controller: 4, service: 5 };
/** [id, name]: the name is read each time it is asked for (the language of the request). */
const named = (id, key) => Object.defineProperty([id], 1, { enumerable: true, get: () => t(key) });
/** Наборы строк матрицы: различия открыты, остальное свёрнуто. */
export const SETS = [
  named("diff", "access.setDiff"),
  named("same", "access.setSame"),
  named("owner", "access.setOwner"),
];

/**
 * Матрица доступов: колонки — Тёма и нанятые агенты (по отделам из базы, в отделе руководитель первым), строки — инструменты MCP.
 * cells[j] — клетка колонки j: can — может ли роль вызвать инструмент, ровно как решит сервер; lock — почему клетку нельзя
 * переключить ("owner" — Тёма может всё, "tema" — команда только Тёмы, "pause" — роль на паузе); exc — исключение, которое
 * расходится с видом роли. kinds — виды ролей, что есть среди колонок, с их общим переключателем. Людей без токена в колонках нет.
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
  const rows = COMMANDS.map((c) => {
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
    tools: COMMANDS.length,
    counts: sees.map((s) => s.size),
    rev: rules?.rev || 0,
    locked: !!rules?.locked,
  };
}

/** Какие клетки страница показала переключателями: наборы строк (shown) и одна колонка (only: "r:<id>" | "k:<вид>") или все. */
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

// ---------- запись ----------

const cleanReason = (s) =>
  String(s || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);

/**
 * Сохранить отмеченное на странице. form — FormData формы матрицы: rev (с какой версией правок страница открыта), shown и only
 * (что было показано), c — отмеченные клетки, reason. Меняется только то, что отличается от показанного; включение команды записи
 * требует причины. Возвращает { ok, text }.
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

/** Откатить строку журнала одним нажатием: клетка возвращается к «было», в журнал ложится новая строка со ссылкой на исходную. */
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

// ---------- разметка ----------

const dm = when; // один формат даты: html.mjs
const nameOf = (m, ch) =>
  ch.level === "kind" ? KIND_WORDS[ch.id] || ch.id : m.cols.find((r) => r.id === ch.id)?.name || ch.id;
const SCOPE_WORD = { read: "access.scopeRead", write: "access.scopeWrite", admin: "access.onlyTema" };
const scopeWord = (scope) => (Object.hasOwn(SCOPE_WORD, scope) ? t(SCOPE_WORD[scope]) : undefined);

/** Отделы колонок подряд: [название, сколько колонок] — для строки заголовка над именами. */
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

/** Клетка-переключатель: флажок с подписью «роль · команда» (состояние читается из самого флажка: отмечен — разрешено). */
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
 * Разметка «Доступов». open — какие свёрнутые наборы строк раскрыты ("same", "owner"); only — одна колонка ("r:<id>" | "k:<вид>"):
 * так матрица становится списком по роли (на телефоне — единственный вид); log — журнал правок.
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
  // выбор колонки: на большом экране — список, на телефоне — чипы ролей (матрица там не помещается)
  const opt = (v, label) => `<option value="${esc(v)}"${sel === v ? " selected" : ""}>${esc(label)}</option>`;
  const picker = `<form method="get" action="${href("team.commands.access")}" class="ac-pick">${open.length ? `<input type="hidden" name="open" value="${esc(open.join(","))}">` : ""}<label class="fld"><span>${t("access.show")}</span><select name="col" data-ac-pick><option value="">${t("access.allRoles")}</option><optgroup label="${t("access.kindsGroup")}">${m.kinds.map((k) => opt(`k:${k.id}`, `${k.label} · ${k.n}`)).join("")}</optgroup><optgroup label="${t("access.rolesGroup")}">${agents.map((r) => opt(`r:${r.id}`, r.name)).join("")}</optgroup></select></label><button type="submit" class="ghost">${t("access.show")}</button></form>`;
  const find = `<label class="fld ac-find"><span>${t("access.filter")}</span><input type="search" data-ac-find placeholder="${t("access.filterPlaceholder")}" autocomplete="off" spellcheck="false"></label>`;
  const chips = sel
    ? ""
    : `<nav class="ac-roles m-only" aria-label="${t("access.pickRole")}"><p class="muted">${t("access.phoneHint")}</p><div>${agents.map((r) => chip(look(r), r.name, { tag: "a", attrs: ` href="${pageUrl({ open, col: `r:${r.id}` })}"` })).join("")}</div><p class="muted">${t("access.phoneKinds")}</p><div>${m.kinds.map((k) => `<a class="chip" href="${pageUrl({ open, col: `k:${k.id}` })}">${esc(k.label)} · ${k.n}</a>`).join("")}</div></nav>`;

  // шапка: отделы, имена (аватар и имя), сколько может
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
  // «может, из N»: data-rest — сколько «да» вне флажков страницы (замки и свёрнутые строки), скрипт прибавляет отмеченные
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
  // различий нет и ничего не раскрыто — пустую матрицу не рисуем (план упрощения, шаг 4): одна фраза и кнопка «показать»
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

  // журнал правок: кто, когда, какое право, было и стало; строку можно откатить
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
