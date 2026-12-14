// Стоп по лимиту плана Claude (№345; слова Тёмы 01.12.2026: «если мы уже истратили 75% лимита неважно какого … то всё стоп баста,
// остальное спокойно все тратим», «чтобы агент не думал об этих лимитах … было сделано в коде»).
// Процент сервер сам прочитать не может: официально он есть только внутри сессии Claude Code (rate_limits строки состояния), серверного
// API нет (разбор — №340, docs/ADMIN.md «Стоп запусков»). Поэтому его вводит Тёма в админке: процент 5-часового и недельного окна с
// временем сброса, или «отключить всех». Решает код: при ≥ LIMIT.stopPct хотя бы одного окна (или «отключить всех») будильник никого
// не будит (wake.mjs → dispatch), catchup отвечает роли коротким отказом (board.mjs), Тёме — одна задача со временем сброса.
// Окно, чьё время сброса прошло, не считается (как в Claude Code): работа продолжается сама, без второго ввода.
// Третья строка (№454): расход Cloudflare AI Gateway за календарный месяц (gateway.mjs, раз в час из GraphQL) против потолка в долларах;
// потолок (по умолчанию 20 $) и порог (75 %) задаёт Тёма на странице; счётчик сам обнуляется с началом месяца (UTC).
// Сигнал «упёрлись» (№345, слова Тёмы 08.12.2026: «через код это должно работать»): процент до лимита сессия роли без экрана не видит
// (строка состояния с rate_limits рисуется только в терминале), но сам отказ видит — хук StopFailure с error = rate_limit
// (scripts/usage-hook.mjs → команда session_fail → POST /api/limit/hit). Тогда окно ставится на 100 % до сброса из текста ошибки;
// сброс не разобран — на LIMIT.probeMs: следующая разбуженная роль либо работает, либо снова упрётся и продлит стоп.
// Точный процент (слова Тёмы 08.12.2026: «да давай»): его знает только Claude Code в терминале — поле rate_limits строки состояния.
// scripts/limit-status.mjs на компьютере Тёмы шлёт его той же формой, что и страница (src = status): число моложе ручного ввода, а
// в пределах одного окна не понижается — расход внутри окна только растёт, меньшее число значит устаревшее чтение.
// Агентам ничего из этого не видно: команда реестра — scope admin, в ответах ролей процента нет, в отказе — ни слова о лимите.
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
  /** На сколько стоим, когда сессия упёрлась, а время сброса из текста ошибки не разобрано: потом одна роль пробует снова. */
  probeMs: 3_600_000,
};
const DEFAULT_WEEKLY_RULE = { weekday: 2, time: "04:00" };
/** Два чтения относятся к одному окну, если их сбросы расходятся не больше чем на столько (секунды у Claude Code, минуты у правила недели). */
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

/** Сохранённое состояние → { five_hour: {pct, resets_at}|null, seven_day: …, stop_all, updated_at, by }. Битое — как пустое. */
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
/** Откуда число окна: at — когда записано (мс), src — manual (ввод Тёмы), status (строка состояния Claude Code в терминале) или
 *  session (сессия упёрлась), probe — время сброса не разобрано. */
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
  // known: число недели введено или пришло от сессии в текущем окне; после сброса и при пустом вводе расход не 0, а неизвестен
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
/** Шлюз: потолок и порог — из ввода Тёмы (s.gateway), расход — из s.gateway_spend (строка meta team_gateway; не из этого состояния).
 *  Расход прошлого месяца не считается: счётчик сбросился. Расхода нет (ни разу не прочитан) — pct = null, стоп не включается. */
