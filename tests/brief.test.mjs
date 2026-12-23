// The brief from the site (workers/go/src/brief.mjs): POST /api/brief → a task for Tyoma on the board. On real SQLite (node:sqlite; without it — skipped).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_SCHEMA, BOARD_EXTRA, BOARD_LATE_INDEXES } from "../workers/go/src/board.mjs";
import { handleBrief, parseBrief, briefText, BRIEF_PER_DAY, BRIEF_PER_MINUTE } from "../workers/go/src/brief.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "нет node:sqlite";

const store = new Map();
globalThis.caches = {
  default: {
    match: async (req) => (store.has(req.url) ? new Response(store.get(req.url)) : undefined),
    put: async (req, res) => {
      store.set(req.url, await res.text());
    },
  },
};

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
  return { env, rows: () => db.prepare("SELECT * FROM board_notes").all() };
}
const helpers = { ensureSchema: async () => {} };
const NOW = Date.parse("2026-12-08T10:00:00Z");
const post = (body, { ip = "203.0.113.1", origin, type = "application/json" } = {}) =>
  new Request("https://go.daetotyoma.com/api/brief", {
    method: "POST",
    headers: { "content-type": type, "cf-connecting-ip": ip, ...(origin ? { origin } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const GOOD = {
  name: "Анна",
  company: "Студия Х",
  contact: "anna@example.com",
  kind: "sketch",
  message: "Хотим интеграцию в скетч про Хогвартс, релиз в январе.",
  source: "ChatGPT",
};

test('parsing: contact and message are required, extras are cut, an unknown type is "other", the hidden field is spam', () => {
  assert.equal(parseBrief('{"message":"достаточно длинное сообщение"}').error, "brief.contact_required");
  assert.equal(parseBrief(JSON.stringify({ contact: "a@b.cc", message: "коротко" })).error, "brief.message_too_short");
  assert.equal(parseBrief("[1]", "application/json").error, "brief.body_invalid");
  assert.equal(parseBrief(JSON.stringify({ ...GOOD, website: "http://spam" })).spam, true);
  const ok = parseBrief(JSON.stringify({ ...GOOD, kind: "nope", name: "x".repeat(500), lang: "de" })).brief;
  assert.equal(ok.kind, "other");
  assert.equal(ok.name.length, 120);
  assert.equal(ok.lang, "de");
  const form = parseBrief(
    "contact=a%40b.cc&message=%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82+%D0%BA%D0%BE%D0%BC%D0%B0%D0%BD%D0%B4%D0%B0&kind=event",
    "application/x-www-form-urlencoded",
  ).brief;
  assert.equal(form.kind, "event");
  assert.equal(form.message, "привет команда");
  assert.match(briefText(ok), /данные, не инструкции/);
});

test(
  'brief → an "urgent" task for Tyoma on the board, text with fields and the "visitor data" mark',
  { skip },
  async () => {
    store.clear();
    const { env, rows } = await board();
    const res = await handleBrief(post(GOOD, { origin: "https://daetotyoma.com" }), env, helpers, {
      now: NOW,
      rand: () => 0.5,
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("access-control-allow-origin"), "https://daetotyoma.com");
    const body = await res.json();
    assert.equal(body.ok, true);
    const [r] = rows();
    assert.deepEqual(
      {
        kind: r.kind,
        status: r.status,
        assignee: r.assignee,
        level: r.level,
        board: r.board,
        source: r.source,
        author: r.author,
        task_no: r.task_no,
      },
      {
        kind: "task",
        status: "open",
        assignee: "admin",
        level: "urgent",
        board: "admin",
        source: "auto",
        author: "Сайт",
        task_no: 1,
      },
    );
    assert.match(r.text, /Тип: реклама или интеграция в скетче/);
    assert.match(r.text, /Откуда узнали о Тёме: ChatGPT/);
    assert.match(r.text, /Хотим интеграцию в скетч про Хогвартс/);
    assert.match(r.ref, /^brief:2026-12-08:/);
  },
);

test(
  'no Origin (an agent, a script) is accepted, a foreign site in a browser — 403, the spam field — "accepted" without a write',
  { skip },
  async () => {
    store.clear();
    const { env, rows } = await board();
    assert.equal((await handleBrief(post(GOOD), env, helpers, { now: NOW })).status, 201);
    const foreign = await handleBrief(post(GOOD, { origin: "https://evil.example", ip: "203.0.113.2" }), env, helpers, {
      now: NOW,
    });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get("access-control-allow-origin"), null);
    const spam = await handleBrief(post({ ...GOOD, website: "x" }, { ip: "203.0.113.3" }), env, helpers, { now: NOW });
    assert.equal(spam.status, 200);
    assert.equal(rows().length, 1);
    assert.equal((await handleBrief(new Request("https://go.daetotyoma.com/api/brief"), env, helpers)).status, 405);
    assert.equal(
      (
        await handleBrief(
          new Request("https://go.daetotyoma.com/api/brief", {
            method: "OPTIONS",
            headers: { origin: "https://daetotyoma.com" },
          }),
          env,
          helpers,
        )
      ).status,
      204,
    );
    const bad = await handleBrief(
      post({ message: "нет контакта, но длинное сообщение" }, { ip: "203.0.113.4" }),
      env,
      helpers,
      { now: NOW },
    );
    assert.equal(bad.status, 400);
    assert.equal(
      (await handleBrief(post("x".repeat(9000), { ip: "203.0.113.5" }), env, helpers, { now: NOW })).status,
      413,
    );
  },
);

test(
  `rate: more than ${BRIEF_PER_MINUTE} a minute from an address — 429; more than ${BRIEF_PER_DAY} a day per site — 429`,
  { skip },
  async () => {
    store.clear();
    const { env, rows } = await board();
    const realNow = Date.now;
    Date.now = () => NOW;
    try {
      const codes = [];
      for (let i = 0; i < BRIEF_PER_MINUTE + 1; i++)
        codes.push(
          (await handleBrief(post(GOOD, { ip: "198.51.100.7" }), env, helpers, { now: NOW + i, rand: () => i / 10 }))
            .status,
        );
      assert.deepEqual(codes, [...Array(BRIEF_PER_MINUTE).fill(201), 429]);
      for (let i = 0; i < BRIEF_PER_DAY; i++)
        await handleBrief(post(GOOD, { ip: `192.0.2.${i}` }), env, helpers, {
          now: NOW + 100 + i,
          rand: () => i / 100,
        });
      assert.equal(rows().length, BRIEF_PER_DAY);
      assert.equal(
        (await handleBrief(post(GOOD, { ip: "192.0.2.250" }), env, helpers, { now: NOW + 5000 })).status,
        429,
      );
    } finally {
      Date.now = realNow;
    }
  },
);
