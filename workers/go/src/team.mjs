// The team: the board is a management system, not a bazaar. Here are the roles and the chain: who assigns tasks to whom, who
// accepts work, who can be paused. A role = a row in D1 (team_roles) with its own token: hiring is one action in the
// admin (the role is created, the token is issued once), firing kills the token at once; Cloudflare secrets are not touched for this
// (there is no fallback sign-in through MCP_TOKENS any more). People and agents are isolated: the server signs board records by role, a person
// (Tyoma under the password; old letters of the "mail" role) is marked human=1, an agent cannot write as a person or another role.
// The team rules in words — docs/TEAM.md (MCP resource team://rules).

import { fill } from "../../../shared/i18n.mjs";
import NOTES from "../../../shared/phrases/ru/notes/team.mjs";
import { estimateParts, cleanText, createNote } from "./board.mjs";
// Staff graph rules (the boss is alive, not a person, no cycle) — the same as on the staff page: shared/org.mjs
import { parseRoutine, parseWakeCron, parseModel, routineFor, routinePage, mentionsOf } from "../../../shared/wake.mjs";
import {
  isFull,
  mayTuneWake,
  bossProblem,
  headProblem,
  buildTree,
  defaultBoss,
  MODES,
  PHASES,
  kindFor,
  rankRoles,
  MOVED_RE,
  isService,
} from "../../../shared/org.mjs";
import { refuse, asText, fromText } from "../../../shared/refusal.mjs";
import { mayEditBriefBy, hasBrief } from "../../../shared/brief-rights.mjs";
import { BRIEF_SYNC_NOTES, BRIEF_NOTE_REPEAT_MS } from "../../../shared/brief-sync.mjs";
// The task for Tyoma about the model of a role is written here for a person: its words come from the catalog (say).
import { say } from "../../../shared/phrases/refusals.mjs";
import { teamTime } from "./timesheet.mjs";
import { grantsForRole, grantsWeek } from "./grants.mjs";
import { isAgentHirer, agentHireProblem, ownerHireTask, HIRE_RULES } from "./hiring.mjs";

export const TEAM_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS team_roles (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, reports_to TEXT,
    zone TEXT NOT NULL DEFAULT '', metric TEXT NOT NULL DEFAULT '', schedule TEXT NOT NULL DEFAULT '', token_hash TEXT,
    state TEXT NOT NULL DEFAULT 'active', paused_at TEXT, paused_by TEXT, pause_note TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS team_roles_token ON team_roles (token_hash)",
  // Departments are data only: created, edited and removed on the staff page; there is no
  // department list in the code, a new database starts without departments
  "CREATE TABLE IF NOT EXISTS team_depts (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, note TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  // Previous versions of a role brief (the routine instruction is the same for all roles, they specialise through the brief):
  // every edit puts here what was there before it; BRIEF_HISTORY latest are kept per role
  "CREATE TABLE IF NOT EXISTS team_briefs (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, text TEXT NOT NULL, by TEXT, at TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS team_briefs_role ON team_briefs (role, id)",
];
/** Columns added after the first version (ALTER in ensureSchema, a repeat fails silently). last_seen_at — last sign-in by token;
 *  dept, phase, mode — the team layout by department: department, phase F1–F3, who does the work (agent | human | mixed); the mentor
 *  column stays empty in the database (it is a matter for prompts); routine — the address of the role's scheduled task
 *  (trig_…) entered on the card: it beats the starting one from shared/wake.mjs, empty — the starting one is used. */
export const TEAM_EXTRA = [
  "last_seen_at TEXT",
  "dept TEXT",
  "phase INTEGER",
  "mode TEXT",
  "mentor TEXT",
  "routine TEXT",
  // hire from the plan: who hired (role id), when and by which justification note — agent hires
  // in 7 days are counted by them and the hirer is woken after 14 days (hiring.mjs)
  "hired_by TEXT",
  "hired_at TEXT",
  "hire_note INTEGER",
  // catchup (catchup.mjs): when the role last asked "what changed" and up to when it read that
  // (moved by its first action on the board after catchup)
  "catchup_at TEXT",
  "read_until TEXT",
  // role skills (not in the code; skills are managed by the admin and CEO): a JSON array of skill names
  // from the repository's skills/ that this role sees; who assigned last and when. NULL — never assigned, [] — all removed
  "skills TEXT",
  "skills_by TEXT",
  "skills_at TEXT",
  // role brief: the role's zone, metric, schedule and special rules as text; the routine instruction is the same for all roles
  // (tokenPrompt v2), a role gets its own in catchup (the brief field). Who edits whose — shared/brief-rights.mjs; who and when — brief_by, brief_at
  "brief TEXT",
  "brief_by TEXT",
  "brief_at TEXT",
  // the brief's source is a file on Google Drive, `brief` is its mirror (task 753, shared/brief-sync.mjs): the file id, the file's
  // modifiedTime at the last sync, 1 while the mirror is ahead of the file (a write to Drive failed — the next sync pushes), and the
  // last incident of a sync as coded words (asText) with its time
  "brief_drive_id TEXT",
  "brief_drive_at TEXT",
  "brief_drive_pending INTEGER",
  "brief_drive_note TEXT",
  "brief_drive_note_at TEXT",
  // role schedule and model (edited along the tree — mayTuneWake): wake_cron — a cron in Vienna time, by which the worker's sweep
  // wakes the role (wake.mjs → scheduleEvents); model — the model chosen on the card, model_ok — the model Tyoma
  // confirmed as set in the routine (the routines API does not change the model); if they differ the card shows "waiting for Tyoma"
  "wake_cron TEXT",
  "wake_by TEXT",
  "wake_at TEXT",
  "model TEXT",
  "model_ok TEXT",
  "model_by TEXT",
  "model_at TEXT",
  // why the model was changed (model_reason): a manager does not change the model without a reason, the reason goes to the board as a note (modelNote)
  "model_reason TEXT",
];
/** Data fixes on schema change (migrate, schema.mjs): repeatable, each only where there is nothing left to spoil.
 *  There is no trial period: roles hired "on trial" simply work; in old databases the trial_until column
 *  stays but is not read.
 *  Role skills moved from the registry (the for field in SKILLS, functions/_lib/commands.mjs) to the role card: the same assignments
 *  that were in the code — only to roles that never had skills assigned (skills IS NULL); removed ones ("[]") do not come back. */
export const TEAM_FIXUPS = [
  "UPDATE team_roles SET state = 'active' WHERE state = 'trial'",
  ...[
    ["strateg", "tinkov-management"],
    ["architect", "clean-code-martin"],
    ["site-security", "mitnick-privacy"],
    ["channel-scout", "audience-hound"],
    ["audience-head", "bernays-audience-head"],
    ["lawyer", "call-saul-lawyer"],
  ].map(
    ([id, skill]) =>
      `UPDATE team_roles SET skills = '${JSON.stringify([skill])}', skills_by = 'перенос из реестра', skills_at = '2026-11-28T00:00:00.000Z' WHERE id = '${id}' AND skills IS NULL`,
  ),
];

/** Role kinds: owner — Tyoma (admin password); human — people without a token (mail); ceo; lead — a team lead ("director");
 *  worker; controller — the security reviewer: ceo is not its boss; service — a service account without AI (bot, script):
 *  it has a token, but no tasks, queue, wake, memo or brief (shared/org.mjs, SERVICE_NOTE_KINDS). */
export const ROLE_KINDS = ["owner", "human", "ceo", "lead", "worker", "controller", "service"];
// planned — the role is in the layout but not hired: no token, no tasks, never a boss; hired by the activate action.
// The names of kinds, states and levels are the site's words (functions/_lib/team.mjs): the worker keeps the keys only.
/** Task levels for Tyoma: urgent — work is blocked or money is lost without it; this week; someday. */
// Task priority (kanban: P1 urgent · P2 this week · P3 normal · P4 someday); for any task, not only Tyoma's
export const LEVELS = ["urgent", "week", "normal", "someday"];

