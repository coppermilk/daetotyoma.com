// The team board: the workplace of Tyoma's team — ceo, team leads ("director"),
// workers and controllers — with the chain from team.mjs: tasks go down the chain and to Tyoma (with an urgency level), the assignee moves
// them into doing and done, a team lead accepts and rejects, returns are counted (returns). A task has a due date (due),
// an expectation "done when" (expect) and a metric (metric) — the admin builds the timeline from them. There is no public board any more:
// board=public answers 410, old records stay in the database. People and agents are isolated: the server signs by role,
// people's notes (Tyoma under the password; old letters of the "mail" role) are marked human=1, an agent cannot write as a person or another role.
// One way in: /api/board* under the password or a role token (Pages functions call it, passing the role as actor_id and the client's IP/UA in headers);
// letters to the board are not accepted. The rules in words — docs/TEAM.md, the design — docs/BOARD.md.
import { wakeAfter, wakeAfterRun } from "./wake.mjs";
import { getRole, mayAssign, mayTransition, ownerTaskViaBoss, unreachableProblem, LEVELS } from "./team.mjs";
import { mayArchive, isService, SERVICE_NOTE_KINDS, TASK_TYPES } from "../../../shared/org.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { catchup, saveMemo, markRead } from "./catchup.mjs";
import { stopNow } from "./limit.mjs";
import { handleAsk } from "./ask.mjs";
import { pluralForm, dayParts } from "../../../shared/i18n.mjs";

export const BOARD_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS board_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL DEFAULT 'public',
    parent_id INTEGER, kind TEXT NOT NULL DEFAULT 'note', status TEXT, author TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '', assignee TEXT, done_by TEXT, approved_by TEXT, source TEXT NOT NULL DEFAULT 'post',
    voter TEXT NOT NULL, ref TEXT, ups INTEGER NOT NULL DEFAULT 0, downs INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0, country TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS board_notes_list ON board_notes (board, parent_id, hidden, created_at)",
  "CREATE INDEX IF NOT EXISTS board_notes_voter ON board_notes (voter, created_at)",
  // Thread replies: the reply count in the list is a subquery per row, a thread is a selection by parent_id. Without this
  // index each of them read the whole table (plan "SCAN r"), a list of 100 notes was 100 full scans, and the D1 read quota ran out.
  "CREATE INDEX IF NOT EXISTS board_notes_parent ON board_notes (parent_id, hidden)",
  // Tasks: the staff timesheet and the wake select board tasks by status — without an index they read all notes, now only tasks.
  "CREATE INDEX IF NOT EXISTS board_notes_task ON board_notes (board, kind, status)",
  "CREATE UNIQUE INDEX IF NOT EXISTS board_notes_ref ON board_notes (ref) WHERE ref IS NOT NULL",
  `CREATE TABLE IF NOT EXISTS board_votes (note_id INTEGER NOT NULL, voter TEXT NOT NULL, dir INTEGER NOT NULL,
    created_at TEXT NOT NULL, PRIMARY KEY (note_id, voter))`,
  "CREATE INDEX IF NOT EXISTS board_votes_voter ON board_votes (voter, created_at)",
  // "Related to": the task link is symmetric and a task has many — a separate table by task numbers,
  // a pair is stored once (a < b); the reverse lookup goes through board_links_b
  `CREATE TABLE IF NOT EXISTS board_links (board TEXT NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (board, a, b))`,
  "CREATE INDEX IF NOT EXISTS board_links_b ON board_links (board, b)",
];
// Columns added after the first version — ALTER following CLICK_EXTRA. Archive: when, who and why took a note off the board
export const BOARD_EXTRA = [
  "archived_at TEXT",
  "archived_by TEXT",
  "archive_note TEXT",
  // Team: author role, person flag, due date, level for Tyoma, "done when", metric, number of returns
  "role TEXT",
  "human INTEGER NOT NULL DEFAULT 0",
  "due TEXT",
  "level TEXT",
  "expect TEXT",
  "metric TEXT",
  "returns INTEGER NOT NULL DEFAULT 0",
  "estimate TEXT", // estimate: «N прогонов» (for an agent) or «N ч» / «N мин» (for a person)
  // Task number: a separate running series №1, №2, … for board tasks, apart from id (id is shared with replies and
  // notes — there were "gaps" between neighbouring tasks). Issued at task creation as MAX+1 over the board, never changed and never
  // reused (tasks are not deleted — only archived); old tasks are numbered by backfillTaskNo by created_at, id.
  "task_no INTEGER",
  // Start of work: an optional date YYYY-MM-DD (day in Vienna). Before it the task does not wake its assignee,
  // on the day itself the wake sweep wakes them (wake.mjs → sweep, event task_started)
  "start TEXT",
  // Task type and parent: type — epic | task | defect
  // (empty = an ordinary task), parent — task number №N. The thread (parent_id) is something else: where the task was assigned, not what it is part of
  "type TEXT",
  "parent_no INTEGER",
  // Repeat: a task with repeat_days (1..60) spawns its next copy when it is closed (spawnRepeat); empty — does not repeat
  "repeat_days INTEGER",
];
/** Indexes on the board's late columns (schema.mjs → LATE_INDEXES, after ALTER): the task number is unique on the board; MAX+1 and lookup by № use it too. */
export const BOARD_LATE_INDEXES = [
  "CREATE UNIQUE INDEX IF NOT EXISTS board_notes_task_no ON board_notes (board, task_no)",
  // a role's own root notes — threads whose replies catchup returns (catchup.mjs)
  "CREATE INDEX IF NOT EXISTS board_notes_role ON board_notes (role, created_at)",
  // subtasks of an epic or a task: the tree in the parent's thread and the parent_no filter
  "CREATE INDEX IF NOT EXISTS board_notes_parent_no ON board_notes (board, parent_no)",
];
/** Number backfill: tasks without task_no (all of them before numbering, archived, hidden and reply tasks included) get numbers after their
 *  board's MAX in order of created_at, id — without gaps. Repeatable: when everything is numbered the first query finds nothing and no UPDATE runs.
 *  Returns how many tasks were numbered. */
export async function backfillTaskNo(db) {
  const left = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM board_notes WHERE kind = 'task' AND task_no IS NULL /* scan: проверка на старте изолята; после бэкфилла — пусто */",
    )
    .first();
  if (!(left?.n > 0)) return 0;
  const r = await db
    .prepare(
      `UPDATE board_notes SET task_no = x.no FROM (
      SELECT u.id, COALESCE((SELECT MAX(m.task_no) FROM board_notes m WHERE m.board = u.board), 0) + ROW_NUMBER() OVER (PARTITION BY u.board ORDER BY u.created_at, u.id) AS no
      FROM board_notes u WHERE u.kind = 'task' AND u.task_no IS NULL /* scan: бэкфилл один раз, только задачи без номера */
    ) AS x WHERE board_notes.id = x.id`,
    )
    .run();
  return r.meta?.changes ?? left.n;
}

export const KINDS = ["note", "task", "idea", "report", "question"];
export const STATUSES = ["open", "doing", "done", "approved", "rejected"];
/** Task types: epic, task, defect — nothing more; empty in the database = "task". */
const RELATED_MAX = 20; // "related to" links per task
const PARENT_DEPTH = 50; // the tree is not checked for cycles deeper than this: the board does not build that many levels
/** Allowed task status transitions (AI assigns, AI does, AI accepts). */
export const TRANSITIONS = {
  open: ["doing", "done", "rejected"],
  doing: ["open", "done", "rejected"],
  done: ["approved", "rejected", "doing"],
  approved: ["open"],
  rejected: ["open"],
};
/** Limits: text length, author length, number of tags; rate — notes per hour and per day per voter, votes per day, notes per
 *  board per day (an emergency brake when addresses change). Agents with a key (agent:…) have no personal limits; the board ceiling applies to all. */
export const LIMITS = {
  public: { text: 1000, author: 60, tags: 5, perHour: 10, perDay: 30, votesPerDay: 100, boardPerDay: 300 },
  admin: { text: 4000, author: 60, tags: 8, perHour: 60, perDay: 300, votesPerDay: 500, boardPerDay: 3000 },
};
export const HIDE_BELOW = -3; // rating at which a note is hidden from the default list
const DUP_MINUTES = 10; // a repeat of the same text from the same voter is the same record, not a duplicate
const SOURCES = /^[a-z]{1,16}$/;
const DUE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ROLE_ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
export const PLAN_LIMITS = { expect: 300, metric: 160 };
/** Task estimate: an agent's number of runs («2», «2 прогона», «3 runs») or a person's time («3 ч», «30 мин», «1.5 h») →
 *  a normal string «2 прогона» / «3 ч» / «30 мин»; empty — null; junk — undefined. Parsing back — estimateParts(). */
