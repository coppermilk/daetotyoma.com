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
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const SHIPPED = JSON.parse(readFileSync(new URL("./fixtures/go-schema.json", import.meta.url), "utf8"));
const nameOf = (column) => column.split(/\s+/)[0];
const sorted = (cols) => Object.fromEntries(Object.entries(cols).map(([t, c]) => [t, [...c].sort()]));

test(
  "CREATE TABLE выпущенных таблиц не меняется: новая колонка — в LATE_COLUMNS, новая таблица — в снимке",
  { skip },
  () => {
    const db = new sqlite.DatabaseSync(":memory:");
    for (const sql of SCHEMA) db.exec(sql);
    const now = columnsOf(db);
    for (const [table, cols] of Object.entries(now)) {
      assert.ok(SHIPPED[table], `новая таблица ${table}: допишите её колонки в tests/fixtures/go-schema.json`);
      assert.deepEqual(
        cols,
        SHIPPED[table],
        `CREATE TABLE ${table} изменился. В боевой базе таблица уже есть, CREATE TABLE IF NOT EXISTS её не тронет — ` +
          "колонку добавляйте строкой в LATE_COLUMNS (workers/go/src/schema.mjs), а CREATE верните как был",
      );
    }
    for (const table of Object.keys(SHIPPED)) assert.ok(now[table], `таблица ${table} пропала из SCHEMA`);
  },
);

test(
  "migrate повторяемый: вторая и третья миграция той же базы проходят без ошибок и ничего не меняют",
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
  "старая база (без поздних колонок и индексов) после migrate совпадает с новой — запись в неё не падает",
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
  "поздняя колонка, которую SQLite не может добавить, роняет migrate с именем таблицы и колонки, а не глушится",
  { skip },
  async () => {
    const env = await migratedEnv();
    await addColumn(env.DB, "board_notes", BOARD_EXTRA[0]); // already there — that is normal
    assert.ok(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM team_roles").first()).n > 0,
      "в таблице есть строки — как в боевой базе",
    );
    await assert.rejects(
      addColumn(env.DB, "team_roles", "broken TEXT NOT NULL"),
      /схема D1: ALTER TABLE team_roles ADD COLUMN broken TEXT NOT NULL: .*NOT NULL/,
    );
    await assert.rejects(addColumn(env.DB, "no_such_table", "x TEXT"), /схема D1: ALTER TABLE no_such_table/);
  },
);

test("у поздних колонок NOT NULL — только с DEFAULT (иначе ALTER в боевой базе не пройдёт)", () => {
  for (const [table, cols] of Object.entries(LATE_COLUMNS))
    for (const c of cols) {
      if (/NOT NULL/i.test(c)) assert.match(c, /DEFAULT/i, `${table}.${c}`);
    }
});

test(
  "сторож ловит случай 25.11.2026 (#262): без индекса board_notes_parent список доски читает всю таблицу на каждую строку",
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

test("сторож: маленькие таблицы, псевдонимы и пометка /* scan: */", { skip }, async () => {
  const { DB } = await migratedEnv();
  const db = DB.raw;
  assert.deepEqual(fullScans(db, "SELECT * FROM team_roles"), []);
  assert.match(fullScans(db, "SELECT COUNT(*) FROM clicks c WHERE c.app = ?").join(), /SCAN c/);
  assert.deepEqual(fullScans(db, "SELECT COUNT(*) FROM clicks /* scan: тест */ WHERE app = ?"), []);
  assert.deepEqual(fullScans(db, "SELECT * FROM clicks WHERE slug = ? AND ts >= ?"), []);
  assert.deepEqual(fullScans(db, "INSERT INTO clicks (ts, slug) VALUES (?, ?)"), []);
});
