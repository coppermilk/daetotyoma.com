// The go worker's D1 schema in one place: tables, late columns and migration order (README.md, «Схема базы»).
// Rule: the CREATE TABLE of an already released table does not change — the production database has had the table for a long time, and CREATE TABLE IF NOT EXISTS
// will not touch it. A new column goes only as a line in LATE_COLUMNS: migrate() adds it to an old database. Tests hold this
// (tests/d1-schema.test.mjs: snapshot of released tables, migration of an old database), reads without full scans — tests/setup/d1-guard.mjs.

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
import { GRANTS_SCHEMA, liftGrants } from "./grants.mjs";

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

/** Columns added after a table's first release: an old database lacks them, migrate() adds them. */
export const LATE_COLUMNS = {
  links: ["source TEXT"],
  clicks: CLICK_EXTRA,
  events: BEHAVIOR_EXTRA,
  board_notes: BOARD_EXTRA,
  team_roles: TEAM_EXTRA,
  tg_posts: TG_POSTS_EXTRA,
  tg_edits: TG_EDITS_EXTRA,
};

/** Indexes on late columns: created after ALTER, otherwise on an old database CREATE INDEX would fail before the column appeared. */
export const LATE_INDEXES = [
  "CREATE UNIQUE INDEX IF NOT EXISTS links_source ON links (source)",
  ...BOARD_LATE_INDEXES,
  ...TG_POSTS_LATE_INDEXES,
];

/** Fingerprint of the schema text: FNV-1a over JSON + length. Needed so the migration does not run on every cold start of the worker when the database is already
 *  on this schema. Computed from the definitions themselves, so it changes by itself when they change — no need to remember it by hand. */
export function fingerprint(parts) {
  const text = JSON.stringify(parts);
  let h = 0x811c9dc5;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return `${h.toString(16).padStart(8, "0")}-${text.length}`;
}
/** One-time data fixes that are code, not SQL: a name here re-runs the migration once, the fix itself is repeatable (migrate()). */
export const DATA_FIXES = ["grants-top-down"];
/** Everything migrate() does with tables: tables and indexes, late columns, their indexes, data fixes. */
export const SCHEMA_VERSION = fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS, DATA_FIXES]);
const VERSION_KEY = "schema:version"; // a row of the meta table (created in SCHEMA, traffic.mjs)

const DUPLICATE_COLUMN = /duplicate column name/i;

/** Add a column if it is missing. "Already exists" is normal (a new database); any other error is a broken migration, it fails with context. */
export async function addColumn(db, table, column) {
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column}`).run();
  } catch (err) {
    if (DUPLICATE_COLUMN.test(String(err?.message))) return;
    throw new Error(`схема D1: ALTER TABLE ${table} ADD COLUMN ${column}: ${err?.message || err}`);
  }
}

/** Is the database already on this schema? No meta table (the oldest database) or no record with the right fingerprint — no. Any other error (a D1 failure) goes
 *  up: a full migration on a sick database would only add queries to it. */
async function schemaCurrent(db) {
  try {
    const row = await db.prepare("SELECT v FROM meta WHERE k = ?").bind(VERSION_KEY).first();
    return row?.v === SCHEMA_VERSION;
  } catch (err) {
    if (/no such table/i.test(String(err?.message))) return false;
    throw err;
  }
}

/** Bring the database to the schema: tables and indexes, late columns, their indexes, data fixes, the initial staff. Repeatable.
 *  Tables, columns, indexes and fixes (everything in SCHEMA_VERSION) run only while the database is not on this version: otherwise every cold start
 *  of the worker would run ~40 queries, 37 of which fail with "duplicate column". Data checks always run — one query each. */
export async function migrate(env) {
  if (!(await schemaCurrent(env.DB))) {
    await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
    for (const [table, columns] of Object.entries(LATE_COLUMNS))
      for (const column of columns) await addColumn(env.DB, table, column);
    for (const sql of LATE_INDEXES) await env.DB.prepare(sql).run();
    for (const sql of TEAM_FIXUPS) await env.DB.prepare(sql).run(); // there is no trial period any more: "on trial" → "working"
    await liftGrants(env); // grants-top-down: a boss gets what a role below it already holds, so no working right stops
    // last: if it failed halfway there is no fingerprint, and the next run starts over
    await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2")
      .bind(VERSION_KEY, SCHEMA_VERSION)
      .run();
  }
  await backfillTaskNo(env.DB); // task numbers №N: old tasks get numbers in order, without gaps; after that — nothing to do
  await seedTeam(env); // the initial team staff while the table is empty (team.mjs)
}
