// The wake without idle time: a role with a task in progress is woken again right after a run ends (memo) and by the sweep; tasks
// with a future start, waiting for Tyoma or another role, and an empty queue do not wake; one role — one run. The WAKE_NONSTOP
// flag lifts quiet hours and ceilings — only together with the limit stop (LIMIT_STOP.ready). No network or database. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  workable,
  waitingOnOthers,
  waitingOnSubtasks,
  queueEvent,
  nonstop,
  LIMIT_STOP,
  dispatch,
  sweep,
  memoryStore,
  wakeAfterRun,
  POLICY,
} from "../workers/go/src/wake.mjs";
import { ROUTINES, TOKENS_VAR, wakeText } from "../shared/wake.mjs";

const TOK = "sk-ant-oat01-" + "n".repeat(24);
Object.assign(ROUTINES, { "lead-site": "trig_nnnnn1", dev: "trig_nnnnn2", ceo: "trig_nnnnn3" });
const env = (extra = {}) => ({
  [TOKENS_VAR]: JSON.stringify({ "lead-site": TOK, dev: TOK, ceo: TOK }),
  WAKE_QUIET: "off",
  ...extra,
});
const R = (id, kind, extra = {}) => ({
  id,
  name: id,
  kind,
  state: "active",
  mode: kind === "owner" ? "human" : "agent",
  reports_to: null,
  last_seen_at: null,
  ...extra,
});
const fakeFetch = () => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  };
  f.calls = calls;
  return f;
};
const T = (o) => ({
  id: 1,
  kind: "task",
  parent_id: null,
  role: "lead-site",
  assignee: "dev",
  status: "open",
  due: "2026-12-03",
  start: null,
  level: null,
  task_no: 357,
  updated_at: "2026-12-01T08:00:00Z",
  created_at: "2026-12-01T08:00:00Z",
  ...o,
});
const NOW = Date.parse("2026-12-01T10:00:00Z"),
  TODAY = "2026-12-01";

test("workable: open и doing, начало не позже сегодня; будущий start, сдано, чужое и ждущее Тёму или другую роль — нет; срочное первым", () => {
  // replies on the board are one level deep: a task set "in a task's thread" gets the thread root's parent_id
  const tasks = [
    T({ id: 1, level: "week", due: "2026-12-02" }),
    T({ id: 2, level: "urgent", due: "2026-12-05", status: "doing" }),
    T({ id: 3, start: "2026-12-02" }), // starts tomorrow
    T({ id: 4, status: "done" }),
    T({ id: 5, assignee: "lead-site" }),
    T({ id: 6, parent_id: 100, level: "urgent" }), // waits for Tyoma: dev set him a task in the same thread
    T({ id: 60, parent_id: 100, assignee: "admin", role: "dev" }),
    T({ id: 7, level: "urgent" }), // the thread root; dev split the work to ceo with a reply in it
    T({ id: 70, parent_id: 7, assignee: "ceo", role: "dev", status: "doing" }),
    T({ id: 8, parent_id: 200, level: "urgent" }), // the task for Tyoma in the thread is already done — not waiting
    T({ id: 80, parent_id: 200, assignee: "admin", role: "dev", status: "done" }),
    T({ id: 9, parent_id: 300, level: "urgent", due: "2026-12-01" }), // the thread has an open task for Tyoma, but dev did not set it — not about dev
    T({ id: 90, parent_id: 300, assignee: "admin", role: "lead-site" }),
  ];
  assert.deepEqual(
    [...waitingOnOthers(tasks)].sort((a, b) => a - b),
    [6, 7],
  );
  assert.deepEqual(
    workable("dev", tasks, TODAY).map((t) => t.id),
    [9, 8, 2, 1],
    "срочные по сроку, потом остальные",
  );
  assert.deepEqual(
    workable("dev", [T({ start: TODAY })], TODAY).map((t) => t.id),
    [1],
    "начало сегодня — делаемая",
  );
  assert.equal(queueEvent("dev", [], TODAY), null, "пустая очередь — не будим");
  assert.deepEqual(queueEvent("dev", tasks, TODAY, true), {
    role: "dev",
    event: "queue",
    note: 9,
    no: 357,
    from: null,
    urgent: true,
    afterRun: true,
  });
});

