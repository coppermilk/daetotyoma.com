// Сигнал queue не будит впустую (№509): не чаще раза в POLICY.queueGapMs и не после запуска без действий на доске, пока нет новых
// событий по задачам роли; остальные события будят как раньше. Без сети и базы. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatch, sweep, memoryStore, queueQuiet, POLICY } from "../workers/go/src/wake.mjs";
import { ROUTINES, TOKENS_VAR } from "../shared/wake.mjs";

const TOK = "sk-ant-oat01-" + "q".repeat(24);
Object.assign(ROUTINES, { dev: "trig_qqqqq2" });
const env = () => ({ [TOKENS_VAR]: JSON.stringify({ dev: TOK }), WAKE_QUIET: "off" });
const R = (extra = {}) => ({
  id: "dev",
  name: "dev",
  kind: "worker",
  state: "active",
  mode: "agent",
  reports_to: null,
  last_seen_at: null,
  ...extra,
});
const roles = new Map([["dev", R()]]);
const fakeFetch = () => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  };
  f.calls = calls;
  return f;
};
const NOW = Date.parse("2026-12-08T10:00:00Z"),
  MIN = 60_000,
  H = 60 * MIN;
const Q = { role: "dev", event: "queue", note: 1, from: null, urgent: false };
const A = { role: "dev", event: "task_assigned", note: 2, from: "lead-site", urgent: false };
const go = (events, store, now = NOW) => {
  const f = fakeFetch();
  return dispatch(env(), events, { store, fetchFn: f, byId: roles, now }).then((r) => ({
    r: r[0],
    calls: f.calls.length,
  }));
};
/** Журнал роли: прошлый запуск ago назад, с действием на доске или без. */
const prior = (ago, acted, event = "queue") => {
  const s = memoryStore();
  s.rows.push({ role: "dev", event, note_id: 1, at: NOW - ago, state: "sent" });
  if (acted) s.actions.push({ role: "dev", at: NOW - ago + 5 * MIN });
  return s;
};

test("№509: два queue подряд после пустого запуска — 0 сигналов", async () => {
  const store = prior(2 * H, false);
  for (const dt of [0, 45 * MIN]) {
    const { r, calls } = await go([Q], store, NOW + dt);
    assert.equal(r.state, "skipped");
    assert.equal(r.detail, "прошлый запуск без действий, новых событий нет");
    assert.equal(calls, 0);
  }
  assert.equal(store.rows.length, 1, "пропущенный queue не пишется ни в копилку, ни в «отложено»");
});

test("№509: queue после непустого запуска — не раньше часа, через час — один", async () => {
  assert.equal((await go([Q], prior(30 * MIN, true))).calls, 0, "30 минут после запуска — рано");
  assert.equal(
    (await go([{ ...Q, afterRun: true }], prior(30 * MIN, true))).calls,
    0,
    "памятка (afterRun) час тоже не обходит",
  );
  const ok = await go([Q], prior(H + MIN, true));
  assert.equal(ok.r.state, "sent");
  assert.equal(ok.calls, 1);
  assert.equal(POLICY.queueGapMs, H, "час — одно место, POLICY");
  assert.equal((await go([Q], prior(H - MIN, true))).calls, 0);
});

test("№509: новое событие по задачам роли после пустого запуска возвращает queue; первый запуск роли — без проверки", async () => {
  const store = prior(2 * H, false);
  store.rows.push({ role: "dev", event: "reply", note_id: 3, at: NOW - H, state: "held" });
  assert.equal((await go([Q], store)).calls, 1, "в копилке ответ — будим");
  const own = prior(2 * H, false);
  own.rows.push({ role: "dev", event: "queue", note_id: 1, at: NOW - H, state: "deferred" });
  assert.equal((await go([Q], own)).calls, 0, "отложенный queue — не новое событие");
  assert.equal((await go([Q], memoryStore())).calls, 1, "роль ни разу не будили — проверять нечего");
  assert.equal(await queueQuiet(prior(2 * H, true), "dev", NOW), null);
});

test("№509: task_assigned, @id и просрочка после пустого queue будят; гашёный queue в пачке с ними из текста убран", async () => {
  const a = await go([A], prior(40 * MIN, false)); // пауза и «сигнал не взят» — прежние правила, проверка queue к ним не относится
  assert.equal(a.r.state, "sent", "task_assigned после пустого queue — один сигнал");
  assert.equal(a.calls, 1);
  const f = fakeFetch();
  const [r] = await dispatch(
    env(),
    [
      Q,
      { role: "dev", event: "mention", note: 5, from: "x", urgent: false },
      { role: "dev", event: "overdue", note: 4, from: null, urgent: false },
    ],
    { store: prior(2 * H, false), fetchFn: f, byId: roles, now: NOW },
  );
  assert.equal(r.state, "sent");
  assert.equal(f.calls.length, 1);
  assert.doesNotMatch(JSON.parse(f.calls[0].init.body).text, /в твоей очереди есть задача в работу/);
});

test("№509: ручной запуск проверку не знает; обход после пустого запуска queue не шлёт", async () => {
  const f = fakeFetch();
  const [m] = await dispatch(env(), [{ role: "dev", event: "manual", note: null, from: "admin", urgent: true }], {
    manual: true,
    store: prior(MIN, false),
    fetchFn: f,
    byId: roles,
    now: NOW,
  });
  assert.equal(m.state, "sent");
  const task = {
    id: 1,
    kind: "task",
    parent_id: null,
    role: "lead-site",
    assignee: "dev",
    status: "open",
    due: "2026-12-20",
    start: null,
    level: null,
    task_no: 509,
    updated_at: "2026-12-08T06:00:00Z",
    created_at: "2026-12-08T06:00:00Z",
  };
  const rl = [R({ last_seen_at: new Date(NOW - 15 * MIN).toISOString() })];
  const f2 = fakeFetch();
  await sweep(env(), { store: prior(90 * MIN, false), fetchFn: f2, now: NOW, roles: rl, tasks: [task] });
  assert.equal(f2.calls.length, 0, "обход: запуск без действий — queue не шлём");
  const f3 = fakeFetch();
  await sweep(env(), { store: prior(90 * MIN, true), fetchFn: f3, now: NOW, roles: rl, tasks: [task] });
  assert.equal(f3.calls.length, 1, "обход: запуск с действием, прошёл час — шлём");
});