/** System roles of an empty database: Tyoma (owner) and mail (author of letters received earlier: intake is off, the notes stay). This is not the team
 *  structure: departments and roles are created on the staff page, the code has none. */
export const DEFAULT_ROLES = [
  {
    id: "admin",
    name: "админ",
    kind: "owner",
    reports_to: null,
    metric: "",
    schedule: "",
    mode: "human",
    state: "active",
  },
  {
    id: "mail",
    name: "почта",
    kind: "human",
    reports_to: "admin",
    metric: "",
    schedule: "",
    mode: "human",
    state: "active",
  },
];

const ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
/** /api/team/<…> addresses that are not roles: a role with such an id would shadow them (handleTeam). */
const RESERVED_IDS = ["depts", "whois", "time"];
const chars = (s) => [...String(s ?? "")].length;
const line = (s, n) => {
  const t = String(s ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return chars(t) > n ? [...t].slice(0, n).join("") : t;
};
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
/** An answer that refuses: a code with parameters (shared/refusal.mjs), the phrase is put together at the edge. */
const bad = (code, params = {}, status = 400) => ({ status, body: refuse(code, params) });
/** A refusal produced by a rule ({ error, params }) passed on as an answer. */
const passOn = (problem, status = 400) => ({
  status,
  body: { error: problem.error, ...(problem.params && { params: problem.params }) },
});

/** Role token: 32 random bytes in base64url with the dt_ prefix — visibly a team token; only SHA-256 is stored. */
export function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return `dt_${btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")}`;
}
export async function tokenHash(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(token))));
  return Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
}

const shape = (r) =>
  r && {
    id: r.id,
    name: r.name,
    kind: r.kind,
    reports_to: r.reports_to ?? null,
    dept: r.dept ?? null,
    phase: r.phase ?? null,
    mode: r.mode || (r.kind === "human" || r.kind === "owner" ? "human" : "agent"),
    has_token: !!r.token_hash,
    state: r.state,
    paused_at: r.paused_at ?? null,
    paused_by: r.paused_by ?? null,
    pause_note: r.pause_note ?? null,
    last_seen_at: r.last_seen_at ?? null,
    read_until: r.read_until ?? null,
    routine: r.routine ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    hired_by: r.hired_by ?? null,
    hired_at: r.hired_at ?? null,
    hire_note: r.hire_note ?? null,
    skills: skillsOf(r.skills),
    skills_by: r.skills_by ?? null,
    skills_at: r.skills_at ?? null,
    has_brief: !!r.brief,
    brief_on_drive: !!r.brief_drive_id && !r.brief_drive_pending,
    brief_by: r.brief_by ?? null,
    brief_at: r.brief_at ?? null,
    wake_cron: r.wake_cron ?? null,
    wake_by: r.wake_by ?? null,
    wake_at: r.wake_at ?? null,
    model: r.model ?? null,
    model_ok: r.model_ok ?? null,
    model_by: r.model_by ?? null,
    model_at: r.model_at ?? null,
    model_reason: r.model_reason ?? null,
    model_waits: !!r.model && r.model !== (r.model_ok ?? null),
  };

// ---------- role brief ----------

/** Brief limit: the longest one moved from the routine instruction is about 4,300 characters; the brief is read at the start of every run. */
export const BRIEF_MAX = 12000;
/** How many previous brief versions are kept per role. */
export const BRIEF_HISTORY = 20;
/** Role brief: { text, by, at } or null (not set). */
export async function getBrief(env, id) {
  const r = await env.DB.prepare("SELECT brief, brief_by, brief_at FROM team_roles WHERE id = ?").bind(id).first();
  return r?.brief ? { text: r.brief, by: r.brief_by ?? null, at: r.brief_at ?? null } : null;
}
/** Previous brief versions, newest first: { id, text, by, at, chars }. */
export async function briefHistory(env, id, limit = 10) {
  const rows = (
    await env.DB.prepare("SELECT id, text, by, at FROM team_briefs WHERE role = ? ORDER BY id DESC LIMIT ?")
      .bind(id, Math.min(Math.max(Number(limit) || 10, 1), BRIEF_HISTORY))
      .all()
  ).results;
  return rows.map((r) => ({ ...r, chars: chars(r.text) }));
}
/** Who edits a brief — the table BRIEF_RIGHTS (shared/brief-rights.mjs): Tyoma and ceo any, ceo its own too; an active role its own and a direct report's. */
export const mayEditBrief = (actor, target) => mayEditBriefBy({ actor, target, full: isFull(actor), isService });
/** Write a role brief whole; the previous one goes to history (the latest BRIEF_HISTORY). Empty text removes the brief. Rights — mayEditBrief of the caller. */
export async function setBrief(env, id, input, actor) {
  const text = cleanText(input);
  if (chars(text) > BRIEF_MAX) return bad("team.brief_too_long", { max: BRIEF_MAX, got: chars(text) });
  const cur = await getBrief(env, id);
  const raw = (await env.DB.prepare("SELECT brief FROM team_roles WHERE id = ?").bind(id).first())?.brief ?? null;
  // the same text — no new version; removing a brief that was never set — write an empty string (NULL means "never set")
  if (raw === text) return { status: 200, body: { role: await getRole(env, id), brief: cur, unchanged: true } };
  const at = iso();
  if (cur) {
    await env.DB.prepare("INSERT INTO team_briefs (role, text, by, at) VALUES (?, ?, ?, ?)")
      .bind(id, cur.text, cur.by, cur.at || at)
      .run();
    await env.DB.prepare(
      "DELETE FROM team_briefs WHERE role = ?1 AND id NOT IN (SELECT id FROM team_briefs WHERE role = ?1 ORDER BY id DESC LIMIT ?2)",
    )
      .bind(id, BRIEF_HISTORY)
      .run();
  }
  // the mirror is now ahead of the file on Drive: the edge writes the file next and reports `pushed` (setBriefDrive); if it never
  // does (Drive is down, the request died), the flag stays and the next sync pushes the mirror
  await env.DB.prepare(
    "UPDATE team_roles SET brief = ?, brief_by = ?, brief_at = ?, updated_at = ?, brief_drive_pending = 1 WHERE id = ?",
  )
    .bind(text, actor?.name || null, at, at, id)
    .run(); // a removed brief is an empty string, not NULL: "removed" differs from "never set"
  return { status: 200, body: { role: await getRole(env, id), brief: await getBrief(env, id) } };
}

// ---------- the brief's file on Google Drive ----------
// The go worker has no Drive sign-in: the file is read and written by the social worker, the edge (Pages) decides by
// shared/brief-sync.mjs and tells this worker what happened. Here — only what is remembered next to the mirror.

/** A Drive file id and the time Drive gives a file (RFC 3339): nothing else is stored as such. */
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;
const DRIVE_TIME_RE = /^\d{4}-\d\d-\d\dT[\d:.]{8,20}(?:Z|[+-]\d\d:\d\d)$/;
/** What the edge may report: the mirror text went to the file; a write to the file failed; the file's text was taken; nothing was taken. */
export const BRIEF_DRIVE_OPS = ["pushed", "pending", "pulled", "kept"];

/** How the mirror stands against the file: { id, at, pending, note, note_at } (note — coded words of the last incident, or null). */
export async function briefDrive(env, id) {
  const r = await env.DB.prepare(
    "SELECT brief_drive_id, brief_drive_at, brief_drive_pending, brief_drive_note, brief_drive_note_at FROM team_roles WHERE id = ?",
  )
    .bind(id)
    .first();
  return {
    id: r?.brief_drive_id ?? null,
    at: r?.brief_drive_at ?? null,
    pending: !!r?.brief_drive_pending,
    note: fromText(r?.brief_drive_note ?? null),
    note_at: r?.brief_drive_note_at ?? null,
  };
}

