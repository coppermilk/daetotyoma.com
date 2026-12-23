// The queue signal does not wake in vain: at most once per POLICY.queueGapMs and not after a run with no board actions, until there
// are new events on the role's tasks; other events wake as before. No network or database. Run: npm test.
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
/** The role's log: the last run ago ago, with or without a board action. */
const prior = (ago, acted, event = "queue") => {
  const s = memoryStore();
  s.rows.push({ role: "dev", event, note_id: 1, at: NOW - ago, state: "sent" });
  if (acted) s.actions.push({ role: "dev", at: NOW - ago + 5 * MIN });
  return s;
};

test("№509: two queue signals in a row after an empty run — 0 signals", async () => {
  const store = prior(2 * H, false);
  for (const dt of [0, 45 * MIN]) {
    const { r, calls } = await go([Q], store, NOW + dt);
    assert.equal(r.state, "skipped");
    assert.equal(r.detail.error, "wake.queue_idle");
    assert.equal(calls, 0);
  }
  assert.equal(store.rows.length, 1, "a skipped queue goes neither to the backlog nor to «deferred»");
});

test("№509: queue after a non-empty run — not before an hour, after an hour — one", async () => {
  assert.equal((await go([Q], prior(30 * MIN, true))).calls, 0, "30 minutes after the run — too early");
  assert.equal(
    (await go([{ ...Q, afterRun: true }], prior(30 * MIN, true))).calls,
    0,
    "the memo (afterRun) does not bypass the hour either",
  );
  const ok = await go([Q], prior(H + MIN, true));
  assert.equal(ok.r.state, "sent");
  assert.equal(ok.calls, 1);
  assert.equal(POLICY.queueGapMs, H, "the hour lives in one place, POLICY");
  assert.equal((await go([Q], prior(H - MIN, true))).calls, 0);
});

test("№509: a new event on the role's tasks after an empty run brings queue back; a role's first run is not checked", async () => {
  const store = prior(2 * H, false);
  store.rows.push({ role: "dev", event: "reply", note_id: 3, at: NOW - H, state: "held" });
  assert.equal((await go([Q], store)).calls, 1, "a reply in the backlog — wake");
  const own = prior(2 * H, false);
  own.rows.push({ role: "dev", event: "queue", note_id: 1, at: NOW - H, state: "deferred" });
  assert.equal((await go([Q], own)).calls, 0, "a deferred queue is not a new event");
  assert.equal((await go([Q], memoryStore())).calls, 1, "the role was never woken — nothing to check");
  assert.equal(await queueQuiet(prior(2 * H, true), "dev", NOW), null);
});

test("№509: task_assigned, @id and overdue after an empty queue wake; a silenced queue in the same batch is removed from the text", async () => {
  const a = await go([A], prior(40 * MIN, false)); // the pause and "signal not taken" are the old rules, the queue check does not concern them
  assert.equal(a.r.state, "sent", "task_assigned after an empty queue — one signal");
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

test("№509: a manual run skips the check; a sweep after an empty run sends no queue", async () => {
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
  assert.equal(f2.calls.length, 0, "sweep: a run without actions — no queue");
  const f3 = fakeFetch();
  await sweep(env(), { store: prior(90 * MIN, true), fetchFn: f3, now: NOW, roles: rl, tasks: [task] });
  assert.equal(f3.calls.length, 1, "sweep: a run with an action, an hour passed — send");
});
