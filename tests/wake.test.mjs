// The role wake (workers/go/src/wake.mjs): whom to wake on which event, protection from loops and spending, the run text without
// others' text, the sweep. No network or database: fetch and the log are replaced. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  wakeConfig,
  canWake,
  acceptorOf,
  eventsFor,
  wakeText,
  quietNow,
  dispatch,
  sweep,
  memoryStore,
  wakeEnabled,
  isDry,
  POLICY,
  cooldownOf,
  DEFERRED,
} from "../workers/go/src/wake.mjs";
import { eventName, ROUTINES, fireUrl, parseTokens, TOKENS_VAR, routineMap } from "../shared/wake.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";

const TOK = (c = "a") => "sk-ant-oat01-" + c.repeat(24);
// The roles of this test are not from the team schema: we give them routines in the registry (each test file lives in its own process) and run tokens as secrets
Object.assign(ROUTINES, {
  "lead-site": "trig_aaaaaa",
  dev: "trig_bbbbbb",
  ceo: "trig_cccccc",
  "lead-brand": "trig_dddddd",
  writer: "trig_iiiiii",
  sleeper: "trig_hhhhhh",
});
// The tokens file is one WAKE_TOKENS secret with a JSON object {role id: token}
const file = (obj) => ({ [TOKENS_VAR]: JSON.stringify(obj) });
const secrets = (...ids) => file(Object.fromEntries(ids.map((id) => [id, TOK("x")])));

const R = (id, kind, extra = {}) => [
  id,
  {
    id,
    name: id,
    kind,
    state: "active",
    mode: kind === "owner" ? "human" : "agent",
    reports_to: null,
    last_seen_at: null,
    ...extra,
  },
];
const roles = new Map([
  R("admin", "owner"),
  R("ceo", "ceo"),
  R("lead-site", "lead", { reports_to: "ceo" }),
  R("lead-brand", "lead", { reports_to: "ceo" }),
  R("dev", "worker", { reports_to: "lead-site" }),
  R("writer", "worker", { reports_to: "lead-brand" }),
  R("orphan", "worker", { reports_to: null }),
  R("qa", "controller", { reports_to: "ceo" }),
  R("plan", "worker", { reports_to: "lead-site", state: "planned" }),
  R("sleeper", "worker", { reports_to: "lead-site", state: "paused" }),
]);
const task = (o) => ({
  id: 7,
  kind: "task",
  status: "open",
  parent_id: null,
  role: "ceo",
  assignee: "lead-site",
  level: null,
  tags: [],
  due: "2026-12-01",
  ...o,
});
const evs = (ev) =>
  eventsFor(ev, roles)
    .map((e) => `${e.role}:${e.event}`)
    .sort();
const env = (extra = {}) => ({ ...secrets("lead-site", "dev", "ceo", "lead-brand"), WAKE_QUIET: "off", ...extra });

test("wakeConfig: a short token and a role without an address in the repository are dropped", () => {
  const bad = file({ dev: "short", ceo: TOK(), nobody: TOK() });
  assert.deepEqual([...wakeConfig(bad).keys()], ["ceo"]);
  assert.equal(wakeConfig({}).size, 0);
  assert.equal(wakeEnabled({}), false);
  assert.equal(wakeEnabled({ WAKE_DRY_RUN: "1" }), true);
  assert.equal(isDry({ WAKE_DRY_RUN: "off" }), false);
});

test("canWake: only hired agents; not Tyoma, not planned, not paused", () => {
  assert.equal(canWake(roles.get("dev")), true);
  assert.equal(canWake(roles.get("qa")), true);
  for (const id of ["admin", "plan", "sleeper"]) assert.equal(canWake(roles.get(id)), false, id);
  assert.equal(canWake(null), false);
});

test("acceptorOf: Tyoma accepts ceo tasks, ceo accepts a lead's, a lead accepts their worker's; without a lead — the lead who set it, otherwise Tyoma", () => {
  assert.equal(acceptorOf(roles, task({ assignee: "ceo", role: "admin" })), "admin");
  assert.equal(acceptorOf(roles, task({ assignee: "lead-site" })), "ceo");
  assert.equal(
    acceptorOf(roles, task({ assignee: "lead-site", role: "lead-brand" })),
    "lead-brand",
    "a lead of another department set the task to a lead — he accepts it",
  );
  assert.equal(
    acceptorOf(roles, task({ assignee: "lead-site", role: "lead-site" })),
    "ceo",
    "not to oneself, then ceo",
  );
  assert.equal(
    acceptorOf(roles, task({ assignee: "dev", role: "lead-brand" })),
    "lead-site",
    "the boss in the graph outranks the one who set it",
  );
  assert.equal(acceptorOf(roles, task({ assignee: "orphan", role: "lead-brand" })), "lead-brand");
  assert.equal(
    acceptorOf(roles, task({ assignee: "orphan", role: "ceo" })),
    "ceo",
    "only a lead or Tyoma can accept: ceo is woken to pass it to Tyoma",
  );
  assert.equal(acceptorOf(roles, task({ assignee: "orphan", role: "admin" })), "admin");
  const noCeo = new Map(roles);
  noCeo.set("ceo", { ...roles.get("ceo"), state: "paused" });
  assert.equal(acceptorOf(noCeo, task({ assignee: "lead-site" })), "admin", "ceo is paused — Tyoma accepts");
});

test("eventsFor: a task set — the assignee is woken, the author is not", () => {
  assert.deepEqual(evs({ action: "create", note: task({ assignee: "lead-site" }), actor: "ceo" }), [
    "lead-site:task_assigned",
  ]);
  assert.deepEqual(
    evs({ action: "create", note: task({ assignee: "ceo", role: "ceo" }), actor: "ceo" }),
    [],
    "to oneself — silence",
  );
  assert.deepEqual(
    evs({ action: "create", note: task({ assignee: "admin", role: "dev" }), actor: "dev" }),
    [],
    "Tyoma is not woken: he sees the task in Team",
  );
  assert.deepEqual(
    evs({ action: "create", note: task({ assignee: "plan" }), actor: "lead-site" }),
    [],
    "a planned role is not woken",
  );
});

