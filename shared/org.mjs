// The staff tree: who reports to whom (reports_to). Pure functions without database calls — used by the go worker (checks
// before writing), the admin «Штат» page (the graph and hints where a role can be dragged) and tests. One rule for all: a
// role has one boss, there are no cycles, the owner is on top. Board rights do not depend on the graph — they follow the role
// kind (docs/TEAM.md).

import { refuse } from "./refusal.mjs";

const alive = (r) => !!r && r.state !== "fired";
/** Whether a role is hired: alive and not "planned" (planned — in the structure but not hired yet: no token, no tasks). */
export const hired = (r) => alive(r) && r.state !== "planned";

/**
 * Team size — one definition for «Штат», «Расход» and the cards (otherwise several counts computed differently stood side by
 * side without explanation). The team is Tyoma and the hired roles (working or paused); "planned" and "fired" are separate
 * and not in the team. Tyoma is a person: there are never zero people.
 * → { team (Tyoma + hired), hired (hired roles without Tyoma), agents, humans (including Tyoma), planned, fired }
 */
export function teamSize(roles = []) {
  const list = roles || [],
    owner = list.some((r) => r.kind === "owner") ? 1 : 0;
  const staff = list.filter((r) => r.kind !== "owner" && hired(r));
  const human = (r) => (r.mode ? r.mode === "human" : r.kind === "human");
  const people = staff.filter(human).length;
  return {
    team: staff.length + owner,
    hired: staff.length,
    agents: staff.length - people,
    humans: people + owner,
    planned: list.filter((r) => r.kind !== "owner" && r.state === "planned").length,
    fired: list.filter((r) => r.state === "fired").length,
  };
}

/** The "active" window: the agent signed in to the site with its token no longer ago than this — its session is probably still
 *  running. The same window as POLICY.runningMs in workers/go/src/wake.mjs (the wake does not wake an active role); a test
 *  keeps them equal. */
export const LIVE_MS = 5 * 60_000;
/** A role is active: a hired agent with a token whose last token sign-in (last_seen_at) was within LIVE_MS — and the owner
 *  (Tyoma) who opened the admin with the password in the same five minutes (the go worker records it in POST
 *  /api/team/presence). Never for other people, planned, paused or tokenless roles. now — for tests. */
export function isLive(r, now = Date.now()) {
  if (!r || r.state !== "active" || !r.last_seen_at) return false;
  if (r.kind !== "owner" && (!r.has_token || r.kind === "human" || r.mode === "human")) return false;
  const age = now - Date.parse(r.last_seen_at);
  return Number.isFinite(age) && age > -60_000 && age < LIVE_MS; // slightly ahead is clock skew, not "active"
}

// ---------- departments are data only ----------
// There is no list of departments and no "team structure" in code (departments are fully configurable from the admin):
// departments live in the go worker's database (team_depts), roles in team_roles; they are created and edited in «Штат» and
// served by the `team` command (departments, roles). Only rules that do not depend on the membership live here.

/** Who does a role's work: an agent, a person or both ([А] / [Ч] / [А+Ч] in Tyoma's structure). */
export const MODES = ["agent", "human", "mixed"];
// their words (MODE_NAMES, MODE_SHORT) — functions/_lib/labels.mjs, phrases of the admin catalog
export const PHASES = [1, 2, 3];

/** Who archives and restores: management — Tyoma, ceo and department leads (higher management may archive tasks). One rule for
 *  the go worker (check before writing) and for MCP (refusal before the worker). */
/** Tyoma's rights (ceo has the same rights as Tyoma): the owner and the active ceo. A ceo cannot turn these rights on itself
 *  (firing, pausing and its own skills — only Tyoma; briefs — shared/brief-rights.mjs); role rights edits («Доступы») are written only by the
 *  password-protected page. */
export const isFull = (a) => !!a && (a.kind === "owner" || (a.kind === "ceo" && a.state === "active"));
export const ARCHIVE_KINDS = ["owner", "ceo", "lead"];
export const mayArchive = (kind) => ARCHIVE_KINDS.includes(kind);

