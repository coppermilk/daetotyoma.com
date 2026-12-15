// Stop at the Claude plan limit: once 75% of any limit is spent, everything stops; the rest is spent freely, and agents
// do not have to think about limits — it is done in code.
// The server cannot read the percentage itself: officially it exists only inside a Claude Code session (rate_limits of the status line), there is no
// server API (docs/ADMIN.md «Стоп запусков»). So Tyoma enters it in the admin: the percentage of the 5-hour and weekly window with
// the reset time, or "stop everyone". The code decides: at ≥ LIMIT.stopPct of at least one window (or "stop everyone") the wake wakes nobody
// (wake.mjs → dispatch), catchup answers a role with a short refusal (board.mjs), Tyoma gets one task with the reset time.
// A window whose reset time has passed does not count (as in Claude Code): work resumes by itself, without a second input.
// Third line: Cloudflare AI Gateway spend for the calendar month (gateway.mjs, hourly from GraphQL) against a ceiling in dollars;
// the ceiling (20 $ by default) and threshold (75 %) are set by Tyoma on the page; the counter resets itself at the start of the month (UTC).
// The "hit the limit" signal works through code: a role session without a screen does not see the percentage
// (the status line with rate_limits is drawn only in the terminal), but it does see the refusal — the StopFailure hook with error = rate_limit
// (scripts/usage-hook.mjs → session_fail command → POST /api/limit/hit). Then the window is set to 100 % until the reset from the error text;
// if the reset is not parsed — for LIMIT.probeMs: the next woken role either works or hits the limit again and extends the stop.
// The exact percentage is known only to Claude Code in the terminal — the rate_limits field of the status line.
// scripts/limit-status.mjs on Tyoma's computer sends it in the same form as the page (src = status): the number is fresher than manual input, and
// within one window it never goes down — spend inside a window only grows, a smaller number means a stale read.
// None of this is visible to agents: the registry command is scope admin, role answers carry no percentage, the refusal says nothing about the limit.
import { createNote } from "./board.mjs";
import { TIME_ZONE, dateFormat } from "../../../shared/i18n.mjs";
import { GATEWAY, parseSpend, readSpend, monthKey, nextMonthStart } from "./gateway.mjs";
import { refuse } from "../../../shared/refusal.mjs";
// The note about the stop is written here for a person (ownerStopTask): its words come from the catalog of the area limit.
import { say } from "../../../shared/phrases/refusals.mjs";

export const LIMIT = {
  stopPct: 75,
  // the name of a window is part of the phrases of the note (limit.stop_*), not a field here
  windows: {
    five_hour: { maxMs: 5 * 3_600_000 },
    seven_day: { maxMs: 7 * 86_400_000 },
  },
  key: "team_limit",
  /** How long to stop when a session hit the limit and the reset time from the error text was not parsed: then one role tries again. */
  probeMs: 3_600_000,
};
const DEFAULT_WEEKLY_RULE = { weekday: 2, time: "04:00" };
/** Two reads belong to one window if their resets differ by no more than this (seconds in Claude Code, minutes in the weekly rule). */
const STATUS_SAME_MS = 300_000;
// What a role that comes during the stop gets is the refusal limit.stopped (board.mjs, catchup with mark=1): its phrase has
// no percent and no word "лимит" — the role has nothing to think about, only to finish.

const pctOf = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 10) / 10 : NaN;
};
const msOf = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Date.parse(String(v));
  return Number.isFinite(n) ? n : NaN;
};