/** The incident a sync reports: one of BRIEF_SYNC_NOTES with plain parameters, or null. */
function syncNote(raw) {
  if (!raw || typeof raw !== "object" || !BRIEF_SYNC_NOTES.includes(raw.error)) return null;
  const params = {};
  for (const [k, v] of Object.entries(raw.params && typeof raw.params === "object" ? raw.params : {}).slice(0, 4))
    if (typeof v === "number" || typeof v === "string") params[line(k, 20)] = typeof v === "number" ? v : line(v, 60);
  return refuse(raw.error, params);
}
/** Write the incident to the card; the same one again within BRIEF_NOTE_REPEAT_MS is not written twice. */
async function noteBriefDrive(env, id, note, now = Date.now()) {
  if (!note) return;
  const cur = await briefDrive(env, id);
  const same = cur.note && typeof cur.note === "object" && cur.note.error === note.error;
  if (same && cur.note_at && now - Date.parse(cur.note_at) < BRIEF_NOTE_REPEAT_MS) return;
  await env.DB.prepare("UPDATE team_roles SET brief_drive_note = ?, brief_drive_note_at = ? WHERE id = ?")
    .bind(asText(note), iso(now), id)
    .run();
}

/**
 * The edge reports a sync of the brief with its Drive file (BRIEF_DRIVE_OPS). `pulled` takes the file's text as the brief: the
 * previous one goes to history, signed by the owner with «Drive» — only the owner's own edit of the file is ever taken.
 */
export async function setBriefDrive(env, id, input = {}) {
  const op = String(input.op ?? "");
  if (!BRIEF_DRIVE_OPS.includes(op)) return bad("team.brief_drive_op_invalid");
  const note = syncNote(input.note);
  const stamped = op === "pushed" || op === "pulled";
  const docId = String(input.doc_id ?? "");
  const modified = String(input.modified ?? "");
  if (stamped && !(DRIVE_ID_RE.test(docId) && DRIVE_TIME_RE.test(modified)))
    return bad("team.brief_drive_file_invalid");
  let unchanged;
  if (op === "pulled") {
    const text = cleanText(input.text);
    if (!text) return bad("team.brief_drive_text_required");
    const owner = await env.DB.prepare(
      "SELECT name FROM team_roles WHERE kind = 'owner' AND state != 'fired' LIMIT 1",
    ).first();
    const r = await setBrief(env, id, text, { name: `${owner?.name || "owner"} · Drive` });
    if (r.status !== 200) return r;
    unchanged = !!r.body.unchanged;
  }
  if (stamped)
    await env.DB.prepare(
      "UPDATE team_roles SET brief_drive_id = ?, brief_drive_at = ?, brief_drive_pending = 0 WHERE id = ?",
    )
      .bind(docId, modified, id)
      .run();
  if (op === "pending")
    await env.DB.prepare("UPDATE team_roles SET brief_drive_pending = 1 WHERE id = ?").bind(id).run();
  await noteBriefDrive(env, id, note);
  return {
    status: 200,
    body: {
      role: id,
      brief: await getBrief(env, id),
      drive: await briefDrive(env, id),
      ...(unchanged === undefined ? {} : { unchanged }),
    },
  };
}

// ---------- role skills ----------

/** A skill name per Agent Skills: lowercase Latin, digits, hyphen (like the folder in skills/). Which names exist is known to the Pages registry. */
export const SKILL_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/** One role needs no more doctrines than this: each is thousands of words at the start of a run. */
export const SKILLS_MAX = 8;
/** skills column → array of names; a broken value counts as "never assigned". */
export function skillsOf(raw) {
  if (raw == null || raw === "") return [];
  try {
    const a = JSON.parse(raw);
    return Array.isArray(a) ? a.filter((s) => typeof s === "string" && SKILL_NAME_RE.test(s)) : [];
  } catch {
    return [];
  }
}
/** Who assigns skills: Tyoma — to any role; ceo — to leads and workers. ceo does not assign to itself (Tyoma chooses its doctrine),
 *  nor to the independent reviewer (neither ceo nor leads direct it); people and the owner need no skills. */
