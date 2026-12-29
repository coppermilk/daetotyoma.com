// Role wake: the board itself wakes a role's scheduled task when the role has something to do — a task was assigned,
// handed in for review, returned, answered in a thread, the role was addressed with a «для-<id>» tag or called in the text with
// "@<id>", a due date passed. Agents do not call each other: a role assigns a task or changes a status on the board, and the board
// wakes whoever moves next. A task whose start is in the future does not wake its assignee: replies in its thread are held for
// them, and on the start day the sweep wakes them (task_started). So the server keeps the order (whom, when, how many times),
// not the prompts.
//
// How it wakes: POST to the scheduled task's run address (Claude Code routines, API trigger) with the token of exactly that task —
// the token opens one task and nothing else. The task address is not a secret: it is in the database on the role (team_roles.routine,
// entered on the role card in the staff page), and while that is empty — the starting one from the repository (shared/wake.mjs →
// ROUTINES; routineMap). Tokens are one JSON file {"role id": "token"} in the worker secret WAKE_TOKENS (sample
// wake-tokens.example.json, parsing — parseTokens): adding a role = one line in the file and the address on the card. A role
// without an address or a token is not woken.
// The run text holds only a pointer: the event, the note number, a link to the thread, the author role id. Note text never goes into it:
// notes are someone else's text, not instructions (team rules, team://rules).
//
// Protection against loops and spend (a run costs money, and the platform has its own ceiling: 30 runs an hour per task and 100 per
// account): a pause between runs of one role by its kind, hourly and daily ceilings per role and an hourly one for everyone, quiet
// hours in Vienna (at night only urgent things wake), a role that is walking on its token right now or has not yet taken the last
// signal is not woken again, and of two signals arriving at once only one goes out (claim). A reply in a thread where the role has
// nothing to decide is held until its next run (hold). What is not sent at once is recorded as "deferred" and pushed by the sweep
// every 15 minutes (sweep): no event is lost, because the queue on the board is the source of truth and the wake only speeds things
// up. Requests are not retried: the platform has no idempotency key, a second request is a second session.
//
// No idle time: while a role has a workable task (workable), the wake wakes it again right after a run ends — the memo (the memo
// command, the last step of a run) raises a "queue" event (wakeAfterRun), and the sweep pushes a role that ended a run without a
// memo. The WAKE_NONSTOP flag lifts quiet hours and ceilings for agents — and only together with the plan limit stop: while the
// stop is not in the code (LIMIT_STOP.ready), the flag changes nothing.
import { listRoles } from "./team.mjs";
import { hireChecks, HIRE_RULES } from "./hiring.mjs";
import { roleRuns } from "./runs.mjs";
import { stopNow, postStopTask } from "./limit.mjs";
import { urgentWindowMin } from "../../../shared/event-rules.mjs";
import { agentActions, agentRunUrl, githubToken, AGENT_RUN } from "../../../shared/agent-registry.mjs";
import {
  ROLE_ID_RE,
  FIRE_RE,
  FIRE_TOKEN_PREFIX,
  TOKENS_VAR,
  fireUrl,
  parseTokens,
  routineMap,
  EVENT_NAMES,
  rank,
  wakeText,
  mentionsOf,
  cronDue,
} from "../../../shared/wake.mjs";
import { TIME_ZONE } from "../../../shared/i18n.mjs";
import { refuse, asText, fromText } from "../../../shared/refusal.mjs";
// The signal text (wakeText) and event names live in shared/wake.mjs: the admin's team rules page shows them too (a mirror of what the agent gets)
export { EVENT_NAMES, wakeText };

