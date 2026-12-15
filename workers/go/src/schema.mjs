// Схема базы D1 воркера go — одно место: таблицы, поздние колонки и порядок миграции (README.md, «Схема базы»).
// Правило: CREATE TABLE уже выпущенной таблицы не меняется — в боевой базе таблица давно есть, и CREATE TABLE IF NOT EXISTS
// её не тронет. Новая колонка — только строкой в LATE_COLUMNS: migrate() добавит её в старую базу. Держат это тесты
// (tests/d1-schema.test.mjs: снимок выпущенных таблиц, миграция старой базы), чтения без полного прохода — tests/setup/d1-guard.mjs.

import { TRAFFIC_SCHEMA } from "./traffic.mjs";
import { BEHAVIOR_SCHEMA, BEHAVIOR_EXTRA } from "./behavior.mjs";
import { BOARD_SCHEMA, BOARD_EXTRA, BOARD_LATE_INDEXES, backfillTaskNo } from "./board.mjs";
import { VERSIONS_SCHEMA } from "./versions.mjs";
import { INBOX_SCHEMA } from "./inbox.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, TEAM_FIXUPS, seedTeam } from "./team.mjs";
import { WAKE_SCHEMA } from "./wake.mjs";
import { EVENT_LOG_SCHEMA } from "./events.mjs";
import { AUTH_FAIL_SCHEMA } from "./gate.mjs";
import { RETENTION_SCHEMA } from "./retention.mjs";
import { OAUTH_SCHEMA } from "./oauth.mjs";
import { MCP_TASKS_SCHEMA } from "./tasks.mjs";
import { MCP_CALLS_SCHEMA } from "./mcpcalls.mjs";
import { NAMES_SCHEMA } from "./names.mjs";
import { TG_POSTS_SCHEMA, TG_POSTS_EXTRA, TG_POSTS_LATE_INDEXES } from "./tgposts.mjs";
import { TG_EDITS_SCHEMA, TG_EDITS_EXTRA } from "./tgedits.mjs";
import { POST_REVIEW_SCHEMA } from "./postreview.mjs";
import { FILES_SCHEMA } from "./files.mjs";
import { POST_LINKS_SCHEMA } from "./postlinks.mjs";
import { TOKENS_SCHEMA } from "./tokens.mjs";
import { COMPETITORS_SCHEMA } from "./competitors.mjs";
import { GRANTS_SCHEMA } from "./grants.mjs";

export const CLICK_EXTRA = [
  "visitor TEXT",
  "browser TEXT",
  "os_version TEXT",
  "model TEXT",
  "isp TEXT",
  "asn INTEGER",
  "tz TEXT",
  "continent TEXT",
  "ref_path TEXT",
  "campaign TEXT",
  "langs TEXT",
];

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
  ...INBOX_SCHEMA,
  ...TEAM_SCHEMA,
  ...WAKE_SCHEMA,
  ...EVENT_LOG_SCHEMA,
  ...RETENTION_SCHEMA,
  ...OAUTH_SCHEMA,
  ...MCP_TASKS_SCHEMA,
  ...MCP_CALLS_SCHEMA,
  ...NAMES_SCHEMA,
  ...TG_POSTS_SCHEMA,
  ...TG_EDITS_SCHEMA,
  ...POST_REVIEW_SCHEMA,
  ...FILES_SCHEMA,
  ...POST_LINKS_SCHEMA,
  ...TOKENS_SCHEMA,
  ...COMPETITORS_SCHEMA,
  ...GRANTS_SCHEMA,
];

/** Колонки, появившиеся после первого выпуска таблицы: в старой базе их нет, migrate() добавляет. */
export const LATE_COLUMNS = {
  links: ["source TEXT"],
  clicks: CLICK_EXTRA,
  events: BEHAVIOR_EXTRA,
  board_notes: BOARD_EXTRA,
  team_roles: TEAM_EXTRA,
  tg_posts: TG_POSTS_EXTRA,
  tg_edits: TG_EDITS_EXTRA,
};

/** Индексы на поздних колонках: создаются после ALTER, иначе на старой базе CREATE INDEX упал бы раньше, чем колонка появилась. */
export const LATE_INDEXES = [
  "CREATE UNIQUE INDEX IF NOT EXISTS links_source ON links (source)",
  ...BOARD_LATE_INDEXES,
  ...TG_POSTS_LATE_INDEXES,
];

/** Отпечаток текста схемы: FNV-1a по JSON + длина. Нужен, чтобы не гонять миграцию на каждом холодном старте воркера, когда база уже
 *  на этой схеме. Считается из самих определений, поэтому меняется сам, когда меняются они, — помнить о нём руками не нужно. */
export function fingerprint(parts) {
  const text = JSON.stringify(parts);
  let h = 0x811c9dc5;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return `${h.toString(16).padStart(8, "0")}-${text.length}`;
}
/** Всё, что migrate() делает с таблицами: таблицы и индексы, поздние колонки, их индексы, правки данных. */
export const SCHEMA_VERSION = fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS]);
const VERSION_KEY = "schema:version"; // строка таблицы meta (она создаётся в SCHEMA, traffic.mjs)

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

/** База уже на этой схеме? Нет таблицы meta (самая старая база) или записи с нужным отпечатком — нет. Любая другая ошибка (сбой D1) идёт
 *  наверх: полная миграция на больной базе только добавила бы ей запросов. */
async function schemaCurrent(db) {
  try {
    const row = await db.prepare("SELECT v FROM meta WHERE k = ?").bind(VERSION_KEY).first();
    return row?.v === SCHEMA_VERSION;
  } catch (err) {
    if (/no such table/i.test(String(err?.message))) return false;
    throw err;
  }
}

/** Привести базу к схеме: таблицы и индексы, поздние колонки, их индексы, правки данных, начальный состав. Повторяемо.
 *  Таблицы, колонки, индексы и правки (всё, что в SCHEMA_VERSION) идут только пока база не на этой версии: иначе каждый холодный старт
 *  воркера гонял бы ~40 запросов, из них 37 заведомо падают с «duplicate column». Проверки данных идут всегда — по запросу на каждую. */
export async function migrate(env) {
  if (!(await schemaCurrent(env.DB))) {
    await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
    for (const [table, columns] of Object.entries(LATE_COLUMNS))
      for (const column of columns) await addColumn(env.DB, table, column);
    for (const sql of LATE_INDEXES) await env.DB.prepare(sql).run();
    for (const sql of TEAM_FIXUPS) await env.DB.prepare(sql).run(); // испытательного срока больше нет: «испытание» → «работает»
    // последним: сорвалось на полпути — отпечатка нет, и следующий запуск начнёт заново
    await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2")
      .bind(VERSION_KEY, SCHEMA_VERSION)
      .run();
  }
  await backfillTaskNo(env.DB); // номера задач №N (#384): старым задачам — по порядку, без дыр; потом — пусто
  await seedTeam(env); // начальный состав команды, пока таблица пуста (team.mjs)
}
