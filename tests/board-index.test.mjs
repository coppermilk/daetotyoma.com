// D1 reads by the board: the list and the thread do not read the whole board_notes table. The SQL comes from the real listNotes
// and thread (workers/go/src/board.mjs), the plan — EXPLAIN QUERY PLAN on the BOARD_SCHEMA schema in node:sqlite. Plus: the admin
// tells a brute-force lock from a Cloudflare limit (functions/_lib/html.mjs → workerProblem). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOARD_SCHEMA, BOARD_EXTRA, listNotes, thread } from "../workers/go/src/board.mjs";
import { workerProblem, platformLimit, LOCK_ERROR } from "../functions/_lib/html.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";

/** A database with the board schema and a pretend D1 that records every SQL; plan(sql) — EXPLAIN QUERY PLAN, one line per step. */
function recorder() {
  const db = new sqlite.DatabaseSync(":memory:");
  for (const s of BOARD_SCHEMA) db.exec(s);
  for (const c of BOARD_EXTRA) db.exec(`ALTER TABLE board_notes ADD COLUMN ${c}`);
  const seen = [];
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => {
      seen.push(sql);
      return db.prepare(sql).get(...args) ?? null;
    },
    all: async () => {
      seen.push(sql);
      return { results: db.prepare(sql).all(...args) };
    },
  });
  const plan = (sql) =>
    db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...Array((sql.match(/\?/g) || []).length).fill(null))
      .map((p) => p.detail)
      .join("\n");
  return { env: { DB: { prepare: (sql) => stmt(sql) } }, db, seen, plan };
}

for (const [name, params] of [
  ["a role's task list (MCP board kind=task assignee)", "board=admin&kind=task&assignee=astro-dev"],
  ["kanban board (kind=task, limit 500, all)", "board=admin&kind=task&limit=500&all=1"],
  ["default list", "board=admin"],
]) {
  test(`${name}: replies are counted by the board_notes_parent index, without SCAN r`, { skip }, async () => {
    const r = recorder();
    await listNotes(r.env, new URLSearchParams(params));
    assert.equal(r.seen.length, 1);
    const plan = r.plan(r.seen[0]);
    assert.match(plan, /SEARCH r USING COVERING INDEX board_notes_parent/);
    assert.doesNotMatch(plan, /SCAN r\b/);
    assert.doesNotMatch(plan, /SCAN n\b/);
  });
}

test("thread: a note and its replies by board_notes_parent, without a full scan", { skip }, async () => {
  const r = recorder();
  r.db.exec(
    "INSERT INTO board_notes (board, text, voter, created_at, updated_at) VALUES ('admin', 'корень', 'agent:t', '2026-11-25T00:00:00Z', '2026-11-25T00:00:00Z')",
  );
  r.db.exec(
    "INSERT INTO board_notes (board, parent_id, text, voter, created_at, updated_at) VALUES ('admin', 1, 'ответ', 'agent:t', '2026-11-25T00:01:00Z', '2026-11-25T00:01:00Z')",
  );
  const t = await thread(r.env, 1, new URLSearchParams());
  assert.equal(t.replies.length, 1);
  assert.equal(t.note.replies, 1);
  const replies = r.seen.find((s) => s.includes("WHERE n.parent_id = ?"));
  assert.ok(replies, "thread selects replies by parent_id");
  assert.match(r.plan(replies), /SEARCH n USING INDEX board_notes_parent/);
  for (const s of r.seen) {
    assert.doesNotMatch(r.plan(s), /SCAN r\b/, s);
    assert.doesNotMatch(r.plan(s), /SCAN n\b/, s);
  }
});

test("workerProblem: 429 with the lock body is about failed sign-in attempts", () => {
  const t = workerProblem({ status: 429, data: { error: LOCK_ERROR } }, "go");
  assert.match(t, /неверных попыток входа/);
  assert.doesNotMatch(t, /лимит Cloudflare/);
});

test("workerProblem: 429 without the lock body is a Cloudflare limit with the status code, not the password", () => {
  for (const data of [null, { error: "rate limited" }, {}]) {
    const t = workerProblem({ status: 429, data }, "go");
    assert.match(t, /упёрлись в лимит Cloudflare \(запросы или чтение D1\), это не пароль/);
    assert.match(t, /429/);
    assert.doesNotMatch(t, /неверных попыток/);
  }
});

test("workerProblem: a D1 error in a 5xx answer is a limit too, not the password", () => {
  const r = { status: 500, data: { error: "D1_ERROR: Exceeded maximum rows read" } };
  assert.equal(platformLimit(r), true);
  const t = workerProblem(r, "go");
  assert.match(t, /лимит Cloudflare/);
  assert.match(t, /500/);
  assert.match(workerProblem({ status: 500, data: null }, "go"), /не пароль/);
  assert.equal(platformLimit({ status: 401, data: null }), false);
});

test("the lock body in the admin matches tooMany() of the go worker", () => {
  const src = readFileSync(new URL("../workers/go/src/index.mjs", import.meta.url), "utf8");
  assert.ok(
    src.includes(`json({ error: "${LOCK_ERROR}" }, 429`),
    "tooMany() answers with a different body — fix LOCK_ERROR in functions/_lib/html.mjs",
  );
});
