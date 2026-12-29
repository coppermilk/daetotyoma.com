// Calendar days as "YYYY-MM-DD": a moment as a Vienna day, and a day plus n days. Do not write these two again elsewhere
// (tests/days.test.mjs lists the copies still left); the zone itself is named only in shared/i18n.mjs (TIME_ZONE).
import { isoDay } from "./i18n.mjs";

const DAY_MS = 86_400_000;

/** The day in Vienna at this moment: ms since the epoch, an ISO time or a Date. @param {number | string | Date} moment */
export const viennaDay = (moment) => isoDay(new Date(moment));

/** Midnight UTC of a day, ms: a neutral base for calendar arithmetic, no time zone in it. @param {string} day */
const utcMs = (day) => {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year, month - 1, date);
};

/** A day plus n days (n may be negative). @param {string} day @param {number} n */
export const addDays = (day, n) => new Date(utcMs(day) + n * DAY_MS).toISOString().slice(0, 10);
