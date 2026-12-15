// A system board record: the go cron writes notes and tasks through insertSystemNote (board.mjs) — the same INSERT
// as createNote, the task number MAX+1 in one place. On real SQLite (node:sqlite; without it — skipped).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_SCHEMA, BOARD_EXTRA, BOARD_LATE_INDEXES, insertSystemNote } from "../workers/go/src/board.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "no node:sqlite";

async function board() {
  const db = new sqlite.DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
  });
  const env = { DB: { prepare: (sql) => stmt(sql) } };
  for (const s of BOARD_SCHEMA) await env.DB.prepare(s).run();
  for (const c of BOARD_EXTRA) await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${c}`).run();
  for (const s of BOARD_LATE_INDEXES) await env.DB.prepare(s).run();
  return { env, row: (id) => db.prepare("SELECT * FROM board_notes WHERE id = ?").get(id) };
}

const AT = "2026-12-01T12:00:00.000Z";
const task = (ref) => ({
  kind: "task",
  status: "open",
  author: "Доска",
  text: `задача ${ref}`,
  tags: "подключения",
  voter: "system:board",
  ref,
  at: AT,
  assignee: "admin",
  level: "week",
  expect: "готово",
  estimate: "5 мин",
});

test("insertSystemNote: tasks get consecutive numbers, a note gets none", { skip }, async () => {
  const { env, row } = await board();
  const a = await insertSystemNote(env, task("a")),
    b = await insertSystemNote(env, task("b"));
  const n = await insertSystemNote(env, {
    author: "Доска",
    text: "заметка",
    tags: "telegram",
    voter: "system:board",
    ref: "n",
    at: AT,
  });
  assert.deepEqual([row(a).task_no, row(b).task_no], [1, 2]);
  assert.equal(row(n).task_no, null);
  assert.equal(row(n).kind, "note");
  assert.equal(row(n).status, null);
});

test("insertSystemNote: system record fields — admin, auto, human 0, no role", { skip }, async () => {
  const { env, row } = await board();
  const r = row(await insertSystemNote(env, task("a")));
  assert.deepEqual(
    {
      board: r.board,
      source: r.source,
      human: r.human,
      role: r.role,
      parent_id: r.parent_id,
      assignee: r.assignee,
      level: r.level,
      expect: r.expect,
      estimate: r.estimate,
      created_at: r.created_at,
      updated_at: r.updated_at,
    },
    {
      board: "admin",
      source: "auto",
      human: 0,
      role: null,
      parent_id: null,
      assignee: "admin",
      level: "week",
      expect: "готово",
      estimate: "5 мин",
      created_at: AT,
      updated_at: AT,
    },
  );
});

test("insertSystemNote: a repeated ref — null and no record, the number is not burned", { skip }, async () => {
  const { env, row } = await board();
  await insertSystemNote(env, task("a"));
  assert.equal(await insertSystemNote(env, task("a")), null);
  assert.equal(row(await insertSystemNote(env, task("b"))).task_no, 2);
});

test("insertSystemNote: without ref — an error, not a duplicate every hour", { skip }, async () => {
  const { env } = await board();
  await assert.rejects(insertSystemNote(env, { ...task("a"), ref: null }), /ref/);
});