export function estimateOf(v) {
  if (v == null || String(v).trim() === "") return null;
  const m = String(v)
    .trim()
    .toLowerCase()
    .replace(",", ".")
    .match(/^(\d+(?:\.\d+)?)\s*([a-zа-яё]*)\.?$/u);
  if (!m) return undefined;
  const n = Number(m[1]),
    u = m[2];
  if (!(n > 0)) return undefined;
  if (!u || /^(п|прогон|прогона|прогонов|run|runs|r)$/.test(u)) {
    const k = Math.round(n);
    return k >= 1 && k <= 50 ? `${k} ${plural(k, "прогон", "прогона", "прогонов")}` : undefined;
  }
  if (/^(ч|час|часа|часов|h|hour|hours)$/.test(u)) return n <= 500 ? `${+n.toFixed(1)} ч` : undefined;
  if (/^(м|мин|минут|минуты|m|min|mins|minutes)$/.test(u)) {
    const k = Math.round(n);
    return k <= 600 ? `${k} мин` : undefined;
  }
  return undefined;
}
/** «2 прогона» → { runs: 2 }, «3 ч» → { hours: 3 }, «30 мин» → { hours: 0.5 }. */
export function estimateParts(s) {
  const m = String(s || "").match(/^(\d+(?:\.\d+)?) (.+)$/);
  if (!m) return {};
  const n = Number(m[1]);
  return m[2].startsWith("прогон")
    ? { runs: n }
    : m[2] === "ч"
      ? { hours: n }
      : m[2] === "мин"
        ? { hours: n / 60 }
        : {};
}
const plural = (k, one, few, many) => pluralForm(k, [one, few, many]);
/** Due date: YYYY-MM-DD (an ISO time is cut to the date); empty — null; junk — undefined (error). */
export const dueOf = (v) => {
  if (v == null || v === "") return null;
  const s = String(v).trim().slice(0, 10);
  return DUE_RE.test(s) && !Number.isNaN(Date.parse(s)) ? s : undefined;
};
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;
const AGENT_RE = /^agent:[\p{L}\p{N} _.:-]{1,60}$/u;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
/** A check that did not pass: a refusal (shared/refusal.mjs) with the status of the answer. */
const bad = (code, params = {}, status = 400) => ({ ok: false, ...refuse(code, params), status });
const chars = (s) => [...s].length; // length in characters, not UTF-16 units: an emoji is one character
const cut = (s, n) => (chars(s) > n ? [...s].slice(0, n).join("") : s);

