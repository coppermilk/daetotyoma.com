// Connections: token dates in the social worker's /status, the state rule shared/connections.mjs
// and a task for Tyoma from the go worker's cron — one per failure, on real SQLite (node:sqlite; without it the test is skipped). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenDates } from "../workers/social/src/lib.mjs";
import {
  connectionRow,
  connectionsModel,
  lastOkAt,
  alertTask,
  CONNECTIONS,
  CONN_RULES,
} from "../shared/connections.mjs";
import { checkConnections } from "../workers/go/src/connections.mjs";
import { spoken, refusalPhrase } from "../shared/phrases/refusals.mjs";
import { BOARD_SCHEMA, BOARD_EXTRA, listNotes } from "../workers/go/src/board.mjs";

const H = 3_600_000,
  D = 24 * H;
const NOW = Date.parse("2026-12-01T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const net = (id) => CONNECTIONS.find((n) => n.id === id);
const okStatus = (extra = {}) => ({ ok: true, at: iso(NOW - 9 * H), source: "daily", items: 10, ...extra });
const tok = (reloginInDays) => ({ relogin_by: iso(NOW + reloginInDays * D), never: false });

test("tokenDates: dates only, login expiry per network, the token itself does not leave", () => {
  const t = {
    access_token: "секрет",
    refresh_token: "секрет2",
    expires_at: NOW + D,
    refresh_expires_at: NOW + 300 * D,
    updated_at: "u",
  };
  const tt = tokenDates("tiktok", t);
  assert.deepEqual(tt, {
    expires_at: iso(NOW + D),
    refresh_expires_at: iso(NOW + 300 * D),
    relogin_by: iso(NOW + 300 * D),
    never: false,
    updated_at: "u",
  });
  assert.ok(!JSON.stringify(tt).includes("секрет"));
  assert.equal(
    tokenDates("pinterest", { ...t, refresh_expires_at: null }).relogin_by,
    null,
    "Pinterest without a refresh expiry: expiry unknown",
  );
  assert.equal(tokenDates("instagram", t).relogin_by, iso(NOW + D), "Instagram: the expiry of the longest-lived token");
  assert.equal(
    tokenDates("instagram", { access_token: "x", expires_at: null }).never,
    true,
    "a system token does not expire",
  );
  assert.equal(tokenDates("youtube", t).relogin_by, null, "YouTube: Google does not give the refresh expiry");
  assert.equal(tokenDates("tiktok", null), null);
});

test("states: ok, soon, expired, failing, off, planned", () => {
  assert.equal(connectionRow(net("tiktok"), okStatus({ token: tok(200) }), [], NOW).state, "ok");
  const soon = connectionRow(net("tiktok"), okStatus({ token: tok(5) }), [], NOW);
  assert.equal(soon.state, "soon");
  assert.equal(soon.days_left, 5);
  assert.equal(soon.alert.level, "week");
  const expired = connectionRow(net("pinterest"), okStatus({ token: tok(-1) }), [], NOW);
  assert.equal(expired.state, "expired");
  assert.equal(expired.alert.level, "urgent");
  assert.equal(
    expired.alert.ref,
    soon.alert.ref
      .replace("tiktok", "pinterest")
      .replace(soon.relogin_by.slice(0, 10), expired.relogin_by.slice(0, 10)),
  );
  assert.equal(connectionRow(net("instagram"), okStatus({ ok: false, error: "boom" }), [], NOW).state, "failing");
  assert.equal(
    connectionRow(net("instagram"), okStatus({ at: iso(NOW - (CONN_RULES.staleHours + 1) * H) }), [], NOW).state,
    "failing",
    "no syncs for 48 h",
  );
  const off = connectionRow(net("youtube"), { ok: false, error: "Не подключено: откройте /login/youtube" }, [], NOW);
  assert.equal(off.state, "off");
  assert.equal(off.alert.ref, "connections:youtube:off");
  const planned = connectionRow(net("threads"), null, [], NOW);
  assert.equal(planned.state, "planned");
  assert.equal(planned.alert, null);
});

test("unknown expiry and never-expires: no made-up date", () => {
  const yt = connectionRow(net("youtube"), okStatus({ token: { relogin_by: null, never: false } }), [], NOW);
  assert.equal(yt.state, "ok");
  assert.equal(yt.relogin_by, null);
  // the rule says the reason with a code; the edge (spoken) puts the phrase in, the code stays alongside
  assert.deepEqual(yt.reason, { error: "connections.reason_term_unknown", params: {} });
  assert.equal(spoken(yt).reason, refusalPhrase("connections.reason_term_unknown"));
  assert.equal(spoken(yt).reason_code, "connections.reason_term_unknown");
  assert.equal(
    spoken(connectionRow(net("instagram"), okStatus({ token: { relogin_by: null, never: true } }), [], NOW)).reason,
    refusalPhrase("connections.reason_never_expires"),
  );
});

test("sync failure: a task only after a day without a successful sync and only for networks with a login", () => {
  const events = [
    { platform: "tiktok", ok: false, at: iso(NOW - H) },
    { platform: "tiktok", ok: true, at: iso(NOW - 5 * H) },
  ];
  const fresh = connectionRow(net("tiktok"), okStatus({ ok: false, error: "x", at: iso(NOW - H) }), events, NOW);
  assert.equal(fresh.state, "failing");
  assert.equal(fresh.last_ok_at, iso(NOW - 5 * H));
  assert.equal(fresh.alert, null, "one failure after a successful sync 5 h ago: only a red row");
  const old = [{ platform: "tiktok", ok: true, at: iso(NOW - 30 * H) }];
  const broken = connectionRow(net("tiktok"), okStatus({ ok: false, error: "x", at: iso(NOW - H) }), old, NOW);
  assert.equal(broken.alert.ref, `connections:tiktok:sync:${iso(NOW - 30 * H)}`, "ref holds until a successful sync");
  const tg = connectionRow(net("telegram"), okStatus({ ok: false, error: "x" }), [], NOW);
  assert.equal(tg.state, "failing");
  assert.equal(tg.alert, null, "Telegram has no login: nothing for Tyoma to do in five minutes");
});

test("lastOkAt: a successful status beats the log, the log is newest first", () => {
  assert.equal(lastOkAt("x", { ok: true, at: "A" }, [{ platform: "x", ok: true, at: "B" }]), "A");
  assert.equal(
    lastOkAt("x", { ok: false, at: "A" }, [
      { platform: "y", ok: true, at: "C" },
      { platform: "x", ok: true, at: "B" },
    ]),
    "B",
  );
  assert.equal(lastOkAt("x", { ok: false }, []), null);
});

test("model: all networks; the worker did not answer, so everything is not connected, without dates", () => {
  const m = connectionsModel(
    { tiktok: okStatus({ token: tok(100) }), instagram: okStatus({ token: { relogin_by: null, never: true } }) },
    null,
    NOW,
  );
  assert.equal(m.rows.length, CONNECTIONS.length);
  assert.equal(m.known_deadline, 2);
  assert.equal(
    m.counts.planned,
    5,
    "never connected: Threads, X, Snapchat, Bluesky, Google Drive — the network directory",
  );
  assert.equal(connectionsModel(null, null, NOW).worker_alive, false);
});

test("the text of Tyoma's task: the login address and the check", () => {
  const row = connectionRow(net("tiktok"), okStatus({ token: tok(3) }), [], NOW);
  const { text, expect } = alertTask(spoken(row), "https://s/login/tiktok", "https://p/");
  for (const s of ["TikTok", "https://s/login/tiktok", "https://p/", "3 дн."]) assert.ok(text.includes(s), s);
  assert.ok(expect.includes("TikTok"));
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

test(
  "go cron: one task for Tyoma per failure, with a number and a level",
  { skip: sqlite ? false : "no node:sqlite" },
  async () => {
    const env = { DB: d1() };
    for (const s of BOARD_SCHEMA) await env.DB.prepare(s).run();
    for (const c of BOARD_EXTRA) await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${c}`).run();
    const status = {
      tiktok: okStatus({ token: tok(4) }),
      instagram: okStatus({ token: tok(200) }),
      youtube: okStatus({ token: { relogin_by: null } }),
      pinterest: okStatus({ token: tok(-2) }),
      telegram: okStatus({ ok: false, error: "x" }),
    };
    const fetchFn = async (url) =>
      new Response(JSON.stringify(url.includes("/status") ? status : { events: [] }), { status: 200 });
    const first = await checkConnections(env, { fetchFn, now: NOW });
    assert.equal(first.length, 2, "TikTok soon, Pinterest expired; Telegram without a task");
    assert.deepEqual(await checkConnections(env, { fetchFn, now: NOW + H }), [], "a repeated cron makes no duplicates");
    const list = await listNotes(env, new URLSearchParams({ board: "admin", tag: "подключения" }));
    assert.equal(list.notes.length, 2);
    const byNet = Object.fromEntries(list.notes.map((n) => [n.tags.find((t) => t !== "подключения"), n]));
    assert.equal(byNet.tiktok.level, "week");
    assert.equal(byNet.pinterest.level, "urgent");
    for (const n of list.notes) {
      assert.equal(n.kind, "task");
      assert.equal(n.status, "open");
      assert.equal(n.assignee, "admin");
      assert.ok(n.task_no > 0);
      assert.ok(n.expect);
    }
  },
);

test("go cron: /status did not answer — no task, no exception", async () => {
  const orig = console.error,
    logged = [];
  console.error = (...a) => logged.push(a.join(" "));
  try {
    const env = {
      DB: {
        prepare: () => {
          throw new Error("no database access");
        },
      },
    };
    assert.deepEqual(
      await checkConnections(env, { fetchFn: async () => new Response("x", { status: 502 }), now: NOW }),
      [],
    );
  } finally {
    console.error = orig;
  }
  assert.ok(logged[0].startsWith("go: подключения:"), logged[0]);
});