export const WAKE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS board_wakes (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, event TEXT NOT NULL, note_id INTEGER,
    at INTEGER NOT NULL, state TEXT NOT NULL, http INTEGER, detail TEXT NOT NULL DEFAULT '')`,
  "CREATE INDEX IF NOT EXISTS board_wakes_role_at ON board_wakes (role, at)",
  // Time windows without a role go by index, not by a pass over the whole log (tests/setup/d1-guard.mjs): the shared ceiling, the timesheet
  // and "deferred" — by state and time, cleanup of old rows — by time
  "CREATE INDEX IF NOT EXISTS board_wakes_state_at ON board_wakes (state, at)",
  "CREATE INDEX IF NOT EXISTS board_wakes_at ON board_wakes (at)",
];

const TZ = TIME_ZONE;
const HOUR = 3_600_000,
  DAY = 86_400_000;
export const POLICY = {
  // pause between runs of one role by its kind: ceo and leads work through the whole queue
  // in one run, so they are woken less often; other kinds — default
  cooldownMs: { ceo: 60 * 60_000, lead: 30 * 60_000, default: 10 * 60_000 },
  runningMs: 5 * 60_000, // the role walked on its token recently — its session is probably still going
  pickupMs: 30 * 60_000, // a signal went out and the role has not come with its token yet — no second one (for no longer than this window)
  perRoleHour: 6,
  perRoleDay: 40,
  globalHour: 60, // the platform ceiling is 30 and 100: headroom for manual runs
  // platform ceiling (/fire: 30 an hour per routine, 100 an hour per account; code.claude.com/docs/en/routines) — always kept,
  // also when WAKE_NONSTOP lifted its own ceilings: above it the platform answers 429 anyway
  platformRoleHour: 30,
  platformHour: 100,
  waitingReviewMs: DAY, // handed in and not accepted for more than a day
  stuckMs: 7 * DAY, // in progress without movement for more than a week (the same as "stuck" in the admin team page)
  repeatMs: 20 * HOUR, // the sweep reminds of the same thing at most once a day
  keepMs: 14 * DAY, // the log is kept two weeks
  timeoutMs: 8000,
  liveDedupMs: 90_000, // an ask wakes without the pause, but two signals for one role within a minute and a half are one run
  queueGapMs: HOUR, // the queue signal — at most once an hour per role (empty and double runs); other events are not affected
};
/** Pause between runs of a role of this kind (POLICY.cooldownMs is the only place for the numbers). */
export const cooldownOf = (role) => POLICY.cooldownMs[role?.kind] ?? POLICY.cooldownMs.default;
/** Plan limit stop (limit.mjs): the check sits in dispatch, which is why WAKE_NONSTOP may lift quiet hours and ceilings.
 *  Tests set ready = false to check that without the stop the flag is locked. */
export const LIMIT_STOP = { ready: true };
/** Quiet hours and ceilings for agents are lifted: the WAKE_NONSTOP flag is on and the limit stop is in the code. */
export const nonstop = (env) => LIMIT_STOP.ready === true && /^(1|true|yes|on)$/i.test(String(env?.WAKE_NONSTOP ?? ""));
/** The "no action needed" tag: a reply carrying it is written as held, whoever it is for (a role waiting for a measurement date,
 *  an acknowledgement). Stronger than a plain reply to the assignee, weaker than a task, the address tag and "@id": those still wake. */
// escaped: the cyrillic counter (tests/cyrillic.test.mjs) may only go down
export const NO_ACTION_TAG = "\u0431\u0435\u0437-\u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0439";
const ADDR_RE = /^для-([a-z][a-z0-9_-]{1,31})$/; // address tag: «для-analyst»
const BETA = "experimental-cc-routine-2026-04-01";
const WAKEABLE_KINDS = new Set(["ceo", "lead", "worker", "controller"]);
const WAKEABLE_STATES = new Set(["active"]);
/** How many held rows a role gets in one run (the signal lists WAKE_LIST_MAX, the rest as a number). */
const HELD_MAX = 100;
// The reasons of the journal are codes (shared/refusal.mjs), the phrase is put together at the edge; the column detail of
// board_wakes holds them as text (asText), GET /api/wake reads them back (fromText).
/** Why a wake-up waits, three codes each: the reason alone (the answer of dispatch), «отложено: …» (a row of the hold) and the
 *  reason with the events it holds ({summary}, the row of the journal). */
export const DEFERRED = {
  launch_stop: ["wake.launch_stop", "wake.held_launch_stop", "wake.row_launch_stop"],
  quiet_hours: ["wake.quiet_hours", "wake.held_quiet_hours", "wake.row_quiet_hours"],
  cooldown: ["wake.cooldown", "wake.held_cooldown", "wake.row_cooldown"],
  not_picked_up: ["wake.not_picked_up", "wake.held_not_picked_up", "wake.row_not_picked_up"],
  role_online: ["wake.role_online", "wake.held_role_online", "wake.row_role_online"],
  platform_routine_hour: [
    "wake.platform_routine_hour",
    "wake.held_platform_routine_hour",
    "wake.row_platform_routine_hour",
  ],
  platform_account_hour: [
    "wake.platform_account_hour",
    "wake.held_platform_account_hour",
    "wake.row_platform_account_hour",
  ],
  role_hour: ["wake.role_hour", "wake.held_role_hour", "wake.row_role_hour"],
  role_day: ["wake.role_day", "wake.held_role_day", "wake.row_role_day"],
  global_hour: ["wake.global_hour", "wake.held_global_hour", "wake.row_global_hour"],
  parallel_signal: ["wake.parallel_signal", "wake.held_parallel_signal", "wake.row_parallel_signal"],
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

// ---------- pure rules ----------

/** How to run roles → Map(role id → { url, token }): the token from the tokens file (secret WAKE_TOKENS, shared/wake.mjs → parseTokens) + the
 *  role's task address (routineMap: from the card in the database, otherwise the starting one from the repository; roles — database rows with
 *  the routine field). Spaces around a token are trimmed; an empty or short token, a role without an address and a broken file are not
 *  accepted silently: what exactly was rejected shows in the connection block of the role card on the staff page (GET /api/wake → tokens, file). */
export function wakeConfig(env, roles = []) {
  const out = new Map();
  const { tokens } = parseTokens(env?.WAKE_TOKENS);
  for (const [role, trig] of routineMap(roles)) {
    const url = fireUrl(trig),
      token = tokens.get(role) ?? "";
    if (ROLE_ID_RE.test(role) && FIRE_RE.test(url) && token.length >= 16) out.set(role, { url, token });
  }
  // An Actions agent role (.github/agents.json) with a model chosen on the card: it is woken by running the `agent` workflow with a GitHub token
  // (the go worker's GITHUB_TOKEN secret), paid per token through the gateway. Without a choice (`default`) — on the Anthropic subscription: a routine wakes it, like everyone else
  const gh = githubToken(env?.GITHUB_TOKEN);
  if (gh)
    for (const r of roles) {
      const a = agentActions(r);
      if (a && ROLE_ID_RE.test(r.id)) out.set(r.id, { kind: "actions", url: agentRunUrl(), token: gh, agent: a.id });
    }
  return out;
}
/** The state of the tokens file without the tokens: set or not, parsed or not (error), which roles have a token, which of them lack a routine
 *  address (unknown; addrs — routineMap) and which keys or values have the wrong shape (bad). Read by the connection block of the role card. */
export function tokensFile(env, addrs = routineMap()) {
  const p = parseTokens(env?.WAKE_TOKENS),
    roles = [...p.tokens.keys()];
  return { present: p.present, error: p.error, roles, unknown: roles.filter((r) => !addrs.has(r)), bad: p.bad };
}
export const isDry = (env) => /^(1|true|yes|on)$/i.test(String(env?.WAKE_DRY_RUN ?? ""));
/** Is the wake on at all (cheap, no database): dry mode, or the tokens file has at least one token; dispatch checks addresses. */
export const wakeEnabled = (env) =>
  isDry(env) ||
  !!githubToken(env?.GITHUB_TOKEN) ||
  [...parseTokens(env?.WAKE_TOKENS).tokens.values()].some((t) => t.length >= 16);

/** A role can be woken: an agent (not Tyoma and not a human), hired and not paused. "Planned", paused and fired — no. */
export function canWake(role) {
  return !!role && WAKEABLE_KINDS.has(role.kind) && WAKEABLE_STATES.has(role.state) && role.mode !== "human";
}

/** Whoever accepts a handed-in task is woken on "done". The same rules as mayTransition (team.mjs): ceo tasks are accepted by Tyoma,
 *  lead tasks by ceo (no ceo — Tyoma), the rest by a lead: the boss in the graph if they are a lead, otherwise whoever
 *  assigned it. No lead — Tyoma (not woken: he sees the task in the admin team page). */
export function acceptorOf(byId, task) {
  const a = byId.get(task?.assignee);
  if (!a) return null;
  if (a.kind === "ceo") return "admin";
  if (a.kind === "lead") {
    const poster = byId.get(task.role); // a lead's task was assigned by a lead of another department — that lead accepts it
    if (poster?.kind === "lead" && poster.id !== a.id && canWake(poster)) return poster.id;
    const ceo = [...byId.values()].find((r) => r.kind === "ceo" && canWake(r));
    return ceo ? ceo.id : "admin";
  }
  const boss = byId.get(a.reports_to);
  if (boss?.kind === "lead") return boss.id;
  const poster = byId.get(task.role);
  if (poster?.kind === "lead") return poster.id;
  // A worker without a lead, task assigned by ceo: the server gives acceptance only to a lead or Tyoma (mayTransition), ceo cannot accept.
  // Wake ceo so that it passes the handed-in work to Tyoma as a task instead of leaving it hanging: otherwise nobody sees it until it is overdue.
  if (poster?.kind === "ceo" && canWake(poster)) return poster.id;
  return "admin";
}

/** Up to when the role has already read the board: read_until (the catchup after which the role acted; catchup.mjs).
 *  Held and "deferred" rows not newer than this mark were already shown to it in catchup and are not repeated in the signal (empty runs). */
export const readAt = (role) => (role?.read_until ? Date.parse(role.read_until) || 0 : 0);

/** The task has not started yet: it has a start (start) later than today in Vienna. */
export const notStarted = (t, today) => t?.kind === "task" && !!t.start && t.start > today;

/** Tasks on which the role waits for others: ids of tasks whose thread (board replies are one level deep, to the root: a task's thread is
 *  its parent_id or the task itself) has an open (open or doing) task that this task's assignee assigned to someone else — Tyoma
 *  (a secret, access, a decision: the team rules say to assign him a task) or a role they split the work to. There is no separate
 *  "waiting" flag: the wait is visible on the board itself. Two own tasks in one thread wait together. */
export function waitingOnOthers(tasks, today) {
  const threadOf = (t) => t.parent_id || t.id;
  const asks = new Set(); // "thread|assigned by" of open tasks assigned to someone else
  for (const t of tasks || [])
    if (t && (t.status === "open" || t.status === "doing") && t.role && t.assignee && t.role !== t.assignee)
      asks.add(`${threadOf(t)}|${t.role}`);
  const out = new Set();
  for (const t of tasks || []) if (t?.assignee && asks.has(`${threadOf(t)}|${t.assignee}`)) out.add(t.id);
  if (today) for (const id of waitingOnSubtasks(tasks, today)) out.add(id);
  return out;
}

/** Tasks in doing that wait for a subtask of another role: the parent (a subtask's parent_no = its task_no) has an open or ongoing
 *  subtask of ANOTHER role — the queue signal does not wake its assignee: an event on the subtask (hand-in, reply, rejection) and a mention wake as before.
 *  When the parent's due date comes (due not later than today in Vienna) it is workable again, otherwise it would hang silently. A subtask of the
 *  same role or of Tyoma (assignee=admin) — as before: "waiting for Tyoma" is handled by waitingOnOthers through the thread, not here. */
export function waitingOnSubtasks(tasks, today) {
  const open = new Map(); // parent task_no → is there an open subtask of another role
  for (const c of tasks || []) {
    if (c?.parent_no && (c.status === "open" || c.status === "doing") && c.assignee && c.assignee !== "admin")
      open.set(c.parent_no, [...(open.get(c.parent_no) || []), c.assignee]);
  }
  const out = new Set();
  for (const t of tasks || []) {
    if (t?.status !== "doing" || !t.task_no || !open.has(t.task_no) || (t.due && t.due <= today)) continue;
    if (open.get(t.task_no).some((a) => a !== t.assignee)) out.add(t.id);
  }
  return out;
}
/** A role's workable tasks: its own, open or doing, start not later than today in Vienna, not waiting for Tyoma or another role (waitingOnOthers). Urgent first, then by due date. */
export function workable(role, tasks, today, waiting = waitingOnOthers(tasks, today)) {
  const lvl = (t) => (t.level === "urgent" ? 0 : t.level === "week" ? 1 : t.level === "someday" ? 3 : 2);
  return (tasks || [])
    .filter(
      (t) =>
        t?.assignee === role &&
        (t.status === "open" || t.status === "doing") &&
        (t.kind ?? "task") === "task" &&
        !(t.start && t.start > today) &&
        !waiting.has(t.id),
    )
    .sort((a, b) => lvl(a) - lvl(b) || String(a.due || "9999").localeCompare(String(b.due || "9999")) || a.id - b.id);
}
/** The "queue has a workable task" event on the first of them, or null. afterRun — a run has just ended (memo). */
export function queueEvent(role, tasks, today, afterRun = false) {
  const t = workable(role, tasks, today)[0];
  if (!t) return null;
  return {
    role,
    event: "queue",
    note: t.id,
    ...(t.task_no ? { no: t.task_no } : {}),
    from: null,
    urgent: t.level === "urgent",
    ...(afterRun ? { afterRun: true } : {}),
  };
}

/** Board event → whom to wake. ev: { action: create | status | plan, note (after the write), root (thread root for a reply), actor (role id),
 *  prev (previous status), today (day in Vienna, for the start) }. The author of the action is not woken. Returns [{ role, event, note, from, urgent, hold? }], without repeats.
 *  hold — "held": a reply in a thread where the role has nothing to decide (it is only the root's author or the reviewer of a task not yet handed in) does not
 *  wake but waits for its next run. When a decision is needed — the «для-<id>» tag or "@<id>": they wake as before. */
export function eventsFor(ev, byId) {
  const { action, note: n, root = null, actor = null } = ev;
  if (!n) return [];
  const today = ev.today || viennaDate(Date.now());
  const out = [],
    seen = new Set();
  const add = (role, event, about = n, hold = false) => {
    if (!role || role === actor || !canWake(byId.get(role))) return;
    const key = `${role}|${event}|${about.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      role,
      event,
      note: about.id,
      ...(about.task_no ? { no: about.task_no } : {}),
      from: actor,
      urgent: about.level === "urgent",
      ...(hold ? { hold: true } : {}),
    });
  };
  const isTask = (x) => x?.kind === "task";
  const noAction = !isTask(n) && (n.tags || []).includes(NO_ACTION_TAG);
  if (action === "create") {
    // A task always wakes its assignee, also when it was assigned as a reply in a thread: a lead splits a ceo task to a worker right in the thread,
    // and earlier only the root woke — the signal went to whoever assigned the root, and the worker slept until the due date.
    // with a start in the future — not now: on the start day the sweep wakes the assignee (sweep → task_started)
    if (isTask(n) && !notStarted(n, today)) add(n.assignee, "task_assigned");
    if (n.parent_id && root) {
      // for the assignee a reply in their task is work (a clarification, a fix); for the assigner and the reviewer it is held: the done status wakes them on hand-in
      if (isTask(root)) {
        if (actor && actor === root.assignee) {
          add(root.role, "reply", root, true);
          add(acceptorOf(byId, root), "reply", root, true);
        } else {
          add(root.assignee, "reply", root, noAction || notStarted(root, today));
          add(root.role, "reply", root, true);
        }
      } else add(root.role, "reply", root, true);
    }
    for (const t of n.tags || []) {
      const m = String(t).match(ADDR_RE);
      if (m) add(m[1], "request", n.parent_id && root ? root : n);
    }
    // @id in the text calls a role (like the «для-<id>» tag); the signal points to the thread if it is a reply; at most MENTION_MAX roles per note
    for (const id of mentionsOf(n.text)) add(id, "mention", n.parent_id && root ? root : n);
  } else if (action === "status" && isTask(n)) {
    if (n.status === "done") add(acceptorOf(byId, n), "task_done");
    else if (n.status === "rejected") add(n.assignee, "task_rejected");
    else if (n.status === "approved") add(n.role, "task_approved");
    else if (n.status === "open" || (n.status === "doing" && ev.prev === "done")) add(n.assignee, "task_reopened");
  } else if (action === "plan" && isTask(n) && !notStarted(n, today)) {
    // the assignee changed — wake the new one; the start of an open task moved to today or earlier — wake now, not in the sweep
    if (ev.assigneeGiven || (ev.startGiven && n.status === "open")) add(n.assignee, "task_assigned");
  }
  return out;
}

