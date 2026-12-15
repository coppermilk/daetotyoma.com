// «Подключения» (просьба Тёмы №275, задача №329): даты токена в /status воркера social, правило состояний shared/connections.mjs
// и задача Тёме от крона воркера go — одна на сбой, на настоящем SQLite (node:sqlite; нет его — тест пропускается). Запуск: npm test.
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
import { spoken } from "../shared/phrases/refusals.mjs";
import { BOARD_SCHEMA, BOARD_EXTRA, listNotes } from "../workers/go/src/board.mjs";

const H = 3_600_000,
  D = 24 * H;
const NOW = Date.parse("2026-12-01T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const net = (id) => CONNECTIONS.find((n) => n.id === id);
const okStatus = (extra = {}) => ({ ok: true, at: iso(NOW - 9 * H), source: "daily", items: 10, ...extra });
const tok = (reloginInDays) => ({ relogin_by: iso(NOW + reloginInDays * D), never: false });

test("tokenDates: только даты, срок входа по сети, сам токен не уходит", () => {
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
    "Pinterest без срока refresh — срок неизвестен",
  );
  assert.equal(tokenDates("instagram", t).relogin_by, iso(NOW + D), "Instagram — срок самого долгого токена");
  assert.equal(
    tokenDates("instagram", { access_token: "x", expires_at: null }).never,
    true,
    "системный токен не истекает",
  );
  assert.equal(tokenDates("youtube", t).relogin_by, null, "YouTube: срок refresh Google не отдаёт");
  assert.equal(tokenDates("tiktok", null), null);
});

test("состояния: ok, soon, expired, failing, off, planned", () => {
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
    "синхронизаций не было 48 ч",
  );
  const off = connectionRow(net("youtube"), { ok: false, error: "Не подключено: откройте /login/youtube" }, [], NOW);
  assert.equal(off.state, "off");
  assert.equal(off.alert.ref, "connections:youtube:off");
  const planned = connectionRow(net("threads"), null, [], NOW);
  assert.equal(planned.state, "planned");
  assert.equal(planned.alert, null);
});

test("срок неизвестен и «не истекает» — не выдумываем дату", () => {
  const yt = connectionRow(net("youtube"), okStatus({ token: { relogin_by: null, never: false } }), [], NOW);
  assert.equal(yt.state, "ok");
  assert.equal(yt.relogin_by, null);
  // the rule says the reason with a code; the edge (spoken) puts the phrase in, the code stays alongside
  assert.deepEqual(yt.reason, { error: "connections.reason_term_unknown", params: {} });
  assert.equal(spoken(yt).reason, "срок неизвестен");
  assert.equal(spoken(yt).reason_code, "connections.reason_term_unknown");
  assert.equal(
    spoken(connectionRow(net("instagram"), okStatus({ token: { relogin_by: null, never: true } }), [], NOW)).reason,
    "токен не истекает",
  );
});

test("сбой синхронизации: задача только после суток без удачной и только сети со входом", () => {
  const events = [
    { platform: "tiktok", ok: false, at: iso(NOW - H) },
    { platform: "tiktok", ok: true, at: iso(NOW - 5 * H) },
  ];
  const fresh = connectionRow(net("tiktok"), okStatus({ ok: false, error: "x", at: iso(NOW - H) }), events, NOW);
  assert.equal(fresh.state, "failing");
  assert.equal(fresh.last_ok_at, iso(NOW - 5 * H));
  assert.equal(fresh.alert, null, "один сбой после удачной синхронизации 5 ч назад — только красная строка");
  const old = [{ platform: "tiktok", ok: true, at: iso(NOW - 30 * H) }];
  const broken = connectionRow(net("tiktok"), okStatus({ ok: false, error: "x", at: iso(NOW - H) }), old, NOW);
  assert.equal(
    broken.alert.ref,
    `connections:tiktok:sync:${iso(NOW - 30 * H)}`,
    "ref держится, пока нет удачной синхронизации",
  );
  const tg = connectionRow(net("telegram"), okStatus({ ok: false, error: "x" }), [], NOW);
  assert.equal(tg.state, "failing");
  assert.equal(tg.alert, null, "Telegram без входа: Тёме нечего сделать за пять минут");
});

test("lastOkAt: удачный статус главнее журнала, журнал — новые сверху", () => {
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

test("модель: все сети, воркер не ответил — всё «не подключено» без дат", () => {
  const m = connectionsModel(
    { tiktok: okStatus({ token: tok(100) }), instagram: okStatus({ token: { relogin_by: null, never: true } }) },
    null,
    NOW,
  );
  assert.equal(m.rows.length, CONNECTIONS.length);
  assert.equal(m.known_deadline, 2);
  assert.equal(m.counts.planned, 5, "не подключали: Threads, X, Snapchat, Bluesky, Google Диск — справочник сетей");
  assert.equal(connectionsModel(null, null, NOW).worker_alive, false);
});

test("текст задачи Тёме: адрес входа и проверка", () => {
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
  "крон go: задача Тёме одна на сбой, с номером и уровнем",
  { skip: sqlite ? false : "нет node:sqlite" },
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
    assert.equal(first.length, 2, "TikTok скоро, Pinterest истёк; Telegram — без задачи");
    assert.deepEqual(await checkConnections(env, { fetchFn, now: NOW + H }), [], "повтор крона — без дублей");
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

test("крон go: /status не ответил — ни задачи, ни исключения", async () => {
  const orig = console.error,
    logged = [];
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
      await checkConnections(env, { fetchFn: async () => new Response("x", { status: 502 }), now: NOW }),
      [],
    );
  } finally {
    console.error = orig;
  }
  assert.ok(logged[0].startsWith("go: подключения:"), logged[0]);
});