test("№446: задача в doing с открытой подзадачей у другой роли сигналом queue не будит; срок родителя, закрытая подзадача, своя роль и Тёма — как прежде", () => {
  const parent = (o) => T({ id: 1, task_no: 10, status: "doing", due: "2026-12-05", ...o });
  const child = (o) =>
    T({ id: 2, task_no: 11, parent_no: 10, assignee: "ceo", role: "lead-site", status: "open", ...o });
  const ids = (tasks) => workable("dev", tasks, TODAY).map((t) => t.id);
  assert.deepEqual(ids([parent(), child()]), [], "ждёт подзадачу чужой роли (open)");
  assert.deepEqual(ids([parent(), child({ status: "doing" })]), [], "подзадача в работе — тоже ждёт");
  assert.deepEqual(ids([parent({ due: TODAY }), child()]), [1], "срок родителя наступил — снова делаемая");
  assert.deepEqual(ids([parent(), child({ status: "done" })]), [1], "подзадача сдана — родитель делаемый");
  assert.ok(ids([parent(), child({ assignee: "dev" })]).includes(1), "подзадача у той же роли — как сейчас");
  assert.deepEqual(
    ids([parent(), child({ assignee: "admin" })]),
    [1],
    "подзадача у Тёмы — как сейчас (ждёт Тёму решает тред)",
  );
  assert.deepEqual(ids([parent({ status: "open" }), child()]), [1], "родитель ещё не в работе — делаемый");
  assert.deepEqual([...waitingOnSubtasks([parent(), child()], TODAY)], [1]);
  assert.deepEqual(queueEvent("dev", [parent(), child()], TODAY), null, "очередь пуста — события queue нет");
});

test("после памятки: роль «на связи» и пауза не мешают — будится сразу, один запуск; без делаемой задачи — нет", async () => {
  const roles = new Map([["dev", R("dev", "worker", { last_seen_at: new Date(NOW - 10_000).toISOString() })]]);
  // the last run was two hours ago and left an action on the board: queue does not suppress it
  const store = memoryStore();
  store.rows.push({ role: "dev", event: "task_assigned", note_id: 1, at: NOW - 120 * 60_000, state: "sent" });
  store.actions.push({ role: "dev", at: NOW - 100 * 60_000 });
  const f = fakeFetch();
  const e = queueEvent("dev", [T({})], TODAY, true);
  const [r1] = await dispatch(env(), [e], { store, fetchFn: f, byId: roles, now: NOW });
  assert.equal(r1.state, "sent");
  assert.match(
    JSON.parse(f.calls[0].init.body).text,
    /в твоей очереди есть задача в работу — продолжай с неё \(запуск без простоя\) · №357/,
  );
  // a second memo 30 s later (a double write) — no second run (one role — one run; queue at most once an hour)
  const [r2] = await dispatch(env(), [e], { store, fetchFn: f, byId: roles, now: NOW + 30_000 });
  assert.equal(r2.state, "skipped");
  assert.equal(f.calls.length, 1);
  // without the afterRun mark the same event during the pause and while online is deferred, as before
  const [r3] = await dispatch(env(), [{ ...e, afterRun: undefined }], {
    store: memoryStore(),
    fetchFn: fakeFetch(),
    byId: roles,
    now: NOW,
  });
  assert.equal(r3.state, "deferred");
});

test("wakeAfterRun: памятка с делаемой задачей ставит запуск в фоне, с пустой очередью — нет; без токенов — молчит", async () => {
  const roles = new Map([["dev", R("dev", "worker", { last_seen_at: new Date(NOW - 5_000).toISOString() })]]);
  const go = async (tasks) => {
    const waits = [],
      f = fakeFetch();
    wakeAfterRun({ waitUntil: (p) => waits.push(p) }, env(), "dev", {
      tasks,
      byId: roles,
      store: memoryStore(),
      fetchFn: f,
      now: NOW,
    });
    await Promise.all(waits);
    return { waits: waits.length, calls: f.calls.length };
  };
  assert.deepEqual(await go([T({})]), { waits: 1, calls: 1 });
  assert.deepEqual(await go([T({ status: "done" })]), { waits: 1, calls: 0 });
  wakeAfterRun({ waitUntil: () => assert.fail("без токенов будильник молчит") }, {}, "dev");
});