/** Note text: NFC, no control characters (except newline and tab), at most two empty lines in a row. */
export const cleanText = (s) =>
  String(s ?? "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
/** A single-line field (author, topic): spaces collapsed, at most n characters. */
export const cleanLine = (s, n) =>
  cut(
    String(s ?? "")
      .normalize("NFC")
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    n,
  );

/** Clean and check a note by the board rules: { ok, note } or { ok: false, error, status }. functions/_lib/board.mjs checks the same
 *  rules in advance so as not to call the worker in vain; the worker is the source of truth. */
export function validate(input, board = "public") {
  const lim = LIMITS[board] || LIMITS.public;
  const text = cleanText(input?.text);
  if (chars(text) < 3) return bad("board.text_too_short");
  if (chars(text) > lim.text) return bad("board.text_too_long", { max: lim.text, got: chars(text) });
  const author = cleanLine(input?.author, lim.author) || "anonymous";
  const kind = KINDS.includes(input?.kind) ? input.kind : "note";
  const status = kind === "task" ? (STATUSES.includes(input?.status) ? input.status : "open") : null;
  const rawTags = Array.isArray(input?.tags) ? input.tags : String(input?.tags ?? "").split(/[\s,]+/);
  const tags = [
    ...new Set(
      rawTags
        .map((t) =>
          String(t ?? "")
            .trim()
            .replace(/^#/, "")
            .toLowerCase(),
        )
        .filter((t) => t && TAG_RE.test(t)),
    ),
  ].slice(0, lim.tags);
  const parent = Number.isInteger(Number(input?.parent)) && Number(input?.parent) > 0 ? Number(input.parent) : null;
  const ref = cleanLine(input?.ref, 200) || null;
  const source = SOURCES.test(String(input?.source ?? "")) ? String(input.source) : "post";
  // plan fields (tasks only): to whom, due date, level for Tyoma, "done when", metric
  const plan = planFields(input);
  if (!plan.ok) return plan;
  const links = linkFields(input);
  if (!links.ok) return links;
  return {
    ok: true,
    note: {
      text,
      author,
      kind,
      status,
      tags,
      parent,
      ref,
      source,
      ...(kind === "task"
        ? { ...plan.fields, ...links.fields }
        : {
            assignee: null,
            due: null,
            start: null,
            level: null,
            expect: null,
            metric: null,
            estimate: null,
            repeat_days: null,
          }),
    },
  };
}
/** A task without a due date, expectation and metric is not created (the board should push toward productivity).
 *  For a worker: due not earlier than today and not later than MAX_DUE_DAYS, expect and metric required. For Tyoma: expect required (level — urgency). */
export const MAX_DUE_DAYS = 60;
export const MAX_REPEAT_DAYS = 60;
export function planNeeds(note, targetKind, today = new Date().toISOString().slice(0, 10)) {
  if (!note.expect) return refuse("board.expect_required");
  // the start of work is optional, but not later than the due date and not beyond the same horizon as the due date
  if (note.start && note.due && note.start > note.due)
    return refuse("board.start_after_due", { start: note.start, due: note.due });
  const horizon = new Date(Date.parse(today) + MAX_DUE_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (note.start && note.start > horizon)
    return refuse("board.start_too_far", { days: MAX_DUE_DAYS, start: note.start, horizon });
  if (targetKind === "owner") return null;
  if (!note.due) return refuse("board.due_required", { days: MAX_DUE_DAYS });
  if (note.due < today) return refuse("board.due_passed", { due: note.due, today });
  const max = new Date(Date.parse(today) + MAX_DUE_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (note.due > max) return refuse("board.due_too_far", { days: MAX_DUE_DAYS, due: note.due, max });
  if (!note.metric) return refuse("board.metric_required");
  if (!note.estimate) return refuse("board.estimate_required");
  return null;
}
/** Task plan fields from input: { ok, fields } or an error. An empty string means "clear" (null), a missing field — undefined (do not touch). */
export function planFields(input) {
  const f = {};
  if (input?.assignee !== undefined) {
    const a = String(input.assignee ?? "")
      .trim()
      .toLowerCase();
    if (a && !ROLE_ID_RE.test(a)) return bad("board.assignee_invalid");
    f.assignee = a || null;
  }
  if (input?.due !== undefined) {
    const d = dueOf(input.due);
    if (d === undefined) return bad("board.due_invalid");
    f.due = d;
  }
  if (input?.start !== undefined) {
    const d = dueOf(input.start);
    if (d === undefined) return bad("board.start_invalid");
    f.start = d;
  }
  if (input?.repeat_days !== undefined) {
    const raw = input.repeat_days;
    if (raw === null || raw === "") f.repeat_days = null;
    else {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > MAX_REPEAT_DAYS)
        return bad("board.repeat_days_invalid", { max: MAX_REPEAT_DAYS });
      f.repeat_days = n;
    }
  }
  if (input?.level !== undefined) {
    const l = String(input.level ?? "")
      .trim()
      .toLowerCase();
    if (l && !LEVELS.includes(l)) return bad("board.level_invalid", { levels: LEVELS.join(", ") });
    f.level = l || null;
  }
  if (input?.expect !== undefined) {
    const e = cleanLine(input.expect, PLAN_LIMITS.expect);
    f.expect = e || null;
  }
  if (input?.metric !== undefined) {
    const m = cleanLine(input.metric, PLAN_LIMITS.metric);
    f.metric = m || null;
  }
  if (input?.estimate !== undefined) {
    const e = estimateOf(input.estimate);
    if (e === undefined) return bad("board.estimate_invalid");
    f.estimate = e;
  }
  return { ok: true, fields: f };
}

/** Task type and links from input: type — epic | task | defect, parent_no — the parent task number («№12», 12), related — numbers
 *  of related tasks (an array or a comma-separated string). Empty means "clear" (null, []), a missing field — undefined (do not touch). */
export function linkFields(input) {
  const f = {};
  const noOf = (v) => {
    const s = String(v ?? "")
      .trim()
      .replace(/^№\s?/, "");
    return s === "" ? null : /^\d{1,9}$/.test(s) && Number(s) > 0 ? Number(s) : undefined;
  };
  if (input?.type !== undefined) {
    const t = String(input.type ?? "")
      .trim()
      .toLowerCase();
    if (t && !TASK_TYPES.includes(t)) return bad("board.type_invalid", { types: TASK_TYPES.join(", ") });
    f.type = t || null;
  }
  if (input?.parent_no !== undefined) {
    const n = noOf(input.parent_no);
    if (n === undefined) return bad("board.parent_no_invalid");
    f.parent_no = n;
  }
  if (input?.related !== undefined) {
    const raw = Array.isArray(input.related) ? input.related : String(input.related ?? "").split(/[\s,;]+/);
    const nos = raw.map(noOf).filter((n) => n !== null);
    if (nos.includes(undefined)) return bad("board.related_invalid");
    f.related = [...new Set(nos)];
    if (f.related.length > RELATED_MAX) return bad("board.related_too_many", { max: RELATED_MAX });
  }
  return { ok: true, fields: f };
}
/** Check links against the database: the parent and related ones are tasks of the same board, not the task itself, the parent has no cycle (the parent's parent …
 *  is not this task). selfNo — the task number (null for a new one). An error in words or null. */
export async function linksProblem(env, board, selfNo, f) {
  if (f.parent_no) {
    if (f.parent_no === selfNo) return refuse("board.parent_self");
    let cur = f.parent_no;
    for (let depth = 0; cur && depth < PARENT_DEPTH; depth++) {
      if (cur === selfNo) return refuse("board.parent_cycle", { parent: f.parent_no, self: selfNo });
      const r = await env.DB.prepare("SELECT parent_no FROM board_notes WHERE board = ? AND task_no = ?")
        .bind(board, cur)
        .first();
      if (!r) return depth === 0 ? refuse("board.parent_not_found", { parent: f.parent_no }) : null;
      cur = r.parent_no;
    }
  }
  if (f.related?.length) {
    if (f.related.includes(selfNo)) return refuse("board.related_self");
    const found = new Set(
      (
        await env.DB.prepare(
          `SELECT task_no FROM board_notes WHERE board = ? AND task_no IN (${f.related.map(() => "?").join(",")})`,
        )
          .bind(board, ...f.related)
          .all()
      ).results.map((r) => r.task_no),
    );
    const missing = f.related.filter((n) => !found.has(n));
    if (missing.length) return refuse("board.related_not_found", { tasks: missing.map((n) => `№${n}`).join(", ") });
    // a link is written on both sides: the related task must not get more than RELATED_MAX (its link to this task is already counted)
    const theirs = await relatedOf(env, board, f.related);
    const full = f.related.filter((n) => (theirs.get(n) || []).filter((m) => m !== selfNo).length >= RELATED_MAX);
    if (full.length)
      return refuse("board.related_full", { tasks: full.map((n) => `№${n}`).join(", "), max: RELATED_MAX });
  }
  return null;
}
/** Write the "related to" list of task no whole (replaces the previous list): a pair once, the smaller number in a. */
async function saveRelated(env, board, no, related, at) {
  const stmts = [env.DB.prepare("DELETE FROM board_links WHERE board = ?1 AND (a = ?2 OR b = ?2)").bind(board, no)];
  for (const r of related)
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO board_links (board, a, b, created_at) VALUES (?, ?, ?, ?)").bind(
        board,
        Math.min(no, r),
        Math.max(no, r),
        at,
      ),
    );
  await env.DB.batch(stmts);
}
/** Related tasks for a list of numbers: no → [numbers ascending]. An empty list — no query. */
export async function relatedOf(env, board, nos) {
  const out = new Map();
  const list = [...new Set(nos.filter((n) => Number.isInteger(n)))];
  for (let i = 0; i < list.length; i += 45) {
    const part = list.slice(i, i + 45),
      marks = part.map(() => "?").join(",");
    const rows = (
      await env.DB.prepare(
        `SELECT a, b FROM board_links WHERE board = ? AND a IN (${marks}) UNION SELECT a, b FROM board_links WHERE board = ? AND b IN (${marks})`,
      )
        .bind(board, ...part, board, ...part)
        .all()
    ).results;
    for (const { a, b } of rows)
      for (const [x, y] of [
        [a, b],
        [b, a],
      ])
        if (part.includes(x))
          out.set(
            x,
            [...new Set([...(out.get(x) || []), y])].sort((p, q) => p - q),
          );
  }
  return out;
}

/** Day code: hash of salt, day (UTC), IP and User-Agent → 12 hex; the same as for clicks and the beacon (index.mjs → visitorOf).
 *  The salt is only the VISITOR_SALT secret: without it there is no code (null), not a weak hash with a public salt or the admin password as a key. */
export async function visitorCode(env, ip, ua) {
  if (!env.VISITOR_SALT) return null;
  const day = new Date().toISOString().slice(0, 10);
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${env.VISITOR_SALT}|${day}|${ip || ""}|${ua || ""}`),
    ),
  );
  return Array.from(bytes.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** The client from the request: a person's IP and UA come from Pages functions in headers (the request is already under the password), the voter agent:<name> —
 *  only through an explicit voter field from a trusted call (team key, MCP token, admin). */
export function clientOf(request, body = {}) {
  const h = request.headers;
  const voter = typeof body.voter === "string" && AGENT_RE.test(body.voter) ? cleanLine(body.voter, 66) : null;
  return {
    ip: h.get("x-client-ip") || h.get("cf-connecting-ip") || "",
    ua: h.get("x-client-ua") || h.get("user-agent") || "",
    voter,
    country: h.get("x-client-country") || request.cf?.country || null,
  };
}
/** The voter: agent:<name> from a trusted call, otherwise the day code; without a salt (null) limits cannot be counted, writing is impossible. */
const voterOf = async (env, client) => {
  if (client.voter) return client.voter;
  const code = await visitorCode(env, client.ip, client.ua);
  return code ? `v:${code}` : null;
};
const NOT_CONFIGURED = { status: 503, body: refuse("board.not_configured") };
const iso = (ms) => new Date(ms).toISOString();
/** The board in which the caller looks for a note: a note of another board does not exist for them (a team thread cannot be opened from a public address). */
const boardMismatch = (note, want) => !!want && note.board !== boardOf(want);

// ---------- reading ----------

const SELECT =
  "SELECT n.*, (SELECT COUNT(*) FROM board_notes r WHERE r.parent_id = n.id AND r.hidden = 0) AS replies FROM board_notes n";
const shape = (r) => ({
  id: r.id,
  board: r.board,
  kind: r.kind,
  status: r.status,
  parent_id: r.parent_id,
  author: r.author,
  text: r.text,
  tags: r.tags ? r.tags.split(",").filter(Boolean) : [],
  source: r.source,
  created_at: r.created_at,
  updated_at: r.updated_at,
  ups: r.ups,
  downs: r.downs,
  score: r.ups - r.downs,
  hidden: !!r.hidden,
  replies: r.replies || 0,
  task_no: r.task_no ?? null,
  assignee: r.assignee,
  done_by: r.done_by,
  approved_by: r.approved_by,
  country: r.country,
  role: r.role ?? null,
  human: !!r.human,
  due: r.due ?? null,
  start: r.start ?? null,
  level: r.level ?? null,
  expect: r.expect ?? null,
  metric: r.metric ?? null,
  returns: r.returns || 0,
  estimate: r.estimate ?? null,
  type: r.type ?? null,
  parent_no: r.parent_no ?? null,
  repeat_days: r.repeat_days ?? null,
  archived: !!r.archived_at,
  archived_at: r.archived_at ?? null,
  archived_by: r.archived_by ?? null,
  archive_note: r.archive_note ?? null,
});
export const getNote = async (env, id) => {
  const r = await env.DB.prepare(`${SELECT} WHERE n.id = ?`).bind(id).first();
  return r ? shape(r) : null;
};
const boardOf = (v) => (v === "public" ? "public" : "admin"); // not given — the team board; public remains only in old records
/** Task id by its number №N on the board; none — null. */
export async function idOfTaskNo(env, no, board = "admin") {
  const n = Number(no);
  if (!Number.isInteger(n) || n <= 0) return null;
  const r = await env.DB.prepare("SELECT id FROM board_notes WHERE board = ? AND task_no = ?")
    .bind(boardOf(board), n)
    .first();
  return r?.id ?? null;
}
/** "#<id>" references in texts and archive reasons (old records): id → { id, kind, parent_id, task_no } of the same board, so the admin
 *  shows «№N» for a task and "reply" for a reply without rewriting the text in the database. At most REFS_MAX numbers per answer — selection by key. */
const REFS_MAX = 300;
const REF_RE = /(?<![\p{L}\p{N}_&#])#(\d{1,9})(?![\p{L}\p{N}_])/gu;
export function refIds(notes) {
  const ids = new Set(),
    own = new Set(notes.map((n) => n.id));
  for (const n of notes)
    for (const s of [n.text, n.archive_note])
      for (const m of String(s || "").matchAll(REF_RE)) {
        const id = Number(m[1]);
        if (!own.has(id)) ids.add(id);
        if (ids.size >= REFS_MAX) return [...ids];
      }
  return [...ids];
}
export async function refsOf(env, notes, board) {
  const out = {};
  for (const n of notes) out[n.id] = { id: n.id, kind: n.kind, parent_id: n.parent_id, task_no: n.task_no ?? null };
  const ids = refIds(notes);
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = (
      await env.DB.prepare(
        `SELECT id, kind, parent_id, task_no FROM board_notes WHERE id IN (${part.map(() => "?").join(",")}) AND board = ? AND hidden = 0`,
      )
        .bind(...part, board)
        .all()
    ).results;
    for (const r of rows) out[r.id] = { id: r.id, kind: r.kind, parent_id: r.parent_id, task_no: r.task_no ?? null };
  }
  return out;
}

/** Condition for "a note with a tag". Tags are one comma-separated string, so we look for ",tag," in ",tags,"; "_" in a tag is a letter for LIKE, not a wildcard. */
export function tagClause(raw) {
  const t = String(raw ?? "")
    .trim()
    .replace(/^#/, "")
    .toLowerCase();
  return TAG_RE.test(t)
    ? { tag: t, sql: "(',' || n.tags || ',') LIKE ? ESCAPE '\\'", arg: `%,${t.replace(/[\\%_]/g, "\\$&")},%` }
    : null;
}

/** Board note list: roots and all tasks (replies — by parent), filters by kind, status and tag, sort top | new | active, cursor before.
 *  A task assigned as a reply in a thread (a team lead splits a task to a worker) is a task like any other: it is on the kanban board and in the
 *  assignee's queue (assignee=…), its thread is the root (parent_id). Without this only the thread saw it, and the role's queue was empty.
 *  Archived notes are not in the list: archived=1 — archive only, archived=all — everything; with a search (q) without archived — everything,
 *  archived=0 — search without the archive. */
/** Board search: query → words; a note matches if it contains every word — case-insensitive, «ё» = «е».
 *  "#123" — a note number (or a reference to it in the text), "@id" — a role: author, assignee or mentioned in the text. Searched: text, "done
 *  when", metric, tags, author signature and assignee. SQLite without ICU cannot fold Cyrillic case, so the comparison is here, in code.
 *  Endings: for words of six letters or more the last two are ignored («автокомментарий» finds «автокомментария», «роликов» — «ролик»);
 *  short words are searched as is, so that «ролик» does not find «роли». */
const fold = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/ё/g, "е");
export function searchTerms(raw) {
  return [
    ...new Set(
      fold(String(raw ?? "").slice(0, 200))
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ].slice(0, 8);
}
export function matchesSearch(n, terms) {
  const hay = fold(
    [n.text, n.expect, n.metric, Array.isArray(n.tags) ? n.tags.join(" ") : n.tags, n.author, n.assignee, n.role]
      .filter(Boolean)
      .join(" \n "),
  );
  return terms.every((t) => {
    const id = t.match(/^#(\d{1,9})$/);
    if (id) return n.id === Number(id[1]) || new RegExp(`#${id[1]}(?!\\d)`).test(hay);
    const no = t.match(/^№(\d{1,9})$/);
    if (no) return n.task_no === Number(no[1]) || new RegExp(`№\\s?${no[1]}(?!\\d)`).test(hay);
    const who = t.match(/^@([a-z][a-z0-9_-]{1,31})$/);
    if (who) return n.role === who[1] || n.assignee === who[1] || hay.includes(t);
    return hay.includes([...t].length >= 6 ? [...t].slice(0, -2).join("") : t);
  });
}
const SEARCH_SCAN = 5000; // how many latest notes the search looks through: the board grows by dozens a day