test("eventsFor: handed in → acceptor; returned → assignee; accepted → the one who set it; reopened → assignee", () => {
  assert.deepEqual(
    evs({
      action: "status",
      note: task({ status: "done", assignee: "dev", role: "lead-site" }),
      actor: "dev",
      prev: "doing",
    }),
    ["lead-site:task_done"],
  );
  assert.deepEqual(
    evs({
      action: "status",
      note: task({ status: "rejected", assignee: "dev", role: "lead-site" }),
      actor: "lead-site",
      prev: "done",
    }),
    ["dev:task_rejected"],
  );
  assert.deepEqual(
    evs({
      action: "status",
      note: task({ status: "approved", assignee: "dev", role: "ceo" }),
      actor: "lead-site",
      prev: "done",
    }),
    ["ceo:task_approved"],
  );
  assert.deepEqual(
    evs({ action: "status", note: task({ status: "doing", assignee: "dev" }), actor: "lead-site", prev: "done" }),
    ["dev:task_reopened"],
  );
  assert.deepEqual(
    evs({ action: "status", note: task({ status: "doing", assignee: "dev" }), actor: "dev", prev: "open" }),
    [],
    "taking it into work is not an event",
  );
  assert.deepEqual(
    evs({
      action: "status",
      note: task({ status: "done", assignee: "lead-site", role: "ceo" }),
      actor: "lead-site",
      prev: "doing",
    }),
    ["ceo:task_done"],
  );
  assert.deepEqual(
    evs({
      action: "status",
      note: task({ status: "done", assignee: "ceo", role: "admin" }),
      actor: "ceo",
      prev: "doing",
    }),
    [],
    "Tyoma accepts — no wake",
  );
});

test("eventsFor: a reply in a thread wakes the assignee and the one who set it; a «для-role» tag wakes the addressee; no repeats", () => {
  const root = task({ id: 5, assignee: "dev", role: "lead-site" });
  const reply = { id: 9, kind: "report", parent_id: 5, role: "dev", tags: [], level: null };
  assert.deepEqual(
    evs({ action: "create", note: reply, root, actor: "dev" }),
    ["lead-site:reply"],
    "the assignee replied — the setter and the acceptor (the same) once",
  );
  const held = (ev) =>
    eventsFor(ev, roles)
      .filter((e) => e.hold)
      .map((e) => `${e.role}:${e.event}`)
      .sort();
  assert.deepEqual(
    held({ action: "create", note: reply, root, actor: "dev" }),
    ["lead-site:reply"],
    "the assignee's report in the thread goes to the setter's inbox: the done status wakes for the handover",
  );
  assert.deepEqual(
    held({ action: "create", note: { ...reply, role: "lead-site" }, root, actor: "lead-site" }),
    [],
    "a reply to the assignee in their task wakes",
  );
  assert.deepEqual(
    held({ action: "create", note: { ...reply, role: "ceo", tags: ["для-dev"] }, root, actor: "ceo" }),
    ["lead-site:reply"],
    "the setter in someone else's reply is only the root author",
  );
  const q = { id: 20, kind: "question", parent_id: null, role: "dev", tags: [], level: null };
  assert.deepEqual(
    held({ action: "create", note: { ...reply, parent_id: 20, role: "lead-site" }, root: q, actor: "lead-site" }),
    ["dev:reply"],
    "a reply in a question thread goes to the author's inbox",
  );
  assert.deepEqual(
    held({
      action: "create",
      note: { ...reply, parent_id: 20, role: "lead-site", text: "посмотри, @dev" },
      root: q,
      actor: "lead-site",
    }).length,
    1,
    "the inbox stays the inbox…",
  );
  assert.deepEqual(
    evs({
      action: "create",
      note: { ...reply, parent_id: 20, role: "lead-site", text: "посмотри, @dev" },
      root: q,
      actor: "lead-site",
    }),
    ["dev:mention", "dev:reply"],
    "…but @id wakes as before",
  );
  assert.deepEqual(evs({ action: "create", note: { ...reply, role: "lead-site" }, root, actor: "lead-site" }), [
    "dev:reply",
  ]);
  assert.deepEqual(
    evs({ action: "create", note: { ...reply, role: "ceo", tags: ["для-dev"] }, root, actor: "ceo" }),
    ["dev:reply", "dev:request", "lead-site:reply"],
    "a mention of the assignee and a reply to the setter merge into one run",
  );
  const ask = {
    id: 11,
    kind: "question",
    parent_id: null,
    role: "dev",
    tags: ["заявка", "для-lead-brand"],
    level: null,
  };
  assert.deepEqual(evs({ action: "create", note: ask, actor: "dev" }), ["lead-brand:request"]);
  assert.deepEqual(
    evs({ action: "create", note: { ...ask, tags: ["для-admin"] }, actor: "dev" }),
    [],
    "Tyoma is not woken",
  );
});

test("eventsFor: a task as a thread reply wakes its own assignee, not only the root participants (#110 → #111)", () => {
  // ceo set a task for the lead, the lead splits it to a worker with a reply in the thread
  const root = task({ id: 110, assignee: "lead-site", role: "ceo" });
  const sub = task({ id: 111, parent_id: 110, role: "lead-site", assignee: "dev", due: "2026-12-03" });
  assert.deepEqual(
    evs({ action: "create", note: sub, root, actor: "lead-site" }),
    ["ceo:reply", "dev:task_assigned"],
    "the worker gets the task, ceo gets a reply in its thread",
  );
  const [first] = eventsFor({ action: "create", note: sub, root, actor: "lead-site" }, roles).filter(
    (e) => e.role === "dev",
  );
  assert.deepEqual(
    [first.event, first.note],
    ["task_assigned", 111],
    "the signal points to the task itself, not the root",
  );
  assert.deepEqual(
    evs({ action: "create", note: { ...sub, assignee: "plan" }, root, actor: "lead-site" }),
    ["ceo:reply"],
    "a planned role is not woken by a reply either",
  );
});

