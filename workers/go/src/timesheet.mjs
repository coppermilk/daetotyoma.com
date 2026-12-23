// Team timesheet (the admin team time tab, the team_time command): when each role actually worked — by hour of day (Vienna)
// for today (since midnight in Vienna), 7 or 30 days. Only facts from the database, nothing made up: the role's board notes, its votes and wake runs.
// The site has no shift plan: a role's schedule is its routine's cron and a line in the role brief; here is what came of it.
import { listRoles } from "./team.mjs";
import { TIME_ZONE } from "../../../shared/i18n.mjs";

export const TZ = TIME_ZONE;
/** Timesheet periods: today (since midnight in Vienna), week, month (days). */
export const TIME_DAYS = [1, 7, 30];
const DAY = 86_400_000,
  HOUR = 3_600_000;
const LIMIT = 20_000; // a month of the board with headroom: 3000 notes a day is the board ceiling, in practice it is dozens
const hourFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: TZ });
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
/** Hour of day in Vienna (0–23) for a timestamp (ms or ISO). */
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
/** Start of today in Vienna (ms). Subtract the wall-clock hours, correct by an hour on the day the clocks change. */
export function viennaMidnight(now) {
  const [h, m, s] = clockFmt.format(now).split(":").map(Number);
  let t = now - ((h * 60 + m) * 60 + s) * 1000 - (now % 1000);
  if (viennaDayOf(t) !== viennaDayOf(now))
    t += HOUR; // in spring the day is shorter: we are an hour before midnight
  else if (viennaHourOf(t) !== 0) t -= HOUR; // in autumn it is longer: we are at 01:00
  return t;
}

/** Timesheet for days days before now (days = 1 — today since midnight in Vienna: a sliding 24 h put yesterday evening into hours that
 *  have not come yet today): staff roles (hired, except people without a token — mail) with numbers by hour of day.
 *  notes — the role's notes, votes — its votes, wakes — successful wake runs; actions = notes + votes (what the role did itself),
 *  active_hours — in how many hours of the day it did something, active_days — on how many distinct days (Vienna). */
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
  // the wake log may not exist yet — that means "no runs"; any other error (a typo in SQL, a missing column) is a failure, not zeros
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
  // a role's vote is signed agent:<role id> (Tyoma's — agent:admin)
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