/** Stored state → { five_hour: {pct, resets_at}|null, seven_day: …, stop_all, updated_at, by }. Broken — as empty. */
const viennaParts = (ms) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
const utcFromVienna = (year, month, day, hour, minute) => {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = viennaParts(guess);
    guess += wanted - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return guess;
};
export function nextWeeklyReset(now, rule = DEFAULT_WEEKLY_RULE) {
  const weekday =
    Number.isInteger(Number(rule?.weekday)) && Number(rule.weekday) >= 0 && Number(rule.weekday) <= 6
      ? Number(rule.weekday)
      : DEFAULT_WEEKLY_RULE.weekday;
  const match = /^(\d{2}):(\d{2})$/.exec(rule?.time || "") || ["", "04", "00"];
  const hh = Math.min(23, +match[1]),
    mm = Math.min(59, +match[2]);
  const p = viennaParts(now),
    date = new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
  let offset = (weekday - date.getUTCDay() + 7) % 7;
  let at = utcFromVienna(+p.year, +p.month, +p.day + offset, hh, mm);
  if (at <= now) at = utcFromVienna(+p.year, +p.month, +p.day + offset + 7, hh, mm);
  return at;
}
/** Where a window's number comes from: at — when written (ms), src — manual (Tyoma's input), status (Claude Code status line in the terminal) or
 *  session (a session hit the limit), probe — the reset time was not parsed. */
const SOURCES = ["manual", "status", "session"];
const origin = (w) => ({
  ...(Number.isFinite(w?.at) ? { at: w.at } : {}),
  ...(SOURCES.includes(w?.src) ? { src: w.src } : {}),
  ...(w?.probe === true ? { probe: true } : {}),
});
export function parseLimit(raw, now = Date.now()) {
  let s = {};
  try {
    s = typeof raw === "string" ? JSON.parse(raw) : raw || {};
  } catch {
    s = {};
  }
  const win = (w) =>
    w && Number.isFinite(w.pct) && Number.isFinite(w.resets_at)
      ? {
          pct: w.resets_at > now ? w.pct : 0,
          stop_pct: Number.isFinite(w.stop_pct) && w.stop_pct >= 0 && w.stop_pct <= 100 ? w.stop_pct : LIMIT.stopPct,
          resets_at: w.resets_at,
          ...origin(w),
        }
      : null;
  const rawWeekday = Number(s.weekly_rule?.weekday);
  const weekly_rule = {
    weekday:
      Number.isInteger(rawWeekday) && rawWeekday >= 0 && rawWeekday <= 6 ? rawWeekday : DEFAULT_WEEKLY_RULE.weekday,
    time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s.weekly_rule?.time || "") ? s.weekly_rule.time : DEFAULT_WEEKLY_RULE.time,
  };
  const five_hour = win(s.five_hour);
  const saved_week = win(s.seven_day);
  const weeklyActive = saved_week && saved_week.resets_at > now;
  const weeklyThreshold =
    Number.isFinite(saved_week?.stop_pct) && saved_week.stop_pct >= 0 && saved_week.stop_pct <= 100
      ? saved_week.stop_pct
      : LIMIT.stopPct;
  // known: the weekly number was entered or came from a session in the current window; after a reset and with empty input spend is not 0 but unknown
  const known = !!weeklyActive && s.seven_day?.unknown !== true;
  const seven_day = {
    pct: weeklyActive ? saved_week.pct : 0,
    stop_pct: weeklyThreshold,
    resets_at: weeklyActive ? saved_week.resets_at : nextWeeklyReset(now, weekly_rule),
    known,
    ...(known ? origin(saved_week) : {}),
  };
  const hit =
    s.hit && typeof s.hit.at === "string"
      ? {
          at: s.hit.at,
          by: s.hit.by || null,
          window: s.hit.window in LIMIT.windows ? s.hit.window : "five_hour",
          exact: s.hit.exact === true,
        }
      : null;
  return {
    five_hour,
    seven_day,
    gateway: parseGateway(s, now),
    weekly_rule,
    stop_all: s.stop_all === true,
    updated_at: s.updated_at || null,
    by: s.by || null,
    ...(hit ? { hit } : {}),
  };
}
/** Gateway: ceiling and threshold from Tyoma's input (s.gateway), spend from s.gateway_spend (meta row team_gateway; not from this state).
 *  Last month's spend does not count: the counter reset. No spend (never read) — pct = null, the stop does not turn on. */