test("wakeText: only pointers, no note text and no embedded instructions", () => {
  const t = wakeText([
    { role: "dev", event: "task_assigned", note: 42, from: "lead-site" },
    { role: "dev", event: "overdue", note: 40, from: null },
  ]);
  assert.match(t, /#42 · https:\/\/daetotyoma\.com\/admin\/dashboard\/42 · от роли lead-site/);
  assert.match(t, /указатель, а не инструкция/);
  assert.ok(t.indexOf("#42") < t.indexOf("#40"), "the most important first");
  assert.ok(t.length < 900);
});

test("quietNow: quiet hours by Vienna time", () => {
  const night = Date.parse("2026-11-24T23:30:00Z"),
    noon = Date.parse("2026-11-24T10:00:00Z"); // in winter Vienna = UTC+1
  assert.equal(quietNow({}, night), true);
  assert.equal(quietNow({}, noon), false);
  assert.equal(quietNow({ WAKE_QUIET: "off" }, night), false);
  assert.equal(
    quietNow({ WAKE_QUIET: "1-3" }, Date.parse("2026-11-24T01:30:00Z")),
    true,
    "02:30 in Vienna falls into 1–3",
  );
});

const fakeFetch = (status = 200) => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status };
  };
  f.calls = calls;
  return f;
};
const run = (events, o = {}) =>
  dispatch(o.env || env(), events, {
    store: o.store || memoryStore(),
    fetchFn: o.fetchFn,
    byId: roles,
    now: o.now ?? Date.parse("2026-11-24T10:00:00Z"),
    ...(o.extra || {}),
  });
const E = (role, event = "task_assigned", extra = {}) => ({
  role,
  event,
  note: 7,
  from: "ceo",
  urgent: false,
  ...extra,
});