export async function listNotes(env, params) {
  const board = boardOf(params.get("board"));
  const moderation = params.get("moderation") === "1",
    all = params.get("all") === "1";
  const where = ["n.board = ?"],
    args = [board];
  if (!moderation) where.push("n.hidden = 0");
  if (!all) where.push(`(n.ups - n.downs) > ${HIDE_BELOW}`);
  const parent = Number(params.get("parent")) || 0,
    terms = searchTerms(params.get("q"));
  // the search covers replies too: found in a thread means found
  if (parent) {
    where.push("n.parent_id = ?");
    args.push(parent);
  } else if (!terms.length) where.push("(n.parent_id IS NULL OR n.kind = 'task')");
  // a search without an archive flag searches everything: a find from the archive comes with archived=true and archive_note
  const archived = params.get("archived") ?? (terms.length ? "all" : null);
  if (!parent && archived !== "all")
    where.push(archived === "1" ? "n.archived_at IS NOT NULL" : "n.archived_at IS NULL");
  const kind = params.get("kind"),
    status = params.get("status");
  if (kind && KINDS.includes(kind)) {
    where.push("n.kind = ?");
    args.push(kind);
  }
  if (status && STATUSES.includes(status)) {
    where.push("n.status = ?");
    args.push(status);
  }
  // type and parent: type=task also covers tasks without a type (empty = "task"); parent_no — subtasks of task №N
  const type = params.get("type"),
    parentNo = Number(params.get("parent_no")) || 0;
  if (type && TASK_TYPES.includes(type)) {
    where.push(type === "task" ? "n.kind = 'task' AND (n.type IS NULL OR n.type = 'task')" : "n.type = ?");
    if (type !== "task") args.push(type);
  }
  if (parentNo > 0) {
    where.push("n.parent_no = ?");
    args.push(parentNo);
  }
  const tag = tagClause(params.get("tag"));
  if (tag) {
    where.push(tag.sql);
    args.push(tag.arg);
  }
  const roleF = String(params.get("role") || "").toLowerCase(),
    assigneeF = String(params.get("assignee") || "").toLowerCase();
  if (ROLE_ID_RE.test(roleF)) {
    where.push("n.role = ?");
    args.push(roleF);
  }
  if (ROLE_ID_RE.test(assigneeF)) {
    where.push("n.assignee = ?");
    args.push(assigneeF);
  }
  const since = params.get("since"),
    before = params.get("before");
  if (since && !Number.isNaN(Date.parse(since))) {
    where.push("n.created_at >= ?");
    args.push(new Date(since).toISOString());
  }
  if (before && !Number.isNaN(Date.parse(before))) {
    where.push("n.created_at < ?");
    args.push(new Date(before).toISOString());
  }
  const sort = params.get("sort");
  // the second key is id: notes of one millisecond (a task and a reply from one run) come in a stable order
  const order =
    sort === "top"
      ? "(n.ups - n.downs) DESC, n.created_at DESC, n.id DESC"
      : sort === "active"
        ? "n.updated_at DESC, n.id DESC"
        : parent
          ? "n.created_at ASC, n.id ASC"
          : "n.created_at DESC, n.id DESC";
  const limit = Math.min(Math.max(Number(params.get("limit")) || 100, 1), 500);
  if (terms.length) {
    const scanned = (
      await env.DB.prepare(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`)
        .bind(...args, SEARCH_SCAN)
        .all()
    ).results.map(shape);
    const found = scanned.filter((n) => matchesSearch(n, terms));
    const notes = await withRelated(env, board, found.slice(0, limit));
    return {
      board,
      sort: sort === "top" || sort === "active" ? sort : "new",
      q: terms.join(" "),
      found: found.length,
      notes,
      next: null,
      refs: await refsOf(env, notes, board),
      limits: LIMITS[board],
    };
  }
  const rows = (
    await env.DB.prepare(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`)
      .bind(...args, limit)
      .all()
  ).results;
  const notes = await withRelated(env, board, rows.map(shape));
  return {
    board,
    sort: sort === "top" || sort === "active" ? sort : "new",
    notes,
    next: rows.length === limit && !sort ? rows.at(-1).created_at : null,
    refs: await refsOf(env, notes, board),
    limits: LIMITS[board],
  };
}

/** List tasks get related: numbers of related tasks; other notes have no such field. */
async function withRelated(env, board, notes) {
  const tasks = notes.filter((n) => n.task_no);
  if (!tasks.length) return notes;
  const rel = await relatedOf(
    env,
    board,
    tasks.map((n) => n.task_no),
  );
  for (const n of tasks) n.related = rel.get(n.task_no) || [];
  return notes;
}
/** A task's tree: parent, subtasks and related — briefly (number, id, type, status, assignee, title), for links and
 *  statuses in the thread. Hidden ones are not shown; archived ones are marked. */
const TITLE_MAX = 120;
const brief = (r) => ({
  id: r.id,
  task_no: r.task_no,
  type: r.type ?? null,
  status: r.status,
  assignee: r.assignee ?? null,
  archived: !!r.archived_at,
  title: cut(
    String(r.text || "")
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) || "",
    TITLE_MAX,
  ),
});
const BRIEF_COLS = "id, task_no, type, status, assignee, archived_at, text";
async function treeOf(env, note) {
  const related = (await relatedOf(env, note.board, [note.task_no])).get(note.task_no) || [];
  const children = (
    await env.DB.prepare(
      `SELECT ${BRIEF_COLS} FROM board_notes WHERE board = ? AND parent_no = ? AND hidden = 0 ORDER BY task_no LIMIT 200`,
    )
      .bind(note.board, note.task_no)
      .all()
  ).results.map(brief);
  const want = [...new Set([note.parent_no, ...related].filter(Boolean))];
  const byNo = new Map(
    want.length
      ? (
          await env.DB.prepare(
            `SELECT ${BRIEF_COLS} FROM board_notes WHERE board = ? AND hidden = 0 AND task_no IN (${want.map(() => "?").join(",")})`,
          )
            .bind(note.board, ...want)
            .all()
        ).results.map((r) => [r.task_no, brief(r)])
      : [],
  );
  return {
    related,
    tree: {
      parent: note.parent_no ? byNo.get(note.parent_no) || null : null,
      children,
      related: related.map((n) => byNo.get(n)).filter(Boolean),
    },
  };
}