export function parseGateway(s, now = Date.now()) {
  const cap = Number(s?.gateway?.cap_usd),
    thr = Number(s?.gateway?.stop_pct);
  const cap_usd = Number.isFinite(cap) && cap > 0 && cap <= 100_000 ? cap : GATEWAY.capUsd;
  const stop_pct = Number.isFinite(thr) && thr >= 0 && thr <= 100 ? thr : LIMIT.stopPct;
  // an already parsed state (readLimit → limitStop) carries the spend in the gateway itself: it is not read from the database a second time
  const again = s?.gateway_spend === undefined && Number.isFinite(s?.gateway?.spend_usd);
  const spend = again
    ? {
        usd: s.gateway.spend_usd,
        month: monthKey(now),
        fetched_at: s.gateway.fetched_at ?? null,
        checked_at: s.gateway.checked_at ?? null,
        error: s.gateway.error ?? null,
      }
    : parseSpend(s?.gateway_spend);
  const current = spend && spend.usd !== null && spend.month === monthKey(now);
  const spend_usd = current ? spend.usd : spend && spend.month !== null && spend.month !== monthKey(now) ? 0 : null;
  const pct = spend_usd === null ? null : (spend_usd / cap_usd) * 100; // no rounding: 14.99 $ of 20 is not 75 % yet
  return {
    cap_usd,
    stop_pct,
    spend_usd,
    pct,
    resets_at: nextMonthStart(now),
    fetched_at: spend?.fetched_at ?? null,
    checked_at: spend?.checked_at ?? null,
    error: spend?.error ?? null,
  };
}

/** Are runs stopped now: null — running; otherwise { reason: five_hour | seven_day | all, resets_at (ms, or null — until lifted by hand) }.
 *  Windows with a passed reset do not count; two windows over the threshold — stopped until the later reset. */
export function limitStop(state, now = Date.now()) {
  const s = parseLimit(state, now);
  if (s.stop_all) return { reason: "all", resets_at: null };
  let out = null;
  for (const id of Object.keys(LIMIT.windows)) {
    const w = s[id];
    if (w && w.resets_at > now && w.pct >= w.stop_pct && (!out || w.resets_at > out.resets_at))
      out = {
        reason: id,
        resets_at: w.resets_at,
        stop_pct: w.stop_pct,
        ...(w.src === "session" ? { hit: true } : {}),
        ...(w.probe ? { probe: true } : {}),
      };
  }
  const g = s.gateway;
  if (g && g.pct !== null && g.pct >= g.stop_pct && (!out || g.resets_at > out.resets_at))
    out = {
      reason: "gateway",
      resets_at: g.resets_at,
      stop_pct: g.stop_pct,
      spend_usd: g.spend_usd,
      cap_usd: g.cap_usd,
    };
  return out;
}

