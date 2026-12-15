// Время выхода поста канала (задача №641): необязательное publish_at у post_own, post_approve и post_text. Вход — дата и время по
// Вене («2026-12-20T18:00» или «2026-12-20 18:00», секунды можно) либо с явным поясом («…Z», «…+01:00»); хранится и отдаётся
// в UTC (ISO). Один разбор на воркер go и тесты; Вена названа только в shared/i18n.mjs (TIME_ZONE).
import { TIME_ZONE, dateFormat, isoDay } from "./i18n.mjs";
import { refuse } from "./refusal.mjs";

/** На сколько дней вперёд можно назначить выход. */
export const PUBLISH_AHEAD_DAYS = 180;
const DAY_MS = 86_400_000;
const WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const ZONED = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * Настенное время Вены → момент (мс). Часы переводят: осенью один и тот же час бывает дважды — берётся первый; весной часа
 * не бывает вовсе — null.
 * @param {number[]} p год, месяц, день, часы, минуты, секунды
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
  // Вена — UTC+2 летом и UTC+1 зимой: сначала +2 (более ранний момент), потом +1; подходит тот, что показывает те же часы
  for (const offset of [2, 1]) {
    const ms = wall - offset * 3_600_000;
    const got = Object.fromEntries(shown.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
    if (got.year === y && got.month === mo && got.day === d && got.hour === h && got.minute === mi && got.second === s)
      return ms;
  }
  return null;
}

/**
 * Разобрать publish_at. Пусто (нет поля, null, пустая строка) — выхода по времени нет: { at: null }. Иначе { at } — момент в UTC
 * (ISO) или отказ кодом (shared/refusal.mjs): не дата, не раньше «сейчас» (строго), не дальше PUBLISH_AHEAD_DAYS дней вперёд
 * (ровно столько — можно).
 * @param {unknown} value
 * @param {number} now момент «сейчас», мс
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
    // 31 ноября и 25 часов: Date.UTC их «переносит», а нам нужен отказ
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
      until: isoDay(new Date(now + PUBLISH_AHEAD_DAYS * DAY_MS)),
    });
  return { at: new Date(ms).toISOString() };
}

/** День выхода по Вене («2026-12-20») для строки UTC ISO. @param {string} iso */
export const viennaDay = (iso) => isoDay(new Date(iso));

/** Дни недели (1 — пн … 7 — вс) слотов постов о роликах: пн и чт; остальные дни — личные посты (№646). */
export const VIDEO_SLOT_WEEKDAYS = [1, 4];

/** День недели по ISO-дню («2026-12-17» → 4, чт): 1 — пн … 7 — вс. @param {string} day */
export function weekdayOf(day) {
  const n = new Date(`${day}T12:00:00Z`).getUTCDay();
  return n === 0 ? 7 : n;
}

/** День выхода занят слотом постов о роликах (пн или чт)? @param {string} day «2026-12-17» — день по Вене */
export const isVideoSlotDay = (day) => VIDEO_SLOT_WEEKDAYS.includes(weekdayOf(day));

/** Название дня недели по ISO-дню на языке по умолчанию («2026-12-17» → «четверг»). @param {string} day */
export const weekdayName = (day) =>
  dateFormat({ weekday: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
