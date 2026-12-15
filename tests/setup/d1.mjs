// A pretend D1 over node:sqlite for tests (D1 is SQLite too): prepare().bind().first() | all() | run() and batch().
// migratedEnv() — a database brought to the schema by the same migrate() as the go worker's (workers/go/src/schema.mjs).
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

/** Database table columns: { table: [column, …] } in PRAGMA table_info order. */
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
