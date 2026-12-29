// Kanban board of the «Team» page: a dark view after the Kaban sample. The data are the board's own tasks (command board,
// kind=task), there is no second store: column = task status, assignee = assignee, priority P1–P4 = level, archive = board archive.
// The pure function kanban() lays tasks out in columns and sorts them; the markup is server-side and works without scripts (buttons
// are plain forms). Priority and assignee menus, the edit window, «Undo», drag and drop, keys and refresh without reload are the
// external file public/admin/board.js: it calls the same addresses /admin/dashboard/<id>/status/<to>, /plan, /archive with
// Accept: application/json; the go worker checks the rules.
import { href, viewHref, roleHref } from "./nav.mjs";
import { esc } from "./html.mjs";
import {
  NEXT,
  STATUS_NAMES,
  STEP_LABELS,
  ARCHIVE_REASONS,
  KIND_NAMES,
  TYPE_NAMES,
  REPLY_KINDS,
  linkify,
  noteHtml,
  isReply,
  knownOf,
  noteHref,
  noteLabel,
  taskNo,
  taskHref,
  mentionList,
  LIMITS,
} from "./board.mjs";
import { av, chip as tcChip, guestLook, look, lookForAuthor } from "./tchip.mjs";
import { LEVELS, STUCK_DAYS, stalledRepeat } from "./team.mjs";
import { ceoOf } from "../../shared/org.mjs";
import { viennaDay } from "../../shared/days.mjs";
import { MODE_NAMES } from "./labels.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** Columns: task status → column. «Review» — done by the assignee and waiting for acceptance (done), «Done» — accepted (approved).
 *  A rejected task goes back to the backlog marked as returned; drop is the status a drag into the column sets.
 *  name and empty are phrases of shared/phrases/<language>/admin/kanban.mjs, read in the language of the request. */
export const COLUMNS = [
  {
    id: "backlog",
    get name() {
      return t("kanban.colBacklog");
    },
    statuses: ["open", "rejected"],
    drop: "open",
    get empty() {
      return t("kanban.emptyBacklog");
    },
  },
  {
    id: "doing",
    get name() {
      return t("kanban.colDoing");
    },
    statuses: ["doing"],
    drop: "doing",
    get empty() {
      return t("kanban.emptyDoing");
    },
  },
  {
    id: "review",
    get name() {
      return t("kanban.colReview");
    },
    statuses: ["done"],
    drop: "done",
    get empty() {
      return t("kanban.emptyReview");
    },
  },
  {
    id: "done",
    get name() {
      return t("kanban.colDone");
    },
    statuses: ["approved"],
    drop: "approved",
    get empty() {
      return t("kanban.emptyDone");
    },
  },
];
/** «Done» shows what was accepted in the last DONE_DAYS days; older goes to «Archive». */
export const DONE_DAYS = 7;
/** How many accepted tasks the «Done» column shows until «Show all» is pressed. */
/**
 * «Waits for Tyoma's acceptance» — one definition for «Today» and the board: a handed-in task (done), not archived, whose assignee
 * reports directly to the owner and is not a human — only the owner can accept or return it.
 */
export function awaitingOwner(tasks = [], roles = []) {
  const direct = new Set(
    roles
      .filter(
        (r) => r.reports_to && roles.some((o) => o.kind === "owner" && o.id === r.reports_to) && r.kind !== "human",
      )
      .map((r) => r.id),
  );
  return (tasks || []).filter((n) => n.kind === "task" && !n.archived && n.status === "done" && direct.has(n.assignee));
}
export const DONE_SHOWN = 5;
/** How many cards of a column to show at once; the rest behind «Show more» (the whole board, ?done=all). */
export const COL_SHOWN = 50;
/** Priority is the task's level: P1 urgent · P2 this week · P3 normal · P4 someday. No level — P3; a task for Tyoma without level — P2,
 *  as in the «For Tyoma» list (where «this week» is the default group). */
export const PRIORITY_LEVELS = { 1: "urgent", 2: "week", 3: "normal", 4: "someday" };
export const LEVEL_PRIORITY = { urgent: 1, week: 2, normal: 3, someday: 4 };
export const PRIORITY_NAMES = {
  get 1() {
    return t("kanban.prioUrgent");
  },
  get 2() {
    return t("kanban.prioWeek");
  },
  get 3() {
    return t("kanban.prioNormal");
  },
  get 4() {
    return t("kanban.prioSomeday");
  },
};
export const priorityOf = (n, kind = "") => LEVEL_PRIORITY[n.level] || (kind === "owner" ? 2 : 3);
/** Move buttons on a card: a subset of NEXT (the worker's transition machine) without the exceptional ones (open/doing → rejected). */
export const MOVES = {
  open: ["doing", "done"],
  rejected: ["open"],
  doing: ["open", "done"],
  done: ["approved", "rejected", "doing"],
  approved: ["open"],
};
// the same words as in the task and on «Today»: the step of STEP_LABELS in lower case, read when asked for
const MOVE_LABELS = Object.defineProperties(
  {},
  Object.fromEntries(
    Object.keys(STEP_LABELS).map((k) => [k, { get: () => STEP_LABELS[k].toLowerCase(), enumerable: true }]),
  ),
);
const BOARD_LIMIT = 140;

/** Short description — the first line of the text without «ЧТО:». */
export function titleOf(text, n = BOARD_LIMIT) {
  const s = String(text ?? "")
    .split("\n")[0]
    .replace(/^ЧТО:\s*/i, "")
    .trim();
  return [...s].length > n ? `${[...s].slice(0, n).join("")}…` : s;
}
/** Long description — everything after the first line (ЗАЧЕМ, ГОТОВО, КОГДА and so on); if the title had to be cut — the whole text. */
export function detailsOf(text, n = BOARD_LIMIT) {
  const full = String(text ?? "").trim(),
    first = full
      .split("\n")[0]
      .replace(/^ЧТО:\s*/i, "")
      .trim();
  return [...first].length > n ? full : full.split("\n").slice(1).join("\n").trim();
}

/** Title for display without the addressee at the start: «Тимлиду сайта · правка…» → «Правка…», «Тёма, 5 минут: токен» → «5 минут: токен».
 *  The assignee is visible on the card (tag) and in the filter bar anyway; the task text in the database does not change, only the
 *  display is cut. Cut only if the first word is the assignee's name in the dative («Тимлид» → «Тимлиду», «Руководитель» →
 *  «Руководителю») or an address to Tyoma, and a meaningful rest remains. */
export function shortTitle(title, { name = "", owner = false } = {}) {
  const t = String(title ?? "");
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const ok = (rest) => [...rest.trim()].length >= 8;
  if (owner) {
    const m = t.match(/^(?:для\s+)?тём[а-яё]{0,2}\s*[,·:—–-]\s*(\S[\s\S]*)$/i);
    return m && ok(m[1]) ? cap(m[1]) : t;
  }
  const m = t.match(/^([^·:]{2,48}?)\s+·\s+(\S[\s\S]*)$/);
  if (!m || !name) return t;
  const stem = (w) => String(w).toLowerCase().replace(/[ьй]$/, "");
  const head = m[1].trim().split(/\s+/)[0],
    role = String(name).trim().split(/\s+/)[0];
  return stem(role).length >= 4 && stem(head).startsWith(stem(role)) && ok(m[2]) ? cap(m[2]) : t;
}
/** Estimate in minutes («5 мин» → 5, «1,5 ч» → 90); «2 прогона» and empty — null: «~N мин на всё» is counted only if every task is estimated. */
export function estimateMinutes(est) {
  const m = String(est ?? "").match(/^\s*(\d+(?:[.,]\d+)?)\s*(мин|ч)/i);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return Math.round(/^ч/i.test(m[2]) ? n * 60 : n);
}