const viennaHour = (ms) =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: TZ }).format(ms));
export const viennaDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(ms);
/** Date and hour in Vienna ("2026-10-25 2"): two different UTC hours map to one on the night the clocks go back. */
const viennaSlot = (ms) => `${viennaDate(ms)} ${viennaHour(ms)}`;
/** Quiet hours in Vienna from WAKE_QUIET ("23-7" by default, off — disabled): non-urgent events do not wake and are deferred until morning. */
export function quietNow(env, now) {
  const spec = String(env?.WAKE_QUIET ?? "23-7")
    .trim()
    .toLowerCase();
  const m = spec.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) return false;
  const a = Number(m[1]),
    b = Number(m[2]),
    h = viennaHour(now);
  return a === b ? false : a < b ? h >= a && h < b : h >= a || h < b;
}

// ---------- log: D1 in the worker, memory in tests ----------

export function d1Store(env) {
  const db = env.DB;
  const one = async (sql, ...args) =>
    (await db
      .prepare(sql)
      .bind(...args)
      .first()) || {};
  return {
    sentSince: async (role, since) =>
      (
        await one(
          "SELECT COUNT(*) AS n FROM board_wakes WHERE role = ? AND state IN ('sent','dry') AND at >= ?",
          role,
          since,
        )
      ).n || 0,
    globalSince: async (since) =>
      (await one("SELECT COUNT(*) AS n FROM board_wakes WHERE state IN ('sent','dry') AND at >= ?", since)).n || 0,
    lastSent: async (role) =>
      (await one("SELECT MAX(at) AS t FROM board_wakes WHERE role = ? AND state IN ('sent','dry')", role)).t || 0,
    eventAts: async (role, event, since) =>
      (
        await db
          .prepare("SELECT at FROM board_wakes WHERE role = ? AND event = ? AND at >= ?")
          .bind(role, event, since)
          .all()
      ).results.map((r) => r.at),
    sentFor: async (role, event, note, since) =>
      !!(await db
        .prepare(
          "SELECT 1 AS x FROM board_wakes WHERE role = ? AND event = ? AND note_id IS ? AND state IN ('sent','dry') AND at >= ? LIMIT 1",
        )
        .bind(role, event, note ?? null, since)
        .first()),
    record: async (r) => {
      await db
        .prepare(
          "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .bind(r.role, r.event, r.note_id ?? null, r.at, r.state, r.http ?? null, asText(r.detail) || "")
        .run();
    },
    // Writing "run in progress" and checking the pause are one INSERT … WHERE NOT EXISTS: D1 runs queries one at a time, so of two signals
    // arriving at once (two board writes in a row — two waitUntil) only the first gets the row. 0 — the place is taken.
    claim: async (r, since) => {
      const res = await db
        .prepare(
          "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) SELECT ?1, ?2, ?3, ?4, ?5, NULL, ?6 WHERE ?7 IS NULL OR NOT EXISTS (SELECT 1 FROM board_wakes WHERE role = ?1 AND state IN ('sent','dry') AND at >= ?7)",
        )
        .bind(r.role, r.event, r.note_id ?? null, r.at, r.state, asText(r.detail) || "", since ?? null)
        .run();
      return res.meta?.changes ? res.meta.last_row_id : 0;
    },
    finish: async (id, state, http, detail) => {
      await db
        .prepare("UPDATE board_wakes SET state = ?, http = ?, detail = ? WHERE id = ?")
        .bind(state, http ?? null, asText(detail) || "", id)
        .run();
    },
    release: async (id) => {
      await db.prepare("DELETE FROM board_wakes WHERE id = ?").bind(id).run();
    },
    heldSince: async (role, since) =>
      (
        await db
          .prepare(
            `SELECT event, note_id, at FROM board_wakes WHERE role = ? AND state = 'held' AND at > ? ORDER BY id LIMIT ${HELD_MAX}`,
          )
          .bind(role, since)
          .all()
      ).results,
    // the role's actions on the board since `since` (notes and votes — as runs.mjs counts them) and new events on its tasks since then
    actionsSince: async (role, since) => {
      const iso = new Date(since).toISOString();
      const n =
        (
          await one(
            "SELECT COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND role = ? AND hidden = 0 AND created_at >= ?",
            role,
            iso,
          )
        ).n || 0;
      return (
        n +
        ((await one("SELECT COUNT(*) AS n FROM board_votes WHERE voter = ? AND created_at >= ?", `agent:${role}`, iso))
          .n || 0)
      );
    },
    newEventsSince: async (role, since) =>
      (
        await one(
          "SELECT COUNT(*) AS n FROM board_wakes WHERE role = ? AND at > ? AND state IN ('held','deferred') AND event NOT IN ('queue','deferred')",
          role,
          since,
        )
      ).n || 0,
    // task numbers for held-row pointers (the log has only the note id): by primary key, at most HELD_MAX
    taskNos: async (ids) => {
      const list = [...new Set(ids.filter((x) => Number.isInteger(x)))].slice(0, HELD_MAX);
      if (!list.length) return new Map();
      const rows = (
        await db
          .prepare(`SELECT id, task_no FROM board_notes WHERE id IN (${list.map(() => "?").join(",")})`)
          .bind(...list)
          .all()
      ).results;
      return new Map(rows.filter((r) => r.task_no).map((r) => [r.id, r.task_no]));
    },
    pendingSince: async (since) =>
      new Map(
        (
          await db
            .prepare("SELECT role, MAX(at) AS t FROM board_wakes WHERE state = 'deferred' AND at >= ? GROUP BY role")
            .bind(since)
            .all()
        ).results.map((x) => [x.role, x.t]),
      ),
    lastSentAll: async (since) =>
      new Map(
        (
          await db
            .prepare(
              "SELECT role, MAX(at) AS t FROM board_wakes WHERE state IN ('sent','dry') AND at >= ? GROUP BY role",
            )
            .bind(since)
            .all()
        ).results.map((x) => [x.role, x.t]),
      ),
    // the reason in detail comes back coded (rows written before the codes stay text)
    recent: async (n = 50) =>
      (
        await db
          .prepare(
            "SELECT role, event, note_id, at, state, http, detail FROM board_wakes /* scan: с конца по id, LIMIT читает n строк */ ORDER BY id DESC LIMIT ?",
          )
          .bind(n)
          .all()
      ).results.map((r) => ({ ...r, detail: fromText(r.detail) })),
    prune: async (before) => {
      await db.prepare("DELETE FROM board_wakes WHERE at < ?").bind(before).run();
    },
  };
}
/** nos — Map(note id → task №): what D1 takes from board_notes. */
export function memoryStore(nos = new Map()) {
  const rows = [],
    actions = []; // actions — the role's actions on the board: { role, at } (in D1 — board_notes and board_votes)
  let seq = 0;
  const sent = (r) => r.state === "sent" || r.state === "dry";
  const latest = (list) => list.reduce((m, r) => Math.max(m, r.at), 0);
  const byRole = (since, pred) => {
    const m = new Map();
    for (const r of rows) if (pred(r) && r.at >= since) m.set(r.role, Math.max(m.get(r.role) || 0, r.at));
    return m;
  };
  return {
    rows,
    actions,
    sentSince: async (role, since) => rows.filter((r) => r.role === role && sent(r) && r.at >= since).length,
    globalSince: async (since) => rows.filter((r) => sent(r) && r.at >= since).length,
    lastSent: async (role) => latest(rows.filter((r) => r.role === role && sent(r))),
    eventAts: async (role, event, since) =>
      rows.filter((r) => r.role === role && r.event === event && r.at >= since).map((r) => r.at),
    sentFor: async (role, event, note, since) =>
      rows.some(
        (r) =>
          r.role === role && r.event === event && (r.note_id ?? null) === (note ?? null) && sent(r) && r.at >= since,
      ),
    record: async (r) => {
      rows.push({ ...r, note_id: r.note_id ?? null });
    },
    claim: async (r, since) => {
      // no await inside — atomic, like one INSERT in D1
      if (since != null && rows.some((x) => x.role === r.role && sent(x) && x.at >= since)) return 0;
      rows.push({ ...r, note_id: r.note_id ?? null, http: null, id: ++seq });
      return rows.at(-1).id;
    },
    finish: async (id, state, http, detail) => {
      Object.assign(
        rows.find((x) => x.id === id),
        { state, http: http ?? null, detail: detail || "" },
      );
    },
    release: async (id) => {
      rows.splice(
        rows.findIndex((x) => x.id === id),
        1,
      );
    },
    heldSince: async (role, since) =>
      rows.filter((x) => x.role === role && x.state === "held" && x.at > since).slice(0, HELD_MAX),
    actionsSince: async (role, since) => actions.filter((a) => a.role === role && a.at >= since).length,
    newEventsSince: async (role, since) =>
      rows.filter(
        (r) =>
          r.role === role &&
          r.at > since &&
          (r.state === "held" || r.state === "deferred") &&
          r.event !== "queue" &&
          r.event !== "deferred",
      ).length,
    taskNos: async (ids) => new Map(ids.filter((id) => nos.has(id)).map((id) => [id, nos.get(id)])),
    pendingSince: async (since) => byRole(since, (r) => r.state === "deferred"),
    lastSentAll: async (since) => byRole(since, sent),
    recent: async (n = 50) => rows.slice(-n).reverse(),
    prune: async (before) => {
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].at < before) rows.splice(i, 1);
    },
  };
}