/** Board task types: one line for the check in the go worker (board.mjs) and for MCP input schemas (commands.mjs). */
export const TASK_TYPES = Object.freeze(["epic", "task", "defect"]);

// A role's rights in words (RIGHTS, without the «контролёр», «тимлид», «работник» labels) — functions/_lib/labels.mjs, admin
// catalog phrases: internally the code still works on kind; the words are only text for the UI and documents.

/** A service account: a program with a token, neither an agent nor a person — e.g. the autopost userbot on the NAS. It may write
 *  only these note kinds to the board; anything else (tasks, statuses, memo, start) the go worker rejects with 403. */
export const SERVICE_NOTE_KINDS = ["question", "report", "note"];
export const isService = (r) => r?.kind === "service";
/** The rights kind from the form's simple answers: who does the work + two checkboxes («ставит задачи другим», «независимая проверка»). */
export function kindFor({ mode = "agent", leads = false, controls = false, service = false, kind = "" } = {}) {
  if (kind === "ceo" || kind === "owner") return kind; // only from the structure or the database: the form does not assign them
  if (mode === "human") return "human";
  if (service) return "service"; // a service account is neither a lead nor a reviewer, even if both checkboxes are set
  if (controls) return "controller";
  if (leads) return "lead";
  return "worker";
}

const byId = (roles) => new Map((roles || []).map((r) => [r.id, r]));

/** Everyone below role id along the reports_to chain (direct and indirect), excluding itself. Fired roles count too: a cycle
 *  must not arise through them either. */
export function descendants(roles, id) {
  const kids = new Map();
  for (const r of roles || []) if (r.reports_to) kids.set(r.reports_to, [...(kids.get(r.reports_to) || []), r.id]);
  const out = new Set(),
    stack = [...(kids.get(id) || [])];
  while (stack.length) {
    const x = stack.pop();
    if (out.has(x) || x === id) continue;
    out.add(x);
    stack.push(...(kids.get(x) || []));
  }
  return out;
}

/** Who changes a role's schedule and model: Tyoma — for any agent role; ceo and department leads — for their direct reports
 *  (reports_to), except the independent reviewer: only Tyoma configures it, and its pause. Nobody for itself, except Tyoma. */
export function mayTuneWake(actor, target) {
  if (
    !actor ||
    !target ||
    target.state === "fired" ||
    target.kind === "owner" ||
    target.kind === "human" ||
    target.mode === "human" ||
    isService(target)
  )
    return false;
  if (actor.kind === "owner") return true;
  if (isFull(actor)) return actor.id !== target.id;
  if ((actor.kind !== "ceo" && actor.kind !== "lead") || actor.state !== "active" || actor.id === target.id)
    return false;
  return target.kind !== "controller" && target.reports_to === actor.id;
}

/** Making role boss the boss of role id creates a cycle: boss is the role itself or one of its reports. */
export const wouldCycle = (roles, id, boss) => !!id && !!boss && (boss === id || descendants(roles, id).has(boss));

/** Why role boss cannot be the boss of role id; null — it can. The reason is a coded refusal (shared/refusal.mjs): it goes into
 *  the 400 answer, and the edge builds the phrase (shared/phrases/ru/refusals/org.mjs).
 *  Rule: only ceo reports to Tyoma; each department has one lead (ceo or a lead of that department), who reports only to ceo;
 *  all other roles of the department report to their lead, or to ceo while there is none. Roles without a department — under
 *  ceo or any lead (people without a department, like mail, may also report to Tyoma). While there is no ceo in the team,
 *  roles hang under Tyoma. me — the role itself (for hiring, when it is not in the list yet, { kind, dept } is passed). A
 *  "planned" role may be a boss: the structure is a plan too. */
