// The start of a role's run without scrolling the board: the role memo and "what changed for me since the last run" in one answer.
// A role used to read team whole (~41 KB for ceo) and scroll the board to find what changed; now — GET /api/board/catchup:
// memo, my queue, work handed to me for review, new replies in my threads, wake events, overdue items. No role list.
// read_until (team_roles.read_until) moves when the role makes its first action on the board after catchup (markRead),
// not by the read itself: a run that crashed on the read sees the same thing next time. Replies and events go oldest to newest;
// what did not fit the limit — the mark is set before the first unshown item (readCursor), and the tail comes with the next catchup instead of being lost.
// The memo is one note of the role (kind=note, ref memo:<id>, tags «памятка» and «памятка-<id>»): only the role itself writes it, up to MEMO_MAX characters.
// Design — docs/BOARD.md («Памятка и catchup»), API — workers/go/README.md.
import { listRoles, getBrief } from "./team.mjs";
import { acceptorOf, viennaDate } from "./wake.mjs";
import { cleanText } from "./board.mjs";
import { grantsForRole } from "./grants.mjs";
import { isService } from "../../../shared/org.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { pendingAsks } from "./ask.mjs";

export const MEMO_MAX = 1500;
/** How many rows of each list catchup returns: the rest as a number (more), so ceo's answer stays ≤8 KB. */
export const CATCHUP_LIMITS = { queue: 20, review: 10, replies: 15, events: 20, snippet: 120, title: 90 };
/** Answer ceiling in UTF-8 bytes (≤8 KB at the start of a run): what does not fit — the last rows of long lists go to more. */
export const CATCHUP_BUDGET = 8000;
/** Bytes the edge adds to the answer when it says the coded note: its phrase and note_code instead of { error, params }
 *  (catchup.note_partial, the longer one, adds 264). The budget counts what the agent reads. */
export const NOTE_SPOKEN = 300;
/** A role's first catchup (no read_until yet) looks back one day; after that — from the read_until mark. */
const FIRST_LOOK_MS = 86_400_000;
const THREAD_DAYS = 30; // own root notes (questions, reports) — as "my" threads for 30 days
const EVENT_ROWS = 200; // wake log rows per catchup: the rest with the next one (readCursor)
const CHUNK = 90; // D1 allows at most 100 parameters per query
const ROLE_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;
export const MEMO_REF = (id) => `memo:${id}`;
export const MEMO_TAG = "памятка";
const iso = (ms) => new Date(ms).toISOString();
const chars = (s) => [...String(s ?? "")].length;
const cut = (s, n) => {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return chars(t) > n ? `${[...t].slice(0, n - 1).join("")}…` : t;
};
const firstLine = (s, n) =>
  cut(
    String(s ?? "")
      .split("\n")
      .find((x) => x.trim()) || "",
    n,
  );

/** Memo tags: the shared «памятка» and the personal «памятка-<id>» if it fits into the board's 24-character tag. */
export const memoTags = (id) =>
  [MEMO_TAG, ...(TAG_RE.test(`${MEMO_TAG}-${id}`) ? [`${MEMO_TAG}-${id}`] : [])].join(",");

export async function getMemo(env, id) {
  const m = await env.DB.prepare("SELECT id, text, updated_at FROM board_notes WHERE ref = ?")
    .bind(MEMO_REF(id))
    .first();
  return m ? { id: m.id, text: m.text, updated_at: m.updated_at } : null;
}

/** Write a role memo (one per role, an edit is the same note). Only the role itself writes it: a role in the body different from actor_id — 403. */
export async function saveMemo(env, body, actor) {
  if (!actor) return { status: 403, body: refuse("board.role_required") };
  const want = String(body?.role ?? actor.id)
    .trim()
    .toLowerCase();
  if (want !== actor.id) return { status: 403, body: refuse("catchup.memo_own_only", { role: want }) };
  if (isService(actor)) return { status: 403, body: refuse("org.service_denied") };
  const full = cleanText(body?.text);
  if (chars(full) < 3) return { status: 400, body: refuse("catchup.memo_too_short") };
  // a too long memo is not a refusal: a refusal would cost the role another turn rewriting the same text; the tail is cut, the answer says how much
  const over = chars(full) - MEMO_MAX,
    text =
      over > 0
        ? `${[...full]
            .slice(0, MEMO_MAX - 1)
            .join("")
            .trimEnd()}…`
        : full;
  const at = iso(Date.now()),
    cur = await getMemo(env, actor.id);
  if (cur)
    await env.DB.prepare("UPDATE board_notes SET text = ?, updated_at = ? WHERE id = ?").bind(text, at, cur.id).run();
  else {
    const human = actor.kind === "owner" || actor.kind === "human" ? 1 : 0;
    await env.DB.prepare(
      "INSERT INTO board_notes (board, parent_id, kind, status, author, text, tags, source, voter, ref, created_at, updated_at, role, human) VALUES ('admin', NULL, 'note', NULL, ?1, ?2, ?3, 'memo', ?4, ?5, ?6, ?6, ?7, ?8)",
    )
      .bind(actor.name, text, memoTags(actor.id), `agent:${actor.id}`, MEMO_REF(actor.id), at, actor.id, human)
      .run();
  }
  return {
    status: cur ? 200 : 201,
    body: {
      memo: await getMemo(env, actor.id),
      // the notice goes the way of a refusal: a code under its own field, the phrase is put in at the edge
      ...(over > 0
        ? { trimmed: over + 1, warning: refuse("catchup.memo_trimmed", { max: MEMO_MAX, cut: over + 1 }) }
        : {}),
    },
  };
}

