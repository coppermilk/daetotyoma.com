// D1 понарошку поверх node:sqlite для тестов (D1 — тоже SQLite): prepare().bind().first() | all() | run() и batch().
// migratedEnv() — база, приведённая к схеме тем же migrate(), что у воркера go (workers/go/src/schema.mjs).
import sqlite from "node:sqlite";
import { migrate } from "../../workers/go/src/schema.mjs";

export function d1(db = new sqlite.DatabaseSync(":memory:")) {
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      for (const s of list) await s.run();
    },
  };
}

export async function migratedEnv(db) {
  const env = { DB: d1(db) };
  await migrate(env);
  return env;
}

/** Колонки таблиц базы: { таблица: [колонка, …] } в порядке PRAGMA table_info. */
export function columnsOf(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all();
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      db
        .prepare(`PRAGMA table_info(${name})`)
        .all()
        .map((c) => c.name),
    ]),
  );
}
