// The channel rule "0 reactions after 24 h — a bad post" is checked by the go worker (workers/go/src/tgreact.mjs): picking posts
// from the feed and a board note once per post, on real SQLite (node:sqlite; without it the tests are skipped). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zeroReactionPosts, zeroReactionText, checkTelegramReactions, TG_REACT } from "../workers/go/src/tgreact.mjs";
import { BOARD_SCHEMA, BOARD_EXTRA, listNotes } from "../workers/go/src/board.mjs";

const H = 3_600_000;
const AT = Date.parse("2026-11-27T03:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const post = (id, ageH, total, views = 40) => ({
  id,
  date: iso(AT - ageH * H),
  views,
  reactions: { total, paid: 0, by: [] },
  url: `https://t.me/x/${id}`,
});
const FEED = {
  fetched_at: iso(AT),
  posts: [
    post(1, 30, 0),
    post(2, 30, 5),
    post(3, 10, 0),
    post(4, 100, 0),
    post(5, 30, 0, null),
    { id: 6, date: iso(AT - 30 * H), views: 9 },
  ],
};

test("отбор: от 24 до 72 ч на момент снимка, с просмотрами, реакций 0", () => {
  assert.deepEqual(
    zeroReactionPosts(FEED).map((p) => p.id),
    [1],
  );
  assert.deepEqual(zeroReactionPosts({ posts: FEED.posts }), [], "без fetched_at — ничего");
  assert.deepEqual(zeroReactionPosts(null), []);
});

test("текст заметки: номер поста, просмотры, реакции и снимок", () => {
  const t = zeroReactionText(post(1, 30, 0), FEED.fetched_at);
  for (const s of ["Пост 1", "Просмотры: 40", "Реакции: 0", FEED.fetched_at, "https://t.me/x/1"])
    assert.ok(t.includes(s), s);
});

const sqlite = await import("node:sqlite").catch(() => null);
function d1() {
  const db = new sqlite.DatabaseSync(":memory:");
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
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      for (const s of list) await s.run();
    },
  };
}

test("заметка для-audience-head один раз на пост", { skip: sqlite ? false : "нет node:sqlite" }, async () => {
  const env = { DB: d1() };
  for (const s of BOARD_SCHEMA) await env.DB.prepare(s).run();
  for (const c of BOARD_EXTRA) await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${c}`).run();
  const fetchFn = async () => new Response(JSON.stringify(FEED), { status: 200 });
  const first = await checkTelegramReactions(env, { fetchFn, now: AT });
  assert.equal(first.length, 1);
  assert.deepEqual(
    await checkTelegramReactions(env, { fetchFn, now: AT + H }),
    [],
    "повтор того же поста — без новой заметки",
  );
  const list = await listNotes(env, new URLSearchParams({ board: "admin", tag: `для-${TG_REACT.addressee}` }));
  assert.equal(list.notes.length, 1);
  const n = list.notes[0];
  assert.equal(n.kind, "note");
  assert.equal(n.author, "Доска");
  assert.ok(n.tags.includes("для-audience-head"));
  assert.ok(n.text.includes("Пост 1"));
});

test("фид недоступен: ни заметки, ни исключения, строка в журнале воркера", async () => {
  const logged = [],
    orig = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  try {
    const env = {
      DB: {
        prepare: () => {
          throw new Error("в базу не ходим");
        },
      },
    };
    assert.deepEqual(
      await checkTelegramReactions(env, { fetchFn: async () => new Response("x", { status: 502 }), now: AT }),
      [],
    );
    assert.deepEqual(
      await checkTelegramReactions(env, { fetchFn: async () => new Response("не json", { status: 200 }), now: AT }),
      [],
    );
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 2);
  assert.ok(logged[0].includes("go: реакции канала: фид 502"), logged[0]);
  assert.ok(logged[1].startsWith("go: реакции канала:"), logged[1]);
});
