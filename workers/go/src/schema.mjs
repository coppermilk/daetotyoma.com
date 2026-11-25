// Схема базы D1 воркера go — одно место: таблицы, поздние колонки и порядок миграции (README.md, «Схема базы»).
// Правило: CREATE TABLE уже выпущенной таблицы не меняется — в боевой базе таблица давно есть, и CREATE TABLE IF NOT EXISTS
// её не тронет. Новая колонка — только строкой в LATE_COLUMNS: migrate() добавит её в старую базу. Держат это тесты
// (tests/d1-schema.test.mjs: снимок выпущенных таблиц, миграция старой базы), чтения без полного прохода — tests/setup/d1-guard.mjs.

import { TRAFFIC_SCHEMA } from "./traffic.mjs";
import { BEHAVIOR_SCHEMA, BEHAVIOR_EXTRA } from "./behavior.mjs";
import { BOARD_SCHEMA, BOARD_EXTRA, BOARD_LATE_INDEXES, backfillTaskNo } from "./board.mjs";
import { VERSIONS_SCHEMA } from "./versions.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, TEAM_FIXUPS, seedTeam } from "./team.mjs";
import { WAKE_SCHEMA } from "./wake.mjs";
import { AUTH_FAIL_SCHEMA } from "./gate.mjs";
import { RETENTION_SCHEMA } from "./retention.mjs";

export const CLICK_EXTRA = ["visitor TEXT", "browser TEXT", "os_version TEXT", "model TEXT", "isp TEXT", "asn INTEGER", "tz TEXT", "continent TEXT", "ref_path TEXT", "campaign TEXT", "langs TEXT"];

export const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS links (slug TEXT PRIMARY KEY, url TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, source TEXT)",
  "CREATE TABLE IF NOT EXISTS clicks (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, slug TEXT NOT NULL, country TEXT, region TEXT, city TEXT, referrer TEXT, app TEXT, device TEXT, os TEXT, lang TEXT, bot INTEGER NOT NULL DEFAULT 0, visitor TEXT, browser TEXT, os_version TEXT, model TEXT, isp TEXT, asn INTEGER, tz TEXT, continent TEXT, ref_path TEXT, campaign TEXT, langs TEXT)",
  "CREATE INDEX IF NOT EXISTS clicks_slug_ts ON clicks (slug, ts)",
  "CREATE INDEX IF NOT EXISTS clicks_ts ON clicks (ts)",
  AUTH_FAIL_SCHEMA,
  ...TRAFFIC_SCHEMA,
  ...BEHAVIOR_SCHEMA,
  ...BOARD_SCHEMA,
  ...VERSIONS_SCHEMA,
  ...TEAM_SCHEMA,
  ...WAKE_SCHEMA,
  ...RETENTION_SCHEMA,
];

/** Колонки, появившиеся после первого выпуска таблицы: в старой базе их нет, migrate() добавляет. */
export const LATE_COLUMNS = {
  links: ["source TEXT"],
  clicks: CLICK_EXTRA,
  events: BEHAVIOR_EXTRA,
  board_notes: BOARD_EXTRA,
  team_roles: TEAM_EXTRA,
};

/** Индексы на поздних колонках: создаются после ALTER, иначе на старой базе CREATE INDEX упал бы раньше, чем колонка появилась. */
export const LATE_INDEXES = ["CREATE UNIQUE INDEX IF NOT EXISTS links_source ON links (source)", ...BOARD_LATE_INDEXES];

const DUPLICATE_COLUMN = /duplicate column name/i;

/** Добавить колонку, если её нет. «Уже есть» — норма (новая база); любая другая ошибка — сломанная миграция, она падает с контекстом. */
export async function addColumn(db, table, column) {
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column}`).run();
  } catch (err) {
    if (DUPLICATE_COLUMN.test(String(err?.message))) return;
    throw new Error(`схема D1: ALTER TABLE ${table} ADD COLUMN ${column}: ${err?.message || err}`);
  }
}

/** Привести базу к схеме: таблицы и индексы, поздние колонки, их индексы, правки данных, начальный состав. Повторяемо. */
export async function migrate(env) {
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  for (const [table, columns] of Object.entries(LATE_COLUMNS)) for (const column of columns) await addColumn(env.DB, table, column);
  for (const sql of LATE_INDEXES) await env.DB.prepare(sql).run();
  for (const sql of TEAM_FIXUPS) await env.DB.prepare(sql).run(); // испытательного срока больше нет: «испытание» → «работает»
  await backfillTaskNo(env.DB); // номера задач №N (#384): старым задачам — по порядку, без дыр; потом — пусто
  await seedTeam(env); // начальный состав команды, пока таблица пуста (team.mjs)
}
