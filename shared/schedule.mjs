// Publish time of a channel post: the optional publish_at of post_own, post_approve and post_text. Input is a Vienna date and
// time ("2026-12-20T18:00" or "2026-12-20 18:00", seconds allowed) or one with an explicit zone ("…Z", "…+01:00"); stored and
// returned in UTC (ISO). One parser for the go worker and tests; Vienna is named only in shared/i18n.mjs (TIME_ZONE).
import { TIME_ZONE, dateFormat } from "./i18n.mjs";
import { viennaDay } from "./days.mjs";
import { refuse } from "./refusal.mjs";

/** How many days ahead a publish time may be set: a year of posts. Telegram itself queues up to 367 days ahead, and the userbot
 *  places a post in the channel's scheduled messages up to 365 days ahead (minion2, core/nativesched.py: HORIZON_SEC). */
export const PUBLISH_AHEAD_DAYS = 365;
/** Edit window of an approved scheduled post (post_text): while MORE than this is left before publish_at the text can be edited
 *  (the post goes back to pending); at this mark or later — refused. */
export const EDIT_WINDOW_MS = 10 * 60_000;
/** Minimum lead time of a personal text post (kind = text): "yes" needs a publish_at at least this far from "now" (exactly this is allowed),
 *  so there is always a window to edit the post before it goes out. Posts about videos and polls do not need it. */
export const OWN_LEAD_MS = 2 * 3_600_000;
const DAY_MS = 86_400_000;
const WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const ZONED = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * Vienna wall-clock time → instant (ms). Clocks change: in autumn the same hour happens twice — the first is taken; in spring
 * the hour does not exist — null.
 * @param {number[]} p year, month, day, hours, minutes, seconds
 * @returns {number | null}
 */
function viennaToMs(p) {
  const [y, mo, d, h, mi, s] = p;
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const shown = dateFormat(
    {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    },
    "en",
  );
  // Vienna is UTC+2 in summer and UTC+1 in winter: try +2 first (the earlier instant), then +1; the one showing the same clock wins
  for (const offset of [2, 1]) {
    const ms = wall - offset * 3_600_000;
    const got = Object.fromEntries(shown.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
    if (got.year === y && got.month === mo && got.day === d && got.hour === h && got.minute === mi && got.second === s)
      return ms;
  }
  return null;
}

/**
 * Parse publish_at. Empty (no field, null, empty string) — no timed publish: { at: null }. Otherwise { at } — an instant in UTC
 * (ISO), or a coded refusal (shared/refusal.mjs): not a date, not later than "now" (strictly), more than PUBLISH_AHEAD_DAYS days
 * ahead (exactly that many is allowed).
 * @param {unknown} value
 * @param {number} now the "now" instant, ms
 * @returns {{ at: string | null } | { error: string, params: Record<string, string | number> }}
 */
export function parsePublishAt(value, now) {
  if (value == null || value === "") return { at: null };
  if (typeof value !== "string") return refuse("posts.publish_at_invalid");
  const text = value.trim();
  let ms = NaN;
  const wall = WALL.exec(text);
  if (wall) {
    const p = wall.slice(1).map((x) => Number(x || 0));
    const back = new Date(Date.UTC(p[0], p[1] - 1, p[2], p[3], p[4], p[5]));
    // November 31 or hour 25: Date.UTC rolls them over, but we need a refusal
    if (
      back.getUTCMonth() !== p[1] - 1 ||
      back.getUTCDate() !== p[2] ||
      back.getUTCHours() !== p[3] ||
      p[4] > 59 ||
      p[5] > 59
    )
      return refuse("posts.publish_at_invalid");
    const found = viennaToMs(p);
    if (found === null) return refuse("posts.publish_at_gap", { time: text });
    ms = found;
  } else if (ZONED.test(text)) ms = Date.parse(text);
  if (!Number.isFinite(ms)) return refuse("posts.publish_at_invalid");
  if (ms < now) return refuse("posts.publish_at_past");
  if (ms > now + PUBLISH_AHEAD_DAYS * DAY_MS)
    return refuse("posts.publish_at_far", {
      days: PUBLISH_AHEAD_DAYS,
      until: viennaDay(now + PUBLISH_AHEAD_DAYS * DAY_MS),
    });
  return { at: new Date(ms).toISOString() };
}

/** Weekdays (1 — Mon … 7 — Sun) of video post slots: Mon and Thu; other days are for personal posts. */
export const VIDEO_SLOT_WEEKDAYS = [1, 4];

/** Weekday of an ISO day ("2026-12-17" → 4, Thu): 1 — Mon … 7 — Sun. @param {string} day */
export function weekdayOf(day) {
  const n = new Date(`${day}T12:00:00Z`).getUTCDay();
  return n === 0 ? 7 : n;
}

/** Is the publish day taken by a video post slot (Mon or Thu)? @param {string} day "2026-12-17" — a Vienna day */
export const isVideoSlotDay = (day) => VIDEO_SLOT_WEEKDAYS.includes(weekdayOf(day));

/** Weekday name of an ISO day in the default language ("2026-12-17" → «четверг»). @param {string} day */
export const weekdayName = (day) =>
  dateFormat({ weekday: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