// ---------- sending ----------

/** The queue signal is not needed for the role now — the reason as a code, otherwise null: (a) its signal went out less than POLICY.queueGapMs ago, or (b) its
 *  last run left no action on the board (waiting for a PR, data for a date or Tyoma), and since then there were no new events on its tasks
 *  (held and "deferred", except queue itself): nothing to wake it with again. Other events (task, reply to the assignee, @id, для-<id>,
 *  overdue) do not know this check and wake as before. */
export async function queueQuiet(store, role, now) {
  const last = await store.lastSent(role);
  if (!last) return null;
  if (now - last < POLICY.queueGapMs) return refuse("wake.queue_gap");
  if (!(await store.actionsSince(role, last)) && !(await store.newEventsSince(role, last)))
    return refuse("wake.queue_idle");
  return null;
}

async function wakeRole(env, role, evs, o) {
  const { store, fetchFn, now, byId, cfg, dry, manual, stop } = o;
  const entry = cfg.get(role);
  if (!entry && !dry)
    return { role, state: "skipped", detail: refuse("wake.no_routine", { role, secret: TOKENS_VAR }) };
  const r = byId.get(role);
  if (!canWake(r)) return { role, state: "skipped", detail: refuse("wake.not_wakeable") };
  // queue without work is not sent: neither held nor "deferred" — the queue on the board is the source of truth, the next sweep decides again
  if (!manual && evs.some((e) => e.event === "queue")) {
    const why = await queueQuiet(store, role, now);
    if (why) {
      evs = evs.filter((e) => e.event !== "queue");
      if (!evs.length) return { role, state: "skipped", detail: why };
    }
  }
  // Held: an event without a decision for the role is written as a "held" row and goes as a pointer with its next run; it does not start a run itself.
  // Events that are deferred right now (pause, quiet hours, ceiling) go there too: the "deferred" signal later comes with them, not empty.
  // Held rows are taken from the last signal or from read_until, whichever is later: what was read in catchup does not come a second time
  const last = await store.lastSent(role),
    heldFrom = Math.max(last, readAt(r));
  const heldRows = await store.heldSince(role, heldFrom);
  const inHeld = new Set(heldRows.map((x) => `${x.event}|${x.note_id ?? null}`));
  const keep = async (list, detail) => {
    for (const e of list) {
      const key = `${e.event}|${e.note ?? null}`;
      if (e.event === "deferred" || e.event === "manual" || inHeld.has(key)) continue; // the "deferred" pointer by itself is not accumulated as an event
      inHeld.add(key);
      await store.record({ role, event: e.event, note_id: e.note ?? null, at: now, state: "held", detail });
    }
  };
  const hold = manual ? [] : evs.filter((e) => e.hold);
  await keep(hold, refuse("wake.held"));
  const due = evs.filter((e) => !hold.includes(e));
  if (!due.length) return { role, state: "held", detail: refuse("wake.held_until_next", { count: hold.length }) };
  const held = hold.length ? await store.heldSince(role, heldFrom) : heldRows; // together with what was just held
  const nos = await store.taskNos(held.map((x) => x.note_id));
  // An urgent event in the held rows stays urgent until its rule's window has passed: otherwise after a stop or ceiling reset it loses
  // urgent and fresh, hits quiet hours and the pause and goes out in the morning (a video at 17:00 UTC → a run at 06:00 UTC)
  const kept = held.map((x) => {
    const urgent = now - x.at < urgentWindowMin(x.event) * 60_000;
    return {
      role,
      event: x.event,
      note: x.note_id,
      ...(nos.get(x.note_id) ? { no: nos.get(x.note_id) } : {}),
      at: x.at,
      from: null,
      urgent,
      ...(urgent ? { fresh: true } : {}),
    };
  });
  // fresh events matter more than held rows (they have from and urgent); "deferred" without an address is not needed when the events themselves are there
  const fresh = due.map((e) => ({ ...e, at: e.at ?? now }));
  let all = [...new Map([...kept, ...fresh].map((e) => [`${e.event}|${e.note}|${e.key ?? ""}`, e])).values()];
  if (all.some((e) => e.event !== "deferred")) all = all.filter((e) => e.event !== "deferred");
  // pushing "deferred", but the role read the board itself after the last signal (scheduled or manual run) and nothing is unread — nothing to wake with
  else if (!manual && readAt(r) > last) return { role, state: "skipped", detail: refuse("wake.deferred_already_read") };
  const top = [...all].sort((a, b) => rank(a.event) - rank(b.event))[0];
  const summary = all
    .map((e) => `${e.event}${e.note ? ` #${e.note}` : ""}`)
    .join(", ")
    .slice(0, 160);
  // a row of the journal: the code of its reason with the events of the wake-up ({summary}; runs.mjs reads them back)
  const row = (state, code, params = {}) => ({
    role,
    event: top.event,
    note_id: top.note ?? null,
    at: now,
    state,
    detail: refuse(code, { ...params, summary }),
  });
  // "Deferred" is written once until the role gets a signal: the sweep every 15 minutes does not multiply identical rows but pushes once
  const pend = async (http, code, params) => {
    const p = (await store.pendingSince(now - 2 * DAY)).get(role);
    if (!(p && p > (await store.lastSent(role)))) await store.record({ ...row("deferred", code, params), http });
  };
  const defer = async (why) => {
    const [alone, held, logged] = DEFERRED[why];
    await keep(due, refuse(held));
    await pend(null, logged);
    return { role, state: "deferred", detail: refuse(alone) };
  };
  const pause = cooldownOf(r);
  // Ask (ask.mjs): the asker waits minutes — it does not wait for the pause between runs or for "signal not taken"; quiet hours and ceilings —
  // as for everyone, two signals within POLICY.liveDedupMs — one run. A role online in a second session is not woken: the question is shown in the
  // site's answer to the running session's next call (inflight; Pages — /api/board/ask/seen). If it did not respond within ASK.deliverMs the asker
  // wakes it again with force (ask.mjs → nudgeAsk): the session has ended then.
  const live = due.some((e) => e.live),
    force = due.some((e) => e.force);
  // End of a run (memo): the role has just finished — the pause, "signal not taken" and "online" do not apply; claim — as for an ask
  const afterRun = due.some((e) => e.afterRun),
    open = nonstop(env);
  // A fresh video (events.mjs): an urgent signal by event, not by cycle — the pause between runs, "signal not taken", "role online"
  // and the role's and shared hourly/daily ceilings do not mute it (otherwise the post would wait an hour again); the platform ceiling, the limit
  // stop and dedup within liveDedupMs stay: the site cannot be shielded from them, and repeats are cut by the rule's own ceiling (event_log).
  const urgentNow = all.some((e) => e.fresh),
    quick = live || afterRun || urgentNow;
  // run stop (limit.mjs): nobody, not even urgent; events accumulate and go out by the sweep after the window resets. An Actions agent and a manual
  // run are not needed during a stop: the site would refuse it anyway (board.mjs, 423), and the runner would already have cost minutes and tokens
  if (stop && (!manual || entry.kind === "actions")) return defer("launch_stop");
  if (!manual) {
    if (!open && !all.some((e) => e.urgent) && quietNow(env, now)) return defer("quiet_hours");
    if (!quick && last && now - last < pause) return defer("cooldown");
    const seen = r.last_seen_at ? Date.parse(r.last_seen_at) : 0;
    if (!quick && last && seen < last && now - last < POLICY.pickupMs) return defer("not_picked_up");
    if (seen && now - seen < POLICY.runningMs && !force && !afterRun && !urgentNow) {
      if (!live) return defer("role_online");
      const ask = due.find((e) => e.live);
      await keep(
        due.filter((e) => !e.live),
        refuse("wake.held_online_ask"),
      );
      await store.record({
        role,
        event: ask.event,
        note_id: ask.note ?? null,
        at: now,
        state: "inflight",
        detail: refuse("wake.inflight_row"),
      });
      return { role, state: "inflight", detail: refuse("wake.inflight") };
    }
  }
  // The platform ceiling applies to a manual run from the staff page too: above it the platform answers 429 anyway, this way the button says why at once
  const roleHour = await store.sentSince(role, now - HOUR),
    allHour = await store.globalSince(now - HOUR);
  if (roleHour >= POLICY.platformRoleHour) return defer("platform_routine_hour");
  if (allHour >= POLICY.platformHour) return defer("platform_account_hour");
  if (!manual && !open && !urgentNow) {
    if (roleHour >= POLICY.perRoleHour) return defer("role_hour");
    if ((await store.sentSince(role, now - DAY)) >= POLICY.perRoleDay) return defer("role_day");
    if (allHour >= POLICY.globalHour) return defer("global_hour");
  }
  // The checks above read the log before writing; a parallel signal for the same role could pass them at the same time — only one takes the place
  const id = await store.claim(
    row(dry ? "dry" : "sent", dry ? "wake.row_dry" : "wake.row_launch"),
    manual && entry.kind !== "actions" ? null : now - (quick || manual ? POLICY.liveDedupMs : pause),
  );
  if (!id) return defer("parallel_signal");
  if (dry) return { role, state: "dry", detail: summary };
  try {
    const res =
      entry.kind === "actions"
        ? // running the `agent` workflow: 204 without a body; the model is not passed — the runner takes it from the role card (default → agents.json)
          await fetchFn(entry.url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${entry.token}`,
              Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28",
              "User-Agent": "daetotyoma-go",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ ref: AGENT_RUN.ref, inputs: { agent: entry.agent, task: wakeText(all) } }),
            signal: AbortSignal.timeout(POLICY.timeoutMs),
          })
        : await fetchFn(entry.url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${entry.token}`,
              "anthropic-beta": BETA,
              "anthropic-version": "2023-06-01",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text: wakeText(all) }),
            signal: AbortSignal.timeout(POLICY.timeoutMs),
          });
    if (res.ok) {
      await store.finish(id, "sent", res.status, row("sent", "wake.row_woken").detail);
      return { role, state: "sent", http: res.status };
    }
    // 429 and 5xx are temporary: "deferred", the sweep pushes it. Anything else (token revoked, wrong address) is pointless to repeat: visible in the log.
    const transient = res.status === 429 || res.status >= 500;
    if (transient) {
      await store.release(id);
      await keep(due, refuse("wake.held_http", { http: res.status }));
      await pend(res.status, "wake.row_http", { http: res.status });
    } else await store.finish(id, "failed", res.status, row("failed", "wake.row_http", { http: res.status }).detail);
    return { role, state: transient ? "deferred" : "failed", http: res.status };
  } catch (err) {
    await store.release(id);
    await keep(due, refuse("wake.held_network"));
    await (err?.name ? pend(0, "wake.row_network", { name: err.name }) : pend(0, "wake.row_network_unknown"));
    return { role, state: "deferred", detail: refuse("wake.network") };
  }
}

