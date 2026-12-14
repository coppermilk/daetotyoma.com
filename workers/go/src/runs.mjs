// Последние запуски роли для её карточки в «Штате» (№151, дополнение Тёмы #663: «сделай так, чтобы это можно было посмотреть в
// карточке агента на сайте»). Только чтение журнала будильника (board_wakes) и доски: запуск — удачный сигнал будильника (state = 'sent',
// то же, что считает табель team_time), по какому сигналу — события из detail строки журнала, действия запуска — заметки и голоса
// роли от этого запуска до следующего. Двойной запуск — второй удачный сигнал той же роли раньше, чем через doubleMs() после
// предыдущего (№148). Найм агентом (№150) — обоснование и день проверки МЕТРИКИ. Новых данных о людях нет: только роли и их записи на доске. API — workers/go/README.md.
import { POLICY } from "./wake.mjs";
import { HIRE_RULES } from "./hiring.mjs";
import { fromText } from "../../../shared/refusal.mjs";

export const RUNS_DAYS = 7;
export const RUNS_MAX = 10;
/** Два удачных запуска одной роли ближе этого — двойной запуск: сессия прошлого, по признаку будильника, ещё шла (POLICY.runningMs).
 *  Функция, а не константа: wake.mjs и этот файл импортируют друг друга. */
export const doubleMs = () => POLICY.runningMs;
const DAY = 86_400_000;
const ROLE_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const iso = (ms) => new Date(ms).toISOString();

/** События запуска из detail строки журнала («разбужена: task_assigned #905, reply #1002»); пусто — главное событие строки. */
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

/** Запуски роли за days дней: последние RUNS_MAX (новые сверху) и итоги недели — запусков, действий, на запуск, двойных. */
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
  // действия — как в табеле (timesheet.mjs): заметки роли на доске и её голоса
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
  const ids = [...new Set(recent.flatMap((r) => r.events.map((e) => e.id)).filter(Number.isInteger))];
  if (ids.length) {
    const nos = new Map(
      (await all(`SELECT id, task_no FROM board_notes WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids))
        .filter((r) => r.task_no)
        .map((r) => [r.id, r.task_no]),
    );
    for (const r of recent) for (const e of r.events) if (nos.get(e.id)) e.no = nos.get(e.id);
  }
  const actions = acts.length;
  // найм агентом (№150): обоснование и день, когда нанявшему проверять МЕТРИКУ (HIRE_RULES.checkAfterMs — единственное место числа)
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
      empty: runs.filter((r) => !r.actions).length,
    },
    last_run_at: runs.at(-1)?.at ?? null,
    runs: recent,
    more: Math.max(runs.length - RUNS_MAX, 0),
    hire,
  };
}