// { error, params } is a refusal with a code (shared/refusal.mjs): the edge puts the phrase in.
/** Tyoma's input → a new state or { error }. A field not passed stays as before; an empty percentage removes the window. */
export function applyLimit(prev, input = {}, now = Date.now(), by = null) {
  const s = parseLimit(prev, now),
    out = {
      five_hour: s.five_hour,
      seven_day: s.seven_day.known ? s.seven_day : { ...s.seven_day, unknown: true },
      gateway: { cap_usd: s.gateway.cap_usd, stop_pct: s.gateway.stop_pct },
      weekly_rule: s.weekly_rule,
      stop_all: s.stop_all,
      ...(s.hit ? { hit: s.hit } : {}),
    };
  if ("gateway_cap_usd" in input || "gateway_stop_pct" in input) {
    const cap =
      "gateway_cap_usd" in input ? Number(String(input.gateway_cap_usd).replace(",", ".")) : out.gateway.cap_usd;
    const thr = "gateway_stop_pct" in input ? pctOf(input.gateway_stop_pct) : out.gateway.stop_pct;
    if (!Number.isFinite(cap) || cap <= 0 || cap > 100_000) return refuse("limit.gateway_cap_invalid");
    if (thr === null || Number.isNaN(thr)) return refuse("limit.gateway_stop_pct_invalid");
    out.gateway = { cap_usd: Math.round(cap * 100) / 100, stop_pct: thr };
  }
  if ("seven_day_weekday" in input || "seven_day_time" in input) {
    out.weekly_rule = {
      weekday: Number(input.seven_day_weekday ?? s.weekly_rule.weekday),
      time: String(input.seven_day_time ?? s.weekly_rule.time),
    };
    if (
      !Number.isInteger(out.weekly_rule.weekday) ||
      out.weekly_rule.weekday < 0 ||
      out.weekly_rule.weekday > 6 ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(out.weekly_rule.time)
    )
      return refuse("limit.weekly_rule_invalid");
  }
  const status = input.src === "status";
  for (const [id, w] of Object.entries(LIMIT.windows)) {
    // the window's name is part of the phrase, so each window has a code of its own
    const five = id === "five_hour";
    if (!(id in input) && !(`${id}_resets` in input) && !(`${id}_stop_pct` in input)) continue;
    const pct = pctOf(input[id]),
      stop_pct = pctOf(input[`${id}_stop_pct`] ?? s[id]?.stop_pct ?? LIMIT.stopPct),
      at = id === "seven_day" ? nextWeeklyReset(now, out.weekly_rule) : msOf(input[`${id}_resets`]);
    if (Number.isNaN(pct)) return refuse(five ? "limit.five_hour_pct_invalid" : "limit.seven_day_pct_invalid");
    if (Number.isNaN(stop_pct))
      return refuse(five ? "limit.five_hour_stop_pct_invalid" : "limit.seven_day_stop_pct_invalid");
    // an empty weekly percentage means "spend unknown": threshold and reset stay, no number is made up
    if (pct === null && id === "seven_day") {
      out[id] = { pct: 0, stop_pct, resets_at: at, unknown: true };
      continue;
    }
    // there is no 5-hour window but it has its own threshold: the threshold is kept in a window without a reset (resets_at 0) — otherwise the first read would return 75 %
    if (pct === null || (id === "five_hour" && pct === 0 && at === null)) {
      out[id] = id === "five_hour" && stop_pct !== LIMIT.stopPct ? { pct: 0, stop_pct, resets_at: 0 } : null;
      continue;
    }
    if (at === null || Number.isNaN(at))
      return refuse(five ? "limit.five_hour_reset_required" : "limit.seven_day_reset_required");
    if (at <= now) return refuse(five ? "limit.five_hour_reset_passed" : "limit.seven_day_reset_passed");
    if (id === "five_hour" && at - now > w.maxMs + 60_000) return refuse("limit.five_hour_reset_too_far");
    // when and by whom the number was written: the form sends both windows on any edit, so the mark changes only together with the number
    const was = s[id],
      live = was && was.resets_at > now && (id !== "seven_day" || was.known);
    if (status) {
      // a status line read: within the same window (resets match within STATUS_SAME_MS) a smaller number is stale, the previous one stays
      if (live && Math.abs(was.resets_at - at) <= STATUS_SAME_MS && was.pct > pct) continue;
      out[id] = { pct, stop_pct, resets_at: at, at: now, src: "status" };
      continue;
    }
    out[id] = { pct, stop_pct, resets_at: at, ...(live && was.pct === pct ? origin(was) : { at: now, src: "manual" }) };
  }
  if ("stop_all" in input) out.stop_all = input.stop_all === true || input.stop_all === "1" || input.stop_all === "on";
  return { state: { ...out, updated_at: new Date(now).toISOString(), by } };
}

