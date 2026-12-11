// Табель команды (вкладка «Команда» → «Время», команда team_time): когда каждая роль на самом деле работала — по часам суток (Вена)
// за сегодня (с полуночи по Вене), 7 или 30 дней. Только факт из базы, ничего не выдумывается: заметки роли на доске, её голоса и запуски будильника.
// Плана смен на сайте нет: расписание роли — cron её рутины и строка в брифе роли (решение Тёмы 28.11.2026), здесь — что из него вышло.
import { listRoles } from "./team.mjs";
import { TIME_ZONE } from "../../../shared/i18n.mjs";

export const TZ = TIME_ZONE;
/** Периоды табеля: сегодня (с полуночи по Вене), неделя, месяц (дней). */
export const TIME_DAYS = [1, 7, 30];
const DAY = 86_400_000,
  HOUR = 3_600_000;
const LIMIT = 20_000; // на месяц доски с запасом: 3000 заметок в сутки — потолок доски, на деле — десятки
const hourFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: TZ });
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
/** Час суток по Вене (0–23) для метки времени (мс или ISO). */
export const viennaHourOf = (t) => Number(hourFmt.format(typeof t === "number" ? t : Date.parse(t)));
const viennaDayOf = (t) => dayFmt.format(typeof t === "number" ? t : Date.parse(t));
const zeros = () => Array(24).fill(0);
const clockFmt = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: TZ,
});
/** Начало сегодняшних суток по Вене (мс). Отнимаем часы на стене, в день перевода часов поправляем на час. */
export function viennaMidnight(now) {
  const [h, m, s] = clockFmt.format(now).split(":").map(Number);
  let t = now - ((h * 60 + m) * 60 + s) * 1000 - (now % 1000);
  if (viennaDayOf(t) !== viennaDayOf(now))
    t += HOUR; // весной сутки короче: мы на час раньше полуночи
  else if (viennaHourOf(t) !== 0) t -= HOUR; // осенью длиннее: мы в 01:00
  return t;
}

/** Табель за days дней до now (days = 1 — сегодня с полуночи по Вене: скользящие 24 ч клали вчерашний вечер в часы, которые сегодня
 *  ещё не наступили — №319): роли штата (нанятые, кроме людей без токена — почты) с числами по часам суток.
 *  notes — заметки роли, votes — её голоса, wakes — удачные запуски будильника; actions = notes + votes (что роль сделала сама),
 *  active_hours — в скольких часах суток она что-то сделала, active_days — в сколько разных дней (Вена). */
export async function teamTime(env, days = 7, now = Date.now()) {
  const d = TIME_DAYS.includes(Number(days)) ? Number(days) : 7;
  const sinceMs = d === 1 ? viennaMidnight(now) : now - d * DAY,
    since = new Date(sinceMs).toISOString();
  const acc = new Map();
  const of = (id) => {
    const k = String(id || "").toLowerCase();
    if (!acc.has(k)) acc.set(k, { notes: zeros(), votes: zeros(), wakes: zeros(), days: new Set() });
    return acc.get(k);
  };
  // журнала будильника может ещё не быть — это «запусков нет»; любая другая ошибка (опечатка в SQL, колонки нет) — падение, а не нули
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
  for (const r of await all(
    "SELECT role, created_at FROM board_notes WHERE board = 'admin' AND role IS NOT NULL AND hidden = 0 AND created_at >= ? LIMIT ?",
    since,
    LIMIT,
  )) {
    const a = of(r.role);
    a.notes[viennaHourOf(r.created_at)]++;
    a.days.add(viennaDayOf(r.created_at));
  }
  // голос роли подписан agent:<id роли> (у Тёмы — agent:admin)
  for (const r of await all(
    "SELECT voter, created_at FROM board_votes WHERE voter >= 'agent:' AND voter < 'agent;' AND created_at >= ? LIMIT ?",
    since,
    LIMIT,
  )) {
    const a = of(String(r.voter).slice(6));
    a.votes[viennaHourOf(r.created_at)]++;
    a.days.add(viennaDayOf(r.created_at));
  }
  for (const r of await all(
    "SELECT role, at FROM board_wakes WHERE state = 'sent' AND at >= ? LIMIT ?",
    sinceMs,
    LIMIT,
  ))
    of(r.role).wakes[viennaHourOf(r.at)]++;
  const roles = (await listRoles(env))
    .filter((r) => r.state !== "planned" && r.state !== "fired" && r.kind !== "human")
    .map((r) => {
      const a = acc.get(r.id) || { notes: zeros(), votes: zeros(), wakes: zeros(), days: new Set() };
      const actions = a.notes.map((n, h) => n + a.votes[h]);
      return {
        id: r.id,
        name: r.name,
        kind: r.kind,
        dept: r.dept,
        state: r.state,
        mode: r.mode,
        has_token: r.has_token,
        last_seen_at: r.last_seen_at,
        notes: a.notes,
        votes: a.votes,
        wakes: a.wakes,
        actions,
        total: actions.reduce((s, n) => s + n, 0),
        woken: a.wakes.reduce((s, n) => s + n, 0),
        active_hours: actions.filter((n) => n > 0).length,
        active_days: a.days.size,
      };
    });
  return { days: d, tz: TZ, since, generated_at: new Date(now).toISOString(), now_hour: viennaHourOf(now), roles };
}
