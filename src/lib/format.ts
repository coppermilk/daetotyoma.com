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

const MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];

/** Из строки источника «… снято 17.11.2026» → «ноябрь 2026» для кикера «Кто смотрит». */
export function statsMonth(source: string): string {
  const m = source.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  if (!m) return "";
  return `${MONTHS[Number(m[2]) - 1]} ${m[3]}`;
}

const MONTHS_GEN = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

/** ISO-дата → «5 ноября 2026». */
export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}`;
}