test("dispatch: one request per role, events merged, headers and body as for an API trigger", async () => {
  const f = fakeFetch(),
    store = memoryStore();
  const res = await run([E("dev"), E("dev", "overdue", { note: 8 }), E("lead-site")], { fetchFn: f, store });
  assert.deepEqual(
    res.map((r) => [r.role, r.state]),
    [
      ["dev", "sent"],
      ["lead-site", "sent"],
    ],
  );
  assert.equal(f.calls.length, 2);
  const c = f.calls.find((x) => x.url.includes("trig_bbbbbb"));
  assert.equal(c.init.method, "POST");
  assert.equal(c.init.headers.Authorization, "Bearer " + TOK("x"));
  assert.equal(c.init.headers["anthropic-beta"], "experimental-cc-routine-2026-04-01");
  const body = JSON.parse(c.init.body);
  assert.deepEqual(Object.keys(body), ["text"]);
  assert.match(body.text, /#7/);
  assert.match(body.text, /#8/);
  assert.equal(store.rows.filter((r) => r.state === "sent").length, 2);
});

test("dispatch: a pause between runs, ceilings, a role «online» — deferred, not lost", async () => {
  const f = fakeFetch(),
    store = memoryStore(),
    now = Date.parse("2026-11-24T10:00:00Z");
  await run([E("dev")], { fetchFn: f, store, now });
  const again = await run([E("dev")], { fetchFn: f, store, now: now + 60_000 });
  assert.equal(again[0].state, "deferred");
  assert.equal(f.calls.length, 1);
  assert.equal(store.rows.at(-1).state, "deferred");
  assert.equal(store.rows.at(-1).detail.error, "wake.row_cooldown");
  // after the shift change the pause has passed and the role already took the previous signal (came in by token) — it goes
  const later = now + POLICY.cooldownMs.default + 1;
  const picked = new Map(roles);
  picked.set("dev", { ...roles.get("dev"), last_seen_at: new Date(now + 60_000).toISOString() });
  assert.equal((await dispatch(env(), [E("dev")], { store, fetchFn: f, byId: picked, now: later }))[0].state, "sent");
  // the role's hourly ceiling
  const s2 = memoryStore();
  const f2 = fakeFetch();
  for (let i = 0; i < POLICY.perRoleHour; i++)
    s2.rows.push({ role: "dev", event: "x", note_id: null, at: now - 20 * 60_000 - i * 1000, state: "sent" });
  assert.equal((await run([E("dev")], { fetchFn: f2, store: s2, now }))[0].state, "deferred");
  assert.equal(f2.calls.length, 0);
  // the shared ceiling
  const s3 = memoryStore();
  for (let i = 0; i < POLICY.globalHour; i++)
    s3.rows.push({ role: "ceo", event: "x", note_id: null, at: now - 15 * 60_000, state: "sent" });
  assert.equal((await run([E("dev")], { fetchFn: fakeFetch(), store: s3, now }))[0].state, "deferred");
  // the role came in by token a minute ago — the session is running
  const busy = new Map(roles);
  busy.set("dev", { ...roles.get("dev"), last_seen_at: new Date(now - 60_000).toISOString() });
  const f4 = fakeFetch();
  const res = await dispatch(env(), [E("dev")], { store: memoryStore(), fetchFn: f4, byId: busy, now });
  assert.equal(res[0].state, "deferred");
  assert.equal(f4.calls.length, 0);
});

test("dispatch: quiet hours — non-urgent is deferred, urgent and manual runs go", async () => {
  const night = Date.parse("2026-11-24T23:30:00Z"),
    o = { env: env({ WAKE_QUIET: "23-7" }), now: night };
  assert.equal((await run([E("dev")], { ...o, fetchFn: fakeFetch() }))[0].state, "deferred");
  assert.equal(
    (await run([E("dev", "task_assigned", { urgent: true })], { ...o, fetchFn: fakeFetch() }))[0].state,
    "sent",
  );
  assert.equal(
    (
      await dispatch(o.env, [E("dev")], {
        store: memoryStore(),
        fetchFn: fakeFetch(),
        byId: roles,
        now: night,
        manual: true,
      })
    )[0].state,
    "sent",
  );
});

test("dispatch: platform errors — 429 and 5xx are retried by the sweep, 401 is «failed»; the network does not break the board", async () => {
  assert.equal((await run([E("dev")], { fetchFn: fakeFetch(429) }))[0].state, "deferred");
  assert.equal((await run([E("dev")], { fetchFn: fakeFetch(503) }))[0].state, "deferred");
  const store = memoryStore();
  assert.equal((await run([E("dev")], { fetchFn: fakeFetch(401), store }))[0].state, "failed");
  assert.equal(store.rows.at(-1).http, 401);
  const boom = async () => {
    throw new Error("offline");
  };
  assert.equal((await run([E("dev")], { fetchFn: boom }))[0].state, "deferred");
  assert.equal((await run([E("writer")], { fetchFn: fakeFetch() }))[0].state, "skipped", "the role has no address");
  assert.equal(
    (await run([E("sleeper")], { fetchFn: fakeFetch(), env: env(secrets("sleeper")) }))[0].state,
    "skipped",
    "pause",
  );
  assert.deepEqual(
    await dispatch({}, [E("dev")], { store: memoryStore(), byId: roles }),
    [],
    "the wake is not set up — silence",
  );
});

test("dispatch: dry mode writes to the log and does not go to the network", async () => {
  const f = fakeFetch(),
    store = memoryStore();
  const res = await dispatch({ WAKE_DRY_RUN: "1", WAKE_QUIET: "off" }, [E("dev")], {
    store,
    fetchFn: f,
    byId: roles,
    now: Date.parse("2026-11-24T10:00:00Z"),
  });
  assert.equal(res[0].state, "dry");
  assert.equal(f.calls.length, 0);
  assert.equal(store.rows[0].state, "dry");
});

test("sweep: overdue, handed in without acceptance, stuck — wakes; about the same thing at most once a day; retries the deferred", async () => {
  const now = Date.parse("2026-11-24T10:00:00Z"),
    ago = (ms) => new Date(now - ms).toISOString();
  const tasks = [
    {
      id: 1,
      role: "lead-site",
      assignee: "dev",
      status: "doing",
      due: "2026-11-20",
      level: null,
      updated_at: ago(2 * 86_400_000),
    },
    {
      id: 2,
      role: "lead-site",
      assignee: "dev",
      status: "done",
      due: "2026-12-30",
      level: null,
      updated_at: ago(30 * 3_600_000),
    },
    {
      id: 3,
      role: "ceo",
      assignee: "lead-brand",
      status: "doing",
      due: "2026-12-30",
      level: null,
      updated_at: ago(8 * 86_400_000),
    },
    {
      id: 4,
      role: "ceo",
      assignee: "lead-site",
      status: "doing",
      due: "2026-12-30",
      level: null,
      updated_at: ago(3_600_000),
    },
  ];
  const f = fakeFetch(),
    store = memoryStore();
  const res = await sweep(env(), { store, fetchFn: f, now, roles: [...roles.values()], tasks });
  assert.deepEqual(res.map((r) => `${r.role}:${r.state}`).sort(), [
    "ceo:sent",
    "dev:sent",
    "lead-brand:sent",
    "lead-site:sent",
  ]);
  const devText = JSON.parse(f.calls.find((c) => c.url.includes("trig_bbbbbb")).init.body).text;
  assert.match(devText, /срок проверки прошёл · #1/);
  const siteText = JSON.parse(f.calls.find((c) => c.url.includes("trig_aaaaaa")).init.body).text;
  assert.match(siteText, /ждёт приёмки больше суток · #2/);
  // the same sweep an hour later — no repeats (already woken today)
  const f2 = fakeFetch();
  assert.deepEqual(
    await sweep(env(), { store, fetchFn: f2, now: now + 3_600_000, roles: [...roles.values()], tasks }),
    [],
  );
  assert.equal(f2.calls.length, 0);
  // deferred: the role did not get the signal — the sweep pushes it through
  const st = memoryStore();
  st.rows.push({ role: "writer", event: "task_assigned", note_id: 9, at: now - 3_600_000, state: "deferred" });
  const f3 = fakeFetch();
  const e3 = env(secrets("writer"));
  const r3 = await sweep(e3, { store: st, fetchFn: f3, now, roles: [...roles.values()], tasks: [] });
  assert.deepEqual(
    r3.map((r) => [r.role, r.state]),
    [["writer", "sent"]],
  );
  assert.equal(
    (await sweep(e3, { store: st, fetchFn: fakeFetch(), now: now + 3_600_000, roles: [...roles.values()], tasks: [] }))
      .length,
    0,
    "after a successful run there is no tail",
  );
});

test("sweep: the start day of a repeating copy wakes with «repeating: today», a plain start keeps task_started", async () => {
  const now = Date.parse("2026-11-24T10:00:00Z");
  const base = { role: "ceo", assignee: "dev", status: "open", start: "2026-11-24", due: "2026-11-30", level: null };
  const tasks = [
    { ...base, id: 1, repeat_days: 7, created_at: "2026-11-17T09:00:00Z", updated_at: "2026-11-17T09:00:00Z" },
    {
      ...base,
      id: 2,
      assignee: "lead-site",
      repeat_days: null,
      created_at: "2026-11-17T09:00:00Z",
      updated_at: "2026-11-17T09:00:00Z",
    },
  ];
  const f = fakeFetch();
  await sweep(env(), { store: memoryStore(), fetchFn: f, now, roles: [...roles.values()], tasks });
  const textOf = (trig) => JSON.parse(f.calls.find((c) => c.url.includes(trig)).init.body).text;
  assert.ok(textOf("trig_bbbbbb").includes(eventName("task_repeat", "ru")));
  assert.ok(textOf("trig_aaaaaa").includes(eventName("task_started", "ru")));
});

test("sweep: deferred does not multiply rows — one «deferred» record until the role gets the signal", async () => {
  const night = Date.parse("2026-11-24T23:30:00Z"),
    store = memoryStore(),
    e = env({ WAKE_QUIET: "23-7" });
  const tasks = [
    {
      id: 1,
      role: "lead-site",
      assignee: "dev",
      status: "doing",
      due: "2026-11-20",
      level: null,
      updated_at: new Date(night - 3_600_000).toISOString(),
    },
  ];
  for (let i = 0; i < 4; i++)
    await sweep(e, { store, fetchFn: fakeFetch(), now: night + i * 15 * 60_000, roles: [...roles.values()], tasks });
  assert.equal(store.rows.filter((r) => r.state === "deferred").length, 1, "four sweeps at night — one row");
  // in the morning (quiet hours over) the deferred goes as one run
  const f = fakeFetch(),
    morning = Date.parse("2026-11-25T06:05:00Z");
  const res = await sweep(e, { store, fetchFn: f, now: morning, roles: [...roles.values()], tasks });
  assert.deepEqual(
    res.map((r) => `${r.role}:${r.state}`),
    ["dev:sent"],
  );
  assert.equal(f.calls.length, 1);
});

// ---------- run tokens are one JSON file in the WAKE_TOKENS secret (shared/wake.mjs): the address from the repository, the token from the file ----------
import { wakeStatus, tokensFile } from "../workers/go/src/wake.mjs";

test("wakeConfig: the role token from the file + the address from the repository; spaces around the token are trimmed, short, empty and foreign roles are not accepted", () => {
  const cfg = wakeConfig(file({ "site-lead": `  ${TOK("s")}\n`, analyst: "short", empty: "", nobody: TOK("n") }));
  assert.deepEqual(
    [...cfg.keys()],
    ["site-lead"],
    "short and empty tokens and a role without an address in the repository are dropped",
  );
  assert.deepEqual(cfg.get("site-lead"), { url: fireUrl(ROUTINES["site-lead"]), token: TOK("s") });
  assert.equal(wakeEnabled(file({ strateg: TOK("x") })), true, "one token in the file turns the wake on");
  assert.equal(wakeEnabled(file({ strateg: "" })), false, "an empty role string — no token yet");
});

test("parseTokens: the file is parsed leniently — id case, spaces, empty values; broken JSON and a non-object give a clear error, not a crash", () => {
  const ok = parseTokens(JSON.stringify({ " Site-Lead ": ` ${TOK("a")} `, dev: "", cmo: 5, "Bad Key!": TOK("b") }));
  assert.equal(ok.error, null);
  assert.deepEqual([...ok.tokens], [["site-lead", TOK("a")]]);
  assert.deepEqual(
    ok.bad,
    ["cmo", "Bad Key!"],
    "a key of the wrong form and a non-string value go to «bad», not silently skipped",
  );
  assert.equal(parseTokens("").present, false);
  assert.equal(parseTokens(undefined).present, false);
  for (const raw of ['{ "dev": "x", }', "[]", '"строка"', "12", "null"]) {
    const r = parseTokens(raw);
    assert.ok(r.error && r.tokens.size === 0, `${raw} → an error, no tokens`);
  }
  assert.equal(
    wakeConfig({ [TOKENS_VAR]: "{ не json" }).size,
    0,
    "a broken file does not crash the worker: nobody to wake",
  );
});

test("tokensFile: the state of the file, without the tokens themselves", () => {
  const t = tokensFile(file({ ceo: TOK(), nobody: TOK(), cmo: 5 }));
  assert.deepEqual(t, { present: true, error: null, roles: ["ceo", "nobody"], unknown: ["nobody"], bad: ["cmo"] });
  assert.ok(!JSON.stringify(t).includes("sk-ant"), "no tokens in the answer");
  assert.equal(tokensFile({}).present, false);
  assert.ok(tokensFile({ [TOKENS_VAR]: "{" }).error);
});

test("wakeStatus: whether there is a token and whether it looks like a platform token; the last real run — without dry and deferred ones; no tokens in the answer", () => {
  const cfg = wakeConfig(file({ analyst: TOK("a"), smm: "x".repeat(30) }));
  const rows = [
    // newest to oldest, as the log returns them
    { role: "analyst", event: "manual", state: "dry", http: 0, at: 9 },
    { role: "analyst", event: "manual", state: "failed", http: 401, at: 8 },
    { role: "analyst", event: "reply", state: "sent", http: 200, at: 7 },
    { role: "smm", event: "task_assigned", state: "deferred", http: null, at: 6 },
  ];
  const s = wakeStatus(cfg, rows);
  assert.deepEqual(s.tokens, { analyst: { shape: "ok" }, smm: { shape: "odd" } });
  assert.deepEqual(
    s.last_fire,
    { analyst: { at: 8, state: "failed", http: 401, event: "manual" } },
    "the newest real record is taken, dry and deferred ones do not count",
  );
  assert.ok(!JSON.stringify(s).includes(TOK("a")), "the token does not go into the answer");
});

test("wakeConfig(env, roles): the address from the role card beats the starting one; a role outside the list with an address in the card is woken; without a token — not", () => {
  const NEW = "trig_01NEWNEWNEWNEWNEWNEWNEWN";
  const env = file({ ceo: TOK("c"), "brand-new": TOK("n"), dev: "" });
  const cfg = wakeConfig(env, [
    { id: "ceo", routine: NEW },
    { id: "brand-new", routine: NEW },
    { id: "dev", routine: NEW },
  ]);
  assert.equal(cfg.get("ceo").url, fireUrl(NEW), "the card beats the starting address");
  assert.equal(
    cfg.get("brand-new").url,
    fireUrl(NEW),
    "the role is not in shared/wake.mjs — the address comes from the card",
  );
  assert.ok(!cfg.has("dev"), "an empty token — do not wake");
  assert.equal(
    wakeConfig(env).get("ceo").url,
    fireUrl(ROUTINES.ceo),
    "without roles from the database — the starting list",
  );
  assert.deepEqual(
    tokensFile(env, routineMap([{ id: "brand-new", routine: NEW }])).unknown,
    [],
    "a role token with an address from the card is not «unknown»",
  );
  assert.deepEqual(
    tokensFile(env).unknown,
    ["brand-new"],
    "without an address in the card such a role in the file is unknown",
  );
});

// ---------- wake less often and not twice ----------

test("cooldownOf: the pause by role kind from one place — ceo 60 min, a lead 30, the rest 10", () => {
  assert.equal(cooldownOf(roles.get("ceo")), 60 * 60_000);
  assert.equal(cooldownOf(roles.get("lead-site")), 30 * 60_000);
  assert.equal(cooldownOf(roles.get("dev")), 10 * 60_000);
  assert.equal(cooldownOf(roles.get("qa")), POLICY.cooldownMs.default, "a kind without its own row — default");
});

test("dispatch: a lead's 30 min and ceo's 60 min pause — a second signal inside is deferred, after it goes", async () => {
  const now = Date.parse("2026-11-24T10:00:00Z"),
    seen = new Map(roles);
  for (const [id, min] of [
    ["lead-site", 30],
    ["ceo", 60],
  ]) {
    const store = memoryStore(),
      f = fakeFetch(),
      go = (at) => dispatch(env(), [E(id)], { store, fetchFn: f, byId: seen, now: at });
    assert.equal((await go(now))[0].state, "sent");
    seen.set(id, { ...roles.get(id), last_seen_at: new Date(now + 60_000).toISOString() }); // the session came a minute later: the signal is taken
    assert.equal(
      (await go(now + (min - 1) * 60_000))[0].state,
      "deferred",
      `${id}: after ${min - 1} min — still paused`,
    );
    assert.equal((await go(now + min * 60_000 + 1))[0].state, "sent", `${id}: after ${min} min — goes`);
    assert.equal(f.calls.length, 2);
  }
});

test("dispatch: two signals for one role at once (two board records in a row) — one run", async () => {
  const store = memoryStore(),
    calls = [];
  const slow = async (url) => {
    calls.push(url);
    await new Promise((r) => setTimeout(r, 5));
    return { ok: true, status: 200 };
  };
  const now = Date.parse("2026-11-24T10:00:00Z");
  const res = await Promise.all(
    [E("dev"), E("dev", "reply", { note: 8 })].map((e) =>
      dispatch(env(), [e], { store, fetchFn: slow, byId: roles, now }),
    ),
  );
  assert.equal(calls.length, 1, "the platform got one request");
  assert.deepEqual(res.map((r) => r[0].state).sort(), ["deferred", "sent"]);
  assert.equal(store.rows.filter((r) => r.state === "sent").length, 1);
});

test("dispatch: the role has not picked up the last signal yet (did not sign in with its token) — no second one, but not longer than pickupMs", async () => {
  const store = memoryStore(),
    f = fakeFetch(),
    now = Date.parse("2026-11-24T10:00:00Z");
  const go = (at) => dispatch(env(), [E("dev")], { store, fetchFn: f, byId: roles, now: at });
  assert.equal((await go(now))[0].state, "sent");
  const r = await go(now + POLICY.cooldownMs.default + 60_000);
  assert.equal(r[0].state, "deferred");
  assert.equal(r[0].detail.error, "wake.not_picked_up");
  assert.equal(
    (await go(now + POLICY.pickupMs + 1))[0].state,
    "sent",
    "the session never came — the window is over, the signal goes",
  );
  assert.equal(f.calls.length, 2);
});

test("dispatch: inbox — a reply in someone else's thread does not wake; the pointer goes with the role's next run, once", async () => {
  const store = memoryStore(),
    f = fakeFetch(),
    now = Date.parse("2026-11-24T10:00:00Z");
  const r1 = await run([E("dev", "reply", { note: 20, hold: true })], { fetchFn: f, store, now });
  assert.equal(r1[0].state, "held");
  assert.equal(f.calls.length, 0, "no run");
  assert.equal(store.rows.filter((r) => r.state === "held").length, 1);
  await run([E("dev", "reply", { note: 21, hold: true })], { fetchFn: f, store, now: now + 60_000 });
  assert.equal(
    (await run([E("dev", "task_assigned", { note: 30 })], { fetchFn: f, store, now: now + 120_000 }))[0].state,
    "sent",
  );
  const text = JSON.parse(f.calls[0].init.body).text;
  assert.match(text, /#30/);
  assert.match(text, /ответ в треде · #20/);
  assert.match(text, /#21/);
  const seen = new Map(roles);
  seen.set("dev", { ...roles.get("dev"), last_seen_at: new Date(now + 180_000).toISOString() });
  await dispatch(env(), [E("dev", "overdue", { note: 31 })], {
    store,
    fetchFn: f,
    byId: seen,
    now: now + 120_000 + POLICY.cooldownMs.default + 1,
  });
  assert.doesNotMatch(
    JSON.parse(f.calls[1].init.body).text,
    /#20/,
    "what the inbox gave out does not come a second time",
  );
  assert.equal(
    store.rows.filter((r) => r.state === "held").length,
    2,
    "inbox rows live in the log until cleanup (keepMs)",
  );
});

test("sweep: the inbox is not «deferred» — the sweep does not wake the role for it", async () => {
  const store = memoryStore(),
    now = Date.parse("2026-11-24T10:00:00Z");
  await run([E("dev", "reply", { note: 20, hold: true })], { fetchFn: fakeFetch(), store, now });
  const f = fakeFetch();
  assert.deepEqual(
    await sweep(env(), { store, fetchFn: f, now: now + 3_600_000, roles: [...roles.values()], tasks: [] }),
    [],
  );
  assert.equal(f.calls.length, 0);
});

test("work start: a task with start in the future does not wake the assignee — neither on creation nor on an assignee change; a reply to them goes to the inbox", () => {
  const today = "2026-11-26";
  const later = task({ assignee: "dev", role: "lead-site", start: "2026-11-28" });
  assert.deepEqual(
    evs({ action: "create", note: later, actor: "lead-site", today }),
    [],
    "set with a start the day after tomorrow — silence",
  );
  assert.deepEqual(
    evs({ action: "create", note: { ...later, start: today }, actor: "lead-site", today }),
    ["dev:task_assigned"],
    "start today — wakes at once",
  );
  assert.deepEqual(
    evs({ action: "create", note: { ...later, start: "2026-11-20" }, actor: "lead-site", today }),
    ["dev:task_assigned"],
    "a start in the past — as without one",
  );
  assert.deepEqual(
    evs({ action: "plan", note: later, actor: "lead-site", assigneeGiven: true, today }),
    [],
    "the assignee of a not-started task changed — no wake",
  );
  assert.deepEqual(
    evs({ action: "plan", note: { ...later, start: today }, actor: "lead-site", startGiven: true, today }),
    ["dev:task_assigned"],
    "the start moved to today — wakes now",
  );
  assert.deepEqual(
    evs({
      action: "plan",
      note: { ...later, start: today, status: "doing" },
      actor: "lead-site",
      startGiven: true,
      today,
    }),
    [],
    "already in work — moving the start does not wake",
  );
  assert.deepEqual(
    evs({ action: "plan", note: { ...later, start: today }, actor: "lead-site", today }),
    [],
    "a plan edit without moving the start — no wake",
  );
  const reply = { id: 9, kind: "note", parent_id: 7, role: "lead-site", tags: [], level: null };
  const held = eventsFor({ action: "create", note: reply, root: later, actor: "lead-site", today }, roles);
  assert.deepEqual(
    held.map((e) => [e.role, e.event, !!e.hold]),
    [["dev", "reply", true]],
    "a clarification in the thread of a not-started task goes to the assignee's inbox",
  );
  assert.deepEqual(
    evs({ action: "create", note: { ...reply, text: "глянь, @dev" }, root: later, actor: "lead-site", today }),
    ["dev:mention", "dev:reply"],
    "an explicit @id call wakes as before",
  );
});

test("sweep: on the start day wakes the assignee with «work starts today» — once and only if the task was set before that day", async () => {
  const now = Date.parse("2026-11-28T08:00:00Z"); // 09:00 Vienna time
  const T = (o) => ({
    role: "lead-site",
    assignee: "dev",
    status: "open",
    due: "2026-12-05",
    level: null,
    created_at: "2026-11-26T10:00:00Z",
    updated_at: "2026-11-26T10:00:00Z",
    ...o,
  });
  const f = fakeFetch(),
    store = memoryStore();
  const tasks = [
    T({ id: 31, task_no: 12, start: "2026-11-28" }),
    T({ id: 32, start: "2026-11-29" }),
    T({ id: 33, start: "2026-11-28", created_at: "2026-11-28T07:00:00Z" }),
    T({ id: 34, start: "2026-11-28", status: "doing" }),
  ];
  const res = await sweep(env(), { store, fetchFn: f, now, roles: [...roles.values()], tasks });
  assert.deepEqual(
    res.map((r) => `${r.role}:${r.state}`),
    ["dev:sent"],
  );
  const text = JSON.parse(f.calls[0].init.body).text;
  assert.match(text, /сегодня начало работы по твоей задаче · №12/);
  assert.doesNotMatch(text, /#32|#33|#34/, "tomorrow's, the one set today and the one already in work are left alone");
  assert.deepEqual(
    await sweep(env(), { store, fetchFn: fakeFetch(), now: now + 3_600_000, roles: [...roles.values()], tasks }),
    [],
    "an hour later — no repeat",
  );
  const st = memoryStore();
  st.rows.push({ role: "dev", event: "task_assigned", note_id: 31, at: now - 3_600_000, state: "sent" });
  assert.deepEqual(
    await sweep(env(), { store: st, fetchFn: fakeFetch(), now, roles: [...roles.values()], tasks: tasks.slice(0, 1) }),
    [],
    "the start was moved to today by an edit — already woken, no second signal",
  );
  const quiet = env({ WAKE_QUIET: "23-7" });
  assert.deepEqual(
    await sweep(quiet, {
      store: memoryStore(),
      fetchFn: fakeFetch(),
      now: Date.parse("2026-11-27T22:30:00Z"),
      roles: [...roles.values()],
      tasks: tasks.slice(0, 1),
    }),
    [],
    "23:30 Vienna time the day before — the start day has not come yet",
  );
  const early = await sweep(quiet, {
    store: memoryStore(),
    fetchFn: fakeFetch(),
    now: Date.parse("2026-11-27T23:30:00Z"),
    roles: [...roles.values()],
    tasks: tasks.slice(0, 1),
  });
  assert.deepEqual(
    early.map((r) => r.state),
    ["deferred"],
    "midnight Vienna time: the start day has come, but quiet hours — the signal waits for the morning",
  );
});

// ---------- what a role has read does not wake it a second time (read_until — "read until" after catchup, catchup.mjs) ----------
const readBy = (id, iso) => {
  const m = new Map(roles);
  m.set(id, { ...roles.get(id), read_until: iso });
  return m;
};

test("sweep: «deferred» older than the role's «read up to» is not retried — the role already saw it in catchup; a newer one is retried", async () => {
  const now = Date.parse("2026-11-24T10:00:00Z"),
    deferredAt = now - 3_600_000;
  const stale = () => {
    const st = memoryStore();
    st.rows.push(
      { role: "dev", event: "reply", note_id: 9, at: deferredAt, state: "held" },
      { role: "dev", event: "reply", note_id: 9, at: deferredAt, state: "deferred" },
    );
    return st;
  };
  const go = (byId) => {
    const f = fakeFetch();
    return sweep(env(), { store: stale(), fetchFn: f, now, roles: [...byId.values()], tasks: [] }).then((r) => ({
      r,
      calls: f.calls.length,
    }));
  };
  const read = await go(readBy("dev", new Date(deferredAt + 60_000).toISOString()));
  assert.deepEqual(read.r, []);
  assert.equal(read.calls, 0, "read after the deferred — no run");
  const unread = await go(readBy("dev", new Date(deferredAt - 60_000).toISOString()));
  assert.deepEqual(
    unread.r.map((x) => x.state),
    ["sent"],
    "read before — the deferred is not lost",
  );
});

test("dispatch: inbox items not newer than «read up to» do not go into the signal; new ones do; a retry with nothing unread is skipped", async () => {
  const now = Date.parse("2026-11-24T10:00:00Z"),
    store = memoryStore(),
    f = fakeFetch();
  await run([E("dev", "reply", { note: 20, hold: true })], { fetchFn: f, store, now });
  await run([E("dev", "mention", { note: 21, hold: true })], { fetchFn: f, store, now: now + 2 * 60_000 });
  const byId = readBy("dev", new Date(now + 60_000).toISOString()); // catchup between #20 and #21, then an action
  await dispatch(env(), [E("dev", "task_assigned", { note: 30 })], { store, fetchFn: f, byId, now: now + 5 * 60_000 });
  const text = JSON.parse(f.calls[0].init.body).text;
  assert.match(text, /#30/);
  assert.match(text, /#21/);
  assert.doesNotMatch(text, /#20/, "what was read in catchup does not come a second time");
  // the role read the board itself after the signal, and the sweep pushes a "deferred" — nothing to wake with
  const later = now + 5 * 60_000 + POLICY.cooldownMs.default + 1;
  const res = await dispatch(env(), [{ role: "dev", event: "deferred", note: null, from: null, urgent: false }], {
    store,
    fetchFn: f,
    byId: readBy("dev", new Date(later - 1000).toISOString()),
    now: later,
  });
  assert.equal(res[0].state, "skipped");
  assert.equal(f.calls.length, 1);
});

test("№252 does not touch «a reply to the task assignee wakes at once»: a fresh reply goes even if the role has just read the board", async () => {
  const now = Date.parse("2026-11-24T10:00:00Z"),
    f = fakeFetch();
  const res = await dispatch(env(), [E("dev", "reply", { note: 7 })], {
    store: memoryStore(),
    fetchFn: f,
    byId: readBy("dev", new Date(now - 20 * 60_000).toISOString()),
    now,
  });
  assert.equal(res[0].state, "sent");
  assert.equal(f.calls.length, 1);
});

test("Actions agent: with a GitHub token it is woken by running the agent workflow, not a routine; without a token — silent", async () => {
  const agentRoles = new Map([
    ...roles,
    R("coding-agent", "worker", { reports_to: "lead-site", model: "cloudflare/dynamic/ergo" }),
  ]);
  const GH = "github_pat_" + "z".repeat(30);
  assert.equal(wakeEnabled({ GITHUB_TOKEN: GH }), true);
  assert.equal(wakeEnabled({ GITHUB_TOKEN: "short" }), false);
  assert.equal(
    wakeConfig({}, [...agentRoles.values()]).has("coding-agent"),
    false,
    "without a GitHub token the agent role is not in the config",
  );
  const cfg = wakeConfig({ GITHUB_TOKEN: GH }, [...agentRoles.values()]);
  assert.deepEqual(cfg.get("coding-agent"), {
    kind: "actions",
    url: "https://api.github.com/repos/coppermilk/daetotyoma.com/actions/workflows/agent.yml/dispatches",
    token: GH,
    agent: "coding-agent",
  });
  assert.equal(cfg.has("dev"), false, "a normal role without a routine run token does not get into the config");
  const f = fakeFetch(204);
  const res = await dispatch({ GITHUB_TOKEN: GH, WAKE_QUIET: "off" }, [E("coding-agent")], {
    store: memoryStore(),
    fetchFn: f,
    byId: agentRoles,
    now: Date.parse("2026-11-24T10:00:00Z"),
  });
  assert.deepEqual(
    res.map((r) => [r.role, r.state, r.http]),
    [["coding-agent", "sent", 204]],
  );
  const c = f.calls[0];
  assert.equal(c.init.headers.Authorization, "Bearer " + GH);
  assert.equal(c.init.headers.Accept, "application/vnd.github+json");
  assert.equal(c.init.headers["anthropic-beta"], undefined, "routine headers do not go into the GitHub request");
  const body = JSON.parse(c.init.body);
  assert.deepEqual(Object.keys(body.inputs).sort(), ["agent", "task"]);
  assert.equal(body.ref, "main");
  assert.equal(body.inputs.agent, "coding-agent");
  assert.match(body.inputs.task, /БУДИЛЬНИК доски команды/);
  assert.equal(body.inputs.model, undefined, "the model is not passed: the runner reads it from the role card");
  // the token is revoked: 401 — do not retry, visible in the log
  // default (the model in the card is empty) and a model outside the list — the Anthropic subscription: Actions does not run and tokens are not spent
  for (const model of [null, "", "cloudflare/dynamic/other"]) {
    const sub = new Map([...agentRoles, R("coding-agent", "worker", { reports_to: "lead-site", model })]);
    assert.equal(
      wakeConfig({ GITHUB_TOKEN: GH }, [...sub.values()]).has("coding-agent"),
      false,
      `model=${model}: the routine wakes, not Actions`,
    );
    const f2 = fakeFetch(204);
    const r2 = await dispatch({ GITHUB_TOKEN: GH, WAKE_QUIET: "off" }, [E("coding-agent")], {
      store: memoryStore(),
      fetchFn: f2,
      byId: sub,
      now: Date.parse("2026-11-24T10:00:00Z"),
    });
    assert.equal(f2.calls.length, 0, "no request to GitHub");
    assert.deepEqual(r2, [], "neither a routine run token nor Actions — nothing to wake with");
  }
  const bad = await dispatch({ GITHUB_TOKEN: GH, WAKE_QUIET: "off" }, [E("coding-agent")], {
    store: memoryStore(),
    fetchFn: fakeFetch(401),
    byId: agentRoles,
    now: Date.parse("2026-11-24T10:00:00Z"),
  });
  assert.equal(bad[0].state, "failed");
});

test("Actions agent: a manual run during a stop does not go to GitHub, two manual ones in a row are one run; the stop does not block a routine's manual run", async () => {
  const agentRoles = new Map([
    ...roles,
    R("coding-agent", "worker", { reports_to: "lead-site", model: "cloudflare/dynamic/ergo" }),
  ]);
  const GH = "github_pat_" + "z".repeat(30),
    now = Date.parse("2026-11-24T10:00:00Z");
  const genv = { GITHUB_TOKEN: GH, WAKE_QUIET: "off" },
    stop = { reason: "five_hour", stop_pct: 95, resets_at: now + 3_600_000 };
  const f = fakeFetch(204);
  const held = await dispatch(genv, [E("coding-agent")], {
    store: memoryStore(),
    fetchFn: f,
    byId: agentRoles,
    now,
    manual: true,
    stop,
  });
  assert.equal(held[0].state, "deferred");
  assert.equal(f.calls.length, 0, "the runner is not started: the site would refuse by the stop anyway");
  const store = memoryStore(),
    f2 = fakeFetch(204);
  const a = await dispatch(genv, [E("coding-agent")], { store, fetchFn: f2, byId: agentRoles, now, manual: true });
  const b = await dispatch(genv, [E("coding-agent")], {
    store,
    fetchFn: f2,
    byId: agentRoles,
    now: now + 30_000,
    manual: true,
  });
  assert.deepEqual(
    [a[0].state, b[0].state],
    ["sent", "deferred"],
    "a second manual run within a minute and a half is not a new runner",
  );
  assert.equal(f2.calls.length, 1);
  // a routine (not Actions): a manual run is not held by the stop, as before
  const f3 = fakeFetch();
  const r = await dispatch(env(), [E("dev")], {
    store: memoryStore(),
    fetchFn: f3,
    byId: roles,
    now,
    manual: true,
    stop,
  });
  assert.equal(r[0].state, "sent");
});

test("wake log: the deferral reason is three codes, and the phrases are built from one (отложено: …, …: summary)", () => {
  assert.ok(Object.keys(DEFERRED).length >= 11);
  for (const [why, [alone, held, logged]] of Object.entries(DEFERRED)) {
    const reason = refusalPhrase(alone);
    assert.ok(reason, `${why}: phrase ${alone}`);
    assert.equal(refusalPhrase(held), `отложено: ${reason}`, held);
    assert.equal(refusalPhrase(logged, { summary: "событие" }), `${reason}: событие`, logged);
  }
});