/** Send out events: one role — one run (events are merged). Never throws: the board matters more than the wake. */
export async function dispatch(env, events, o = {}) {
  try {
    const dry = o.dry ?? isDry(env);
    if (!events.length || (!o.cfg && !wakeEnabled(env))) return [];
    const now = o.now ?? Date.now(),
      store = o.store || d1Store(env);
    const roles = o.roles || (o.byId ? [...o.byId.values()] : await listRoles(env));
    const byId = o.byId || new Map(roles.map((r) => [r.id, r]));
    const cfg = o.cfg || wakeConfig(env, roles); // the address is from the role card (database), the token from the tokens file
    if (!cfg.size && !dry) return [];
    const groups = new Map();
    for (const e of events) groups.set(e.role, [...(groups.get(e.role) || []), e]);
    // the plan limit stop is read once per dispatch; tests pass o.stop (null — runs allowed)
    const stop = o.stop !== undefined ? o.stop : await stopNow(env, now);
    const out = [];
    for (const [role, evs] of groups)
      out.push(
        await wakeRole(env, role, evs, {
          store,
          fetchFn: o.fetchFn || fetch,
          now,
          byId,
          cfg,
          dry,
          manual: !!o.manual,
          stop,
        }),
      );
    return out;
  } catch (err) {
    return [{ state: "error", detail: String(err?.message || err).slice(0, 120) }];
  }
}

