// Hiring by agents: besides Tyoma, a role from the plan can be hired by ceo or the hr role — only
// an agent and only with a justification note with numbers. The server checks the justification, objections and the hiring rate; the new role's token
// is not given to the agent (Tyoma issues it on the staff page with the issue-token button when connecting the routine); each such hire assigns Tyoma
// a "someday" task, and after 14 days the wake sweep wakes the hirer to check the МЕТРИКА line (wake.mjs → sweep, hireChecks).
// The rules in words — docs/TEAM.md, «Найм агентами».

import { createNote } from "./board.mjs";
import { refuse } from "../../../shared/refusal.mjs";
// The task for Tyoma about a hire is written here for a person: its words come from the catalog (say).
import { say } from "../../../shared/phrases/refusals.mjs";

const HOUR = 3_600_000,
  DAY = 24 * HOUR;
export const HIRE_TAG = "найм";
export const OBJECTION_TAG = "против-найма";
/** Justification lines: «СТРОКА: текст» at the start of a note line. */
export const HIRE_LINES = ["НАГРУЗКА", "ПОЧЕМУ НЕ ДРУГИЕ", "МЕТРИКА", "ИЗДЕРЖКА"];
/** Lines that need a number to count: tasks, baseline and target, runs and Tyoma's minutes. ПОЧЕМУ НЕ ДРУГИЕ may be words (no right or access). */
const NUMBERED_LINES = ["НАГРУЗКА", "МЕТРИКА", "ИЗДЕРЖКА"];
export const HIRE_RULES = {
  minAgeMs: 24 * HOUR, // a justification hangs for a day: during it any role may object
  windowMs: 7 * DAY, // agent hires in 7 days — at most perWindow (Tyoma's hires do not count)
  perWindow: 1,
  minLoad: 5, // НАГРУЗКА: at least 5 tasks with numbers
  checkAfterMs: 14 * DAY, // after 14 days the wake calls the hirer to check the МЕТРИКА
  checkWindowMs: 2 * DAY, // the window in which the sweep sends this signal (once: the wake log suppresses duplicates)
};

/** Who besides Tyoma may hire: ceo or the role with id hr, both working agents. */
export const isAgentHirer = (actor) =>
  !!actor && actor.state === "active" && (actor.kind === "ceo" || actor.id === "hr");

