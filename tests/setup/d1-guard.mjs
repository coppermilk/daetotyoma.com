// Сторож чтения D1 для npm test (подключён в package.json через --import). Каждый SQL, который код воркеров и функций
// (workers/, functions/) выполняет на тестовой базе node:sqlite, проходит EXPLAIN QUERY PLAN; полный проход по растущей
// таблице роняет запрос — и вместе с ним тест — с текстом, где и что. Так поймался бы случай 25.11.2026 (#262): подзапрос
// числа ответов читал всю board_notes на каждую строку списка, и дневное чтение D1 кончилось.
// Пропуск — только в самом SQL, с причиной: /* scan: почему здесь полный проход дёшев */. Запросы самих тестов не проверяются.
import sqlite from "node:sqlite";

/** Таблицы, которые не растут с трафиком и доской: состав команды, отделы, служебные записи, день — одна строка. */
export const SMALL_TABLES = new Set(["team_roles", "team_depts", "meta", "traffic_days", "auth_fail"]);
const SKIP = /^\s*(CREATE|ALTER|DROP|PRAGMA|EXPLAIN|BEGIN|COMMIT|ROLLBACK|INSERT\s+INTO\s+\w+\s*\([^)]*\)\s*VALUES)/i;
const KEYWORDS = new Set([
  "WHERE",
  "ON",
  "JOIN",
  "LEFT",
  "INNER",
  "CROSS",
  "GROUP",
  "ORDER",
  "LIMIT",
  "SET",
  "VALUES",
  "USING",
  "AS",
  "SELECT",
  "UNION",
  "WINDOW",
]);

/** Имя или псевдоним в плане → настоящая таблица: «FROM board_notes r» даёт r → board_notes. */
function aliases(sql) {
  const map = new Map();
  for (const m of sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?/gi)) {
    map.set(m[1], m[1]);
    if (m[2] && !KEYWORDS.has(m[2].toUpperCase())) map.set(m[2], m[1]);
  }
  return map;
}

/** Строки плана с полным проходом по растущей таблице (пусто — запрос читает только нужное). */
export function fullScans(db, sql) {
  if (SKIP.test(sql) || /\/\*\s*scan:/i.test(sql)) return [];
  const plan = db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all()
    .map((p) => p.detail);
  const names = aliases(sql);
  return plan.filter((line) => {
    const m = /^SCAN (\w+)/.exec(line);
    if (!m) return false;
    const table = names.get(m[1]) ?? m[1];
    return !SMALL_TABLES.has(table) && table !== "CONSTANT";
  });
}

const fromProductCode = () => /[\\/](workers|functions)[\\/]/.test(new Error().stack.split("\n").slice(3).join("\n"));

const prepare = sqlite.DatabaseSync.prototype.prepare;
const checked = new WeakMap(); // база → SQL, уже прошедшие проверку
sqlite.DatabaseSync.prototype.prepare = function (sql) {
  if (fromProductCode()) {
    const seen = checked.get(this) ?? checked.set(this, new Set()).get(this);
    if (!seen.has(sql)) {
      let scans = [];
      try {
        scans = fullScans(this, sql);
      } catch {
        /* план не строится (нет таблицы и т.п.) — ошибку покажет сам запрос */
      }
      if (scans.length) {
        const err = new Error(
          `d1-guard: полный проход по растущей таблице (${scans.join("; ")}) — нужен индекс или /* scan: причина */ в SQL:\n${sql}`,
        );
        console.error(err.message); // код воркера бывает глушит ошибки (будильник пишет «error») — в выводе теста она всё равно видна
        throw err;
      }
      seen.add(sql);
    }
  }
  return prepare.call(this, sql);
};