/** Hours and minutes "5pm", "4:30am", "17:00" → { hh, mm } or null. */
const clock = (h, m, ap) => {
  let hh = Number(h);
  const mm = m ? Number(m) : 0;
  if (ap) {
    if (hh < 1 || hh > 12) return null;
    hh = (hh % 12) + (/p/i.test(ap) ? 12 : 0);
  }
  return hh <= 23 && mm <= 59 ? { hh, mm } : null;
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const partsIn = (tz, ms) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
const utcIn = (tz, year, month, day, hour, minute) => {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = partsIn(tz, guess);
    guess += wanted - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return guess;
};
/**
 * Claude Code's error text about an exhausted limit → { window: five_hour | seven_day | null, resets_at: ms | null }.
 * Sample (Claude Code 2.1.339): "You've hit your 5-hour limit · resets 5pm (Europe/Vienna)"; with a date — "resets Dec 15, 4am (…)".
 * The format is not a contract: what is not parsed is null, and applyHit decides (a short stop with a retry probe), not a guess.
 */
export function parseHit(message, now = Date.now()) {
  const text = String(message || "");
  const window = /5[\s-]?hour|session limit/i.test(text)
    ? "five_hour"
    : /week|7[\s-]?day/i.test(text)
      ? "seven_day"
      : null;
  const m =
    /resets?\s+(?:at\s+)?(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)+|UTC)\)/i.exec(
      text,
    );
  if (!m) return { window, resets_at: null };
  const t = clock(m[3], m[4], m[5]),
    month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : 0;
  if (!t || (m[1] && !month)) return { window, resets_at: null };
  try {
    const p = partsIn(m[6], now);
    let at = month
      ? utcIn(m[6], +p.year, month, +m[2], t.hh, t.mm)
      : utcIn(m[6], +p.year, +p.month, +p.day, t.hh, t.mm);
    if (at <= now)
      at = month
        ? utcIn(m[6], +p.year + 1, month, +m[2], t.hh, t.mm)
        : utcIn(m[6], +p.year, +p.month, +p.day + 1, t.hh, t.mm);
    return { window, resets_at: Number.isFinite(at) ? at : null };
  } catch {
    return { window, resets_at: null };
  } // unknown zone
}

// { error, params } is a refusal with a code (shared/refusal.mjs).
/**
 * A session hit the limit (StopFailure hook, error = rate_limit) → a new state: the window at 100 % until the reset.
 * A reset from the text is accepted only if it is within the window length; otherwise the week stops until its own reset (stored or by
 * the weekly rule), a running 5-hour window — until its own, and a 5-hour window without a known reset (and an unrecognised window) — LIMIT.probeMs marked probe.
 * The signal only stops: it cannot lift the stop or lower the percentage. → { state } or { error }.
 */
export function applyHit(prev, input = {}, now = Date.now(), by = null) {
  if (input.error !== "rate_limit") return refuse("limit.only_rate_limit");
  const s = parseLimit(prev, now),
    parsed = parseHit(input.message, now);
  const id = parsed.window || "five_hour",
    w = LIMIT.windows[id];
  const exact =
    parsed.window !== null &&
    parsed.resets_at !== null &&
    parsed.resets_at > now &&
    parsed.resets_at - now <= w.maxMs + 60_000;
  // the reset was not parsed: for the week it is always known (stored window or the weekly rule), for the 5-hour window only if the window is already
  // running (Tyoma's input or an earlier exact signal); otherwise a probe
  const was = s[id],
    standing = !!was && was.resets_at > now && !was.probe;
  const probe = !exact && id === "five_hour" && !standing;
  const resets_at = exact ? parsed.resets_at : probe ? now + LIMIT.probeMs : was.resets_at;
  const out = {
    five_hour: s.five_hour,
    seven_day: s.seven_day.known ? s.seven_day : { ...s.seven_day, unknown: true },
    gateway: { cap_usd: s.gateway.cap_usd, stop_pct: s.gateway.stop_pct },
    weekly_rule: s.weekly_rule,
    stop_all: s.stop_all,
  };
  out[id] = {
    pct: 100,
    stop_pct: was?.stop_pct ?? LIMIT.stopPct,
    resets_at,
    at: now,
    src: "session",
    ...(probe ? { probe: true } : {}),
  };
  return {
    state: {
      ...out,
      updated_at: s.updated_at,
      by: s.by,
      hit: { at: new Date(now).toISOString(), by, window: id, exact },
    },
  };
}