/** The justification note id from note: "942", "#942" or "№942"; otherwise null. */
export function justificationId(note) {
  const m = String(note ?? "")
    .trim()
    .match(/^[#№]?\s*(\d{1,10})$/);
  return m ? Number(m[1]) : null;
}

/** Justification line values: { "НАГРУЗКА": "…", … } — from the first note line that starts with the name and a colon. */
export function hireLines(text) {
  const out = {};
  for (const raw of String(text ?? "").split("\n")) {
    const s = raw.trim();
    for (const name of HIRE_LINES) {
      if (out[name] === undefined && s.toUpperCase().startsWith(name) && /^[\s:—-]/.test(s.slice(name.length)))
        out[name] = s
          .slice(name.length)
          .replace(/^[\s:—-]+/, "")
          .trim();
    }
  }
  return out;
}

/** Distinct task numbers (№N or #N) in a line. */
export const taskRefs = (s) => new Set([...String(s ?? "").matchAll(/[#№]\s?(\d+)/g)].map((m) => m[1])).size;

/** A pure justification check: null — fine, otherwise the refusal text. note — a board_notes row (tags — a comma-separated string). */
export function justificationProblem(note, actor, now = Date.now()) {
  if (!note || note.hidden || note.board !== "admin") return refuse("hiring.note_not_found");
  if (note.archived_at) return refuse("hiring.note_archived", { id: note.id });
  if (note.kind !== "report") return refuse("hiring.note_not_report", { id: note.id, kind: note.kind });
  const tags = String(note.tags || "")
    .split(",")
    .filter(Boolean);
  if (!tags.includes(HIRE_TAG)) return refuse("hiring.note_without_tag", { id: note.id, tag: HIRE_TAG });
  if (note.role !== actor.id)
    return note.role
      ? refuse("hiring.note_by_other_role", { id: note.id, role: note.role })
      : refuse("hiring.note_by_human", { id: note.id });
  const age = now - Date.parse(note.created_at);
  if (!(age >= HIRE_RULES.minAgeMs))
    return refuse("hiring.note_too_fresh", { id: note.id, hours: Math.max(0, Math.floor(age / HOUR)) });
  const lines = hireLines(note.text);
  const empty = HIRE_LINES.filter((n) => !lines[n]);
  if (empty.length) return refuse("hiring.lines_empty", { id: note.id, lines: empty.join(", ") });
  const noNumber = NUMBERED_LINES.filter((n) => !/\d/.test(lines[n]));
  if (noNumber.length) return refuse("hiring.lines_without_numbers", { id: note.id, lines: noNumber.join(", ") });
  const load = taskRefs(lines["НАГРУЗКА"]);
  if (load < HIRE_RULES.minLoad) return refuse("hiring.load_too_small", { id: note.id, load, min: HIRE_RULES.minLoad });
  return null;
}

/** An objection is a reply in the justification thread with the tag «против-найма» and a number in the text. */
export const isObjection = (reply) =>
  String(reply?.tags || "")
    .split(",")
    .includes(OBJECTION_TAG) && /\d/.test(String(reply?.text || ""));

/** All database checks of a hire by an agent. Returns { note } (the justification) or { error, status }. */
export async function agentHireProblem(env, actor, target, rawNote, now = Date.now()) {
  if (target.mode !== "agent") return { status: 403, ...refuse("hiring.agents_hire_agents_only") };
  const id = justificationId(rawNote);
  if (!id) return { status: 403, ...refuse("hiring.note_required") };
  const note = await env.DB.prepare(
    "SELECT id, board, kind, role, tags, text, created_at, hidden, archived_at FROM board_notes WHERE id = ?",
  )
    .bind(id)
    .first();
  const bad = justificationProblem(note, actor, now);
  if (bad) return { status: 403, ...bad };
  const replies = (
    await env.DB.prepare("SELECT id, tags, text FROM board_notes WHERE parent_id = ? AND hidden = 0").bind(id).all()
  ).results;
  const objection = replies.find(isObjection);
  if (objection)
    return { status: 403, ...refuse("hiring.objection", { id, tag: OBJECTION_TAG, objection: objection.id }) };
  const used = await env.DB.prepare("SELECT id FROM team_roles WHERE hire_note = ?").bind(id).first();
  if (used) return { status: 403, ...refuse("hiring.note_used", { id, role: used.id }) };
  const recent = await env.DB.prepare(
    "SELECT r.id FROM team_roles r JOIN team_roles b ON b.id = r.hired_by WHERE b.kind != 'owner' AND r.hired_at >= ?",
  )
    .bind(new Date(now - HIRE_RULES.windowMs).toISOString())
    .all();
  if (recent.results.length >= HIRE_RULES.perWindow)
    return {
      status: 403,
      ...refuse("hiring.weekly_limit", {
        roles: recent.results.map((r) => r.id).join(", "),
        max: HIRE_RULES.perWindow,
      }),
    };
  return { note };
}

/** A task for Tyoma about a hire by an agent: "someday", in the justification thread, on behalf of the hirer (the server signs by role). */
export async function ownerHireTask(env, actor, role, noteId) {
  return createNote(
    env,
    {
      board: "admin",
      kind: "task",
      assignee: "admin",
      level: "someday",
      parent: noteId,
      actor_id: actor.id,
      estimate: say("hiring.note_hired_estimate"),
      text: say("hiring.note_hired", { name: role.name, id: role.id, note: noteId }),
      expect: say("hiring.note_hired_expect", { id: role.id }),
    },
    { ip: "", ua: "", country: null, voter: `agent:${actor.name}` },
  );
}

/** Wake sweep: hirers whose roles passed 14 days get a signal to check the justification's МЕТРИКА. */
export function hireChecks(roles, byId, now = Date.now()) {
  const out = [];
  for (const r of roles) {
    if (!r.hired_by || !r.hired_at || r.state === "fired" || byId.get(r.hired_by)?.kind === "owner") continue;
    const age = now - Date.parse(r.hired_at);
    if (age >= HIRE_RULES.checkAfterMs && age < HIRE_RULES.checkAfterMs + HIRE_RULES.checkWindowMs)
      out.push({ role: r.hired_by, event: "hire_check", note: r.hire_note ?? null, urgent: false });
  }
  return out;
}
