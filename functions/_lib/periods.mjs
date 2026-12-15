// Один словарь периодов на всю админку (план упрощения, шаг 4: переключатели периода были разные): страница выбирает, какие
// периоды ей нужны, а слова и вид у всех одни — «сегодня · 7 дней · 30 дней · 90 дней · год · 2 года · всё время».
// Модуль без зависимостей: его читают и страницы (через ui.mjs), и модели, которые грузит реестр команд.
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