/** Thread: the note and its replies in order; for a task — its tree (tree: parent, subtasks, related). */
export async function thread(env, id, params) {
  const moderation = params.get("moderation") === "1";
  const note = await getNote(env, id);
  if (!note || (note.hidden && !moderation) || boardMismatch(note, params.get("board"))) return null;
  const rows = (
    await env.DB.prepare(
      `${SELECT} WHERE n.parent_id = ?${moderation ? "" : " AND n.hidden = 0"} ORDER BY n.created_at ASC, n.id ASC LIMIT 500`,
    )
      .bind(id)
      .all()
  ).results;
  const replies = rows.map(shape);
  let tree = null;
  if (note.task_no) {
    const t = await treeOf(env, note);
    note.related = t.related;
    tree = t.tree;
  }
  return {
    board: note.board,
    note,
    replies,
    ...(tree ? { tree } : {}),
    refs: await refsOf(env, [note, ...replies], note.board),
    limits: LIMITS[note.board],
  };
}

// ---------- writing ----------

/** New note: check, protection against repeats (ref of a webhook or letter; the same text from the same voter within 10 minutes),
 *  rate limits, a reply goes to the thread root of the same board. Returns { status, body }. */
/** Measurement in a report (Tyoma, 15.12): a line with the word for "before" and a digit, and one with the word for "after" and a digit.
 *  The words are written as escapes so that the catalog-only rule for Russian text in workers stays honest. */
const BEFORE_RE = /(?<![\p{L}\d])\u0434\u043e(?![\p{L}\d])[^\n]*\d/iu;
const AFTER_RE = /(?<![\p{L}\d])\u043f\u043e\u0441\u043b\u0435(?![\p{L}\d])[^\n]*\d/iu;
export const hasBeforeAfter = (text) => BEFORE_RE.test(text) && AFTER_RE.test(text);
/** Whether the task thread holds a report (kind=report) with a before/after measurement.
 *  A task that is itself a reply lives in its parent's thread: replies to it are filed under the root (thread()), so its
 *  reports are the newer reports of that thread that name the task number (the number sign is written as an escape). */
async function hasMeasurement(env, task) {
  const { results } = await env.DB.prepare(
    "SELECT text FROM board_notes WHERE parent_id = ? AND kind = 'report' AND hidden = 0",
  )
    .bind(task.id)
    .all();
  if ((results || []).some((r) => hasBeforeAfter(r.text))) return true;
  if (!task.parent_id || !task.task_no) return false;
  const mark = `\u2116${task.task_no}`;
  const sibs = await env.DB.prepare(
    "SELECT text FROM board_notes WHERE parent_id = ? AND id > ? AND kind = 'report' AND hidden = 0",
  )
    .bind(task.parent_id, task.id)
    .all();
  return (sibs.results || []).some((r) => new RegExp(`${mark}(?!\\d)`).test(r.text) && hasBeforeAfter(r.text));
}

const SIMILAR_DAYS = 30;
const SIMILAR_MAX = 5;
const WORD_MIN = 4; // shorter words are conjunctions and prepositions, not the topic
const wordsOf = (text) =>
  new Set(
    String(text ?? "")
      .toLowerCase()
      .replace(/\u0451/g, "\u0435")
      .match(/[\p{L}\d]+/gu)
      ?.filter((w) => w.length >= WORD_MIN) ?? [],
  );
/** Two tasks are similar: at least 4 shared words and 40% of the shorter text, or a shared tag and 2 shared words. */
export function similarTasks(note, other) {
  const a = wordsOf(note.text),
    b = wordsOf(other.text);
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const tagsB = new Set(
    String(other.tags ?? "")
      .split(",")
      .filter(Boolean),
  );
  const sharedTag = (note.tags || []).some((t) => tagsB.has(t));
  const smaller = Math.min(a.size, b.size) || 1;
  return (shared >= 4 && shared / smaller >= 0.4) || (sharedTag && shared >= 2);
}
/** Tasks of the last 30 days (any status) similar to the new one: { no, status, text }, newest first, at most SIMILAR_MAX. */
async function similarRecent(env, board, note, now) {
  const { results } = await env.DB.prepare(
    "SELECT task_no, status, text, tags FROM board_notes WHERE board = ? AND kind = 'task' AND task_no IS NOT NULL AND hidden = 0 AND created_at >= ? ORDER BY id DESC",
  )
    .bind(board, iso(now - SIMILAR_DAYS * 86_400_000))
    .all();
  return (results || [])
    .filter((r) => similarTasks(note, r))
    .slice(0, SIMILAR_MAX)
    .map((r) => ({ no: r.task_no, status: r.status || "open", text: String(r.text).split("\n")[0].slice(0, 100) }));
}

