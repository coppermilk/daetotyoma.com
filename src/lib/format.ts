/** Форматы чисел — из единого источника истины (shared/metrics.mjs): fmtStat — «6,6 млн», «31 тыс.» (честное округление) для цифр
 *  аудитории; formatViews — «537,6 тыс.» с одной десятой для подписей просмотров у роликов. */
export { fmtStat, fmtPercent, fmtViews as formatViews } from "../../shared/metrics.mjs";
import { DEFAULT_LOCALE, fmtDay, fmtList, fmtMonthYear, type Locale } from "../../shared/i18n.mjs";
import { phrases, fill } from "../i18n";

/**
 * Dates on the pages are calendar days in UTC — the zone of the machine that builds the site, as it always was: a sketch
 * published late in the evening keeps the date the page showed before. Moving the pages to the site's own zone
 * (TIME_ZONE) would change those dates and is a decision of its own, not a part of moving words into catalogs.
 */
const PAGE_ZONE = "UTC";

/** A language other than the default one: its words for a day and a list live in its `kit` catalog. */
type Foreign = Exclude<Locale, typeof DEFAULT_LOCALE>;

/**
 * A day the way a language other than Russian writes it on this site: "11 Dec 2026", "11 Dez. 2026". The pattern and the
 * names of the months belong to the catalog (src/i18n/<language>/kit.json), because the approved pages do not follow Intl
 * here. Russian takes its day from Intl (fmtDay).
 */
export function kitDay(year: number | string, month: number, day: number, locale: Foreign): string {
  const words = phrases("kit", locale);
  return fill(words.date, { day, month: words.months[month - 1], year });
}

/** Из строки источника «… снято 17.11.2026» → «ноябрь 2026» для кикера «Кто смотрит» — на языке страницы. */
export function statsMonth(source: string, locale: Locale = DEFAULT_LOCALE): string {
  const m = source.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  if (!m) return "";
  return fmtMonthYear(new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, 1)), locale, PAGE_ZONE);
}

/** ISO-дата → «5 ноября 2026» · "5 Nov 2026" — день на языке страницы. */
export function formatDate(iso: string, locale: Locale = DEFAULT_LOCALE): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return locale === DEFAULT_LOCALE
    ? fmtDay(d, locale, PAGE_ZONE)
    : kitDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), locale);
}

/**
 * Names in a row with the "and" of the page's language: «TikTok, YouTube и Instagram» · "TikTok, YouTube and Instagram".
 * Russian asks Intl; another language keeps its "and" in the `kit` catalog, the way its approved pages write a list.
 */
export function formatList(names: readonly string[], locale: Locale = DEFAULT_LOCALE): string {
  if (locale === DEFAULT_LOCALE) return fmtList(names, locale);
  return names.length > 1
    ? fill(phrases("kit", locale).list, { list: names.slice(0, -1).join(", "), last: names[names.length - 1] })
    : (names[0] ?? "");
}