test("обход: роль взяла прошлый сигнал и закончила запуск, задача осталась — будит «queue»; ещё работает, не взяла сигнал или ни разу не будили — нет", async () => {
  const tasks = [T({})];
  const go = async (seenAgo, lastAgo) => {
    const roles = [
      R("dev", "worker", { last_seen_at: seenAgo == null ? null : new Date(NOW - seenAgo).toISOString() }),
    ];
    const store = memoryStore();
    if (lastAgo != null) {
      store.rows.push({ role: "dev", event: "task_assigned", note_id: 1, at: NOW - lastAgo, state: "sent" });
      store.actions.push({ role: "dev", at: NOW - lastAgo + 60_000 });
    }
    const f = fakeFetch();
    const res = await sweep(env(), { store, fetchFn: f, now: NOW, roles, tasks });
    return (
      res.map((r) => `${r.role}:${r.state}`).join(",") +
      (f.calls.length ? " " + JSON.parse(f.calls[0].init.body).text.split("\n")[1] : "")
    );
  };
  assert.match(await go(15 * 60_000, 90 * 60_000), /^dev:sent • в твоей очереди есть задача в работу .* · №357/);
  assert.equal(await go(60_000, 90 * 60_000), "", "ходил минуту назад — запуск ещё идёт");
  assert.equal(await go(100 * 60_000, 90 * 60_000), "", "сигнал не взят — сломанную рутину не долбим");
  assert.equal(await go(15 * 60_000, null), "", "ни разу не будили — страховка расписанием, не обходом");
  // tasks with a future start do not wake
  const store = memoryStore();
  store.rows.push({ role: "dev", event: "task_assigned", note_id: 1, at: NOW - 90 * 60_000, state: "sent" });
  const roles = [R("dev", "worker", { last_seen_at: new Date(NOW - 15 * 60_000).toISOString() })];
  assert.deepEqual(
    await sweep(env(), { store, fetchFn: fakeFetch(), now: NOW, roles, tasks: [T({ start: "2026-12-04" })] }),
    [],
  );
});

test("WAKE_NONSTOP: без стопа по лимиту (№345) ничего не меняет; со стопом — тихие часы и потолки для агентов сняты, Тёму не будят", async () => {
  const night = Date.parse("2026-12-01T23:30:00Z"); // 00:30 Vienna time
  const roles = new Map([
    ["dev", R("dev", "worker")],
    ["admin", R("admin", "owner")],
  ]);
  const ev = { role: "dev", event: "reply", note: 1, from: null, urgent: false }; // not queue: that one is suppressed before the ceilings
  const quiet = env({ WAKE_QUIET: "23-7", WAKE_NONSTOP: "on" });
  const full = () => {
    const s = memoryStore();
    for (let i = 0; i < POLICY.perRoleHour; i++)
      s.rows.push({ role: "dev", event: "reply", note_id: i, at: NOW - 59 * 60_000 + i, state: "sent" });
    return s;
  };
  assert.equal(LIMIT_STOP.ready, true, "стоп по лимиту в коде есть (№345, limit.mjs)");
  LIMIT_STOP.ready = false; // the lock: without the stop the flag changes nothing
  try {
    assert.equal(nonstop(quiet), false);
    assert.equal(
      (await dispatch(quiet, [ev], { store: memoryStore(), fetchFn: fakeFetch(), byId: roles, now: night }))[0].detail
        .error,
      "wake.quiet_hours",
    );
    assert.equal(
      (
        await dispatch(env({ WAKE_NONSTOP: "on" }), [ev], {
          store: full(),
          fetchFn: fakeFetch(),
          byId: roles,
          now: NOW,
        })
      )[0].detail.error,
      "wake.role_hour",
    );
  } finally {
    LIMIT_STOP.ready = true;
  }
  {
    assert.equal(nonstop(quiet), true);
    assert.equal(nonstop(env()), false, "стоп есть, флага нет — как раньше");
    assert.equal(
      (await dispatch(quiet, [ev], { store: memoryStore(), fetchFn: fakeFetch(), byId: roles, now: night }))[0].state,
      "sent",
      "ночью будит",
    );
    assert.equal(
      (
        await dispatch(env({ WAKE_NONSTOP: "on" }), [ev], {
          store: full(),
          fetchFn: fakeFetch(),
          byId: roles,
          now: NOW,
        })
      )[0].state,
      "sent",
      "потолок в час снят",
    );
    assert.equal(
      (
        await dispatch(quiet, [{ ...ev, role: "admin" }], {
          store: memoryStore(),
          fetchFn: fakeFetch(),
          byId: roles,
          now: night,
          dry: true,
        })
      )[0].state,
      "skipped",
      "Тёму не будят",
    );
  }
});

test("wakeText: событие queue названо словами, без текста заметок", () => {
  const text = wakeText([{ event: "queue", note: 1439, no: 357, from: null }]);
  assert.match(text, /в твоей очереди есть задача в работу — продолжай с неё/);
  assert.match(text, /task\/357/);
});