export async function createNote(env, input, client) {
  const board = boardOf(input?.board);
  if (board === "public") return GONE;
  const v = validate(input, board);
  if (!v.ok) return { status: v.status, body: refuse(v.error, v.params) };
  const note = v.note,
    lim = LIMITS[board],
    now = Date.now();
  // Author role: actor_id from a trusted call (Pages: admin password → admin, role token → its id, old named token → by name).
  // The server signs: an agent cannot write as a person or another role. Without a role — 403: the team board has no anonymous users.
  const actor = await actorOf(env, input);
  if (!actor) return { status: 403, body: refuse("board.role_required") };
  if (actor.state === "paused")
    return {
      status: 423,
      body: actor.pause_note
        ? refuse("board.role_paused_write_note", { name: actor.name, note: actor.pause_note })
        : refuse("board.role_paused_write", { name: actor.name }),
    };
  if (actor.state === "fired") return { status: 401, body: refuse("board.role_fired") };
  if (isService(actor) && !SERVICE_NOTE_KINDS.includes(note.kind))
    return { status: 403, body: refuse("org.service_denied") };
  const unreachable = await unreachableProblem(env, actor, {
    text: note.text,
    tags: note.tags,
    assignee: note.kind === "task" ? note.assignee : null,
  });
  if (unreachable) return { status: 422, body: unreachable };
  note.author = actor.kind === "owner" ? cleanLine(input?.author, 60) || actor.name : actor.name;
  const human = actor.kind === "owner" || actor.kind === "human" ? 1 : 0;
  if (note.kind === "task") {
    // a task is always for someone: down the chain or to Tyoma (then with an urgency level)
    if (!note.assignee) return { status: 400, body: refuse("board.assignee_required") };
    const target = await getRole(env, note.assignee);
    if (!target || target.state === "fired")
      return { status: 400, body: refuse("board.assignee_not_found", { id: note.assignee }) };
    if (target.state === "planned")
      return { status: 400, body: refuse("board.assignee_planned_hire", { name: target.name }) };
    if (isService(target)) return { status: 403, body: refuse("board.assignee_service", { name: target.name }) };
    const viaBoss = target.kind === "owner" && ownerTaskViaBoss(actor, target);
    if (viaBoss) return { status: 403, body: viaBoss };
    if (!mayAssign(actor, target))
      return {
        status: 403,
        body: refuse("board.assign_denied_chain", { actor: actor.name, target: target.name }),
      };
    if (target.kind === "owner" && !note.level) note.level = "week"; // a task for Tyoma without priority — "this week"; for others priority is optional
    const need = planNeeds(note, target.kind);
    if (need) return { status: 400, body: need };
    const allowedStatus = mayTransition(
      actor,
      { assignee: note.assignee, assignee_kind: target.kind, status: "open" },
      note.status,
    );
    if (note.status !== "open" && allowedStatus) return { status: 403, body: allowedStatus };
    const linkErr = await linksProblem(env, board, null, note);
    if (linkErr) return { status: 400, body: linkErr };
  }
  const voter = await voterOf(env, client);
  if (!voter) return NOT_CONFIGURED;
  // the memo ref is reserved for the role memo (catchup.mjs): an ordinary note cannot take it or intercept it
  if (note.ref && note.ref.startsWith("memo:")) return { status: 400, body: refuse("board.memo_ref_reserved") };
  if (note.ref) {
    const same = await env.DB.prepare("SELECT id FROM board_notes WHERE ref = ?").bind(note.ref).first();
    if (same) return { status: 200, body: { note: await getNote(env, same.id), existing: true } };
  }
  const dup = await env.DB.prepare(
    "SELECT id FROM board_notes WHERE voter = ? AND board = ? AND text = ? AND created_at >= ? ORDER BY id DESC LIMIT 1",
  )
    .bind(voter, board, note.text, iso(now - DUP_MINUTES * 60_000))
    .first();
  if (dup) return { status: 200, body: { note: await getNote(env, dup.id), existing: true } };
  // similar tasks of the last 30 days: created only by a second call with dup_checked (Tyoma, 15.12); the owner and the system are not checked
  if (note.kind === "task" && input?.dup_gate === true && input?.dup_checked !== true && actor.kind !== "owner") {
    const similar = await similarRecent(env, board, note, now);
    if (similar.length)
      return {
        status: 409,
        body: {
          ...refuse("board.similar_tasks", {
            list: similar.map((x) => `№${x.no} (${x.status}) ${x.text}`).join("; "),
          }),
          similar,
        },
      };
  }
  const dayAgo = iso(now - 86_400_000),
    hourAgo = iso(now - 3_600_000);
  if (!voter.startsWith("agent:")) {
    const c = await env.DB.prepare(
      "SELECT SUM(created_at >= ?1) AS h, COUNT(*) AS d FROM board_notes WHERE voter = ?2 AND created_at >= ?3",
    )
      .bind(hourAgo, voter, dayAgo)
      .first();
    if ((c?.h || 0) >= lim.perHour)
      return {
        status: 429,
        body: { ...refuse("board.notes_per_hour", { max: lim.perHour }), retry_after: 3600 },
      };
    if ((c?.d || 0) >= lim.perDay)
      return {
        status: 429,
        body: { ...refuse("board.notes_per_day", { max: lim.perDay }), retry_after: 86_400 },
      };
  }
  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_notes WHERE board = ? AND created_at >= ?")
    .bind(board, dayAgo)
    .first();
  if ((total?.n || 0) >= lim.boardPerDay)
    return { status: 429, body: { ...refuse("board.board_full"), retry_after: 3600 } };
  let parent = null;
  if (note.parent) {
    const p = await env.DB.prepare("SELECT id, parent_id, board, hidden FROM board_notes WHERE id = ?")
      .bind(note.parent)
      .first();
    if (!p || p.board !== board || p.hidden) return { status: 400, body: refuse("board.parent_note_not_found") };
    parent = p.parent_id || p.id; // replies are one level deep, to the thread root
  }
  const at = iso(now);
  // task number — MAX+1 over the board in the same INSERT (one query — one D1 write, no race between two tasks); notes and replies have no number
  const row = await env.DB.prepare(`${insertSql("INSERT")} RETURNING id, task_no`)
    .bind(
      board,
      parent,
      note.kind,
      note.status,
      note.author,
      note.text,
      note.tags.join(","),
      note.source,
      voter,
      note.ref,
      client.country ? String(client.country).slice(0, 2).toUpperCase() : null,
      at,
      actor.id,
      human,
      note.assignee ?? null,
      note.due ?? null,
      note.level ?? null,
      note.expect ?? null,
      note.metric ?? null,
      note.estimate ?? null,
      note.start ?? null,
      note.type ?? null,
      note.parent_no ?? null,
      note.repeat_days ?? null,
    )
    .first();
  const id = row.id;
  if (parent) await env.DB.prepare("UPDATE board_notes SET updated_at = ? WHERE id = ?").bind(at, parent).run();
  if (note.related?.length && row.task_no) await saveRelated(env, board, row.task_no, note.related, at);
  return { status: 201, body: { note: await getNote(env, id) } };
}

// The only write to board_notes (except the role memo, catchup.mjs): the task number is MAX+1 over the board in the same query
// (one query — one D1 write, no race between two tasks); notes and replies have no number. Order of values — as the columns below.
const NOTE_COLUMNS =
  "board, parent_id, kind, status, author, text, tags, source, voter, ref, country, created_at, updated_at, role, human, assignee, due, level, expect, metric, estimate, start, type, parent_no, repeat_days, task_no";
const NOTE_VALUES =
  "?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, CASE WHEN ?3 = 'task' THEN (SELECT COALESCE(MAX(task_no), 0) + 1 FROM board_notes WHERE board = ?1) END";
const insertSql = (verb) => `${verb} INTO board_notes (${NOTE_COLUMNS}) VALUES (${NOTE_VALUES})`;

/**
 * A note or task from the system (go worker cron), not from a role: no chain checks, limits or token signature — the caller sets them.
 * Only with a ref: a repeat is stopped by the unique index board_notes_ref (INSERT OR IGNORE). Board — admin, source — auto, human = 0, no role.
 * Returns the id of the new record or null if a record with this ref already exists.
 */
export async function insertSystemNote(
  env,
  {
    kind = "note",
    status = null,
    author,
    text,
    tags,
    voter,
    ref,
    at,
    assignee = null,
    level = null,
    expect = null,
    estimate = null,
  },
) {
  if (!ref) throw new Error("insertSystemNote: нужен ref — без него повтор крона плодит дубли");
  const r = await env.DB.prepare(insertSql("INSERT OR IGNORE"))
    .bind(
      "admin",
      null,
      kind,
      status,
      author,
      text,
      tags,
      "auto",
      voter,
      ref,
      null,
      at,
      null,
      0,
      assignee,
      null,
      level,
      expect,
      null,
      estimate,
      null,
      null,
      null,
      null,
    )
    .run();
  return r.meta?.changes ? r.meta.last_row_id : null;
}

/** Vote: dir up | down | none (1 | -1 | 0); one per note per voter, a repeat replaces it, none removes it. */
export async function vote(env, id, body, client) {
  const d = body?.dir;
  const dir = d === "up" || d === 1 || d === "1" ? 1 : d === "down" || d === -1 || d === "-1" ? -1 : 0;
  const note = await env.DB.prepare("SELECT id, board, hidden FROM board_notes WHERE id = ?").bind(id).first();
  if (!note || note.hidden || boardMismatch(note, body?.board)) return { status: 404, body: { error: "not found" } };
  const voter = await voterOf(env, client),
    now = Date.now(),
    lim = LIMITS[note.board];
  if (!voter) return NOT_CONFIGURED;
  if (!voter.startsWith("agent:")) {
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_votes WHERE voter = ? AND created_at >= ?")
      .bind(voter, iso(now - 86_400_000))
      .first();
    if ((c?.n || 0) >= lim.votesPerDay)
      return {
        status: 429,
        body: { ...refuse("board.votes_per_day", { max: lim.votesPerDay }), retry_after: 3600 },
      };
  }
  const at = iso(now);
  const stmts = [
    dir === 0
      ? env.DB.prepare("DELETE FROM board_votes WHERE note_id = ? AND voter = ?").bind(id, voter)
      : env.DB.prepare(
          "INSERT INTO board_votes (note_id, voter, dir, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(note_id, voter) DO UPDATE SET dir = excluded.dir, created_at = excluded.created_at",
        ).bind(id, voter, dir, at),
    env.DB.prepare(
      "UPDATE board_notes SET ups = (SELECT COUNT(*) FROM board_votes WHERE note_id = ?1 AND dir = 1), downs = (SELECT COUNT(*) FROM board_votes WHERE note_id = ?1 AND dir = -1), updated_at = ?2 WHERE id = ?1",
    ).bind(id, at),
  ];
  await env.DB.batch(stmts);
  return { status: 200, body: { note: await getNote(env, id), vote: dir } };
}