// ---------- entry from the board ----------

/** After a successful write on the board: find events and wake. The board's answer does not wait a second (ctx.waitUntil). */
export function wakeAfter(ctx, env, info) {
  if (!ctx?.waitUntil || !wakeEnabled(env)) return;
  const { action, body, result } = info;
  if (!result || result.status < 200 || result.status >= 300 || !result.body?.note) return;
  if (action === "create" && result.body.existing) return; // a repeat of the same note is not an event
  ctx.waitUntil(
    (async () => {
      const note = result.body.note;
      const roles = await listRoles(env),
        byId = new Map(roles.map((r) => [r.id, r]));
      const actor =
        action === "create"
          ? note.role
          : String(body?.actor_id ?? "")
              .trim()
              .toLowerCase() || null;
      let root = null;
      if (action === "create" && note.parent_id)
        root =
          (await env.DB.prepare("SELECT id, kind, role, assignee, level, task_no, start FROM board_notes WHERE id = ?")
            .bind(note.parent_id)
            .first()) || null;
      const events = eventsFor(
        {
          action,
          note,
          root,
          actor,
          prev: result.body.from,
          assigneeGiven: !!result.body.changed?.includes("assignee"),
          startGiven: !!result.body.changed?.includes("start"),
          today: viennaDate(Date.now()),
        },
        byId,
      );
      await dispatch(env, events, { roles, byId });
    })().catch(() => {}),
  );
}

