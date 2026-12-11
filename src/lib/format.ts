/** Форматы чисел — из единого источника истины (shared/metrics.mjs): fmtStat — «6,6 млн», «31 тыс.» (честное округление) для цифр
 *  аудитории; formatViews — «537,6 тыс.» с одной десятой для подписей просмотров у роликов. */
export {
  fmtStat,
  fmtStatEn,
  fmtStatDe,
  pluralRu,
  fmtPercent,
  fmtPercentEn,
  fmtViews as formatViews,
} from "../../shared/metrics.mjs";
import { DEFAULT_LOCALE, fmtDay, fmtMonthYear } from "../../shared/i18n.mjs";

/**
 * Dates on the pages are calendar days in UTC — the zone of the machine that builds the site, as it always was: a sketch
 * published late in the evening keeps the date the page showed before. Moving the pages to the site's own zone
 * (TIME_ZONE) would change those dates and is a decision of its own, not a part of moving words into catalogs.
 */
const PAGE_ZONE = "UTC";

/** Из строки источника «… снято 17.11.2026» → «ноябрь 2026» для кикера «Кто смотрит». */
export function statsMonth(source: string): string {
  const m = source.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  if (!m) return "";
  return fmtMonthYear(new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, 1)), DEFAULT_LOCALE, PAGE_ZONE);
}

/** ISO-дата → «5 ноября 2026». */
export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return fmtDay(d, DEFAULT_LOCALE, PAGE_ZONE);
}