// ---------- assignees: name, colour, human/agent ----------
// a role's colour, initials and «online» live in tchip.mjs (one set for board, thread, staff and time); here they go into roleInfo for the board script
const isHuman = (r) => r.kind === "owner" || r.kind === "human";
/** Who does the work — by the role's mode (agent · human · together); role is the department, not a kind label. */
export const roleInfo = (r) => ({
  id: r.id,
  name: r.name,
  kind: r.mode ? MODE_NAMES[r.mode] || r.mode : isHuman(r) ? t("board.human") : t("board.agent"),
  role: r.dept_name || "",
  ...look(r),
  owner: r.kind === "owner",
  dept: r.dept || null,
});
const roleName = (roles, id) => (roles || []).find((r) => r.id === id)?.name || id || "";
/** Assignees a task can be given to: live roles except mail-only humans; the current one stays in the list even if fired. */
const assignable = (roles, current) =>
  (roles || []).filter((r) => (r.state !== "fired" && r.state !== "planned" && r.kind !== "human") || r.id === current);
/** Default assignee of a new task is ceo: it routes the task further. No ceo that can take it (fired, «planned») — empty choice.
 *  The choice can be changed. */
export const defaultAssignee = (roles) => {
  const c = ceoOf(roles);
  return c && assignable(roles, null).some((r) => r.id === c.id) ? c.id : "";
};

/** A task's assignee as a role. Old tasks (before «assignee is a role id») store a word: «админ», «Admin» — such values are matched
 *  by role id or name case-insensitively; what is not matched counts as no assignee (legacy keeps the word to show it on the card).
 *  Until the role list arrives (the worker did not answer), the value is taken as is. */
export function resolveAssignee(value, roles = []) {
  const a = String(value ?? "").trim();
  if (!a) return { id: null, legacy: "" };
  if (!roles.length) return { id: a, legacy: "" };
  const low = a.toLowerCase();
  const hit =
    roles.find((r) => r.id === a) ||
    roles.find((r) => r.id.toLowerCase() === low || String(r.name).toLowerCase() === low);
  return hit ? { id: hit.id, legacy: "" } : { id: null, legacy: a };
}

/** Due in words: overdue by N days · today · tomorrow · by DD.MM; late — overdue, soon — within three days. */
/** The day after «today» (YYYY-MM-DD): the default due of a new task. Counted from the date, not +24 hours: on a clock change day a day lasts 23 or 25 hours. */
export const tomorrowOf = (day) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
export function dueInfo(due, today, status = "open") {
  if (!due) return null;
  const n = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const [y, m, d] = due.split("-");
  const txt =
    n < 0
      ? t("kanban.overdueBy", { days: -n })
      : n === 0
        ? t("kanban.dueToday")
        : n === 1
          ? t("kanban.dueTomorrow")
          : t("kanban.dueUntil", { date: `${d}.${m}.${y}` });
  return {
    txt,
    cls: status === "approved" ? "" : n < 0 ? "late" : n <= 3 ? "soon" : "",
    late: n < 0 && status !== "approved",
  };
}

/**
 * Board tasks → kanban columns. Only tasks (kind=task) outside the archive. «Done» — accepted in the last DONE_DAYS days (the rest
 * stay on the board but are hidden; bulk archive takes them too). who — filter by assignee ('none' — no assignee).
 * Inside a column: priority, due (no due — last), number; in «Done» — newest first. State counters are over all tasks without
 * filters, column counters over the shown ones. archived — number of archived tasks (if known).
 */