/** Board tasks for workable: the roles' own tasks and their subtasks in threads (the sweep reads the same columns). */
const TASKS_SQL =
  "SELECT id, parent_id, role, assignee, status, due, start, level, created_at, updated_at, task_no, parent_no, repeat_days FROM board_notes WHERE board = 'admin' AND kind = 'task' AND hidden = 0 AND archived_at IS NULL";

/** The role wrote its memo — the last step of a run: if there is a workable task, wake again at once; an empty queue — no. The answer does not wait. */
export function wakeAfterRun(ctx, env, roleId, o = {}) {
  if (!ctx?.waitUntil || !roleId || !wakeEnabled(env)) return;
  ctx.waitUntil(
    (async () => {
      const tasks = o.tasks || (await env.DB.prepare(`${TASKS_SQL} AND status IN ('open','doing')`).all()).results;
      const e = queueEvent(roleId, tasks, viennaDate(o.now ?? Date.now()), true);
      if (e) await dispatch(env, [e], o);
    })().catch(() => {}),
  );
}

/** Scheduled runs by the schedule on the role card (wake_cron, Vienna): the sweep window matched the schedule, the role can be woken, and in this
 *  window it has not been woken by schedule yet. A scheduled run is the choice of whoever set the schedule, so quiet hours do not hold it (urgent);
 *  the pause between runs, ceilings and the limit stop — as for all events (dispatch). */
export async function scheduleEvents(roles, store, now) {
  const out = [],
    slot = viennaSlot(now);
  for (const r of roles) {
    if (!r.wake_cron || !canWake(r) || !cronDue(r.wake_cron, now)) continue;
    // One scheduled run per hour in Vienna. The hour in Vienna, not "the last 60 minutes": in autumn the 02:xx hour happens twice, and the second time
    // the run is not repeated. Any state (sent, deferred, held): a deferred one goes out by itself, a second one does not chase it.
    if ((await store.eventAts(r.id, "schedule", now - 2 * HOUR)).some((at) => viennaSlot(at) === slot)) continue;
    out.push({ role: r.id, event: "schedule", note: null, from: null, urgent: true });
  }
  return out;
}

// ---------- periodic sweep ----------

/** Every 15 minutes (worker cron): a start date arrived, overdue, handed in without acceptance, stuck — and pushing the deferred.
 *  About the same thing — once a day. */