export async function readLimit(env) {
  if (!env?.DB) return parseLimit(null);
  const [row, gateway_spend] = await Promise.all([
    env.DB.prepare("SELECT v FROM meta WHERE k = ?")
      .bind(LIMIT.key)
      .first()
      .catch(() => null),
    readSpend(env),
  ]);
  let saved = {};
  try {
    saved = JSON.parse(row?.v ?? "{}") || {};
  } catch {
    saved = {};
  }
  return parseLimit({ ...saved, gateway_spend }, Date.now());
}
/** The stop now from the database (null — running). A read error means running: the stop must not break the board. */
export async function stopNow(env, now = Date.now()) {
  return limitStop(await readLimit(env).catch(() => null), now);
}

const viennaTime = (ms) =>
  dateFormat({
    timeZone: TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(ms);
/** A note about the stop for information (not a task for Tyoma): one per window and reset time (ref — a repeat makes no duplicates). */
export function ownerStopTask(stop) {
  const pct = stop.stop_pct ?? LIMIT.stopPct,
    week = stop.reason === "seven_day";
  const what =
    stop.reason === "all"
      ? say("limit.stop_all")
      : stop.reason === "gateway"
        ? say("limit.stop_gateway", {
            stop_pct: pct,
            spend_usd: stop.spend_usd ?? "?",
            cap_usd: stop.cap_usd ?? GATEWAY.capUsd,
          })
        : stop.hit
          ? say(week ? "limit.stop_hit_seven_day" : "limit.stop_hit_five_hour")
          : say(week ? "limit.stop_seven_day" : "limit.stop_five_hour", { stop_pct: pct });
  const when = stop.probe
    ? say("limit.stop_probe", { at: viennaTime(stop.resets_at) })
    : stop.resets_at
      ? say(stop.reason === "gateway" ? "limit.stop_gateway_reset" : "limit.stop_reset", {
          at: viennaTime(stop.resets_at),
        })
      : say("limit.stop_manual");
  return {
    board: "admin",
    kind: "note",
    actor_id: "admin",
    author: say("limit.note_stop_author"),
    // a probe is extended every hour until the limit lets go: one note per day, not per probe
    ref: stop.probe
      ? `limit-stop:${stop.reason}:probe:${new Date(stop.resets_at).toISOString().slice(0, 10)}`
      : `limit-stop:${stop.reason}:${stop.resets_at ?? "manual"}`,
    text: say("limit.note_stop", { what, when }),
  };
}
export async function postStopTask(env, stop) {
  if (!stop || !env?.DB) return null;
  const r = await createNote(env, ownerStopTask(stop), { ip: "", ua: "", country: null, voter: "system:limit" }).catch(
    () => null,
  );
  return r?.body?.note ?? null;
}

/** HTTP: GET /api/limit — state and stop; POST /api/limit — Tyoma's input (Pages lets only the owner in, the team_limit command). */
export async function handleLimit(request, env, json, action = "") {
  const now = Date.now();
  if (action === "hit") {
    // POST /api/limit/hit — the StopFailure hook signal from a role ({ error: "rate_limit", message, by }); Pages lets roles and the owner in
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = (await request.json().catch(() => null)) || {};
    const r = applyHit(
      await readLimit(env),
      { error: body.error, message: String(body.message || "").slice(0, 300) },
      now,
      String(body.by || "").slice(0, 60) || null,
    );
    if (r.error) return json(refuse(r.error, r.params), 400);
    await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2")
      .bind(LIMIT.key, JSON.stringify(r.state))
      .run();
    await postStopTask(env, limitStop(r.state, now));
    return json({ ok: true }); // for a role — without window, percentage and time: it has nothing to think about
  }
  if (action) return json({ error: "not found" }, 404);
  if (request.method === "GET") {
    const s = await readLimit(env);
    return json({ ...s, stop: limitStop(s, now), stop_pct: LIMIT.stopPct });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = (await request.json().catch(() => null)) || {};
  const prev = await readLimit(env);
  const r = applyLimit(prev, body, now, String(body.by || "admin").slice(0, 60));
  if (r.error) return json(refuse(r.error, r.params), 400);
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2")
    .bind(LIMIT.key, JSON.stringify(r.state))
    .run();
  const stop = limitStop(r.state, now);
  const task = await postStopTask(env, stop);
  return json({ ...r.state, stop, stop_pct: LIMIT.stopPct, stop_note: task });
}