export function mayAssignSkills(actor, target) {
  if (
    !actor ||
    !target ||
    target.state === "fired" ||
    target.kind === "owner" ||
    target.kind === "human" ||
    isService(target)
  )
    return false;
  if (actor.kind === "owner") return true;
  return isFull(actor) && actor.id !== target.id;
}
/** Assign a role its skills whole (what is not named is removed). Rights are checked by the caller (mayAssignSkills). */
export async function setSkills(env, id, input, actor) {
  const list = Array.isArray(input) ? input : String(input ?? "").split(",");
  const names = [...new Set(list.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
  const badName = names.find((s) => !SKILL_NAME_RE.test(s));
  if (badName) return bad("team.skill_name_invalid", { name: line(badName, 64) });
  if (names.length > SKILLS_MAX) return bad("team.skills_too_many", { max: SKILLS_MAX });
  const at = iso();
  await env.DB.prepare("UPDATE team_roles SET skills = ?, skills_by = ?, skills_at = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(names), actor?.name || null, at, at, id)
    .run();
  return { status: 200, body: { role: await getRole(env, id) } };
}

// ---------- role schedule and model ----------

/** A task for Tyoma to change the model in the routine: one per role and model (ref), assigned by whoever changed it. */
export const modelRef = (id, model) => `model:${id}:${model}`;
function ownerModelTask(env, actor, role, model) {
  const trig = routineFor(role).trig;
  const where = trig
    ? say("team.note_model_where", { page: routinePage(trig), model })
    : say("team.note_model_where_any", { id: role.id, model });
  return createNote(
    env,
    {
      board: "admin",
      kind: "task",
      assignee: "admin",
      level: "week",
      actor_id: actor.id,
      estimate: say("team.note_model_estimate"),
      ref: modelRef(role.id, model),
      text: say("team.note_model", { name: role.name, id: role.id, model, actor: actor.name, where }),
      expect: say("team.note_model_expect", { id: role.id, model }),
    },
    { ip: "", ua: "", country: null, voter: `agent:${actor.name}` },
  );
}

/** The reason for a model change: ceo and a department head must give it (at least MODEL_REASON_MIN characters), Tyoma may. */
export const MODEL_REASON_MIN = 10,
  MODEL_REASON_MAX = 500;
/** A model change goes to the team board as a note from whoever changed it: "was -> now, reason". */
function modelNote(env, actor, role, was, now, reason) {
  return createNote(
    env,
    {
      board: "admin",
      kind: "note",
      actor_id: actor.id,
      text: fill(NOTES.model_changed, {
        name: role.name,
        id: role.id,
        was: was || "default",
        now: now || "default",
        reason: reason || NOTES.reason_missing,
      }),
    },
    { ip: "", ua: "", country: null, voter: `agent:${actor.name}` },
  );
}

/** Role schedule and model: { cron, model, model_ok, reason }. cron and model — along the tree (mayTuneWake); model_ok — Tyoma's mark "set
 *  in the routine" (clears "waiting for Tyoma"); reason — why the model changes (required from a manager). A field not passed is not touched,
 *  an empty string removes it. */
export async function setWake(env, id, input, actor, roles) {
  const target = (roles || []).find((r) => r.id === id) || (await getRole(env, id));
  if (!target) return bad("team.role_not_found", {}, 404);
  const tune = input?.cron !== undefined || input?.model !== undefined;
  if (tune && !mayTuneWake(actor, target)) return bad("org.tune_denied", {}, 403);
  if (input?.model_ok && !isFull(actor)) return bad("team.model_ok_owner_only", {}, 403);
  const sets = [],
    args = [],
    at = iso();
  if (input?.cron !== undefined) {
    const c = parseWakeCron(input.cron);
    if (c.error) return passOn(c);
    if (c.cron !== (target.wake_cron ?? null)) {
      sets.push("wake_cron = ?", "wake_by = ?", "wake_at = ?");
      args.push(c.cron, actor.name, at);
    }
  }
  let model = target.model ?? null,
    changed = null;
  if (input?.model !== undefined) {
    const m = parseModel(input.model);
    if (m.error) return passOn(m);
    if (m.model !== model) {
      const reason = line(input.reason, MODEL_REASON_MAX);
      if (actor.kind !== "owner" && chars(reason) < MODEL_REASON_MIN)
        return bad("team.model_reason_required", { min: MODEL_REASON_MIN });
      sets.push("model = ?", "model_by = ?", "model_at = ?", "model_reason = ?");
      args.push(m.model, actor.name, at, reason || null);
      changed = { was: model, now: m.model, reason };
    }
    model = m.model;
    // applied — an Actions agent role (Pages sets the flag from .github/agents.json): the runner reads the model from the card itself, there is
    // no click in a routine, so the model counts as set at once and no task for Tyoma is needed
    if (input.applied === true && (m.model ?? null) !== (target.model_ok ?? null)) {
      sets.push("model_ok = ?");
      args.push(m.model);
    }
  }
  if (input?.model_ok) {
    if (!model) return bad("team.model_not_chosen");
    sets.push("model_ok = ?");
    args.push(model);
  }
  if (!sets.length) return { status: 200, body: { role: await getRole(env, id) } }; // the same value a second time is not an error
  sets.push("updated_at = ?");
  args.push(at);
  await env.DB.prepare(`UPDATE team_roles SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  const out = { role: await getRole(env, id) };
  if (changed) {
    const n = await modelNote(env, actor, target, changed.was, changed.now, changed.reason);
    if (n.status >= 200 && n.status < 300) out.model_note = { id: n.body.note.id };
    else
      out.model_note_error = n.body?.error
        ? refuse(n.body.error, n.body.params)
        : refuse("team.model_note_failed", { status: n.status });
  }
  // a task for Tyoma to click, if he did not change the model himself and it is not set yet; the same model again — the same ref, no duplicate
  if (changed?.now && input?.applied !== true && !isFull(actor) && changed.now !== (target.model_ok ?? null)) {
    const t = await ownerModelTask(env, actor, target, changed.now);
    if (t.status >= 200 && t.status < 300)
      out.owner_task = { id: t.body.note.id, task_no: t.body.note.task_no ?? null };
    // the reason the task for Tyoma was not set: a refusal of its own, under its own field
    else
      out.owner_task_error = t.body?.error
        ? refuse(t.body.error, t.body.params)
        : refuse("team.owner_task_failed", { status: t.status });
  }
  return { status: 200, body: out };
}

// ---------- departments ----------

const deptShape = (d) => d && { id: d.id, name: d.name, note: d.note || "", sort: d.sort || 0 };
export async function listDepts(env) {
  return (await env.DB.prepare("SELECT * FROM team_depts ORDER BY sort, created_at").all()).results.map(deptShape);
}
export const getDept = async (env, id) =>
  id ? deptShape(await env.DB.prepare("SELECT * FROM team_depts WHERE id = ?").bind(String(id)).first()) : null;
/** Department: create (Latin id, name), edit (name, note, order), remove (only an empty one: without active roles). */
export async function saveDept(env, input, { existing = null } = {}) {
  const id = existing ? existing.id : line(input?.id, 32).toLowerCase();
  if (!existing && !ID_RE.test(id)) return bad("team.dept_id_invalid");
  if (!existing && (await getDept(env, id))) return bad("team.dept_exists", { id }, 409);
  const name = input?.name != null ? line(input.name, 40) : undefined;
  if (name !== undefined && chars(name) < 2) return bad("team.dept_name_too_short");
  // names are compared in JS: lower() in SQLite does not know Cyrillic
  if (name !== undefined) {
    const other = (await listDepts(env)).find((d) => d.id !== id && d.name.toLowerCase() === name.toLowerCase());
    if (other) return bad("team.dept_name_taken", { name }, 409);
  }
  const note = input?.note != null ? line(input.note, 120) : undefined;
  const sort = input?.sort != null && input.sort !== "" ? Math.round(Number(input.sort)) : undefined;
  if (sort !== undefined && Number.isNaN(sort)) return bad("team.dept_sort_invalid");
  const at = iso();
  if (!existing) {
    if (!name) return bad("team.dept_name_too_short");
    const last = await env.DB.prepare("SELECT MAX(sort) AS m FROM team_depts").first();
    await env.DB.prepare(
      "INSERT INTO team_depts (id, name, note, sort, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
    )
      .bind(id, name, note || "", sort ?? (last?.m || 0) + 10, at)
      .run();
    return { status: 201, body: { dept: await getDept(env, id) } };
  }
  const sets = [],
    args = [];
  if (name !== undefined) {
    sets.push("name = ?");
    args.push(name);
  }
  if (note !== undefined) {
    sets.push("note = ?");
    args.push(note);
  }
  if (sort !== undefined) {
    sets.push("sort = ?");
    args.push(sort);
  }
  if (!sets.length) return bad("team.nothing_to_change");
  sets.push("updated_at = ?");
  args.push(at);
  await env.DB.prepare(`UPDATE team_depts SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  return { status: 200, body: { dept: await getDept(env, id) } };
}
export async function removeDept(env, id) {
  const d = await getDept(env, id);
  if (!d) return bad("team.dept_not_found", {}, 404);
  const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM team_roles WHERE dept = ? AND state != 'fired'")
    .bind(id)
    .first();
  if ((used?.n || 0) > 0)
    return bad(used.n === 1 ? "team.dept_has_role" : "team.dept_has_roles", { name: d.name, n: used.n }, 409);
  await env.DB.batch([
    env.DB.prepare("UPDATE team_roles SET dept = NULL WHERE dept = ?").bind(id),
    env.DB.prepare("DELETE FROM team_depts WHERE id = ?").bind(id),
  ]);
  return { status: 200, body: { removed: id } };
}

/** Seed the initial staff if the table is empty. A repeat is harmless. */
export async function seedTeam(env) {
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM team_roles").first();
  if ((n?.n || 0) > 0) return false;
  const at = iso();
  await env.DB.batch(DEFAULT_ROLES.map((r) => insertRole(env, r, at)));
  return true;
}
const insertRole = (env, r, at) =>
  env.DB.prepare(
    "INSERT OR IGNORE INTO team_roles (id, name, kind, reports_to, zone, metric, schedule, state, created_at, updated_at, dept, phase, mode) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10, ?11, ?12)",
  ).bind(
    r.id,
    r.name,
    r.kind,
    r.reports_to ?? null,
    r.zone || "",
    r.metric || "",
    r.schedule || "",
    r.state || "active",
    at,
    r.dept ?? null,
    r.phase ?? null,
    r.mode || (r.kind === "human" ? "human" : "agent"),
  );

export async function listRoles(env) {
  return (
    await env.DB.prepare(
      "SELECT * FROM team_roles ORDER BY CASE kind WHEN 'owner' THEN 0 WHEN 'ceo' THEN 1 WHEN 'lead' THEN 2 WHEN 'worker' THEN 3 WHEN 'controller' THEN 4 WHEN 'service' THEN 5 ELSE 6 END, COALESCE(phase, 9), created_at",
    ).all()
  ).results.map(shape);
}
export async function getRole(env, id) {
  if (!id) return null;
  const r = await env.DB.prepare("SELECT * FROM team_roles WHERE id = ?").bind(String(id)).first();
  const role = shape(r);
  if (role?.dept) role.dept_name = (await getDept(env, role.dept))?.name || role.dept; // department name — for the prompt and the card
  return role;
}
/** Role by its signature name (check that the signature is free). Case-insensitive. Not for sign-in: sign-in is by token only. */
export async function roleByName(env, name) {
  if (!name) return null;
  const want = line(name, 60).toLowerCase(); // lower() in SQLite does not know Cyrillic — compare in JS
  const r = (await env.DB.prepare("SELECT * FROM team_roles").all()).results.find(
    (x) => String(x.name).toLowerCase() === want,
  );
  return shape(r || null);
}
/** Who this is by token: a role or null; a fired role — null (the token is killed). A successful sign-in is marked in last_seen_at (at most once a
 *  minute: Pages caches the role for a minute anyway) — the staff page shows that the role really walks on its token. */
export async function whois(env, token) {
  if (!token) return null;
  const r = await env.DB.prepare("SELECT * FROM team_roles WHERE token_hash = ? AND state != 'fired'")
    .bind(await tokenHash(token))
    .first();
  if (r && (!r.last_seen_at || Date.now() - Date.parse(r.last_seen_at) > 60_000)) {
    r.last_seen_at = iso();
    await env.DB.prepare("UPDATE team_roles SET last_seen_at = ? WHERE id = ?")
      .bind(r.last_seen_at, r.id)
      .run()
      .catch(() => {});
  }
  return shape(r);
}

/** Owner presence: Tyoma opened an admin page under the password (Pages calls POST /api/team/presence). last_seen_at is marked
 *  only on the role with kind = owner (not on a passed id: another role cannot be made "online" this way), at most once a minute. Agents are
 *  marked by whois by token; the owner's "online" is computed by isLive (shared/org.mjs) over the same five minutes. */
export async function touchOwner(env) {
  const r = await env.DB.prepare("SELECT * FROM team_roles WHERE kind = 'owner' AND state != 'fired' LIMIT 1").first();
  if (!r) return { ok: false, ...refuse("team.owner_missing") };
  if (!r.last_seen_at || Date.now() - Date.parse(r.last_seen_at) > 60_000) {
    r.last_seen_at = iso();
    await env.DB.prepare("UPDATE team_roles SET last_seen_at = ? WHERE id = ?")
      .bind(r.last_seen_at, r.id)
      .run()
      .catch(() => {});
  }
  return { ok: true, id: r.id, last_seen_at: r.last_seen_at };
}

// ---------- the chain: pure rules, the tests check the same ----------

/** A role's reports (pauses not considered): whom this role may assign tasks to. owner — everyone; ceo — leads and workers without a lead;
 *  lead — workers and leads of other departments (departments assign tasks to each other through leads);
 *  workers and controllers — nobody (only tasks for Tyoma). A task for Tyoma (assignee = owner) can be assigned by anyone, with a level, except a worker
 *  under a lead (ownerTaskViaBoss). A service account neither assigns nor receives tasks — not even from Tyoma. */
export function mayAssign(actor, target) {
  if (!actor || !target || isService(actor) || isService(target)) return false;
  if (target.kind === "owner") return !ownerTaskViaBoss(actor, target); // a task for Tyoma — from anyone except a worker under a lead
  if (actor.kind === "owner") return true;
  if (actor.kind === "ceo") return target.kind === "lead" || target.kind === "worker"; // all departments are under ceo: leads and roles without a lead
  if (actor.kind === "lead") return target.kind === "worker" || (target.kind === "lead" && target.id !== actor.id); // lead → lead of another department: that lead splits the work among their own
  return false;
}
/** An agent does not call a role that is not working (agents could not tag paused agents).
 *  Checked on the server: @<id> in the text, the для-<id> tag and the assignee — a paused, "planned" or parted (fired) role gives
 *  a 422 refusal with one line "write to its lead"; the note is not written at all. Tyoma and people (mail) may call, as before.
 *  An unknown id is ignored (callers do the "not in the team" check). Returns the refusal text or null. */
export async function unreachableProblem(env, actor, { text = "", tags = [], assignee = null } = {}) {
  if (!actor || actor.kind === "owner" || actor.kind === "human" || actor.mode === "human") return null;
  const ids = [
    ...mentionsOf(text),
    ...(tags || []).map((t) => String(t).match(/^для-([a-z][a-z0-9_-]{1,31})$/)?.[1]),
    assignee ? String(assignee).toLowerCase() : null,
  ].filter(Boolean);
  const want = [...new Set(ids)].filter((id) => id !== actor.id);
  if (!want.length) return null;
  const rows = (
    await env.DB.prepare(
      `SELECT id, kind, state, reports_to, mode FROM team_roles WHERE id IN (${want.map(() => "?").join(",")})`,
    )
      .bind(...want)
      .all()
  ).results;
  for (const id of want) {
    const r = rows.find((x) => x.id === id);
    if (
      !r ||
      r.kind === "owner" ||
      r.kind === "human" ||
      r.mode === "human" ||
      !["paused", "planned", "fired"].includes(r.state)
    )
      continue;
    return refuse(
      r.state === "paused"
        ? "team.role_unreachable_paused"
        : r.state === "planned"
          ? "team.role_unreachable_planned"
          : "team.role_unreachable_fired",
      { id, boss: r.reports_to || "strateg" },
    );
  }
  return null;
}

/** A worker whose boss is not Tyoma does not assign tasks to Tyoma: they ask their lead with a request, the lead decides whether to assign
 *  (the lower level writes to Tyoma only through the leadership filter). A worker directly under Tyoma,
 *  the independent reviewer, leads and ceo — as before. Returns the refusal text for 403 or null. */
export function ownerTaskViaBoss(actor, owner) {
  if (actor?.kind !== "worker" || !actor.reports_to || actor.reports_to === owner?.id) return null;
  return refuse("team.owner_task_via_boss", { boss: actor.reports_to });
}
/** Status transition: who may. doing/done/open — the task's assignee (or the owner); approved/rejected — a team lead or the owner,
 *  and a team lead's own tasks are accepted by ceo, the owner or the lead who assigned it (note.poster — the task author's id);
 *  ceo tasks — by Tyoma, and those assigned by Tyoma himself (poster = admin) ceo accepts on its own after checking.
 *  The refusal text is for a 403 answer. */
export function mayTransition(actor, note, to) {
  if (!actor) return refuse("team.role_required");
  if (isService(actor)) return refuse("org.service_denied");
  if (actor.kind === "owner") return null;
  // Tyoma's tasks are also moved by the leadership — ceo and department leads, to any column allowed by the transition machine:
  // Tyoma does them by hand, and those who run the work mark them on the board
  if (note.assignee_kind === "owner" && (actor.kind === "ceo" || actor.kind === "lead")) return null;
  const mine = note.assignee && note.assignee === actor.id;
  if (to === "approved" || to === "rejected") {
    // exception: ceo accepts ITS OWN task if Tyoma assigned it; someone else's, and any other own task — no
    if (
      mine &&
      to === "approved" &&
      actor.kind === "ceo" &&
      note.assignee_kind === "ceo" &&
      note.status === "done" &&
      note.poster === "admin"
    )
      return null;
    if (mine) return refuse("team.own_task_review"); // nobody accepts their own work
    if (note.assignee_kind === "ceo") return refuse("team.ceo_task_review");
    if (note.assignee_kind === "lead")
      return actor.kind === "ceo" || (actor.kind === "lead" && note.poster && note.poster === actor.id)
        ? null
        : refuse("team.lead_task_review");
    return actor.kind === "lead" ? null : refuse("team.review_lead_only");
  }
  if (to === "doing" || to === "done")
    return mine || (actor.kind === "lead" && to === "doing" && note.status === "done")
      ? null
      : refuse("team.progress_assignee_only");
  if (to === "open") return mine || actor.kind === "lead" ? null : refuse("team.reopen_assignee_or_lead");
  return null;
}
/** Hire from the plan: Tyoma — anyone; ceo and the hr role — only an agent and only with a justification (checks — hiring.mjs, at the hire itself). */
export const mayActivate = (actor) => isFull(actor) || (!!actor && isAgentHirer(actor));
/** Pause and resume: the owner and ceo — any role except themselves and the owner. */
export function mayPause(actor, target, action) {
  if (!actor || !target || target.kind === "owner" || target.kind === "human") return false;
  if (actor.kind === "owner") return true;
  return isFull(actor) && actor.id !== target.id;
}

// ---------- writes: hire, state, card edit ----------

export function validateRole(input, { existing = false } = {}) {
  const id = line(input?.id, 32).toLowerCase();
  if (!existing && !ID_RE.test(id)) return bad("team.id_invalid");
  if (!existing && RESERVED_IDS.includes(id)) return bad("team.id_reserved", { id });
  const name = line(input?.name, 60);
  if (!existing && chars(name) < 2) return bad("team.name_too_short");
  const mode = input?.mode != null ? (MODES.includes(input.mode) ? input.mode : null) : undefined;
  if (mode === null) return bad("team.mode_invalid");
  // rights: an explicit kind (from the layout or the API) or the form's simple answers — who does the work + "assigns tasks to others" + "independent review"
  const flag = (v) => v === true || v === "1" || v === "true" || v === "on";
  const hasFlags = input?.leads !== undefined || input?.controls !== undefined || input?.service !== undefined;
  let kind = ROLE_KINDS.includes(input?.kind)
    ? input.kind
    : hasFlags || (!existing && mode)
      ? kindFor({
          mode: mode || "agent",
          leads: flag(input?.leads),
          controls: flag(input?.controls),
          service: flag(input?.service),
        })
      : existing
        ? null
        : "worker";
  if (!existing && kind === "owner") return bad("team.owner_not_hired");
  if (kind === "human" && mode && mode !== "human") return bad("team.human_mode_only");
  if (kind && kind !== "human" && kind !== "owner" && mode === "human") kind = "human"; // "done by a person" means without a token
  const reports_to = input?.reports_to != null ? line(input.reports_to, 32).toLowerCase() || null : undefined;
  // the department is checked against the database in hire/updateRole (checkDept): here only the shape of the value
  const dept = input?.dept != null ? (input.dept === "" ? null : line(input.dept, 32).toLowerCase()) : undefined;
  const phase =
    input?.phase != null
      ? input.phase === ""
        ? null
        : PHASES.includes(Number(input.phase))
          ? Number(input.phase)
          : false
      : undefined;
  if (phase === false) return bad("team.phase_invalid");
  const planned = input?.planned === true || input?.planned === "1" || input?.planned === "on";
  // routine address from the card: trig_… or a link; empty (null) — return to the starting address from shared/wake.mjs; not passed — do not touch
  let routine;
  if (input?.routine !== undefined) {
    const pr = parseRoutine(input.routine);
    if (pr.error) return passOn(pr);
    routine = pr.trig;
  }
  return { ok: true, role: { id, name, kind, reports_to, dept, phase, mode, planned, routine } };
}

/** Hire: a new role with a token — "working" at once. The token is returned once and stored nowhere else. */
export async function hire(env, input, by) {
  const v = validateRole(input);
  if (!v.ok) return v;
  const r = v.role;
  if (await getRole(env, r.id)) return bad("team.role_exists", { id: r.id }, 409);
  if (await roleByName(env, r.name)) return bad("team.name_taken", { name: r.name }, 409);
  const deptBad = await checkDept(env, r.dept);
  if (deptBad) return deptBad;
  const all = await listRoles(env);
  const me = { id: r.id, kind: r.kind, name: r.name, dept: r.dept ?? null };
  const headBad = headProblem(all, r.id, me);
  if (headBad) return passOn(headBad); // a department has one lead
  if (!r.reports_to) r.reports_to = defaultBoss(all, me); // a role cannot hang without a boss in the graph: by the rule — the department lead, ceo, Tyoma
  const problem = bossProblem(all, r.id, r.reports_to, me);
  if (problem) return passOn(problem);
  const at = iso();
  const mode = r.mode || (r.kind === "human" ? "human" : "agent");
  if (r.planned) {
    // into the plan: no token, hired later by the activate action
    await insertRole(env, { ...r, mode, state: "planned" }, at).run();
    return { status: 201, body: { role: await getRole(env, r.id), token: null, by } };
  }
  const token = r.kind === "human" ? null : newToken();
  await env.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, reports_to, zone, metric, schedule, token_hash, state, created_at, updated_at, dept, phase, mode) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'active', ?9, ?9, ?10, ?11, ?12)",
  )
    .bind(
      r.id,
      r.name,
      r.kind,
      r.reports_to ?? null,
      r.zone || "",
      r.metric || "",
      r.schedule || "",
      token ? await tokenHash(token) : null,
      at,
      r.dept ?? null,
      r.phase ?? null,
      mode,
    )
    .run();
  return { status: 201, body: { role: await getRole(env, r.id), token, by } };
}

/** pause | resume | fire | rotate | activate (hire from the plan). The "who may" check is done by the caller (mayPause, mayActivate).
 *  actor — the role acting: a hire by an agent (ceo, hr) passes the hiring.mjs checks and goes without a token. */
export async function setState(env, id, action, { by = "", note = "", actor = null } = {}) {
  const role = await getRole(env, id);
  if (!role) return bad("team.role_not_found", {}, 404);
  if (role.kind === "owner") return bad("team.owner_untouchable");
  const at = iso();
  if (action === "pause") {
    const reason = line(note, 300);
    if (!reason) return bad("team.pause_reason_required");
    if (role.state === "fired") return bad("team.already_fired", {}, 409);
    if (role.state === "planned") return bad("team.planned_no_pause", {}, 409);
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'paused', paused_at = ?, paused_by = ?, pause_note = ?, updated_at = ? WHERE id = ?",
    )
      .bind(at, line(by, 60) || null, reason, at, id)
      .run();
  } else if (action === "resume") {
    if (role.state !== "paused") return bad("team.not_paused", {}, 409);
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'active', paused_at = NULL, paused_by = NULL, pause_note = NULL, updated_at = ?1 WHERE id = ?2",
    )
      .bind(at, id)
      .run();
  } else if (action === "fire") {
    // The graph is not broken: reports move to the nearest active boss of the fired role (as a last resort — to Tyoma)
    const all = await listRoles(env);
    const up = buildTree(all).parent.get(id) || null;
    const moved = up ? all.filter((x) => x.reports_to === id && x.state !== "fired").map((x) => x.id) : [];
    if (moved.length)
      await env.DB.prepare(
        `UPDATE team_roles SET reports_to = ?1, updated_at = ?2 WHERE state != 'fired' AND id IN (${moved.map((_, i) => `?${i + 3}`).join(", ")})`,
      )
        .bind(up, at, ...moved)
        .run();
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'fired', token_hash = NULL, pause_note = COALESCE(?1, pause_note), updated_at = ?2 WHERE id = ?3",
    )
      .bind(line(note, 300) || null, at, id)
      .run();
    return { status: 200, body: { role: await getRole(env, id), moved, moved_to: moved.length ? up : null } };
  } else if (action === "activate") {
    // hire a role from the plan: "working" at once; an agent and "mixed" get a token (once), a person — no token
    if (role.state !== "planned") return bad("team.already_hired", {}, 409);
    const hiredBy = actor?.id || null;
    if (actor && actor.kind !== "owner") {
      // an agent hires only with a justification; no token is issued — Tyoma issues it on the staff page when connecting the routine
      const check = await agentHireProblem(env, actor, role, note);
      if (check.error) return passOn(check, check.status);
      // the checks are repeated in the UPDATE itself: two simultaneous hires (ceo and hr, or one activate twice) do not both pass the limit
      const won = await env.DB.prepare(
        `UPDATE team_roles SET state = 'active', token_hash = NULL, last_seen_at = NULL, hired_by = ?1, hired_at = ?2, hire_note = ?3, updated_at = ?2
        WHERE id = ?4 AND state = 'planned' AND NOT EXISTS (SELECT 1 FROM team_roles WHERE hire_note = ?3)
          AND (SELECT COUNT(*) FROM team_roles r JOIN team_roles b ON b.id = r.hired_by WHERE b.kind != 'owner' AND r.hired_at >= ?5) < ?6`,
      )
        .bind(
          hiredBy,
          at,
          check.note.id,
          id,
          new Date(Date.parse(at) - HIRE_RULES.windowMs).toISOString(),
          HIRE_RULES.perWindow,
        )
        .run();
      if (!won.meta?.changes) {
        const lost =
          (await getRole(env, id))?.state !== "planned"
            ? { ...refuse("team.already_hired"), status: 409 }
            : await agentHireProblem(env, actor, role, note);
        return lost.error ? passOn(lost, lost.status || 409) : bad("team.hire_race", {}, 409); // the same answer the check would give after someone else's hire
      }
      const hired = await getRole(env, id);
      const task = await ownerHireTask(env, actor, hired, check.note.id);
      return {
        status: 200,
        body: {
          role: hired,
          token: null,
          owner_task: task.body?.note ?? null,
          ...(task.body?.note
            ? {}
            : {
                owner_task_error: task.body?.error
                  ? refuse(task.body.error, task.body.params)
                  : refuse("team.owner_hire_task_failed", { status: task.status }),
              }),
        },
      };
    }
    if (role.kind === "human") {
      await env.DB.prepare(
        "UPDATE team_roles SET state = 'active', hired_by = ?, hired_at = ?, updated_at = ? WHERE id = ?",
      )
        .bind(hiredBy, at, at, id)
        .run();
      return { status: 200, body: { role: await getRole(env, id) } };
    }
    const token = newToken();
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'active', token_hash = ?, last_seen_at = NULL, hired_by = ?, hired_at = ?, updated_at = ? WHERE id = ?",
    )
      .bind(await tokenHash(token), hiredBy, at, at, id)
      .run();
    return { status: 200, body: { role: await getRole(env, id), token } };
  } else if (action === "rotate") {
    if (role.kind === "human") return bad("team.human_no_token");
    if (role.state === "fired") return bad("team.fired_hire_again", {}, 409);
    if (role.state === "planned") return bad("team.planned_hire_first", {}, 409);
    const token = newToken();
    // a new token — a new sign-in history: until the role signs in with it, the staff page shows "no sign-in since the token change"
    await env.DB.prepare("UPDATE team_roles SET token_hash = ?, updated_at = ?, last_seen_at = NULL WHERE id = ?")
      .bind(await tokenHash(token), at, id)
      .run();
    return { status: 200, body: { role: await getRole(env, id), token } };
  } else if (action === "remove") {
    // Delete a role we parted with: the card and its briefs leave the database; notes
    // and tasks stay with its signature. A working role cannot be removed this way — first "part" with it.
    if (role.state !== "fired") return bad("team.remove_fired_only", {}, 409);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM team_briefs WHERE role = ?").bind(id),
      env.DB.prepare("DELETE FROM team_roles WHERE id = ? AND state = 'fired'").bind(id),
    ]);
    return { status: 200, body: { role: { ...role, removed: true } } };
  } else return bad("team.action_invalid");
  return { status: 200, body: { role: await getRole(env, id) } };
}