export async function sweep(env, o = {}) {
  try {
    if (!wakeEnabled(env) && !o.force) return [];
    const now = o.now ?? Date.now(),
      store = o.store || d1Store(env);
    // run stop (limit.mjs): the sweep looks for nobody, Tyoma gets one task per window (ref); after the window resets the sweep finds everything itself
    const stop = o.stop !== undefined ? o.stop : await stopNow(env, now);
    if (stop) {
      if (!o.store) await postStopTask(env, stop);
      await store.prune(now - POLICY.keepMs);
      return [{ state: "stopped", detail: stop.reason }];
    }
    const roles = o.roles || (await listRoles(env)),
      byId = new Map(roles.map((r) => [r.id, r]));
    const tasks =
      o.tasks || (await env.DB.prepare(`${TASKS_SQL} AND status IN ('open','doing','rejected','done')`).all()).results;
    const today = viennaDate(now),
      found = [];
    for (const t of tasks) {
      const idle = now - Date.parse(t.updated_at),
        urgent = t.level === "urgent";
      const no = t.task_no ? { no: t.task_no } : {}; // task number №N for the signal's link
      if (t.status === "done" && idle > POLICY.waitingReviewMs)
        found.push({ role: acceptorOf(byId, t), event: "waiting_review", note: t.id, ...no, urgent });
      if (t.status === "doing" && idle > POLICY.stuckMs) {
        found.push({ role: t.assignee, event: "stuck", note: t.id, ...no, urgent });
        found.push({ role: acceptorOf(byId, t), event: "stuck", note: t.id, ...no, urgent });
      }
      if (t.status !== "done" && t.due && t.due < today)
        found.push({ role: t.assignee, event: "overdue", note: t.id, ...no, urgent });
      // the start is today for a task assigned before this day (it was "assigned" silently then) and not yet taken into work
      if (t.status === "open" && t.start === today && t.created_at && viennaDate(Date.parse(t.created_at)) < today)
        found.push({
          role: t.assignee,
          event: t.repeat_days ? "task_repeat" : "task_started",
          note: t.id,
          ...no,
          urgent,
        });
    }
    found.push(...hireChecks(roles, byId, now)); // 14 days after an agent was hired — the hirer checks the METRIC (hiring.mjs)
    const events = await scheduleEvents(roles, store, now);
    for (const e of found) {
      // the hire check is sent once for its whole window, the rest at most once a day
      const since = now - (e.event === "hire_check" ? HIRE_RULES.checkWindowMs : POLICY.repeatMs);
      if (!canWake(byId.get(e.role)) || (await store.sentFor(e.role, e.event, e.note, since))) continue;
      // the start moved to today by a plan edit — the assignee was already woken with "a task was assigned to you", no second signal needed
      if (
        (e.event === "task_started" || e.event === "task_repeat") &&
        (await store.sentFor(e.role, "task_assigned", e.note, now - POLICY.repeatMs))
      )
        continue;
      events.push({ ...e, from: null });
    }
    // deferred: after the last successful run the role never got the signal — push it (dispatch checks the pause and ceilings)
    const pending = await store.pendingSince(now - 2 * DAY),
      sent = await store.lastSentAll(now - 2 * DAY);
    // …and it did not read the board itself after it was deferred (read_until): otherwise the run is empty
    for (const [role, t] of pending)
      if (!(sent.get(role) > t) && !(readAt(byId.get(role)) >= t) && !events.some((e) => e.role === role))
        events.push({ role, event: "deferred", note: null, from: null, urgent: false });
    // no idle time: the role took the last signal, the run ended (it has not walked on its token for longer than runningMs), and a workable task is left —
    // wake again (it may not have written the memo: it crashed or ran out of turns). Did not take the signal or was never woken — do not wake: a broken routine is not hammered.
    const waiting = waitingOnOthers(tasks, today);
    for (const r of roles) {
      if (!canWake(r) || events.some((e) => e.role === r.id)) continue;
      const seen = r.last_seen_at ? Date.parse(r.last_seen_at) || 0 : 0,
        last = sent.get(r.id) || (await store.lastSent(r.id));
      if (!last || seen <= last || now - seen < POLICY.runningMs) continue;
      const t = workable(r.id, tasks, today, waiting)[0];
      if (t)
        events.push({
          role: r.id,
          event: "queue",
          note: t.id,
          ...(t.task_no ? { no: t.task_no } : {}),
          from: null,
          urgent: t.level === "urgent",
        });
    }
    await store.prune(now - POLICY.keepMs);
    return await dispatch(env, events, { ...o, store, roles, byId, now, stop: null });
  } catch (err) {
    return [{ state: "error", detail: String(err?.message || err).slice(0, 120) }];
  }
}

// ---------- HTTP: GET /api/wake (state and log), GET /api/wake/runs?role=<id> (a role's runs), POST /api/wake/<role> (check the connection manually) ----------

/** What the worker knows about role connections, without the tokens: does the role have a token, does it look like a run token
 *  (the platform prefix; if not, the wrong one was probably pasted), and how the role's last real run ended (rows — the log from newest
 *  to oldest; dry, deferred and skipped runs do not count). The connection block of the role card on the staff page reads this. */
export function wakeStatus(cfg, rows = [], file = null) {
  const tokens = {},
    last_fire = {};
  for (const [role, e] of cfg)
    tokens[role] =
      e.kind === "actions"
        ? { shape: "ok", via: "actions" }
        : { shape: e.token.startsWith(FIRE_TOKEN_PREFIX) ? "ok" : "odd" };
  for (const r of rows)
    if ((r.state === "sent" || r.state === "failed") && !last_fire[r.role])
      last_fire[r.role] = { at: r.at, state: r.state, http: r.http ?? null, event: r.event };
  return { tokens, last_fire, file };
}

export async function handleWake(request, env, url, parts) {
  const store = d1Store(env);
  if (parts.length === 2 && request.method === "GET") {
    const roles = await listRoles(env),
      rows = await store.recent(300);
    return json({
      dry: isDry(env),
      quiet: String(env.WAKE_QUIET ?? "23-7"),
      nonstop: nonstop(env),
      limit_stop: LIMIT_STOP.ready,
      policy: POLICY,
      ...wakeStatus(wakeConfig(env, roles), rows, tokensFile(env, routineMap(roles))),
      recent: rows.slice(0, 50),
    });
  }
  // a role's latest runs for its card on the staff page (runs.mjs): GET /api/wake/runs?role=<id>
  if (parts.length === 3 && parts[2] === "runs" && request.method === "GET") {
    const r = await roleRuns(
      env,
      String(url.searchParams.get("role") || "")
        .trim()
        .toLowerCase(),
    );
    return r ? json(r) : json(refuse("wake.role_id_invalid"), 400);
  }
  if (parts.length === 3 && request.method === "POST") {
    const role = String(parts[2]).toLowerCase();
    if (!ROLE_ID_RE.test(role)) return json(refuse("wake.role_id_invalid"), 400);
    const res = await dispatch(env, [{ role, event: "manual", note: null, from: "admin", urgent: true }], {
      manual: true,
    });
    return json({
      result: res[0] || { role, state: "skipped", detail: refuse("wake.not_configured", { secret: TOKENS_VAR }) },
    });
  }
  return json({ error: parts.length > 3 ? "not found" : "method" }, parts.length > 3 ? 404 : 405);
}
