// Autopost publishing slots — one rule for the social worker (it arranges the queue) and the admin (it shows the week and the
// "next slot"): weekdays and a window in Vienna hours, one video per slot, newest files first.
// Also the only conversion "wall-clock time in a zone → instant": the offset is found for the date itself, DST included.

import { TIME_ZONE } from "./i18n.mjs";
import { refuse } from "./refusal.mjs";

export const SLOT_TZ = TIME_ZONE;
/** Default schedule: Monday and Thursday, 17:00–19:00 Vienna time. Changed in the admin, stored by the social worker. */
export const DEFAULT_SCHEDULE = Object.freeze({ days: Object.freeze([1, 4]), from: "17:00", to: "19:00" });

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const pad = (n) => String(n).padStart(2, "0");
const minutes = (hm) => {
  const m = String(hm).match(HM);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Date and time of instant ms on the clock of zone tz: { y, mo, d, h, mi, wd (0 — Sun) }. */
export function zonedParts(ms, tz = SLOT_TZ) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: WEEKDAYS.indexOf(p.weekday) };
}

/** Instant (ms) for a wall-clock time in zone tz. */
export function zonedMs(tz, y, mo, d, h = 0, mi = 0) {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(t, tz);
    t -= Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - want;
  }
  return t;
}

/** Schedule from a form or JSON: { ok, value: { days, from, to } } or { ok: false, error, params } — a coded refusal (shared/refusal.mjs). */
export function parseSchedule(input = {}) {
  const raw = Array.isArray(input.days) ? input.days : String(input.days ?? "").split(/[\s,]+/);
  const days = [...new Set(raw.filter((d) => d !== "" && d != null).map(Number))].sort((a, b) => a - b);
  if (!days.length) return { ok: false, ...refuse("slots.days_required") };
  if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return { ok: false, ...refuse("slots.days_invalid") };
  const from = minutes(input.from),
    to = minutes(input.to);
  if (from == null || to == null) return { ok: false, ...refuse("slots.time_invalid") };
  if (to <= from) return { ok: false, ...refuse("slots.end_before_start") };
  return {
    ok: true,
    value: {
      days,
      from: `${pad(Math.floor(from / 60))}:${pad(from % 60)}`,
      to: `${pad(Math.floor(to / 60))}:${pad(to % 60)}`,
    },
  };
}

/** The next `count` slots not yet over at `now`: [{ from, to }] in ms. A slot in progress comes first. */
export function upcomingSlots(schedule, now = Date.now(), count = 1, tz = SLOT_TZ) {
  const from = minutes(schedule.from),
    to = minutes(schedule.to),
    today = zonedParts(now, tz),
    out = [];
  for (let i = 0; out.length < count && i < 7 * (count + 1); i++) {
    const day = new Date(Date.UTC(today.y, today.mo - 1, today.d + i));
    if (!schedule.days.includes(day.getUTCDay())) continue;
    const at = (m) =>
      zonedMs(tz, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(m / 60), m % 60);
    if (at(to) > now) out.push({ from: at(from), to: at(to) });
  }
  return out;
}

/** Start of the next slot (ISO); a slot in progress comes first. One rule for Drive pickup and the «Поставить публикацию» form. */
export function nextSlotStart(schedule, now = Date.now(), tz = SLOT_TZ) {
  const next = upcomingSlots(schedule, now, 1, tz)[0];
  return next ? new Date(next.from).toISOString() : null;
}

const isOpen = (x) => x.status === "copying" || x.status === "ready";
const isAuto = (x) => x.source === "drive";
/** The video has gone out to the networks (or is going): its slot is taken, a second video cannot take the same slot. */
const isOut = (x) => x.status === "publishing" || x.status === "published";

/**
 * Place videos that arrived from Drive on their own (source: "drive") into slots: one video per slot, the newest file (file_at)
 * into the nearest one. A slot is taken if it holds a video with a manually chosen time or a video that has gone or is going
 * out. Returns the queue with new `at` values; other entries are left untouched.
 */
export function planSlots(items = [], schedule = DEFAULT_SCHEDULE, now = Date.now(), tz = SLOT_TZ) {
  const auto = items
    .filter((x) => isOpen(x) && isAuto(x))
    .sort((a, b) => String(b.file_at).localeCompare(String(a.file_at)) || String(a.id).localeCompare(String(b.id)));
  if (!auto.length) return items;
  const taken = items.filter((x) => (isOpen(x) && !isAuto(x)) || isOut(x)).map((x) => Date.parse(x.at));
  const free = upcomingSlots(schedule, now, auto.length + taken.length, tz).filter(
    (s) => !taken.some((t) => t >= s.from && t < s.to),
  );
  const at = new Map(auto.map((x, i) => [x.id, new Date(free[i].from).toISOString()]));
  return items.map((x) => (at.has(x.id) ? { ...x, at: at.get(x.id) } : x));
}
