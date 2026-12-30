// A role's latest runs for its card on the staff page (so they can be seen on the agent card on the site).
// Only reads of the wake log (board_wakes) and the board: a run is a successful wake signal (state = 'sent',
// the same the team_time timesheet counts), which signal — the events from the detail of the log row, the run's actions — the role's notes and votes
// from this run to the next. A double run is a second successful signal for the same role sooner than doubleMs() after
// the previous one. A hire by an agent — the justification and the day of the МЕТРИКА check. No new data about people: only roles and their board records. API — workers/go/README.md.
import { POLICY } from "./wake.mjs";
import { HIRE_RULES } from "./hiring.mjs";
import { fromText } from "../../../shared/refusal.mjs";

export const RUNS_DAYS = 7;
export const RUNS_MAX = 10;
/** How many threads behind empty runs the weekly totals name. */
export const EMPTY_NOTES_MAX = 8;
/** Two successful runs of one role closer than this are a double run: by the wake's measure, the previous session was still going (POLICY.runningMs).
 *  A function, not a constant: wake.mjs and this file import each other. */
export const doubleMs = () => POLICY.runningMs;
const DAY = 86_400_000;
const ROLE_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const iso = (ms) => new Date(ms).toISOString();

/** Run events from the detail of a log row («разбужена: task_assigned #905, reply #1002»); empty — the row's main event. */
export function runEvents(row) {
  // a row written since the codes holds the reason coded, the events in its parameter summary; an older row — the line
  const said = fromText(row?.detail);
  const tail =
    said && typeof said === "object"
      ? String(said.params?.summary ?? "")
      : String(said || "")
          .split(": ")
          .slice(1)
          .join(": ");
  const out = [];
  for (const m of tail.matchAll(/([a-z_]+)(?: #(\d+))?/g))
    out.push({ event: m[1], ...(m[2] ? { id: Number(m[2]) } : {}) });
  return out.length ? out : [{ event: row?.event, ...(row?.note_id ? { id: row.note_id } : {}) }];
}

const tally = (map) =>
  Object.fromEntries([...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))));
/** The runs without a single action: how many, by the signal that started the run (by — adds up to runs), by every kind of
 *  signal the run carried (signals — a run counts once per kind) and the threads behind two or more of them (notes, most first). */
export function emptyRuns(runs) {
  const by = new Map(),
    signals = new Map(),
    notes = new Map();
  const list = (runs || []).filter((r) => !r.actions);
  for (const r of list) {
    by.set(r.event, (by.get(r.event) || 0) + 1);
    for (const kind of new Set(r.events.map((e) => e.event))) signals.set(kind, (signals.get(kind) || 0) + 1);
    for (const id of new Set(r.events.map((e) => e.id).filter(Number.isInteger)))
      notes.set(id, (notes.get(id) || 0) + 1);
  }
  return {
    runs: list.length,
    by: tally(by),
    signals: tally(signals),
    notes: [...notes]
      .filter(([, n]) => n > 1)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, EMPTY_NOTES_MAX)
      .map(([id, n]) => ({ id, runs: n })),
  };
}

/** A role's runs for days days: the latest RUNS_MAX (newest first) and weekly totals — runs, actions, per run, double ones. */
export async function roleRuns(env, roleId, { now = Date.now(), days = RUNS_DAYS } = {}) {
  if (!ROLE_RE.test(String(roleId || ""))) return null;
  const sinceMs = now - days * DAY,
    since = iso(sinceMs);
  const all = async (sql, ...args) => {
    try {
      return (
        (
          await env.DB.prepare(sql)
            .bind(...args)
            .all()
        ).results || []
      );
    } catch (err) {
      if (/no such table/i.test(String(err?.message))) return [];
      throw err;
    }
  };
  const wakes = await all(
    "SELECT event, note_id, at, http, detail FROM board_wakes WHERE role = ? AND state = 'sent' AND at >= ? ORDER BY at",
    roleId,
    sinceMs,
  );
  // actions — as in the timesheet (timesheet.mjs): the role's board notes and its votes
  const acts = [
    ...(await all(
      "SELECT created_at FROM board_notes WHERE board = 'admin' AND role = ? AND hidden = 0 AND created_at >= ?",
      roleId,
      since,
    )),
    ...(await all("SELECT created_at FROM board_votes WHERE voter = ? AND created_at >= ?", `agent:${roleId}`, since)),
  ]
    .map((r) => Date.parse(r.created_at))
    .sort((a, b) => a - b);
  const DOUBLE_MS = doubleMs();
  let doubles = 0;
  const runs = wakes.map((w, i) => {
    const next = wakes[i + 1]?.at ?? Infinity;
    const actions = acts.filter((t) => t >= w.at && t < next).length;
    const double = i > 0 && w.at - wakes[i - 1].at < DOUBLE_MS;
    if (double) doubles++;
    return {
      at: iso(w.at),
      event: w.event,
      ...(w.note_id ? { note: w.note_id } : {}),
      events: runEvents(w),
      actions,
      ...(double ? { double: true } : {}),
    };
  });
  const recent = runs.slice(-RUNS_MAX).reverse();
  const empty = emptyRuns(runs);
  const ids = [
    ...new Set([...recent.flatMap((r) => r.events.map((e) => e.id)), ...empty.notes.map((n) => n.id)]),
  ].filter(Number.isInteger);
  if (ids.length) {
    const nos = new Map(
      (await all(`SELECT id, task_no FROM board_notes WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids))
        .filter((r) => r.task_no)
        .map((r) => [r.id, r.task_no]),
    );
    for (const r of recent) for (const e of r.events) if (nos.get(e.id)) e.no = nos.get(e.id);
    for (const n of empty.notes) if (nos.get(n.id)) n.no = nos.get(n.id);
  }
  const actions = acts.length;
  // hire by an agent: the justification and the day the hirer checks the МЕТРИКА (HIRE_RULES.checkAfterMs is the only place for the number)
  const me =
    (
      await all(
        "SELECT r.hired_by, r.hired_at, r.hire_note, b.kind AS by_kind FROM team_roles r LEFT JOIN team_roles b ON b.id = r.hired_by WHERE r.id = ?",
        roleId,
      )
    )[0] || null;
  const hire =
    me?.hired_by && me.hired_at
      ? {
          by: me.hired_by,
          by_agent: me.by_kind !== "owner",
          at: me.hired_at,
          note: me.hire_note ?? null,
          check_at: iso(Date.parse(me.hired_at) + HIRE_RULES.checkAfterMs),
        }
      : null;
  return {
    role: roleId,
    days,
    since,
    generated_at: iso(now),
    double_ms: DOUBLE_MS,
    week: {
      runs: runs.length,
      actions,
      per_run: runs.length ? Math.round((actions / runs.length) * 10) / 10 : null,
      doubles,
      empty: empty.runs,
      // what the empty runs of the whole window were about, not only of the last RUNS_MAX: the signal that started the run,
      // every kind of signal it carried, and the threads that came back in more than one of them
      empty_by: empty.by,
      empty_signals: empty.signals,
      empty_notes: empty.notes,
    },
    last_run_at: runs.at(-1)?.at ?? null,
    runs: recent,
    more: Math.max(runs.length - RUNS_MAX, 0),
    hire,
  };
}
