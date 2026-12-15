// The go worker's D1 schema (workers/go/src/schema.mjs) and the read guard (tests/setup/d1-guard.mjs) on real SQLite.
// They catch write and read errors before the deploy that otherwise surface only in the live database: a column was added to
// CREATE TABLE but the old database lacks it (INSERT fails with "no such column"); ALTER is broken but the error is swallowed;
// a query reads the whole table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SCHEMA, LATE_COLUMNS, migrate, addColumn } from "../workers/go/src/schema.mjs";
import { BOARD_SCHEMA, BOARD_EXTRA, listNotes } from "../workers/go/src/board.mjs";
import { fullScans } from "./setup/d1-guard.mjs";
import { d1, migratedEnv, columnsOf } from "./setup/d1.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const SHIPPED = JSON.parse(readFileSync(new URL("./fixtures/go-schema.json", import.meta.url), "utf8"));
const nameOf = (column) => column.split(/\s+/)[0];
const sorted = (cols) => Object.fromEntries(Object.entries(cols).map(([t, c]) => [t, [...c].sort()]));

test(
  "CREATE TABLE of shipped tables does not change: a new column goes to LATE_COLUMNS, a new table to the snapshot",
  { skip },
  () => {
    const db = new sqlite.DatabaseSync(":memory:");
    for (const sql of SCHEMA) db.exec(sql);
    const now = columnsOf(db);
    for (const [table, cols] of Object.entries(now)) {
      assert.ok(SHIPPED[table], `new table ${table}: add its columns to tests/fixtures/go-schema.json`);
      assert.deepEqual(
        cols,
        SHIPPED[table],
        `CREATE TABLE ${table} changed. The production database already has the table, CREATE TABLE IF NOT EXISTS will not touch it — ` +
          "add the column as a line in LATE_COLUMNS (workers/go/src/schema.mjs) and put CREATE back as it was",
      );
    }
    for (const table of Object.keys(SHIPPED)) assert.ok(now[table], `table ${table} is gone from SCHEMA`);
  },
);

test(
  "migrate is repeatable: a second and a third migration of the same database pass without errors and change nothing",
  { skip },
  async () => {
    const env = await migratedEnv();
    const once = columnsOf(env.DB.raw);
    await migrate(env);
    await migrate(env);
    assert.deepEqual(columnsOf(env.DB.raw), once);
  },
);

test(
  "an old database (without late columns and indexes) matches a new one after migrate — writing to it does not fail",
  { skip },
  async () => {
    const fresh = columnsOf((await migratedEnv()).DB.raw);
    const old = new sqlite.DatabaseSync(":memory:");
    for (const sql of SCHEMA) old.exec(sql);
    for (const [table, cols] of Object.entries(LATE_COLUMNS)) {
      for (const { name } of old.prepare(`PRAGMA index_list(${table})`).all())
        if (!name.startsWith("sqlite_")) old.exec(`DROP INDEX ${name}`);
      const have = new Set(
        old
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((c) => c.name),
      );
      for (const c of cols) if (have.has(nameOf(c))) old.exec(`ALTER TABLE ${table} DROP COLUMN ${nameOf(c)}`);
    }
    await migratedEnv(old);
    assert.deepEqual(sorted(columnsOf(old)), sorted(fresh));
  },
);

test(
  "a late column SQLite cannot add fails migrate with the table and column name, not silently",
  { skip },
  async () => {
    const env = await migratedEnv();
    await addColumn(env.DB, "board_notes", BOARD_EXTRA[0]); // already there — that is normal
    assert.ok(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM team_roles").first()).n > 0,
      "the table has rows — as in production",
    );
    await assert.rejects(
      addColumn(env.DB, "team_roles", "broken TEXT NOT NULL"),
      /схема D1: ALTER TABLE team_roles ADD COLUMN broken TEXT NOT NULL: .*NOT NULL/,
    );
    await assert.rejects(addColumn(env.DB, "no_such_table", "x TEXT"), /схема D1: ALTER TABLE no_such_table/);
  },
);

test("late columns are NOT NULL only with DEFAULT (otherwise ALTER fails in production)", () => {
  for (const [table, cols] of Object.entries(LATE_COLUMNS))
    for (const c of cols) {
      if (/NOT NULL/i.test(c)) assert.match(c, /DEFAULT/i, `${table}.${c}`);
    }
});

test(
  "the guard catches the 25.11.2026 case (#262): without the board_notes_parent index the board list reads the whole table for each row",
  { skip },
  async () => {
    const db = new sqlite.DatabaseSync(":memory:");
    for (const sql of BOARD_SCHEMA) if (!sql.includes("board_notes_parent")) db.exec(sql);
    for (const c of BOARD_EXTRA) db.exec(`ALTER TABLE board_notes ADD COLUMN ${c}`);
    await assert.rejects(
      listNotes({ DB: d1(db) }, new URLSearchParams("board=admin")),
      /d1-guard: полный проход по растущей таблице \(SCAN r/,
    );
  },
);

test("guard: small tables, aliases and the /* scan: */ mark", { skip }, async () => {
  const { DB } = await migratedEnv();
  const db = DB.raw;
  assert.deepEqual(fullScans(db, "SELECT * FROM team_roles"), []);
  assert.match(fullScans(db, "SELECT COUNT(*) FROM clicks c WHERE c.app = ?").join(), /SCAN c/);
  assert.deepEqual(fullScans(db, "SELECT COUNT(*) FROM clicks /* scan: тест */ WHERE app = ?"), []);
  assert.deepEqual(fullScans(db, "SELECT * FROM clicks WHERE slug = ? AND ts >= ?"), []);
  assert.deepEqual(fullScans(db, "INSERT INTO clicks (ts, slug) VALUES (?, ?)"), []);
});
