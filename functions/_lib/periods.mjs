// One period dictionary for the whole admin: a page picks which periods it needs, and the words and look are the same for all —
// today · 7 days · 30 days · 90 days · year · 2 years · all time.
// A module without dependencies: both pages (through ui.mjs) and the models the command registry loads read it.
// The words are phrases of shared/phrases/<language>/admin/periods.mjs: a name is read in the language of the request each
// time it is asked for, so lists built once at import (PERIODS, LOG_DAYS, …) still speak the language of each page.
import { t } from "../../shared/phrases/admin.mjs";

const KEYS = {
  1: "periods.today",
  7: "periods.days7",
  30: "periods.days30",
  90: "periods.days90",
  365: "periods.year",
  730: "periods.years2",
  3660: "periods.allTime",
};
/** Names of periods by the number of days. @type {Record<number, string>} */
export const PERIOD_NAMES = Object.defineProperties(
  {},
  Object.fromEntries(Object.entries(KEYS).map(([n, key]) => [n, { get: () => t(key), enumerable: true }])),
);
/**
 * Periods for a switch: [[days, name]], the name read when it is asked for.
 * @param {number[]} days
 * @returns {Array<[number, string]>}
 */
export const periodList = (days) =>
  days.map((n) => {
    /** @type {[number, string]} */
    const pair = [n, ""];
    return Object.defineProperty(pair, 1, { get: () => PERIOD_NAMES[n], enumerable: true });
  });