/** Task status by the transition machine; who moved it goes into assignee / done_by / approved_by. */
export async function setStatus(env, id, body, client) {
  const cur = await env.DB.prepare(
    "SELECT id, board, kind, status, hidden, assignee, role, metric, parent_id, task_no, repeat_days, text, tags, expect, estimate, level, due, start, author FROM board_notes WHERE id = ?",
  )
    .bind(id)
    .first();
  if (!cur || cur.hidden || boardMismatch(cur, body?.board)) return { status: 404, body: { error: "not found" } };
  if (cur.kind !== "task") return { status: 400, body: refuse("board.status_tasks_only") };
  const to = STATUSES.includes(body?.status) ? body.status : null;
  if (!to) return { status: 400, body: refuse("board.status_invalid", { statuses: STATUSES.join(", ") }) };
  const from = cur.status || "open",
    allowed = TRANSITIONS[from] || [];
  if (!allowed.includes(to))
    return {
      status: 409,
      body: {
        ...refuse("board.transition_invalid", { from, allowed: allowed.join(", ") }),
        status: from,
        allowed,
      },
    };
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const actor = gate.actor;
  const target = cur.assignee ? await getRole(env, cur.assignee) : null;
  const why = mayTransition(
    actor,
    { assignee: cur.assignee, assignee_kind: target?.kind || null, status: from, poster: cur.role },
    to,
  );
  if (why) return { status: 403, body: why };
  if (
    (to === "done" || to === "approved") &&
    cur.metric &&
    target?.kind !== "owner" &&
    !(await hasMeasurement(env, cur))
  )
    return { status: 422, body: refuse("board.measurement_required", { metric: cur.metric }) };
  const by = actor.name;
  const sets = ["status = ?", "updated_at = ?"],
    args = [to, iso(Date.now())];
  if (to === "done") {
    sets.push("done_by = ?");
    args.push(by);
  }
  if (to === "approved" || to === "rejected") {
    sets.push("approved_by = ?");
    args.push(by);
  }
  if (to === "rejected") sets.push("returns = returns + 1"); // returns are counted: returned twice is a signal under the team rules
  await env.DB.prepare(`UPDATE board_notes SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  const next = to === "done" && cur.repeat_days ? await spawnRepeat(env, cur, args[1]) : null;
  return { status: 200, body: { note: await getNote(env, id), from, ...(next ? { next } : {}) } };
}

/** Day YYYY-MM-DD plus n days (calendar arithmetic in UTC, so it does not depend on the machine zone). */
const addDays = (day, n) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The next copy of a repeating task, made when the task is closed: the same assignee, text, expectation, metric, estimate and level,
 * open, start = closing day + repeat_days, due = start + the original due-start span (or + repeat_days), related to the closed one.
 * The ref "repeat:<№>" is unique, so closing the same task again does not make a second copy.
 * Returns the number of the new task, or null if the copy already exists.
 */
async function spawnRepeat(env, cur, closedAt) {
  const day = viennaDay(closedAt);
  const start = addDays(day, cur.repeat_days);
  const span = cur.due && cur.start && cur.due >= cur.start ? daysBetween(cur.start, cur.due) : null;
  const due = addDays(start, span ?? cur.repeat_days);
  const ref = `repeat:${cur.task_no}`;
  const r = await env.DB.prepare(`${insertSql("INSERT OR IGNORE")} RETURNING task_no`)
    .bind(
      cur.board,
      null,
      "task",
      "open",
      cur.author,
      cur.text,
      cur.tags ?? "",
      "auto",
      `repeat:${cur.task_no}`,
      ref,
      null,
      closedAt,
      cur.role,
      0,
      cur.assignee,
      due,
      cur.level,
      cur.expect,
      cur.metric,
      cur.estimate,
      start,
      null,
      cur.parent_no ?? null,
      cur.repeat_days,
    )
    .first();
  if (!r?.task_no) return null;
  await saveRelated(env, cur.board, r.task_no, [cur.task_no], closedAt);
  return r.task_no;
}
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const viennaDay = (isoTime) => {
  const { year, month, day } = dayParts(new Date(isoTime));
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

/** Task plan: assignee, due date, start, level, "done when", metric, estimate; type, parent and "related to". Changed by the owner, a team lead, ceo and the task author. */
export async function setPlan(env, id, body) {
  const cur = await env.DB.prepare("SELECT id, board, kind, hidden, role, assignee FROM board_notes WHERE id = ?")
    .bind(id)
    .first();
  if (!cur || cur.hidden || boardMismatch(cur, body?.board)) return { status: 404, body: { error: "not found" } };
  if (cur.kind !== "task") return { status: 400, body: refuse("board.plan_tasks_only") };
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const actor = gate.actor;
  if (!(actor.kind === "owner" || actor.kind === "lead" || actor.kind === "ceo" || actor.id === cur.role))
    return { status: 403, body: refuse("board.plan_denied") };
  const p = planFields(body),
    l = linkFields(body);
  if (!p.ok) return { status: p.status, body: refuse(p.error, p.params) };
  if (!l.ok) return { status: l.status, body: refuse(l.error, l.params) };
  const f = p.fields,
    links = l.fields;
  if (f.assignee !== undefined && f.assignee) {
    if (f.assignee !== cur.assignee) {
      const unreachable = await unreachableProblem(env, actor, { assignee: f.assignee });
      if (unreachable) return { status: 422, body: unreachable };
    }
    const target = await getRole(env, f.assignee);
    if (!target || target.state === "fired")
      return { status: 400, body: refuse("board.assignee_not_found", { id: f.assignee }) };
    if (target.state === "planned")
      return { status: 400, body: refuse("board.assignee_planned", { name: target.name }) };
    if (!mayAssign(actor, target))
      return {
        status: 403,
        body:
          (target.kind === "owner" && ownerTaskViaBoss(actor, target)) ||
          refuse("board.assign_denied", { actor: actor.name, target: target.name }),
      };
    if (target.kind === "owner" && f.level === undefined) f.level = "week";
  }
  // the resulting plan after an edit must not lose the due date, expectation and metric
  const full = await env.DB.prepare(
    "SELECT assignee, due, start, level, expect, metric, estimate, repeat_days, type, parent_no, task_no FROM board_notes WHERE id = ?",
  )
    .bind(id)
    .first();
  const merged = { ...full, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) };
  const targetKind = merged.assignee ? (await getRole(env, merged.assignee))?.kind : null;
  // only type and links — the plan is not checked: an old task with a past due date can be attached to an epic
  const planTouched = Object.values(f).some((v) => v !== undefined);
  if (targetKind && planTouched) {
    const need = planNeeds(merged, targetKind);
    if (need) return { status: 400, body: need };
  }
  const linkErr = await linksProblem(env, cur.board, full.task_no, links);
  if (linkErr) return { status: 400, body: linkErr };
  const sets = [],
    args = [];
  for (const k of ["assignee", "due", "start", "level", "expect", "metric", "estimate", "repeat_days"])
    if (f[k] !== undefined) {
      sets.push(`${k} = ?`);
      args.push(f[k]);
    }
  for (const k of ["type", "parent_no"])
    if (links[k] !== undefined) {
      sets.push(`${k} = ?`);
      args.push(links[k]);
    }
  if (!sets.length && links.related === undefined) return { status: 400, body: refuse("board.nothing_to_change") };
  const at = iso(Date.now());
  sets.push("updated_at = ?");
  args.push(at);
  await env.DB.prepare(`UPDATE board_notes SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  if (links.related !== undefined) await saveRelated(env, cur.board, full.task_no, links.related, at);
  // which fields the edit actually changed (the form sends the whole plan): for the wake — so that moving the start wakes once
  const changed = [
    ...Object.keys(f).filter((k) => f[k] !== undefined && (f[k] ?? null) !== (full?.[k] ?? null)),
    ...["type", "parent_no"].filter((k) => links[k] !== undefined && (links[k] ?? null) !== (full?.[k] ?? null)),
  ];
  return { status: 200, body: { note: await getNote(env, id), changed } };
}

/** The caller's role: actor_id (role id). Sign-in by signature (old named MCP tokens) no longer exists. */
async function actorOf(env, body) {
  const id = String(body?.actor_id ?? "")
    .trim()
    .toLowerCase();
  return id ? getRole(env, id) : null;
}
/** Role check for a write: no role — 403, paused — 423, fired — 401. */
export async function roleGate(env, body) {
  const actor = await actorOf(env, body);
  if (!actor) return { error: { status: 403, body: refuse("board.role_required") } };
  if (actor.state === "paused")
    return {
      error: {
        status: 423,
        body: actor.pause_note
          ? refuse("board.role_paused_note", { name: actor.name, note: actor.pause_note })
          : refuse("board.role_paused", { name: actor.name }),
      },
    };
  if (actor.state === "fired") return { error: { status: 401, body: refuse("board.role_fired") } };
  return { actor };
}
const GONE = { status: 410, body: refuse("board.public_gone") };

/** Hide or restore a note (admin moderation). */
export async function hide(env, id, body) {
  const cur = await env.DB.prepare("SELECT id FROM board_notes WHERE id = ?").bind(id).first();
  if (!cur) return { status: 404, body: { error: "not found" } };
  const hidden = body?.hidden === false || body?.hidden === "0" || body?.hidden === 0 ? 0 : 1;
  await env.DB.prepare("UPDATE board_notes SET hidden = ?, updated_at = ? WHERE id = ?")
    .bind(hidden, iso(Date.now()), id)
    .run();
  return { status: 200, body: { note: await getNote(env, id) } };
}

/** To the archive with a reason, or back. The whole note goes (the thread root) or a task — it is on the board even if assigned as a reply in a thread;
 *  nothing is deleted, the thread still opens by number. */
export async function archive(env, id, body, client) {
  const cur = await env.DB.prepare(
    "SELECT id, board, parent_id, kind, hidden, archived_at, task_no FROM board_notes WHERE id = ?",
  )
    .bind(id)
    .first();
  if (!cur || cur.hidden || boardMismatch(cur, body?.board)) return { status: 404, body: { error: "not found" } };
  if (cur.parent_id && cur.kind !== "task") return { status: 400, body: refuse("board.archive_whole_note") };
  const at = iso(Date.now());
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  if (!mayArchive(gate.actor.kind)) return { status: 403, body: refuse("org.archive_denied") };
  // Remove from the archive for good: only Tyoma and only what is already archived. The database row
  // stays hidden (hidden) — it no longer opens from lists, search or by number; it can be restored only by hand in D1.
  if (body?.remove === true || body?.remove === "1" || body?.remove === 1) {
    if (gate.actor.kind !== "owner") return { status: 403, body: refuse("board.remove_owner_only") };
    if (!cur.archived_at) return { status: 400, body: refuse("board.remove_archived_only") };
    await env.DB.prepare("UPDATE board_notes SET hidden = 1, updated_at = ? WHERE id = ?").bind(at, id).run();
    return {
      status: 200,
      body: {
        note: { id: cur.id, kind: cur.kind, parent_id: cur.parent_id, task_no: cur.task_no ?? null, removed: true },
      },
    };
  }
  if (body?.archived === false || body?.archived === "0" || body?.archived === 0) {
    await env.DB.prepare(
      "UPDATE board_notes SET archived_at = NULL, archived_by = NULL, archive_note = NULL, updated_at = ? WHERE id = ?",
    )
      .bind(at, id)
      .run();
  } else {
    const reason = cleanLine(body?.reason, 200);
    if (!reason) return { status: 400, body: refuse("board.archive_reason_required") };
    const by = gate.actor.name;
    await env.DB.prepare(
      "UPDATE board_notes SET archived_at = ?, archived_by = ?, archive_note = ?, updated_at = ? WHERE id = ?",
    )
      .bind(at, by, reason, at, id)
      .run();
  }
  return { status: 200, body: { note: await getNote(env, id) } };
}

// ---------- HTTP: /api/board, /api/board/<id>, /api/board/<id>/vote|status|hide|archive (under the password, see api() in index.mjs) ----------

export async function handleBoard(request, env, url, parts, ctx = null) {
  // task by number: /api/board/task/<№>[/<action>] — the same as /api/board/<id>[/<action>]
  if (parts[2] === "task") {
    if (parts.length < 4 || parts.length > 5) return json({ error: "not found" }, 404);
    const tid = await idOfTaskNo(env, parts[3], url.searchParams.get("board"));
    if (!tid) return json(refuse("board.task_not_found"), 404);
    parts = [parts[0], parts[1], String(tid), ...parts.slice(4)];
  }
  // memo and "what changed since the last run": POST /api/board/memo, GET /api/board/catchup?role=<id>[&mark=1]
  if (parts[2] === "memo" && parts.length === 3) {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = (await request.json().catch(() => null)) || {};
    const gate = await roleGate(env, body);
    if (gate.error) return json(gate.error.body, gate.error.status);
    const r = await saveMemo(env, body, gate.actor);
    if (r.status < 300) {
      await markRead(env, gate.actor.id);
      wakeAfterRun(ctx, env, gate.actor.id);
    } // the memo ends a run: if there is a workable task — wake again
    return json(r.body, r.status);
  }
  // ask (ask.mjs): POST /api/board/ask, GET /api/board/ask/<id>, GET /api/board/ask/pending?role=<id>
  if (parts[2] === "ask") return handleAsk(request, env, url, parts, (body) => clientOf(request, body));
  if (parts[2] === "catchup" && parts.length === 3) {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    const role = String(url.searchParams.get("role") || "")
      .trim()
      .toLowerCase();
    // run stop (limit.mjs): a role that came by itself (mark=1 — the first call of its run) gets a short refusal and ends
    // without spending turns; Tyoma can view any role's catchup during a stop too
    if (url.searchParams.get("mark") === "1" && (await stopNow(env)))
      return json({ ...refuse("limit.stopped"), stopped: true }, 423);
    const r = role ? await catchup(env, role, { mark: url.searchParams.get("mark") === "1" }) : null;
    if (r?.denied) return json(r.denied, 403);
    return r ? json(r) : json(refuse("team.role_not_found"), 404);
  }
  const id = parts[2] ? Number(parts[2]) : null,
    action = parts[3] || null;
  if (parts.length === 2) {
    if (url.searchParams.get("board") === "public") return json(GONE.body, GONE.status);
    if (request.method === "GET") return json(await listNotes(env, url.searchParams));
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return json(refuse("board.json_required"), 400);
    const r = await createNote(env, { ...body, dup_gate: true }, clientOf(request, body));
    if (r.status < 300 && !r.body?.existing)
      await markRead(
        env,
        String(body.actor_id ?? "")
          .trim()
          .toLowerCase(),
      );
    wakeAfter(ctx, env, { action: "create", body, result: r }); // the board wakes whoever moves next (wake.mjs); the answer does not wait
    return json(r.body, r.status);
  }
  if (!Number.isInteger(id) || id <= 0 || parts.length > 4) return json({ error: "not found" }, 404);
  if (!action) {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    const t = await thread(env, id, url.searchParams);
    return t ? json(t) : json({ error: "not found" }, 404);
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = (await request.json().catch(() => null)) || {};
  const client = clientOf(request, body);
  const r =
    action === "vote"
      ? await vote(env, id, body, client)
      : action === "status"
        ? await setStatus(env, id, body, client)
        : action === "plan"
          ? await setPlan(env, id, body)
          : action === "hide"
            ? await hide(env, id, body)
            : action === "archive"
              ? await archive(env, id, body, client)
              : null;
  if (r && r.status < 300 && action !== "hide")
    await markRead(
      env,
      String(body.actor_id ?? "")
        .trim()
        .toLowerCase(),
    ); // the first action after catchup sets read_until
  if (r && (action === "status" || action === "plan")) wakeAfter(ctx, env, { action, body, result: r });
  return r ? json(r.body, r.status) : json({ error: "not found" }, 404);
}

// Letters to the board are no longer accepted: email() in index.mjs rejects them at once, without parsing or writing.