export function bossProblem(roles, id, boss, me = null) {
  const m = byId(roles),
    b = m.get(boss);
  me = me || m.get(id) || null;
  if (!boss) return refuse("org.boss_required");
  if (!b) return refuse("org.boss_not_found", { boss });
  if (b.state === "fired") return refuse("org.boss_fired", { name: b.name });
  if (b.kind === "human") return refuse("org.boss_human", { name: b.name });
  if (isService(b)) return refuse("org.boss_service", { name: b.name });
  if (boss === id) return refuse("org.boss_self");
  if (descendants(roles, id).has(boss)) return refuse("org.boss_cycle", { name: b.name, me: me?.name || id });
  const ceo = ceoOf(roles, id);
  if (me?.kind === "ceo") return b.kind === "owner" ? null : refuse("org.ceo_under_owner_only");
  if (me?.kind === "lead") {
    if (ceo) return b.kind === "ceo" ? null : refuse("org.lead_under_ceo_only", { ceo: ceo.name });
    return b.kind === "owner" ? null : refuse("org.lead_under_ceo_or_owner");
  }
  const head = deptHead(roles, me?.dept, id);
  if (head)
    return boss === head.id
      ? null
      : refuse("org.dept_under_head", { dept: String(me?.dept_name || me?.dept), head: head.name });
  if (me?.dept) {
    if (ceo)
      return b.kind === "ceo"
        ? null
        : refuse("org.dept_without_head_under_ceo", { dept: me?.dept_name || me.dept, ceo: ceo.name });
    return b.kind === "owner" ? null : refuse("org.dept_without_head_under_owner");
  }
  if (b.kind === "owner" && ceo && me?.kind !== "human") return refuse("org.owner_over_ceo_only", { ceo: ceo.name });
  return null;
}
/** Why a role cannot be the lead of its department (a department has one lead); null — it can, otherwise a coded refusal. */
export function headProblem(roles, id, me) {
  if (!me || (me.kind !== "lead" && me.kind !== "ceo") || !me.dept) return null;
  const other = deptHead(roles, me.dept, id);
  return other ? refuse("org.head_taken", { dept: me.dept_name || me.dept, head: other.name }) : null;
}
/** The department lead: an alive role of the department with ceo or lead rights (other than role id); hired beats "planned". */
export const deptHead = (roles, dept, id = null) =>
  dept
    ? (roles || [])
        .filter((r) => alive(r) && r.dept === dept && (r.kind === "ceo" || r.kind === "lead") && r.id !== id)
        .sort((a, b) => Number(hired(b)) - Number(hired(a)))[0] || null
    : null;
/** The active ceo (not fired), other than role id; hired beats "planned". */
export const ceoOf = (roles, id = null) =>
  (roles || [])
    .filter((r) => r.kind === "ceo" && alive(r) && r.id !== id)
    .sort((a, b) => Number(hired(b)) - Number(hired(a)))[0] || null;
/** The boss by the rule for role me ({ id, kind, dept }; a string — kind): ceo — Tyoma; a lead — ceo; a department role — the
 *  department lead, without one — ceo; no department — ceo. No ceo — Tyoma.
 *  @param {string | { id?: string, kind: string, dept?: string | null }} [me] */
export function defaultBoss(roles, me = "worker") {
  if (typeof me === "string") me = { kind: me };
  const owner = (roles || []).find((r) => r.kind === "owner")?.id || null;
  if (me.kind === "ceo") return owner;
  const ceo = ceoOf(roles, me.id);
  if (me.kind === "lead") return ceo?.id || owner;
  return deptHead(roles, me.dept, me.id)?.id || ceo?.id || owner;
}

/** Who can be offered as the boss of role id: alive non-people, not the role itself and not its reports. */
export function bossOptions(roles, id, me = null) {
  const below = descendants(roles, id);
  return (roles || []).filter(
    (r) => alive(r) && r.kind !== "human" && r.id !== id && !below.has(r.id) && !bossProblem(roles, id, r.id, me),
  );
}