/** Card edit: boss, signature (name), rights, department, phase, who does the work. Zone, metric and schedule are in the role brief (setBrief). */
export async function updateRole(env, id, input) {
  const role = await getRole(env, id);
  if (!role) return bad("team.role_not_found", {}, 404);
  const v = validateRole({ ...input, id }, { existing: true });
  if (!v.ok) return v;
  const r = v.role,
    sets = [],
    args = [];
  const deptBad = await checkDept(env, r.dept);
  if (deptBad) return deptBad;
  const all = await listRoles(env);
  const me = { ...role, kind: r.kind || role.kind, dept: r.dept !== undefined ? r.dept : role.dept };
  if (role.kind !== "owner") {
    const headBad = headProblem(all, id, me);
    if (headBad) return passOn(headBad); // a department has one lead
    // dragged onto a lead of another department — the role moves to that department (a graph convenience); onto ceo — the department stays
    const boss = r.reports_to !== undefined ? all.find((x) => x.id === r.reports_to) : null;
    if (boss && boss.kind === "lead" && boss.dept && boss.dept !== me.dept && me.kind !== "lead" && me.kind !== "ceo") {
      r.dept = me.dept = boss.dept;
    }
    // the department or rights changed and no boss is given — the boss by the rule (department lead, ceo, Tyoma)
    if (
      r.reports_to === undefined &&
      (me.dept !== role.dept || me.kind !== role.kind) &&
      bossProblem(all, id, role.reports_to, me)
    )
      r.reports_to = defaultBoss(all, me);
  }
  if (r.reports_to !== undefined) {
    if (role.kind === "owner") {
      if (r.reports_to) return bad("team.owner_has_no_boss");
    } else if (r.reports_to !== role.reports_to) {
      const problem = bossProblem(all, id, r.reports_to, me); // the boss is alive, not a person, no cycle; under Tyoma — only ceo; under a department — its lead
      if (problem) return passOn(problem);
      sets.push("reports_to = ?");
      args.push(r.reports_to);
    }
  }
  if (r.kind === "human" && role.kind !== "human" && all.some((x) => x.reports_to === id && x.state !== "fired"))
    return bad("team.human_with_reports");
  if (r.kind === "service" && role.kind !== "service" && all.some((x) => x.reports_to === id && x.state !== "fired"))
    return bad("team.service_with_reports");
  for (const k of ["dept", "phase", "mode"])
    if (r[k] !== undefined) {
      sets.push(`${k} = ?`);
      args.push(r[k]);
    }
  if (r.routine !== undefined && r.routine !== (role.routine ?? null)) {
    sets.push("routine = ?");
    args.push(r.routine);
  }
  if (chars(r.name) >= 2 && r.name !== role.name) {
    const other = await roleByName(env, r.name);
    if (other && other.id !== id) return bad("team.name_taken", { name: r.name }, 409);
    sets.push("name = ?");
    args.push(r.name);
  }
  if (r.kind && role.kind !== "owner" && r.kind !== "owner") {
    sets.push("kind = ?");
    args.push(r.kind);
  }
  if (!sets.length) return r.routine !== undefined ? { status: 200, body: { role } } : bad("team.nothing_to_change"); // the same routine address a second time is not an error
  sets.push("updated_at = ?");
  args.push(iso());
  await env.DB.prepare(`UPDATE team_roles SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  return { status: 200, body: { role: await getRole(env, id) } };
}

// ---------- staff numbers for a window (from the board): handed in, accepted (first time), returned, repeated, overdue, metric shift, queue, last report, tasks for Tyoma; rating ----------

/** A role's department must be in the database (or empty). */
async function checkDept(env, dept) {
  if (dept === undefined || dept === null) return null;
  if (await getDept(env, dept)) return null;
  const ids = (await listDepts(env)).map((d) => d.id);
  return ids.length ? bad("team.dept_unknown", { ids: ids.join(", ") }) : bad("team.dept_unknown_none");
}

export async function teamStats(env, days = 30) {
  const since = iso(Date.now() - days * 86_400_000);
  const q = async (sql, ...args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const by = (rows, key = "k") => Object.fromEntries(rows.map((r) => [r[key], r.n]));
  const done = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status IN ('done','approved') AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const approved = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status = 'approved' AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const returned = by(
    await q(
      "SELECT assignee AS k, SUM(returns) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND returns > 0 AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const twice = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND returns >= 2 AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  // rating: accepted the first time, overdue now, metric shift — an accepted task with the assignee's "number → number" report in the thread
  const firstTime = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status = 'approved' AND returns = 0 AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const overdue = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status IN ('open','doing') AND due IS NOT NULL AND due < ? AND archived_at IS NULL AND hidden = 0 GROUP BY assignee",
      iso().slice(0, 10),
    ),
  );
  const movedRows = await q(
    "SELECT t.assignee AS k, t.id AS id, r.text AS text FROM board_notes t JOIN board_notes r ON r.parent_id = t.id AND r.kind = 'report' AND r.role = t.assignee AND r.hidden = 0 WHERE t.board = 'admin' AND t.kind = 'task' AND t.assignee IS NOT NULL AND t.status = 'approved' AND t.updated_at >= ?",
    since,
  );
  const movedIds = {};
  for (const r of movedRows) if (MOVED_RE.test(r.text || "")) (movedIds[r.k] ||= new Set()).add(r.id);
  const queueRows = await q(
    "SELECT assignee AS k, estimate FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status IN ('open','doing') AND archived_at IS NULL AND hidden = 0",
  );
  const queue = {},
    queueRuns = {},
    queueHours = {};
  for (const r of queueRows) {
    queue[r.k] = (queue[r.k] || 0) + 1;
    const e = estimateParts(r.estimate);
    if (e.runs) queueRuns[r.k] = (queueRuns[r.k] || 0) + e.runs;
    if (e.hours) queueHours[r.k] = +((queueHours[r.k] || 0) + e.hours).toFixed(1);
  }
  const lastReport = by(
    await q(
      "SELECT role AS k, MAX(created_at) AS n FROM board_notes WHERE board = 'admin' AND role IS NOT NULL AND kind IN ('report','task','idea','note','question') GROUP BY role",
    ),
  );
  const forOwner = by(
    await q(
      "SELECT role AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee = 'admin' AND role IS NOT NULL AND created_at >= ? GROUP BY role",
      since,
    ),
  );
  const roles = await listRoles(env);
  const departments = (await listDepts(env)).map((d) => ({
    ...d,
    hired: roles.filter((r) => r.dept === d.id && r.state !== "fired" && r.state !== "planned").length,
    planned: roles.filter((r) => r.dept === d.id && r.state === "planned").length,
  }));
  const dn = Object.fromEntries(departments.map((d) => [d.id, d.name]));
  const withStats = roles
    .map((r) => ({ ...r, dept_name: r.dept ? dn[r.dept] || r.dept : null }))
    .map((r) => ({
      ...r,
      stats: {
        done: done[r.id] || 0,
        approved: approved[r.id] || 0,
        first_time: firstTime[r.id] || 0,
        returned: returned[r.id] || 0,
        returned_twice: twice[r.id] || 0,
        overdue: overdue[r.id] || 0,
        metric_moved: movedIds[r.id]?.size || 0,
        queue: queue[r.id] || 0,
        queue_runs: queueRuns[r.id] || 0,
        queue_hours: queueHours[r.id] || 0,
        last_report: lastReport[r.id] || null,
        tasks_for_owner: forOwner[r.id] || 0,
      },
    }));
  const rank = rankRoles(withStats); // hired agents: score and place (shared/org.mjs, formula — docs/BOARD.md)
  return {
    days,
    departments,
    roles: withStats.map((r) => (rank.has(r.id) ? { ...r, rating: rank.get(r.id) } : r)),
  };
}

// ---------- HTTP: /api/team, /api/team/depts, /api/team/whois, /api/team/<id>, /api/team/<id>/<pause|resume|fire|rotate|activate> (under the password) ----------

export async function handleTeam(request, env, url, parts) {
  const sub = parts[2] || null,
    action = parts[3] || null;
  const body = request.method === "GET" ? {} : (await request.json().catch(() => null)) || {};
  if (!sub) {
    if (request.method === "GET") {
      const stats = await teamStats(env, Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 365));
      return json({ ...stats, grants_week: await grantsWeek(env) }); // rights granted in 7 days: by the ladder and by Tyoma's hand
    }
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const r = await hire(env, body, body.by);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Departments: GET /api/team/depts, POST /api/team/depts { id, name, note }, PATCH /api/team/depts/<id> { name, note, sort }, DELETE /api/team/depts/<id>
  if (sub === "depts") {
    if (request.method === "GET" && !action) return json({ departments: await listDepts(env) });
    if (request.method === "POST" && !action) {
      const r = await saveDept(env, body);
      return json(r.body ?? { error: r.error }, r.status ?? 400);
    }
    if (action && (request.method === "PATCH" || request.method === "POST")) {
      const d = await getDept(env, action);
      if (!d) return json(refuse("team.dept_not_found"), 404);
      const r = await saveDept(env, body, { existing: d });
      return json(r.body ?? { error: r.error }, r.status ?? 400);
    }
    if (action && request.method === "DELETE") {
      const r = await removeDept(env, action);
      return json(r.body ?? { error: r.error }, r.status ?? 400);
    }
    return json({ error: "method" }, 405);
  }
  // Timesheet: GET /api/team/time?days=1|7|30 — when roles worked, by hour of day (Vienna); src/timesheet.mjs
  if (sub === "time") {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    return json(await teamTime(env, Number(url.searchParams.get("days")) || 7));
  }
  // Owner presence: POST /api/team/presence without a body — marks "Tyoma is in the admin" (the "online" dot of the admin role)
  if (sub === "presence") {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const r = await touchOwner(env);
    return json(r, r.ok ? 200 : 404);
  }
  if (sub === "whois") {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const role = body.token ? await whois(env, body.token) : null;
    return role
      ? json({ role: { ...role, grants: await grantsForRole(env, role.id) } })
      : json({ error: "unknown" }, 404);
  }
  const id = String(sub).toLowerCase();
  if (!action) {
    if (request.method === "GET") {
      const role = await getRole(env, id);
      return role ? json({ role }) : json({ error: "not found" }, 404);
    }
    if (request.method !== "PATCH" && request.method !== "POST") return json({ error: "method" }, 405);
    const r = await updateRole(env, id, body);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Role brief: GET /api/team/<id>/brief — the current one and previous versions (?history=N, up to BRIEF_HISTORY); any role may read (Pages)
  if (action === "brief" && request.method === "GET") {
    const role = await getRole(env, id);
    if (!role) return json(refuse("team.role_not_found"), 404);
    return json({
      role: id,
      brief: await getBrief(env, id),
      history: await briefHistory(env, id, url.searchParams.get("history") || 10),
      drive: await briefDrive(env, id),
    });
  }
  // The brief's file on Drive: GET /api/team/<id>/brief-drive — the mirror and how it stands against the file (no history);
  // POST { op, doc_id, modified, text, note } — the edge reports a sync (setBriefDrive). Only the site's commands call it (Pages,
  // under the password): who may edit a brief is checked on POST /brief, a sync takes only the owner's own edit of the file
  if (action === "brief-drive") {
    const role = await getRole(env, id);
    if (!role) return json(refuse("team.role_not_found"), 404);
    if (!hasBrief(role, isService))
      return json(refuse(role.state === "fired" ? "team.brief_fired" : "team.brief_not_for_people"), 403);
    if (request.method === "GET")
      return json({ role: id, brief: await getBrief(env, id), drive: await briefDrive(env, id) });
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const r = await setBriefDrive(env, id, body);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  // who may: the caller (Pages) passes actor — the role it acts for; the owner may do everything
  const actor = body.actor_id ? await getRole(env, String(body.actor_id).toLowerCase()) : null;
  const target = await getRole(env, id);
  if (!target) return json(refuse("team.role_not_found"), 404);
  // Role brief: POST /api/team/<id>/brief { text, actor_id } — the whole text, empty removes; rights — BRIEF_RIGHTS (mayEditBrief)
  if (action === "brief") {
    if (!mayEditBrief(actor, target))
      return json(
        refuse(
          ["owner", "human"].includes(target.kind)
            ? "team.brief_not_for_people"
            : target.state === "fired"
              ? "team.brief_fired"
              : "team.brief_denied",
        ),
        403,
      );
    const r = await setBrief(env, id, body.text, actor);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Role skills: POST /api/team/<id>/skills { skills: [name, …], actor_id } — the full new list; assigned by Tyoma and ceo (mayAssignSkills)
  if (action === "skills") {
    if (!mayAssignSkills(actor, target))
      return json(
        refuse(
          target.state === "fired"
            ? "team.skills_fired"
            : ["owner", "human"].includes(target.kind)
              ? "team.skills_not_for_people"
              : "team.skills_denied",
        ),
        403,
      );
    const r = await setSkills(env, id, body.skills, actor);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Schedule and model: POST /api/team/<id>/wake { cron?, model?, model_ok?, actor_id } — rights along the tree (mayTuneWake), the mark — Tyoma
  if (action === "wake") {
    const r = await setWake(env, id, body, actor, await listRoles(env));
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  const allowed =
    action === "activate"
      ? mayActivate(actor)
      : action === "remove"
        ? actor?.kind === "owner"
        : ["fire", "rotate"].includes(action)
          ? actor?.kind === "owner" || (isFull(actor) && actor.id !== id)
          : mayPause(actor, target, action);
  if (!allowed)
    return json(
      refuse(
        action === "pause"
          ? "team.pause_denied"
          : action === "resume"
            ? "team.resume_denied"
            : action === "activate"
              ? "team.activate_denied"
              : "team.fire_denied",
      ),
      403,
    );
  const r = await setState(env, id, action, { by: actor?.name || body.by, note: body.note, actor });
  return json(r.body ?? { error: r.error }, r.status ?? 400);
}