export function parseGateway(s, now = Date.now()) {
  const cap = Number(s?.gateway?.cap_usd),
    thr = Number(s?.gateway?.stop_pct);
  const cap_usd = Number.isFinite(cap) && cap > 0 && cap <= 100_000 ? cap : GATEWAY.capUsd;
  const stop_pct = Number.isFinite(thr) && thr >= 0 && thr <= 100 ? thr : LIMIT.stopPct;
  // уже разобранное состояние (readLimit → limitStop) расход несёт в самом шлюзе: второй раз его из базы не читают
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
  const pct = spend_usd === null ? null : (spend_usd / cap_usd) * 100; // без округления: 14,99 $ из 20 — ещё не 75 %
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

/** Стоят ли запуски сейчас: null — работают; иначе { reason: five_hour | seven_day | all, resets_at (мс или null — до снятия руками) }.
 *  Окна с прошедшим сбросом не считаются; два окна за порогом — стоим до позднего сброса. */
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
/** Ввод Тёмы → новое состояние или { error }. Не переданное поле остаётся прежним; пустой процент — окно убрано. */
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
    // пустой процент недели — «расход неизвестен»: порог и сброс остаются, число не выдумывается
    if (pct === null && id === "seven_day") {
      out[id] = { pct: 0, stop_pct, resets_at: at, unknown: true };
      continue;
    }
    // окна 5 часов нет, а порог свой: порог хранится в окне без сброса (resets_at 0) — иначе первое же чтение вернуло бы 75 %
    if (pct === null || (id === "five_hour" && pct === 0 && at === null)) {
      out[id] = id === "five_hour" && stop_pct !== LIMIT.stopPct ? { pct: 0, stop_pct, resets_at: 0 } : null;
      continue;
    }
    if (at === null || Number.isNaN(at))
      return refuse(five ? "limit.five_hour_reset_required" : "limit.seven_day_reset_required");
    if (at <= now) return refuse(five ? "limit.five_hour_reset_passed" : "limit.seven_day_reset_passed");
    if (id === "five_hour" && at - now > w.maxMs + 60_000) return refuse("limit.five_hour_reset_too_far");
    // когда и кем записано число: форма шлёт оба окна при любой правке, поэтому отметка меняется только вместе с числом
    const was = s[id],
      live = was && was.resets_at > now && (id !== "seven_day" || was.known);
    if (status) {
      // чтение строки состояния: в том же окне (сброс совпал до STATUS_SAME_MS) меньшее число — устаревшее, прежнее остаётся
      if (live && Math.abs(was.resets_at - at) <= STATUS_SAME_MS && was.pct > pct) continue;
      out[id] = { pct, stop_pct, resets_at: at, at: now, src: "status" };
      continue;
    }
    out[id] = { pct, stop_pct, resets_at: at, ...(live && was.pct === pct ? origin(was) : { at: now, src: "manual" }) };
  }
  if ("stop_all" in input) out.stop_all = input.stop_all === true || input.stop_all === "1" || input.stop_all === "on";
  return { state: { ...out, updated_at: new Date(now).toISOString(), by } };
}

/** Часы и минуты «5pm», «4:30am», «17:00» → { hh, mm } или null. */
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
 * Текст ошибки Claude Code об исчерпанном лимите → { window: five_hour | seven_day | null, resets_at: мс | null }.
 * Образец (Claude Code 2.1.339, 08.12.2026): «You've hit your 5-hour limit · resets 5pm (Europe/Vienna)»; с датой — «resets Dec 15, 4am (…)».
 * Формат — не контракт: что не разобрано, то null, и решает applyHit (короткий стоп с повторной пробой), а не догадка.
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
  } // незнакомая зона
}

// { error, params } is a refusal with a code (shared/refusal.mjs).
/**
 * Сессия упёрлась в лимит (хук StopFailure, error = rate_limit) → новое состояние: окно на 100 % до сброса.
 * Сброс из текста принимается, только если он в пределах длины окна; иначе неделя стоит до своего сброса (сохранённого или по
 * правилу Тёмы), идущее окно 5 часов — до своего, а окно 5 часов без известного сброса (и неузнанное окно) — LIMIT.probeMs с пометкой probe.
 * Сигнал только останавливает: снять стоп или понизить процент им нельзя. → { state } или { error }.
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
  // сброс не разобран: у недели он известен всегда (сохранённое окно или правило Тёмы), у окна 5 часов — только если окно уже
  // идёт (ввод Тёмы или прежний точный сигнал); иначе проба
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
/** Стоп сейчас по базе (null — работают). Ошибка чтения — работают: стоп не должен ронять доску. */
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
/** Заметка о стопе для сведения (не задача Тёме, №549): одна на окно и время сброса (ref — повтор не плодит дубли). */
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
    // проба продлевается каждый час, пока лимит не отпустит: заметка — одна на день, а не на каждую пробу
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

/** HTTP: GET /api/limit — состояние и стоп; POST /api/limit — ввод Тёмы (Pages пускает сюда только владельца, команда team_limit). */
export async function handleLimit(request, env, json, action = "") {
  const now = Date.now();
  if (action === "hit") {
    // POST /api/limit/hit — сигнал хука StopFailure от роли ({ error: "rate_limit", message, by }); Pages пускает сюда роли и владельца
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
    return json({ ok: true }); // роли — без окна, процента и времени: ей не о чем думать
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