const ORDER = { owner: 0, ceo: 1, lead: 2, worker: 3, controller: 4, service: 5, human: 6 };

/** The tree for the graph: the root is the owner (or the first role without a boss); each alive role's parent is the nearest
 *  alive boss up the chain. No boss, a fired boss or a looped chain (old records) — the role hangs on the root, so the graph
 *  loses nobody. Fired roles are not in the graph: they are a separate list. */
export function buildTree(roles) {
  const list = roles || [],
    m = byId(list);
  const living = list.filter(alive);
  const root = living.find((r) => r.kind === "owner") || living.find((r) => !r.reports_to) || living[0] || null;
  const kids = new Map();
  if (!root) return { root: null, kids, fired: list.filter((r) => !alive(r)), parent: new Map() };
  const parent = new Map();
  for (const r of living) {
    if (r.id === root.id) continue;
    let p = null;
    const seen = new Set([r.id]);
    for (let up = r.reports_to ? m.get(r.reports_to) : null; up; up = up.reports_to ? m.get(up.reports_to) : null) {
      if (seen.has(up.id)) {
        p = null;
        break;
      }
      seen.add(up.id);
      if (alive(up)) {
        p = up;
        break;
      }
    }
    parent.set(r.id, (p || root).id);
  }
  // a cycle among the alive (the database should not have one, but the graph loses nobody): the first role whose chain does not
  // reach the root hangs on the root
  for (const r of living) {
    const seen = new Set([r.id]);
    for (let id = parent.get(r.id); id && id !== root.id; id = parent.get(id)) {
      if (seen.has(id)) {
        parent.set(r.id, root.id);
        break;
      }
      seen.add(id);
    }
  }
  for (const r of living) {
    const p = parent.get(r.id);
    if (p) kids.set(p, [...(kids.get(p) || []), r]);
  }
  // sibling order: by kind (ceo, lead, worker, controller, human), then as they came (by hire date)
  for (const [k, v] of kids)
    kids.set(
      k,
      v.slice().sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9)),
    );
  return { root, kids, parent, fired: list.filter((r) => !alive(r)) };
}

// ---------- role rating ----------
// Numbers come only from the board over a window (the go worker's teamStats, 30 days), never by hand; the formula is in
// docs/BOARD.md, «Рейтинг ролей».
/** Score weights: accepted the first time (approved, returns = 0) +3, a metric shift (an accepted task with the assignee's
 *  "number → number" report) +2, a return (each rejected) −2, overdue (open/doing past due now) −1. */
export const RATING_WEIGHTS = { first_time: 3, metric_moved: 2, returned: -2, overdue: -1 };
/** A role's score from its staff numbers. */
export const ratingScore = (s = {}) =>
  Object.entries(RATING_WEIGHTS).reduce((sum, [k, w]) => sum + w * (Number(s[k]) || 0), 0);
/** The rating includes hired agents (not the owner, people or service accounts): the others never have board tasks. */
export const rated = (r) => hired(r) && r.kind !== "owner" && r.kind !== "human" && r.mode !== "human" && !isService(r);
/** A role's place in the rating: by score, on a tie more first-time accepts, fewer returns, then id (a stable order).
 *  Returns Map id → { score, place, of }; roles not in the rating are not in the Map. */
export function rankRoles(roles) {
  const list = (roles || []).filter(rated).map((r) => ({ id: r.id, s: r.stats || {}, score: ratingScore(r.stats) }));
  list.sort(
    (a, b) =>
      b.score - a.score ||
      (b.s.first_time || 0) - (a.s.first_time || 0) ||
      (a.s.returned || 0) - (b.s.returned || 0) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return new Map(list.map((x, i) => [x.id, { score: x.score, place: i + 1, of: list.length }]));
}
/** A report with a "before → after" number: a digit, an arrow (→ or ->), a digit — how a role writes a metric shift. */
export const MOVED_RE = /\d[\d\s.,%]*\s*(?:→|->)\s*[-−]?\d/;