/** The role's first action on the board after catchup: read_until = the time of that catchup. One UPDATE; no catchup — nothing. */
export async function markRead(env, roleId) {
  if (!roleId || !ROLE_RE.test(roleId)) return;
  await env.DB.prepare(
    "UPDATE team_roles SET read_until = catchup_at WHERE id = ? AND catchup_at IS NOT NULL AND (read_until IS NULL OR read_until < catchup_at)",
  )
    .bind(roleId)
    .run()
    .catch(() => {});
}

const inChunks = async (ids, run) => {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await run(ids.slice(i, i + CHUNK))));
  return out;
};
const qs = (n) => Array.from({ length: n }, () => "?").join(",");
const task = (t, today) => ({
  no: t.task_no,
  id: t.id,
  status: t.status,
  title: firstLine(t.text, CATCHUP_LIMITS.title),
  ...(t.due ? { due: t.due } : {}),
  ...(t.start ? { start: t.start } : {}),
  ...(t.level && t.level !== "normal" ? { level: t.level } : {}),
  ...(t.returns ? { returns: t.returns } : {}),
  from: t.role,
  ...(t.due && t.due < today && t.status !== "done" ? { overdue: true } : {}),
});
const list = (rows, n) => ({ items: rows.slice(0, n), more: Math.max(rows.length - n, 0) });

/** What changed for the role since its read_until: memo, queue, review, replies, wake events, overdue items.
 *  mark — record the time of this catchup (the role itself calls it; Tyoma views from the role card without the mark). */
