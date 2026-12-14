// Найм агентами (просьба Тёмы 26.11.2026, #661, фильтр «по Тинькову»): кроме Тёмы роль из плана нанимает ceo или роль hr — только
// агента и только по заметке-обоснованию с числами. Сервер проверяет обоснование, возражения и частоту наймов; токен новой роли
// агенту не выдаётся (его выдаёт Тёма в «Штате» кнопкой «выдать токен», когда подключает рутину); каждый такой найм ставит Тёме
// задачу «когда-нибудь», а через 14 дней обход будильника будит нанявшего проверить МЕТРИКУ (wake.mjs → sweep, hireChecks).
// Правила словами — docs/TEAM.md, «Найм агентами».

import { createNote } from "./board.mjs";
import { refuse } from "../../../shared/refusal.mjs";
// The task for Тёма about a hire is written here for a person: its words come from the catalog (say).
import { say } from "../../../shared/phrases/refusals.mjs";

const HOUR = 3_600_000,
  DAY = 24 * HOUR;
export const HIRE_TAG = "найм";
export const OBJECTION_TAG = "против-найма";
/** Строки обоснования: «СТРОКА: текст» в начале строки заметки. */
export const HIRE_LINES = ["НАГРУЗКА", "ПОЧЕМУ НЕ ДРУГИЕ", "МЕТРИКА", "ИЗДЕРЖКА"];
/** Строки, где без числа нет основания: задачи, база и цель, запуски и минуты Тёмы. ПОЧЕМУ НЕ ДРУГИЕ может быть словами (нет права или доступа). */
const NUMBERED_LINES = ["НАГРУЗКА", "МЕТРИКА", "ИЗДЕРЖКА"];
export const HIRE_RULES = {
  minAgeMs: 24 * HOUR, // обоснование висит сутки: за это время любая роль может возразить
  windowMs: 7 * DAY, // агентских наймов за 7 дней — не больше perWindow (наймы Тёмы не считаются)
  perWindow: 1,
  minLoad: 5, // НАГРУЗКА: не меньше 5 задач с номерами
  checkAfterMs: 14 * DAY, // через 14 дней будильник зовёт нанявшего проверить МЕТРИКУ
  checkWindowMs: 2 * DAY, // окно, в котором обход шлёт этот сигнал (один раз: дубли гасит журнал будильника)
};

/** Кто, кроме Тёмы, вправе нанимать: ceo или роль с id hr, обе — работающие агенты. */
export const isAgentHirer = (actor) =>
  !!actor && actor.state === "active" && (actor.kind === "ceo" || actor.id === "hr");

/** id заметки-обоснования из note: «942», «#942» или «№942»; иначе null. */
export function justificationId(note) {
  const m = String(note ?? "")
    .trim()
    .match(/^[#№]?\s*(\d{1,10})$/);
  return m ? Number(m[1]) : null;
}

/** Значения строк обоснования: { "НАГРУЗКА": "…", … } — по первой строке заметки, которая начинается с имени и двоеточия. */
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

/** Разных номеров задач (№N или #N) в строке. */
export const taskRefs = (s) => new Set([...String(s ?? "").matchAll(/[#№]\s?(\d+)/g)].map((m) => m[1])).size;

/** Чистая проверка обоснования: null — годится, иначе текст отказа. note — строка board_notes (tags — строка через запятую). */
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

/** Возражение — ответ в треде обоснования с тегом «против-найма» и числом в тексте. */
export const isObjection = (reply) =>
  String(reply?.tags || "")
    .split(",")
    .includes(OBJECTION_TAG) && /\d/.test(String(reply?.text || ""));

/** Все проверки найма агентом по базе. Возвращает { note } (обоснование) или { error, status }. */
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

/** Задача Тёме о найме агентом: «когда-нибудь», в треде обоснования, от имени нанявшего (подпись ставит сервер по роли). */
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

/** Обход будильника: нанявшим агентам, у чьих ролей прошло 14 дней, — сигнал проверить МЕТРИКУ обоснования. */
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