export function kanban(
  tasks,
  {
    now = Date.now(),
    roles = [],
    who = "",
    dept = "",
    departments = [],
    archived = null,
    q = "",
    also = [],
    refs = null,
    scope = "",
    doneLimit = DONE_SHOWN,
    col = "",
    type = "",
  } = {},
) {
  const inDept = (id) => {
    if (!dept) return true;
    const r = roles.find((x) => x.id === id);
    return dept === "none" ? !r?.dept : r?.dept === dept;
  };
  const today = viennaDay(now),
    doneSince = new Date(now - DONE_DAYS * 86_400_000).toISOString();
  const cols = COLUMNS.map((c) => ({ ...c, cards: [] }));
  const byStatus = (s) => cols.find((c) => c.statuses.includes(s));
  const people = new Map(),
    loadBy = new Map(),
    totals = { backlog: 0, doing: 0, review: 0, done: 0 };
  let unassigned = 0,
    approvedAll = 0,
    hiddenDone = 0,
    urgent = 0;
  const typeOn = Object.hasOwn(TYPE_NAMES, type) ? type : "",
    typeCounts = Object.fromEntries(Object.keys(TYPE_NAMES).map((t) => [t, 0]));
  // Board mode: «Me» (tasks of human owners), «Agents» (everything else with an assignee), «All». A specific assignee or department
  // (who, dept) wins over the mode: that is «All» with a filter. Without the role list «Me» cannot be told — then everything.
  const mode = who || dept || !roles.length ? "all" : scope === "me" || scope === "agents" ? scope : "all";
  const owners = new Set(roles.filter((r) => r.kind === "owner").map((r) => r.id));
  const scopes = { me: 0, agents: 0, all: 0 },
    mine = {
      count: 0,
      urgent: 0,
      overdue: 0,
      minutes: 0,
      unestimated: 0,
      review: 0,
      accept: awaitingOwner(tasks, roles).length,
    };
  // epic → subtasks (task hierarchy parent_no; not the thread the task was posted in): counted over the whole board, not the filter
  const children = new Map();
  for (const n of tasks || [])
    if (n.kind === "task" && !n.archived && Number(n.parent_no) > 0) {
      const k = Number(n.parent_no);
      if (!children.has(k)) children.set(k, []);
      children.get(k).push({
        no: taskNo(n) || null,
        id: n.id,
        title: titleOf(n.text, 70),
        status: n.status || "open",
        done: n.status === "approved" || n.status === "done",
      });
    }
  for (const n of tasks || []) {
    if (n.kind !== "task" || n.archived) continue;
    const status = n.status || "open",
      col = byStatus(status);
    if (!col) continue;
    const who1 = resolveAssignee(n.assignee, roles),
      kind = roles.find((r) => r.id === who1.id)?.kind,
      priority = priorityOf(n, kind);
    totals[col.id]++;
    if (status === "approved") approvedAll++;
    else {
      if (who1.id) {
        people.set(who1.id, (people.get(who1.id) || 0) + 1);
        const l = loadBy.get(who1.id) || { backlog: 0, doing: 0, review: 0 };
        l[col.id]++;
        loadBy.set(who1.id, l);
      } else unassigned++;
      if (priority === 1) urgent++;
      scopes.all++;
      if (who1.id && owners.has(who1.id)) {
        scopes.me++;
        // «what waits for me» — only what is still to be done by oneself (not handed in for review)
        if (status === "open" || status === "doing" || status === "rejected") {
          mine.count++;
          if (priority === 1) mine.urgent++;
          if (n.due && dueInfo(n.due, today, status)?.late) mine.overdue++;
          const min = estimateMinutes(n.estimate);
          if (min == null) mine.unestimated++;
          else mine.minutes += min;
        } else if (status === "done") mine.review++;
      } else if (who1.id) scopes.agents++;
    }
    if (mode !== "all" && (mode === "me") !== !!(who1.id && owners.has(who1.id))) continue;
    if (mode === "agents" && !who1.id) continue;
    if (who === "none" ? who1.id : who && who1.id !== who) continue;
    if (dept && !inDept(who1.id)) continue;
    if (status === "approved" && String(n.updated_at || "") < doneSince) {
      hiddenDone++;
      continue;
    }
    // filter by type: chip counters are over tasks that passed the other filters; a task without type is «task»
    const tkey = Object.hasOwn(TYPE_NAMES, n.type) ? n.type : "task";
    // the type counter counts the same open tasks as the mode tab (without accepted ones)
    if (status !== "approved") typeCounts[tkey]++;
    if (typeOn && tkey !== typeOn) continue;
    const age = Math.max(0, Math.floor((now - Date.parse(n.updated_at || n.created_at)) / 86_400_000)),
      due = dueInfo(n.due, today, status);
    col.cards.push({
      id: n.id,
      no: taskNo(n) || null,
      title: titleOf(n.text),
      details: detailsOf(n.text),
      status,
      column: col.id,
      priority,
      assignee: who1.id,
      assignee_name: who1.id ? roleName(roles, who1.id) : "",
      legacy: who1.legacy,
      level: LEVELS.includes(n.level) ? n.level : null,
      due: n.due || null,
      due_text: due?.txt || "",
      due_cls: due?.cls || "",
      overdue: !!due?.late,
      // work start: before this day the task does not wake the assignee; the card shows «from DD.MM» until the day comes
      start: n.start || null,
      waits: !!(n.start && n.start > today && status === "open"),
      expect: n.expect || null,
      metric: n.metric || null,
      estimate: n.estimate || null,
      returns: n.returns || 0,
      replies: n.replies || 0,
      type: n.type || null,
      parent_no: n.parent_no || null, // type and parent: epic and defect as a chip, «part of №N» as a link
      related: Array.isArray(n.related)
        ? n.related
            .map(Number)
            .filter((x) => x > 0)
            .slice(0, 20)
        : [],
      subtasks: children.has(taskNo(n))
        ? (() => {
            const list = children.get(taskNo(n));
            return { total: list.length, done: list.filter((x) => x.done).length, list };
          })()
        : null,
      tags: Array.isArray(n.tags) ? n.tags.slice(0, 8) : [],
      human: !!n.human,
      author: n.author || "",
      age_days: age,
      // from whom: the signature the server set by role (no writing under another name); posted as a reply in a thread — the thread number
      from: n.author || (n.role ? roleName(roles, n.role) : ""),
      from_role: n.role || null,
      parent: Number(n.parent_id) > 0 ? Number(n.parent_id) : null,
      stuck: status === "doing" && age >= STUCK_DAYS,
      repeat_days: n.repeat_days || null,
      stalled: stalledRepeat(n, today),
      updated_at: n.updated_at || n.created_at,
    });
  }
  // scheduled tasks (start later than today) — after the ready ones, by start day; the rest by priority, due, number
  const byPlan = (a, b) =>
    Number(a.waits) - Number(b.waits) ||
    (a.waits ? String(a.start).localeCompare(String(b.start)) : 0) ||
    a.priority - b.priority ||
    String(a.due || "9999").localeCompare(String(b.due || "9999")) ||
    a.id - b.id;
  for (const c of cols)
    c.cards.sort(c.id === "done" ? (a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) : byPlan);
  // «Done» is a long tail of accepted tasks: show the last doneLimit, the rest behind «show all» (the column counter is full)
  for (const c of cols) {
    c.total = c.cards.length;
    c.more = 0;
  }
  const doneCol = cols.find((c) => c.id === "done");
  if (Number.isFinite(doneLimit) && doneCol.cards.length > doneLimit) {
    doneCol.more = doneCol.cards.length - doneLimit;
    doneCol.cards = doneCol.cards.slice(0, doneLimit);
  }
  // the other columns in portions of COL_SHOWN (the full board was too heavy); the column counter is full
  const cut = (c) => {
    if (c.id !== "done" && Number.isFinite(doneLimit) && c.cards.length > COL_SHOWN) {
      c.more = c.cards.length - COL_SHOWN;
      c.rest = c.cards.slice(COL_SHOWN);
      c.cards = c.cards.slice(0, COL_SHOWN);
    }
  };
  const counts = Object.fromEntries(cols.map((c) => [c.id, c.total]));
  counts.open = totals.backlog + totals.doing + totals.review;
  counts.overdue = cols.flatMap((c) => (c.id === "done" ? [] : c.cards)).filter((x) => x.overdue).length;
  counts.scheduled = cols.flatMap((c) => c.cards).filter((x) => x.waits).length;
  cols.forEach(cut);
  const list = [...people]
    .map(([id, count]) => ({
      id,
      name: roleName(roles, id),
      count,
      dept: roles.find((r) => r.id === id)?.dept || null,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
  // Agent load for the line above the board: how many tasks each one has (backlog + in progress; «Review» waits for acceptance, it is
  // not the agent's work). Counted over the whole board, mode and filters do not apply; shows live agents (not humans) and the selected role.
  const isAgent = (r) => !isHuman(r) && r.state !== "fired" && r.state !== "planned";
  const loadIds = new Set([
    ...roles.filter(isAgent).map((r) => r.id),
    ...[...loadBy.keys()].filter((id) => {
      const r = roles.find((x) => x.id === id);
      return r && !isHuman(r);
    }),
    ...(who && who !== "none" && roles.some((r) => r.id === who) ? [who] : []),
  ]);
  const load = [...loadIds]
    .map((id) => {
      const l = loadBy.get(id) || { backlog: 0, doing: 0, review: 0 };
      return { id, name: roleName(roles, id), ...l, count: l.backlog + l.doing };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
  const deptCounts = (departments || [])
    .map((d) => ({
      id: d.id,
      name: d.name,
      count: list.filter((p) => p.dept === d.id).reduce((s, p) => s + p.count, 0),
    }))
    .filter((d) => d.count);
  // search (?q=): the worker already picked the tasks; also — what else was found off the board: replies, notes, reports, archived tasks
  return {
    today,
    who,
    dept,
    scope: mode,
    type: typeOn,
    types: typeCounts,
    col: COLUMNS.some((c) => c.id === col) ? col : "",
    scopes,
    mine,
    load,
    doneAll: !Number.isFinite(doneLimit),
    depts: deptCounts,
    columns: cols,
    people: list,
    unassigned,
    counts,
    totals,
    urgent,
    archived,
    approved_all: approvedAll,
    hidden_done: hiddenDone,
    q: String(q || "").slice(0, 200),
    also: Array.isArray(also) ? also.slice(0, 50) : [],
    // numbers for links in texts: board tasks and the worker's refs — «#<id>» of a task shows as «№N», of a reply as «reply»
    known: knownOf(refs, [...(tasks || []), ...(Array.isArray(also) ? also : [])]),
  };
}

// ---------- markup ----------

/** «Rules» (formerly «Team rules») is a static build page: a mirror of the internal documents for roles (docs/TEAM.md, MCP resource
 *  team://rules), so Tyoma sees what the agents read. */
export const RULES_PATH = href("team.docs.start");
/** Titles of the pages the team board draws: «Board», «Staff» and «Rights matrix» are section pages in the admin header
 *  (functions/_lib/nav.mjs); archive and requests are views of the board. */
export const VIEW_TITLES = {
  get board() {
    return t("kanban.viewBoard");
  },
  get archive() {
    return t("kanban.viewArchive");
  },
  get tools() {
    return t("kanban.viewTools");
  },
  get staff() {
    return t("kanban.viewStaff");
  },
  get access() {
    return t("kanban.viewAccess");
  },
};
/**
 * The board view switch, one for all its views: «Me» (waits for Tyoma), «Agents», «All» are kanban modes; «Requests» and «Archive»
 * are its views at the same address (?view=). counts — numbers of the modes (none on «Requests» and «Archive»), link(id) — address of a
 * mode with the current board filters, extra — markup in the same row (the «check assignee» chip).
 */
export function viewSwitch({
  active = "board",
  scope = "",
  counts = null,
  archived = null,
  tools = null,
  link = null,
  extra = "",
} = {}) {
  const seg = (id, label, n) => {
    const cur = active === "board" && scope === id;
    return `<a class="kb-f kb-seg${cur ? " on" : ""}" href="${link ? link(id) : viewHref("board", { scope: id })}" data-scope="${id}"${cur ? ' aria-current="true"' : ""}>${label}${n != null ? ` <span class="n">${n}</span>` : ""}</a>`;
  };
  const view = (id, label) =>
    `<a class="kb-seg kb-view${active === id ? " on" : ""}" href="${viewHref(id)}"${active === id ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<div class="kb-scope" role="group" aria-label="${t("kanban.scopeAria")}">${seg("me", t("kanban.segMe"), counts?.me)}${seg("agents", t("kanban.segAgents"), counts?.agents)}${seg("all", t("kanban.segAll"), counts?.all)}${tools === 0 && active !== "tools" ? "" : view("tools", `${t("kanban.tabTools")}${tools ? ` (${tools})` : ""}`)}${view("archive", `${t("kanban.tabArchive")}${archived != null ? ` (${archived})` : ""}`)}${extra}</div>`;
}
/** Page header: the title and in one row «+ Task» (on the board; without scripts the form below replaces it) or «+ Role» and
 *  «+ Department» (on staff). Board views are in viewSwitch. */
export const headBar = (base, active, { archived = null } = {}) => {
  const add =
    active === "board"
      ? `<button type="button" class="kb-new-btn" hidden>${t("kanban.newTask")}</button>`
      : active === "staff"
        ? `<a class="kb-new-btn" href="${viewHref("staff", { add: "admin" })}#og-panel">${t("kanban.newRole")}</a><a class="kb-new-btn" href="${viewHref("staff", { deptnew: 1 })}#og-panel">${t("kanban.newDept")}</a>`
        : "";
  return `<div class="kb-head"><h1>${VIEW_TITLES[active] || t("kanban.teamTitle")}</h1><div class="kb-tools">${add}</div></div>`;
};

const form = (action, inner, cls = "") =>
  `<form method="post" action="${action}" data-kb${cls ? ` class="${cls}"` : ""}>${inner}</form>`;

function cardHtml(c, { base, roles, known = null, scope = "" }) {
  // actions by id (/<id>/status/…), opening by task number /task/<№>
  const to = `${base}/${c.id}`,
    view = c.no ? taskHref(base, c.no) : to,
    label = c.no ? `№${c.no}` : `#${c.id}`,
    back = "?back=board",
    role = roles.find((r) => r.id === c.assignee);
  const info = role ? roleInfo(role) : null,
    typeKey = Object.hasOwn(TYPE_NAMES, c.type) ? c.type : "task";
  const shownTitle = shortTitle(c.title, { name: info?.name, owner: info?.owner });
  const plan = [
    c.metric ? t("board.metric", { text: esc(c.metric) }) : "",
    c.estimate ? t("board.estimate", { text: esc(c.estimate) }) : "",
  ].filter(Boolean);
  // The worker checks the resulting plan after an edit: old tasks often lack «done when», due, metric and estimate — ask for the
  // missing ones right here, otherwise the assignee cannot be set (a worker needs all four, Tyoma only «done when»)
  const missing = [
    c.expect
      ? ""
      : `<label class="grow">${t("kanban.expectRequired")}<input name="expect" maxlength="300" required placeholder="${t("kanban.expectPlaceholder")}"></label>`,
    c.due ? "" : `<label>${t("kanban.dueWorker")}<input type="date" name="due"></label>`,
    c.metric
      ? ""
      : `<label>${t("kanban.metricWorker")}<input name="metric" maxlength="160" placeholder="${t("board.metricPlaceholder")}"></label>`,
    c.estimate
      ? ""
      : `<label>${t("kanban.estimateWorker")}<input name="estimate" maxlength="20" placeholder="${t("board.estimatePlaceholder")}"></label>`,
  ].join("");
  const chip = info
    ? tcChip(info, info.name, {
        tag: "summary",
        cls: "kb-chip",
        attrs: ` title="${t("kanban.chipTitle", { name: esc(info.name), kind: `${info.kind}${info.role ? `, ${esc(info.role)}` : ""}` })}"`,
      })
    : `<summary class="tc bad kb-chip" title="${c.legacy ? t("kanban.unassignedLegacyTitle", { value: esc(c.legacy) }) : t("kanban.unassignedTitle")}">${t("kanban.unassigned")}</summary>`;
  // from whom — the same chip, without a choice: a role from «Staff» (department colour), a human from the browser — admin, a signature
  // without a role (mail) — grey. A role present in «Staff» — the chip links to its card
  const fromRole = c.from_role && (roles || []).some((r) => r.id === c.from_role) ? c.from_role : "";
  const fromLook = lookForAuthor({ role: c.from_role, human: c.human, author: c.from }, roles);
  const fromChip = c.from
    ? `<span class="kb-from" title="${c.human ? t("kanban.setByHuman", { who: esc(c.from) }) : t("kanban.setBy", { who: esc(c.from) })}"><span class="kb-by">${t("kanban.from")}</span>${fromRole ? tcChip(fromLook, c.from, { tag: "a", cls: "kb-chip", attrs: ` href="${roleHref(fromRole)}" draggable="false" title="${t("board.avatarTitle", { name: esc(c.from) })}"` }) : tcChip(fromLook, c.from, { tag: "span", cls: "kb-chip" })}</span>`
    : "";
  const reassign = `<details class="kb-who">${chip}${form(
    `${to}/plan${back}`,
    `<label>${t("board.planAssignee")}<select name="assignee" required>${c.assignee ? "" : `<option value="" selected disabled>${t("kanban.pickAssignee")}</option>`}${assignable(
      roles,
      c.assignee,
    )
      .map((r) => `<option value="${esc(r.id)}"${r.id === c.assignee ? " selected" : ""}>${esc(r.name)}</option>`)
      .join(
        "",
      )}</select></label>${missing}<button type="submit">${c.assignee ? t("kanban.change") : t("kanban.assign")}</button>`,
    "kb-inline",
  )}</details>`;
  // arrow by column direction: forward or back from the card's column; «reject» has no column, nor does returning a rejected task
  const at = COLUMNS.findIndex((x) => x.id === c.column);
  const arrow = (s) => {
    const i = COLUMNS.findIndex((x) => x.drop === s);
    return i < 0 || i === at ? ["", ""] : i < at ? ["← ", ""] : ["", " →"];
  };
  const moves = MOVES[c.status]
    .map((s) => {
      const [l, r] = arrow(s);
      return form(
        `${to}/status/${s}${back}`,
        `<button type="submit" class="kb-mv mv-${s}">${l}${MOVE_LABELS[s]}${r}</button>`,
      );
    })
    .join("");
  const arch = `<details class="kb-arch"><summary class="linkbtn">${t("kanban.toArchive")}</summary>${form(`${to}/archive${back}`, `<label>${t("kanban.reason")}<select name="reason">${ARCHIVE_REASONS.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label><input name="detail" maxlength="150" placeholder="${t("board.detailPlaceholder")}" aria-label="${t("board.detailLabel")}"><button type="submit" class="light">${t("board.archiveSubmit")}</button>`, "kb-inline")}</details>`;
  const task = {
    id: c.id,
    from: c.from || "",
    title: c.title,
    details: c.details,
    expect: c.expect || "",
    metric: c.metric || "",
    estimate: c.estimate || "",
    due: c.due || "",
    start: c.start || "",
    level: c.level || "",
    priority: c.priority,
    status: c.status,
    column: c.column,
    assignee: c.assignee || "",
    tags: c.tags,
    type: c.type || "",
    parent_no: c.parent_no || "",
    related: c.related || [],
    thread: c.parent || c.id,
    replies: c.replies,
    no: c.no,
    thread_no: c.parent ? taskNo(known?.get(c.parent)) || null : c.no,
  };
  return `<li class="kb-card p${c.priority} st-${esc(c.status)}${c.overdue ? " late" : ""}${c.waits ? " sched" : ""}" id="t${c.id}" data-id="${c.id}" data-status="${esc(c.status)}" data-task="${esc(JSON.stringify(task))}" draggable="true" tabindex="0" aria-label="${label} ${esc(shownTitle)}">
<div class="kb-row"><button type="button" class="kb-prio" title="${t("kanban.prioTitle")}">P${c.priority} · ${PRIORITY_NAMES[c.priority]}</button><span class="kb-id"><span class="kb-badge kb-type type-${typeKey}" title="${t("kanban.typeTitle", { type: esc(TYPE_NAMES[typeKey]) })}">${esc(TYPE_NAMES[typeKey])}</span><a class="kb-num" href="${view}" draggable="false" title="${c.human ? t("kanban.openThreadHuman") : t("kanban.openThread")}">${label}</a></span></div>
<h3 class="kb-title"${shownTitle !== c.title ? ` title="${esc(c.title)}"` : ""}>${esc(shownTitle)}</h3>
${c.expect || c.details || plan.length ? `<details class="kb-long"><summary>${t("kanban.more")}</summary>${c.expect ? `<p class="kb-goal">${t("board.expect", { text: esc(c.expect) })}</p>` : ""}${c.details ? `<div class="kb-detail">${noteHtml(c.details, base, known, roles, "md-p")}</div>` : ""}${plan.length ? `<div class="muted">${plan.join(" · ")}</div>` : ""}</details>` : ""}
<div class="kb-meta">${c.parent_no ? `<a class="kb-badge" href="${taskHref(base, c.parent_no)}" title="${t("kanban.partOfTitle", { no: Number(c.parent_no) })}">${t("kanban.partOf", { no: Number(c.parent_no) })}</a>` : ""}${c.related?.length ? `<span class="kb-badge kb-rel">${t("board.related", { tasks: c.related.map((x) => `<a href="${taskHref(base, x)}" draggable="false">№${Number(x)}</a>`).join(", ") })}</span>` : ""}${c.subtasks ? `<details class="kb-sub"><summary class="kb-badge" title="${t("kanban.subtasksTitle")}">${t("kanban.subtasks", { done: c.subtasks.done, total: c.subtasks.total })}</summary><ul>${c.subtasks.list.map((x) => `<li class="${x.done ? "done" : ""}"><a href="${x.no ? taskHref(base, x.no) : `${base}/${x.id}`}" draggable="false">${x.no ? `№${x.no}` : `#${x.id}`}</a> ${esc(x.title)} <span class="muted">· ${esc(STATUS_NAMES[x.status] || x.status)}</span></li>`).join("")}</ul></details>` : ""}${fromChip}${scope === "me" || !c.from ? "" : '<span class="kb-to" aria-hidden="true">→</span>'}${scope === "me" ? "" : reassign}${
    c.parent
      ? (() => {
          const p = known?.get(c.parent) || { id: c.parent },
            pl = noteLabel(p);
          return `<a class="kb-badge" href="${noteHref(base, p, known)}" title="${t("kanban.setInThreadTitle", { label: esc(pl) })}">${t("kanban.byThread", { label: esc(pl) })}</a>`;
        })()
      : ""
  }${c.waits ? `<span class="kb-badge kb-start" title="${t("kanban.startTitle", { date: esc(c.start.split("-").reverse().join(".")) })}">${t("kanban.scheduled", { date: esc(c.start.split("-").reverse().join(".")) })}</span>` : ""}${
    c.due_text
      ? `<span class="kb-due ${c.due_cls}" title="${t("kanban.dueTitle", {
          date: esc(
            String(c.due || "")
              .split("-")
              .reverse()
              .join("."),
          ),
        })}">${esc(c.due_text)}</span>`
      : ""
  }${c.status === "rejected" ? `<span class="kb-badge bad">${t("board.statusRejected")}</span>` : ""}${c.returns ? `<span class="kb-badge bad">${t("board.returns", { count: c.returns })}</span>` : ""}${c.stuck ? `<span class="kb-badge bad" title="${t("kanban.stuckTitle")}">${t("kanban.stuck", { days: c.age_days })}</span>` : ""}${c.stalled ? `<span class="kb-badge bad" title="${t("kanban.stalledTitle")}">${t("kanban.stalled", { days: c.repeat_days })}</span>` : ""}${c.repeat_days ? `<span class="kb-badge" title="${t("board.repeatTitle", { days: c.repeat_days })}">${t("board.repeatEvery", { days: c.repeat_days })}</span>` : ""}${c.replies ? `<a class="kb-badge" href="${view}" data-open="thread" title="${t("kanban.openTaskTitle")}">${t("board.repliesCount", { count: c.replies })}</a>` : ""}${arch}<button type="button" class="kb-more-btn" aria-label="${t("kanban.actionsLabel", { label })}" title="${t("kanban.actionsTitle")}">⋯</button>${c.tags.length ? `<div class="kb-tags">${c.tags.map((tag) => `#${esc(tag)}`).join(" ")}</div>` : ""}</div>
<div class="kb-act">${moves}</div></li>`;
}

/** Type names for filter chips (plural). */
const TYPE_PLURAL = {
  get epic() {
    return t("kanban.typesEpic");
  },
  get task() {
    return t("kanban.typesTask");
  },
  get defect() {
    return t("kanban.typesDefect");
  },
};
const fmtMin = (m) =>
  m < 60
    ? t("kanban.minutes", { m })
    : m % 60
      ? t("kanban.hoursMinutes", { h: Math.floor(m / 60), m: m % 60 })
      : t("kanban.hours", { h: Math.floor(m / 60) });

/** Board keys — rows of the «?» window (public/admin/assets/admin.js builds them from data-keys; board.js handles the keys). */
/** A row of the window: [keys, what they do]; a word in either is a phrase, read when the row is asked for. */
const keyRow = (keys, what) =>
  Object.defineProperties([], { 0: { get: keys, enumerable: true }, 1: { get: what, enumerable: true } });
export const BOARD_KEYS = [
  keyRow(
    () => "Enter · e",
    () => t("kanban.keyOpen"),
  ),
  keyRow(
    () => "a",
    () => t("kanban.keyArchive"),
  ),
  keyRow(
    () => "↑ · ↓",
    () => t("kanban.keyNeighbor"),
  ),
  keyRow(
    () => "Shift + ← · →",
    () => t("kanban.keyMove"),
  ),
  keyRow(
    () => t("kanban.keyMouse"),
    () => t("kanban.keyMouseHint"),
  ),
];

/** Everything JS refreshes without reload (#kb): the «Me / Agents / All» mode, state line, filters, columns. */
export function kanbanInner({ k, base = "/admin/dashboard", roles = [] }) {
  const lookById = (id, name) => {
    const r = roles.find((x) => x.id === id);
    return r ? look(r) : guestLook(name);
  };
  // Board address with the given filters. The mode (scope) is always written unless a specific assignee or department is chosen: an
  // «empty» address means «Me» (the page decides), and «All» must be explicit. &amp; because the address goes into an attribute.
  const link = ({
    who = k.who,
    dept = k.dept,
    find = k.q,
    scope = k.scope,
    all = k.doneAll,
    col = k.col,
    type = k.type,
  } = {}) => {
    const q = new URLSearchParams();
    if (who) q.set("who", who);
    if (dept) q.set("dept", dept);
    if (!who && !dept) q.set("scope", scope === "me" || scope === "agents" ? scope : "all");
    if (find) q.set("q", find);
    if (all) q.set("done", "all");
    if (col) q.set("col", col);
    if (type) q.set("type", type);
    return `${viewHref("board")}?${q.toString().replace(/&/g, "&amp;")}`;
  };
  const filtered = k.scope !== "all" || !!k.who || !!k.dept || !!k.q || !!k.type;
  // board search: words, #number, @role; without scripts — a plain GET form, mode and assignee/department filters stay
  const found = k.q ? k.columns.reduce((s, c) => s + c.total, 0) : 0;
  const search = `<form class="kb-search" method="get" action="${viewHref("board")}" role="search"><input type="search" name="q" value="${esc(k.q)}" maxlength="200" placeholder="${t("kanban.filterPlaceholder")}" aria-label="${t("kanban.filterLabel")}">${k.who ? `<input type="hidden" name="who" value="${esc(k.who)}">` : ""}${k.dept ? `<input type="hidden" name="dept" value="${esc(k.dept)}">` : ""}${!k.who && !k.dept ? `<input type="hidden" name="scope" value="${esc(k.scope)}">` : ""}${k.type ? `<input type="hidden" name="type" value="${esc(k.type)}">` : ""}<button type="submit" class="kb-btn">${t("kanban.apply")}</button>${k.q ? `<a class="kb-f" href="${link({ find: "" })}">✕ ${t("kanban.reset")}</a>` : ""}</form>${k.q ? `<p class="kb-found" role="status">${k.also.length ? t("kanban.foundAlsoHtml", { q: esc(k.q), n: found, also: k.also.length }) : t("kanban.found", { q: esc(k.q), n: found })}</p>` : ""}`;
  // State bar — one line instead of five: the neon «waiting for you» badge (the main thing), column counters that are also filters (a press
  // leaves one column, a second press brings all back), urgent, overdue and scheduled; key hints are under «?»
  // (the admin.js key window takes rows from data-keys).
  const mine = k.mine,
    inMe = k.scope === "me" && !k.who && !k.dept;
  const mineText = mine.count
    ? `${t("kanban.waitingHtml", { n: mine.count })}${mine.minutes ? ` · ≈ ${fmtMin(mine.minutes)}` : ""}`
    : t("kanban.nothingToDo");
  const plaque = inMe
    ? `<p class="kb-me${mine.count ? "" : " none"}" role="status">${mineText}</p>`
    : `<a class="kb-f kb-me${mine.count ? "" : " none"}" href="${link({ who: "", dept: "", scope: "me", col: "" })}" title="${t("kanban.meTitle")}">${mineText}</a>`;
  const mineFacts = inMe
    ? `${mine.minutes && mine.unestimated ? `<span class="muted">${t("kanban.unestimated", { count: mine.unestimated })}</span>` : ""}${mine.urgent ? `<span>${t("kanban.urgentHtml", { count: mine.urgent })}</span>` : ""}${mine.overdue ? `<span class="bad">${t("kanban.overdue", { count: mine.overdue })}</span>` : ""}${mine.accept ? `<a class="kb-f" href="${href("today")}#waiting">${t("kanban.accept", { count: mine.accept })}</a>` : ""}`
    : "";
  const colCount = (col) => {
    const cur = k.col === col.id;
    return `<a class="kb-f kb-n${cur ? " cur" : ""}" href="${link({ col: cur ? "" : col.id })}" title="${cur ? t("kanban.allColumns") : t("kanban.oneColumn", { name: esc(col.name) })}"${cur ? ' aria-current="true"' : ""}><b>${col.total}</b> ${esc(col.name.toLowerCase())}</a>`;
  };
  const boardFacts = inMe
    ? ""
    : `<span>${t("kanban.urgentHtml", { count: k.urgent })}</span>${k.counts.overdue ? `<span class="bad">${t("kanban.overdue", { count: k.counts.overdue })}</span>` : ""}`;
  const status = `<div class="kb-status" role="group" aria-label="${t("kanban.statusAria")}" data-keys="${esc(JSON.stringify(BOARD_KEYS))}">${plaque}${k.columns.map(colCount).join("")}${mineFacts}${boardFacts}${k.counts.scheduled ? `<span class="kb-sched-n">${t("kanban.scheduledCount", { count: k.counts.scheduled })}</span>` : ""}<button type="button" class="kb-keys" data-keys-open aria-label="${t("kanban.keys")}" title="${t("kanban.keys")}">?</button></div>`;
  // The board mode is the main choice of what to show. «Me» — what waits for Tyoma; «Agents» — the team's work; «All» — the whole board.
  // pressing a role or department again removes the filter (back to «All»)
  const chip = (id, label, n, role, extra = "") => {
    const cur = k.who === id;
    return `<a class="kb-f${cur ? " cur" : ""}${extra}" href="${link({ who: cur ? "" : id, scope: "all" })}" data-who="${esc(id)}"${role ? ` style="--dc:${esc(lookById(role, label).color)}"` : ""}${cur ? ' aria-current="true"' : ""}>${role ? av(lookById(role, label), "xs") : ""}${esc(label)} <span class="n">${n}</span></a>`;
  };
  const deptChip = (d) => {
    const cur = k.dept === d.id;
    return `<a class="kb-f kb-dept${cur ? " cur" : ""}" href="${link({ dept: cur ? "" : d.id, scope: "all" })}"${cur ? ' aria-current="true"' : ""}>${esc(d.name)} <span class="n">${d.count}</span></a>`;
  };
  const deptRow = k.depts?.length
    ? `<div class="kb-people kb-depts" role="group" aria-label="${t("kanban.deptAria")}">${k.depts.map(deptChip).join("")}</div>`
    : "";
  // Agent load — the line above the board: who has how many tasks (backlog + in progress), the bar is a share of the busiest; a press shows only theirs
  const maxLoad = Math.max(1, ...(k.load || []).map((p) => p.count));
  const loadChip = (p) => {
    const cur = k.who === p.id,
      tip = cur
        ? t("kanban.loadTipCur", { name: p.name, backlog: p.backlog, doing: p.doing, review: p.review })
        : t("kanban.loadTip", { name: p.name, backlog: p.backlog, doing: p.doing, review: p.review });
    return `<a class="kb-f kb-ld${cur ? " cur" : ""}" href="${link({ who: cur ? "" : p.id, scope: "all" })}" data-who="${esc(p.id)}" style="--p:${Math.round((p.count / maxLoad) * 100)}%;--dc:${esc(lookById(p.id, p.name).color)}" title="${esc(tip)}"${cur ? ' aria-current="true"' : ""}>${av(lookById(p.id, p.name), "xs")}${esc(p.name)} <span class="n">${p.count}</span></a>`;
  };
  const busy = (k.load || []).filter((p) => p.count || p.id === k.who),
    free = (k.load || []).filter((p) => !p.count && p.id !== k.who);
  const loadRow =
    busy.length || free.length
      ? `<div class="kb-load" role="group" aria-label="${t("kanban.loadAria")}"><span class="kb-load-h" title="${t("kanban.loadTitle")}">${t("kanban.load")}</span>${busy.map(loadChip).join("")}${
          free.length
            ? `<span class="kb-idle" title="${t("kanban.idleTitle")}">${(() => {
                const names = free
                  .slice(0, 6)
                  .map((p) => esc(p.name))
                  .join(", ");
                return free.length > 6
                  ? t("kanban.idleMore", { names, count: free.length - 6 })
                  : t("kanban.idle", { names });
              })()}</span>`
            : ""
        }</div>`
      : "";
  // roles and departments are under a disclosure, for when a specific person is needed. While a filter is on, it is open and shows the
  // choice (the disclosure is assembled below, after the type row: load, type and department live in one)
  // Task type — chips in sight: epics · tasks · defects; pressing again removes the filter
  const typeChip = (type) => {
    const cur = k.type === type;
    return `<a class="kb-f kb-type type-${type}${cur ? " cur" : ""}" href="${link({ type: cur ? "" : type })}" title="${cur ? t("kanban.allTypes") : t("kanban.onlyType", { types: esc(TYPE_PLURAL[type]) })}"${cur ? ' aria-current="true"' : ""}>${esc(TYPE_PLURAL[type])} <span class="n">${k.types?.[type] ?? 0}</span></a>`;
  };
  const typeRow = `<div class="kb-people kb-types" role="group" aria-label="${t("kanban.typeAria")}"><span class="kb-load-h">${t("board.planType")}</span>${Object.keys(TYPE_NAMES).map(typeChip).join("")}</div>`;
  const warn = k.unassigned ? chip("none", `⚠ ${t("kanban.checkAssignee")}`, k.unassigned, "", " warn") : "";
  // one view switch: Me · Agents · All · Requests · Archive; «Me» counts what waits for action
  // The board header is two rows: the view switch with search and the state line; agent load, type and department are under one
  // disclosure, open while a filter is on
  const anyFilter = !!(k.who || k.dept || k.type);
  const filters = `<details class="kb-filters"${anyFilter ? " open" : ""}><summary>${anyFilter ? t("kanban.filtersOn") : t("kanban.filters")}</summary>${loadRow}${typeRow}${deptRow}</details>`;
  const bar = `<div class="kb-bar">${viewSwitch({ active: "board", scope: k.who || k.dept ? "" : k.scope, counts: { me: k.scopes.me, agents: k.scopes.agents, all: k.scopes.all }, archived: k.archived, tools: k.tools, link: (id) => link({ who: "", dept: "", scope: id }), extra: warn })}${search}</div>${filters}`;
  const cols = k.columns
    .filter((col) => !k.col || col.id === k.col)
    .map((col) => {
      // «archive all» takes accepted tasks from the whole board, so it is shown only on the full board: the number in the button matches what is seen
      const bulk =
        col.id === "done" && k.approved_all && !filtered
          ? form(
              `${base}/archive-done?back=board`,
              `<button type="submit" class="linkbtn">${t("kanban.archiveAll", { count: k.approved_all })}</button>`,
              "kb-bulk",
            )
          : "";
      const empty = k.q
        ? t("kanban.nothingFound")
        : k.type
          ? t("kanban.noType", { types: TYPE_PLURAL[k.type] })
          : k.who
            ? t("kanban.noWho")
            : k.scope === "me" && col.id === "backlog"
              ? t("kanban.nothingToDo")
              : col.empty;
      const more = col.more
        ? `<li class="kb-more-li"><a class="kb-f kb-showmore" href="${link({ all: true })}">${t("kanban.showMore", { count: col.more })}</a></li>`
        : k.doneAll && col.id === "done" && col.total > DONE_SHOWN
          ? `<li class="kb-more-li"><a class="kb-f kb-showmore" href="${link({ all: false })}">${t("kanban.collapse", { count: DONE_SHOWN })}</a></li>`
          : "";
      return `<section class="kb-col" data-col="${col.id}" data-drop="${col.drop}" aria-labelledby="h-${col.id}">
<div class="kb-col-h"><h2 id="h-${col.id}">${col.name}<span class="kb-count">${col.total}</span></h2>${bulk}</div>
<ul class="kb-list">${col.cards.map((x) => cardHtml(x, { base, roles, known: k.known, scope: k.scope })).join("") || `<li class="kb-empty">${empty}</li>`}${more}</ul></section>`;
    })
    .join("");
  // what was found outside the columns: a reply leads to its thread, right to the reply
  const also =
    k.q && k.also.length
      ? `<section class="kb-also" id="kb-also" aria-label="${t("kanban.alsoAria")}"><h2>${t("kanban.alsoTitle")}</h2><ul>${k.also.map((n) => `<li><a class="kb-num" href="${noteHref(base, n, k.known)}">${esc(noteLabel(n))}</a><span class="muted">${esc(KIND_NAMES[n.kind] || n.kind)}${n.archived ? ` · <span class="arch">${t("board.inArchive", { note: esc(n.archive_note || t("board.noReason")) })}</span>` : ""}${n.parent_id ? ` · ${t("kanban.inThread", { label: esc(noteLabel(k.known?.get(Number(n.parent_id)) || { id: n.parent_id })) })}` : ""} · ${esc(n.author || "—")} · ${esc(String(n.created_at || "").slice(0, 10))}</span><b>${esc(titleOf(n.text))}</b></li>`).join("")}</ul></section>`
      : "";
  return `${status}${bar}<div class="kb-cols${k.col ? " kb-cols-one" : k.scope === "me" ? " kb-cols-me" : ""}">${cols}</div>${also}`;
}

/** Data for the script: assignees with colour, the worker's transition machine, columns, priorities, archive reasons. No mail-only humans. */
export function boardConfig({ roles = [], base = "/admin/dashboard", tomorrow = "" }) {
  return {
    base,
    tomorrow,
    assignee: defaultAssignee(roles),
    roles: assignable(roles, null).map(roleInfo),
    next: NEXT,
    moves: MOVES,
    moveLabels: MOVE_LABELS,
    stepLabels: STEP_LABELS,
    reasons: ARCHIVE_REASONS,
    cols: COLUMNS.map((c) => ({ id: c.id, name: c.name, drop: c.drop, statuses: c.statuses })),
    prio: Object.fromEntries(
      Object.entries(PRIORITY_NAMES).map(([n, label]) => [
        n,
        { label, level: PRIORITY_LEVELS[n], color: PRIORITY_COLORS[n] },
      ]),
    ),
    statusNames: STATUS_NAMES,
    kindNames: KIND_NAMES,
    replyKinds: REPLY_KINDS,
    mentions: mentionList(roles),
    // plan rules for checking before sending, task types and record kinds — the same the board_post command accepts
    hints: TASK_HINTS,
    types: Object.entries(TYPE_NAMES).map(([value, text]) => ({ value: value === "task" ? "" : value, text })),
    tagLimit: LIMITS.admin.tags,
  };
}
const PRIORITY_COLORS = { 1: "#ff4d4d", 2: "#ffc933", 3: "#9096c4", 4: "#6b72b0" }; // the same --bad, --warn, --mute and --ctl as in admin.css

/** Task plan rules for form hints — the same numbers the go worker checks (workers/go/src/board.mjs: MAX_DUE_DAYS, estimate, field
 *  lengths); the worker is the source of truth, here — so a violation shows in words at the field before sending (a test keeps them equal). */
export const TASK_HINTS = {
  maxDueDays: 60,
  expect: 300,
  metric: 160,
  estimate: 20,
  /** A number and a unit of the language («2 прогона», «3 ч», «30 мин»): the units are a phrase of the catalog, read when asked
   *  for; the worker takes them (estimateOf in workers/go/src/board.mjs). */
  get estimatePattern() {
    return estimatePattern();
  },
};
/** The units of an estimate (kanban.estimateUnits: words split by «|»), each as a literal of the pattern. */
const estimatePattern = () =>
  `\\d{1,2}([.,]\\d)? ?(${t("kanban.estimateUnits")
    .split("|")
    .map((u) => u.replace(/[\\^$.*+?()[\]{}|\/-]/g, "\\$&"))
    .join("|")})`;
/** Assignees by department for the dropdown: [[dept, [roles]]]; without a department — first group. */
export function assigneeGroups(roles) {
  const groups = new Map();
  for (const r of assignable(roles, null)) {
    const k = r.dept_name || (isHuman(r) ? t("kanban.people") : t("kanban.noDept"));
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups];
}

/**
 * New record form without scripts — the same fields the board_post command accepts: what to create (task, note, idea, question),
 * short and long text, to whom (by department), start and due (not before today and not later than 60 days), priority,
 * «done when», metric and estimate for a worker, the «Structure» block — type (task, epic, defect), «part of task №»,
 * «related to №», tags. With a script the «+ Task» window with the same fields opens instead (public/admin/board.js); ?new=1 opens
 * the form at once.
 */
export function newTaskForm({ base = "/admin/dashboard", roles = [], tomorrow = "", today = "", open = false }) {
  const pre = defaultAssignee(roles),
    H = TASK_HINTS;
  const max = today
    ? new Date(Date.parse(`${today}T12:00:00Z`) + H.maxDueDays * 86_400_000).toISOString().slice(0, 10)
    : "";
  const range = today ? ` min="${esc(today)}" max="${esc(max)}"` : "";
  const who = assigneeGroups(roles)
    .map(
      ([dept, list]) =>
        `<optgroup label="${esc(dept)}">${list.map((r) => `<option value="${esc(r.id)}"${r.id === pre ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</optgroup>`,
    )
    .join("");
  return `<details class="card kb-new" id="new"${open ? " open" : ""}><summary>${t("kanban.newTitle")}</summary>
<form method="post" action="${base}?back=board" class="write" data-kb data-reset>
<label>${t("kanban.whatKind")}<select name="kind"><option value="task" selected>${t("kanban.kindTaskOption")}</option><option value="note">${t("board.kindNote")}</option><option value="idea">${t("board.kindIdea")}</option><option value="question">${t("board.kindQuestion")}</option></select></label>
<label>${t("kanban.shortTitle")} <b class="req">*</b><input name="title" required minlength="3" maxlength="${BOARD_LIMIT}" placeholder="${t("kanban.shortPlaceholder")}"></label>
<label>${t("kanban.details")}<textarea name="details" rows="4" maxlength="3800" data-mentions="${esc(JSON.stringify(mentionList(roles)))}" placeholder="${t("kanban.detailsPlaceholder")}"></textarea></label>
<div class="row"><label>${t("board.planAssignee")} <b class="req">*</b><select name="assignee" required>${pre ? "" : `<option value="" selected disabled>${t("kanban.pickWorker")}</option>`}${who}</select></label>
<label>${t("board.planStart")}<input type="date" name="start"${today ? ` value="${esc(today)}"` : ""}${range} title="${t("kanban.startHint")}"></label>
<label>${t("kanban.dueCheck")} <b class="req">*</b><input type="date" name="due"${tomorrow ? ` value="${esc(tomorrow)}"` : ""}${range}><small>${t("kanban.dueRange", { days: H.maxDueDays })}</small></label>
<label>${t("kanban.priority")}<select name="level"><option value="">${t("kanban.byDefault")}</option>${Object.entries(
    PRIORITY_NAMES,
  )
    .map(([n, label]) => `<option value="${PRIORITY_LEVELS[n]}">P${n} · ${label}</option>`)
    .join("")}</select></label></div>
<label>${t("board.planExpect")} <b class="req">*</b><input name="expect" maxlength="${H.expect}" placeholder="${t("kanban.expectPlaceholder")}"><small>${t("kanban.expectHint", { max: H.expect })}</small></label>
<details class="task-fields" open><summary>${t("kanban.workerFields")}</summary>
<div class="row"><label>${t("kanban.metricBaseGoal")}<input name="metric" maxlength="${H.metric}" placeholder="${t("kanban.metricExample")}"><small>${t("kanban.maxChars", { max: H.metric })}</small></label>
<label>${t("board.planEstimate")}<input name="estimate" maxlength="${H.estimate}" pattern="${H.estimatePattern}" placeholder="${t("board.estimatePlaceholder")}" title="${t("kanban.estimateTitle")}"><small>${t("kanban.estimateHint")}</small></label></div></details>
<details class="task-fields"><summary>${t("kanban.structure")}</summary>
<div class="row"><label>${t("board.planType")}<select name="type">${[
    ["", t("board.typeTask")],
    ["epic", t("kanban.typeEpicOption")],
    ["defect", t("board.typeDefect")],
  ]
    .map(([v, label]) => `<option value="${v}">${label}</option>`)
    .join("")}</select></label>
<label>${t("board.planParent")}<input name="parent_no" inputmode="numeric" pattern="\\d{1,9}" placeholder="${t("board.parentPlaceholder")}"><small>${t("kanban.parentHint")}</small></label>
<label>${t("board.planRelated")}<input name="related" pattern="[\\d,\\s]*" placeholder="310, 338"><small>${t("kanban.relatedHint")}</small></label></div>
<label>${t("board.tags")}<input name="tags" maxlength="200" placeholder="${t("kanban.tagsPlaceholder")}"><small>${t("kanban.tagsHint", { count: LIMITS.admin.tags })}</small></label></details>
<div class="act"><button type="submit">${t("kanban.submit")}</button><span class="muted">${t("kanban.signature")}</span></div></form></details>`;
}

/** The whole board page (body of main). */
export function kanbanBody({ k, base = "/admin/dashboard", roles = [], error = "", openNew = false, tools = null }) {
  k = { ...k, tools }; // how many tool requests: at zero the «Requests» tab is hidden
  // the default due of a new task is tomorrow (Vienna time, like the board's «today»)
  const tomorrow = k.today ? tomorrowOf(k.today) : "";
  const cfg = esc(JSON.stringify(boardConfig({ roles, base, tomorrow })));
  return `${headBar(base, "board", { archived: k.archived })}${error ? `<p class="msg">${esc(error)}</p>` : ""}${newTaskForm({ base, roles, tomorrow, today: k.today || "", open: openNew })}
<div id="kb" data-base="${base}" data-cfg="${cfg}">${kanbanInner({ k, base, roles })}</div>
<div id="kb-overlay" hidden></div><div id="kb-toast" role="status" aria-live="polite" hidden></div>`;
}

/** Archive: tasks taken off the board, with the reason and a «restore» button. */
export const ARCHIVE_STEP = 50;
export function archiveBody({
  tasks,
  base = "/admin/dashboard",
  roles = [],
  error = "",
  refs = null,
  shown = ARCHIVE_STEP,
  tools = null,
}) {
  const known = knownOf(refs, tasks || []);
  const rows = (tasks || []).filter((n) => n.kind === "task" && n.archived);
  const part = rows.slice(0, Math.max(ARCHIVE_STEP, shown));
  const more =
    rows.length > part.length
      ? `<p class="more"><a class="btn ghost" href="${viewHref("archive", { n: part.length + ARCHIVE_STEP })}">${t("kanban.showMore", { count: Math.min(ARCHIVE_STEP, rows.length - part.length) })}</a> <span class="muted">${t("kanban.shown", { shown: part.length, total: rows.length })}</span></p>`
      : "";
  const colOf = (s) => COLUMNS.find((c) => c.statuses.includes(s))?.name || STATUS_NAMES[s] || "";
  return `${headBar(base, "archive", { archived: rows.length })}<div class="kb-bar">${viewSwitch({ active: "archive", archived: rows.length, tools })}</div>${error ? `<p class="msg">${esc(error)}</p>` : ""}
<p class="muted">${t("kanban.archiveIntro")}</p>
${
  part
    .map((n) => {
      const who = resolveAssignee(n.assignee, roles),
        role = roles.find((r) => r.id === who.id),
        info = role ? roleInfo(role) : null;
      return `<div class="kb-arow" id="t${n.id}"><a class="kb-num" href="${noteHref(base, n, known)}">${esc(noteLabel(n))}</a><div class="t"><b>${esc(titleOf(n.text))}</b><div class="muted">${t("board.inArchive", { note: linkify(esc(n.archive_note || t("board.noReason")), base, known, roles) })}${n.archived_by ? ` — ${esc(n.archived_by)}` : ""}</div></div>
<span class="kb-chipbox">${info ? tcChip(info, info.name, { cls: "kb-chip" }) : `<span class="tc bad kb-chip">${t("kanban.notAssigned")}</span>`}</span><span class="kb-was">${t("kanban.was", { column: esc(colOf(n.status)) })}</span>
${form(`${base}/${n.id}/unarchive?back=archive`, `<button type="submit">${t("kanban.restore")}</button>`)}<details class="confirm"><summary class="linkbtn">${t("kanban.remove")}</summary>${form(`${base}/${n.id}/remove?back=archive`, `<p>${t("kanban.removeConfirm", { label: esc(noteLabel(n)) })}</p><button type="submit" class="danger">${t("kanban.removeYes")}</button>`)}</details></div>`;
    })
    .join("") || `<p class="kb-empty">${t("kanban.archiveEmpty")}</p>`
}${more}`;
}