export async function catchup(env, roleId, { mark = false, now = Date.now() } = {}) {
  const me = await env.DB.prepare("SELECT id, name, kind, state, read_until, catchup_at FROM team_roles WHERE id = ?")
    .bind(roleId)
    .first();
  if (!me) return null;
  if (isService(me)) return { denied: refuse("org.service_denied") }; // a service account has no runs: no queue, no wake, no brief
  const since = me.read_until || iso(now - FIRST_LOOK_MS),
    sinceMs = Date.parse(since),
    today = viennaDate(now);
  const roles = await listRoles(env),
    byId = new Map(roles.map((r) => [r.id, r]));
  const tasks = (
    await env.DB.prepare(
      "SELECT id, task_no, status, assignee, role, due, start, level, returns, text, updated_at FROM board_notes WHERE board = 'admin' AND kind = 'task' AND status IN ('open','doing','rejected','done') AND hidden = 0 AND archived_at IS NULL",
    ).all()
  ).results;
  const queue = tasks
    .filter((t) => t.assignee === roleId && t.status !== "done")
    .sort(
      (a, b) =>
        (a.status === "rejected" ? -1 : 0) - (b.status === "rejected" ? -1 : 0) ||
        String(a.due || "9").localeCompare(String(b.due || "9")),
    );
  const review = tasks.filter((t) => t.status === "done" && t.assignee !== roleId && acceptorOf(byId, t) === roleId);
  const handed = tasks.filter((t) => t.assignee === roleId && t.status === "done"); // handed in by me, waiting for review
  // my threads: tasks to me and from me (any status except archive), own root notes for THREAD_DAYS days
  const mineTasks = (
    await env.DB.prepare(
      "SELECT id, task_no FROM board_notes WHERE board = 'admin' AND kind = 'task' AND status IN ('open','doing','done','rejected','approved') AND archived_at IS NULL AND (assignee = ?1 OR role = ?1)",
    )
      .bind(roleId)
      .all()
  ).results;
  const mineRoots = (
    await env.DB.prepare(
      "SELECT id, task_no FROM board_notes WHERE role = ? AND created_at >= ? AND parent_id IS NULL AND archived_at IS NULL",
    )
      .bind(roleId, iso(now - THREAD_DAYS * 86_400_000))
      .all()
  ).results;
  const threads = new Map([...mineTasks, ...mineRoots].map((t) => [t.id, t.task_no || null]));
  const replies = (
    await inChunks([...threads.keys()], (ids) =>
      env.DB.prepare(
        `SELECT id, parent_id, role, author, human, kind, created_at, text FROM board_notes WHERE board = 'admin' AND parent_id IN (${qs(ids.length)}) AND hidden = 0 AND created_at > ?`,
      )
        .bind(...ids, since)
        .all()
        .then((r) => r.results),
    )
  )
    .filter((r) => r.role !== roleId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((r) => ({
      id: r.id,
      thread: r.parent_id,
      ...(threads.get(r.parent_id) ? { no: threads.get(r.parent_id) } : {}),
      from: r.role || r.author,
      ...(r.human ? { human: true } : {}),
      kind: r.kind,
      at: r.created_at,
      text: cut(r.text, CATCHUP_LIMITS.snippet),
    }));
  const evRows = (
    await env.DB.prepare(
      `SELECT event, note_id, at, state FROM board_wakes WHERE role = ? AND at > ? ORDER BY at, id LIMIT ${EVENT_ROWS}`,
    )
      .bind(roleId, sinceMs)
      .all()
  ).results;
  const seen = new Set(),
    events = [];
  for (const e of evRows) {
    const k = `${e.event}|${e.note_id}`;
    if (e.event === "deferred" || seen.has(k)) continue;
    seen.add(k);
    events.push({ event: e.event, ...(e.note_id ? { id: e.note_id } : {}), at: iso(e.at) });
  }
  const nos = new Map(tasks.map((t) => [t.id, t.task_no]).concat([...threads].filter(([, no]) => no)));
  for (const e of events) if (e.id && nos.get(e.id)) e.no = nos.get(e.id);
  const q = queue.map((t) => task(t, today));
  // note and next_since count against the budget at their longest: their result is known only after the cut
  const out = fit({
    role: roleId,
    since,
    read_until: me.read_until || null,
    generated_at: iso(now),
    marked: !!mark,
    note: noteFor(now, now - 1),
    next_since: iso(now),
    memo: await getMemo(env, roleId),
    counts: {
      queue: queue.length,
      overdue: q.filter((t) => t.overdue).length,
      review: review.length,
      handed: handed.length,
      replies: replies.length,
      events: events.length,
    },
    queue: list(q, CATCHUP_LIMITS.queue),
    review: list(
      review.map((t) => task(t, today)),
      CATCHUP_LIMITS.review,
    ),
    handed: list(
      handed.map((t) => ({
        no: t.task_no,
        id: t.id,
        title: firstLine(t.text, CATCHUP_LIMITS.title),
        since: t.updated_at,
      })),
      CATCHUP_LIMITS.review,
    ),
    replies: list(replies, CATCHUP_LIMITS.replies),
    events: list(events, CATCHUP_LIMITS.events),
  });
  let until = readCursor({ replies, events }, out, now);
  if (evRows.length === EVENT_ROWS) until = Math.min(until, evRows[EVENT_ROWS - 1].at - 1); // the log was not read further
  // a cut at the very first millisecond after since (or a budget cut of the list to zero) would leave the mark in place — catchup would loop;
  // a 1 ms step loses only the unshown items of that millisecond
  until = Math.max(until, sinceMs + 1);
  if (mark && me.state === "active")
    await env.DB.prepare("UPDATE team_roles SET catchup_at = ? WHERE id = ?").bind(iso(until), roleId).run();
  out.note = noteFor(now, until);
  // the role brief is its instruction (zone, metric, schedule): outside the answer budget, it replaces the routine text
  out.brief = await getBrief(env, roleId);
  // grants as they work now: the role sees what it has beyond the default rights (ceo — one line "every action"); outside the
  // budget, there are only a few
  const grants = await grantsForRole(env, roleId, now, { brief: true });
  if (grants.length) out.grants = grants;
  // unanswered asks to this role (ask.mjs): the asker waits — answer first; outside the budget, at most twenty of them
  const asks = await pendingAsks(env, roleId, now);
  if (asks.length) out.waiting_on_me = asks;
  if (until < now) out.next_since = iso(until);
  else delete out.next_since;
  return out;
}

// The hint for the role is a code (the edge gives the agent the line): partial — the answer was cut, the rest comes next time.
const noteFor = (now, until) =>
  until < now ? refuse("catchup.note_partial", { until: iso(until) }) : refuse("catchup.note_all");

/** Up to when the role has read this answer: the call time, or, if replies or events were cut (list limit or budget),
 *  one millisecond before the first unshown item. Shown items with the same time come again — a repeat is better than a loss. */
export function readCursor(all, out, now) {
  let until = now;
  for (const key of ["replies", "events"]) {
    const hidden = all[key][out[key].items.length];
    if (hidden) until = Math.min(until, Date.parse(hidden.at) - 1);
  }
  return until;
}

const size = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
/** Shrink the answer to CATCHUP_BUDGET: cut one row at a time from the end of the longest list (replies and events first — they are visible in threads,
 *  the queue last) until it fits; what was cut is counted in more. */
function fit(out) {
  const order = ["replies", "events", "handed", "review", "queue"];
  while (size(out) + NOTE_SPOKEN > CATCHUP_BUDGET) {
    const key = order.find((k) => out[k].items.length > 2) || order.find((k) => out[k].items.length);
    if (!key) break;
    out[key].items.pop();
    out[key].more++;
  }
  return out;
}
