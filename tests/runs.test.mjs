// The role card in Staff: the role's last runs from the wake log (workers/go/src/runs.mjs,
// GET /api/wake/runs) on real SQLite and the Now tab of the role page (functions/_lib/role.mjs). Without node:sqlite the database tests are skipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_SCHEMA, BOARD_EXTRA, BOARD_LATE_INDEXES, createNote } from "../workers/go/src/board.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, seedTeam, hire } from "../workers/go/src/team.mjs";
import { WAKE_SCHEMA, POLICY, handleWake } from "../workers/go/src/wake.mjs";
import { roleRuns, runEvents, emptyRuns, RUNS_MAX } from "../workers/go/src/runs.mjs";
import { teamTime } from "../workers/go/src/timesheet.mjs";
import { roleBody, runsByDay } from "../functions/_lib/role.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { t } from "../shared/phrases/admin.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";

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
async function freshEnv() {
  const env = { DB: d1(), WAKE_QUIET: "off" };
  await env.DB.batch([...BOARD_SCHEMA, ...TEAM_SCHEMA, ...WAKE_SCHEMA].map((s) => env.DB.prepare(s)));
  for (const col of BOARD_EXTRA)
    await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  for (const col of TEAM_EXTRA)
    await env.DB.prepare(`ALTER TABLE team_roles ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  for (const s of BOARD_LATE_INDEXES) await env.DB.prepare(s).run();
  await seedTeam(env);
  for (const r of [
    { id: "strateg", name: "Стратег", kind: "ceo", reports_to: "admin", mode: "agent" },
    { id: "site-lead", name: "Тимлид сайта", kind: "lead", reports_to: "strateg", mode: "agent" },
  ]) {
    const h = await hire(env, r, "тест");
    if (h.status !== 201) throw new Error(`hire ${r.id}: ${h.body?.error}`);
  }
  return env;
}
const MIN = 60_000;
const wake = (env, role, at, detail, state = "sent") =>
  env.DB.prepare(
    "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES (?, 'task_assigned', 905, ?, ?, 200, ?)",
  )
    .bind(role, at, state, detail)
    .run();
const note = async (env, actor, at) => {
  const r = await createNote(
    env,
    { board: "admin", actor_id: actor, kind: "note", text: `заметка ${at}` },
    { ip: "", ua: "", country: null, voter: `agent:${actor}` },
  );
  assert.ok(r.status < 300, r.body.error);
  await env.DB.prepare("UPDATE board_notes SET created_at = ? WHERE id = ?")
    .bind(new Date(at).toISOString(), r.body.note.id)
    .run();
  return r.body.note.id;
};

test("run events come from the log line; without them — the line's main event", () => {
  assert.deepEqual(runEvents({ detail: "разбужена: task_assigned #905, reply #1002, deferred" }), [
    { event: "task_assigned", id: 905 },
    { event: "reply", id: 1002 },
    { event: "deferred" },
  ]);
  assert.deepEqual(runEvents({ event: "mention", note_id: 662, detail: "" }), [{ event: "mention", id: 662 }]);
  // a row written since the codes: the reason is coded in the column, the events are its parameter summary
  const coded = JSON.stringify({ error: "wake.row_woken", params: { summary: "task_assigned #905, reply #1002" } });
  assert.deepEqual(runEvents({ detail: coded }), [
    { event: "task_assigned", id: 905 },
    { event: "reply", id: 1002 },
  ]);
});

test(
  "role runs: actions until the next run, an empty and a double run, the week matches the timesheet",
  { skip },
  async () => {
    const env = await freshEnv();
    const now = Date.now();
    const t1 = now - 300 * MIN,
      t2 = now - 120 * MIN,
      t3 = t2 + 2 * MIN; // t3 — 2 minutes after t2: a double
    const n = await note(env, "site-lead", now - 400 * MIN); // before the first run — within the week, but in no run
    await wake(env, "site-lead", t1, "разбужена: task_assigned #905, reply #" + n);
    await wake(env, "site-lead", t2, "разбужена: mention #662");
    await wake(env, "site-lead", t3, "разбужена: reply #662");
    await wake(env, "site-lead", now - 60 * MIN, "сухой режим: reply #662", "dry"); // not a real run
    await wake(env, "site-lead", now - 8 * 86_400 * 1000, "разбужена: reply #1", "sent"); // older than a week
    await note(env, "site-lead", t1 + MIN);
    await note(env, "site-lead", t1 + 2 * MIN); // two actions of the first run
    await note(env, "site-lead", t3 + MIN); // one — of the third; the second is empty
    const r = await roleRuns(env, "site-lead", { now });
    assert.equal(r.week.runs, 3);
    assert.equal(r.week.actions, 4);
    assert.equal(r.week.per_run, 1.3);
    assert.equal(r.week.doubles, 1);
    assert.equal(r.week.empty, 1);
    assert.deepEqual(
      r.runs.map((x) => x.actions),
      [1, 0, 2],
      "newest first",
    );
    assert.equal(r.runs[0].double, true);
    assert.equal(r.runs[2].events[0].no, undefined, "a note without a number has only the id");
    assert.equal(r.last_run_at, new Date(t3).toISOString());
    const tt = (await teamTime(env, 7, now)).roles.find((x) => x.id === "site-lead");
    assert.equal(tt.woken, r.week.runs, "runs as in the timesheet");
    assert.equal(tt.total, r.week.actions, "actions as in the timesheet");
    assert.ok(!r.hire?.by_agent, "not hired by an agent");
    await env.DB.prepare(
      "UPDATE team_roles SET hired_by = 'strateg', hired_at = '2026-11-27T12:00:00.000Z', hire_note = 942 WHERE id = 'site-lead'",
    ).run();
    const h = (await roleRuns(env, "site-lead", { now })).hire;
    assert.deepEqual(
      h,
      {
        by: "strateg",
        by_agent: true,
        at: "2026-11-27T12:00:00.000Z",
        note: 942,
        check_at: "2026-12-11T12:00:00.000Z",
      },
      "hired by an agent: the reason and a check in 14 days",
    );
    assert.ok(POLICY.runningMs > 2 * MIN, "double means closer than the «session still running» window");
  },
);

test("empty runs of the whole week: by the signal that started the run, by every kind it carried, the threads behind two or more", () => {
  const run = (event, events, actions = 0) => ({ event, events, actions });
  const e = emptyRuns([
    run("request", [
      { event: "request", id: 7 },
      { event: "mention", id: 7 },
      { event: "reply", id: 9 },
    ]),
    run("request", [{ event: "request", id: 7 }]),
    run("queue", [{ event: "queue", id: 3 }, { event: "schedule" }]),
    run("queue", [{ event: "queue", id: 3 }]),
    run("queue", [{ event: "queue", id: 3 }]),
    run("reply", [{ event: "reply", id: 9 }], 2), // a run with actions is not counted
  ]);
  assert.equal(e.runs, 5);
  assert.deepEqual(e.by, { queue: 3, request: 2 }, "adds up to the number of empty runs, most first");
  assert.deepEqual(
    e.signals,
    { queue: 3, request: 2, mention: 1, reply: 1, schedule: 1 },
    "a run counts once per kind",
  );
  assert.deepEqual(
    e.notes,
    [
      { id: 3, runs: 3 },
      { id: 7, runs: 2 },
    ],
    "a thread seen in one empty run is not named",
  );
  assert.deepEqual(emptyRuns([]), { runs: 0, by: {}, signals: {}, notes: [] });
});

test("the week of a role names what its empty runs were about, with task numbers", { skip }, async () => {
  const env = await freshEnv();
  const now = Date.now();
  // a plain note made a task by hand: the rules of a task (plan, chain) are not what this test is about
  const id = await note(env, "strateg", now - 20 * 60 * MIN);
  await env.DB.prepare(
    "UPDATE board_notes SET kind = 'task', status = 'doing', assignee = 'site-lead', task_no = 41 WHERE id = ?",
  )
    .bind(id)
    .run();
  for (let i = 12; i > 0; i--) await wake(env, "site-lead", now - i * 70 * MIN, `woken: queue #${id}`);
  const r = await roleRuns(env, "site-lead", { now });
  assert.equal(r.week.empty, 12);
  assert.equal(r.runs.length, RUNS_MAX, "the list is still the last ten");
  assert.deepEqual(r.week.empty_by, { task_assigned: 12 }, "the main event of the log row");
  assert.deepEqual(r.week.empty_signals, { queue: 12 });
  assert.equal(r.week.empty_notes.length, 1);
  assert.equal(r.week.empty_notes[0].id, id);
  assert.equal(r.week.empty_notes[0].runs, 12);
  assert.equal(r.week.empty_notes[0].no, 41, "the thread carries its task number");
});

test("at most 10 runs, the rest as a number; HTTP: GET /api/wake/runs", { skip }, async () => {
  const env = await freshEnv();
  const now = Date.now();
  for (let i = 0; i < RUNS_MAX + 3; i++) await wake(env, "strateg", now - (i + 1) * 61 * MIN, "разбужена: reply #662");
  const url = new URL("https://go.test/api/wake/runs?role=strateg");
  const res = await handleWake(new Request(url), env, url, url.pathname.split("/").filter(Boolean));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.runs.length, RUNS_MAX);
  assert.equal(body.more, 3);
  assert.equal(body.week.empty, RUNS_MAX + 3);
  const bad = new URL("https://go.test/api/wake/runs?role=..");
  assert.equal((await handleWake(new Request(bad), env, bad, bad.pathname.split("/").filter(Boolean))).status, 400);
});

test("the runs command: a role sees its own runs, others' only Tyoma", async () => {
  const cmd = COMMANDS.find((c) => c.name === "runs");
  const callGo = async (path) => ({
    ok: true,
    status: 200,
    data: {
      role: new URL(path, "https://x").searchParams.get("role"),
      days: 7,
      week: { runs: 0, actions: 0, per_run: null, doubles: 0, empty: 0 },
      runs: [],
    },
  });
  assert.equal((await cmd.run({ role: { id: "astro-dev", kind: "worker" }, callGo }, { role: "strateg" })).ok, false);
  assert.equal((await cmd.run({ role: { id: "astro-dev", kind: "worker" }, callGo }, {})).data.role, "astro-dev");
  assert.equal(
    (await cmd.run({ role: { id: "admin", kind: "owner" }, callGo }, { role: "strateg" })).data.role,
    "strateg",
  );
});

test("role page: memo (not updated), runs by day, the number strip, the next run with its size, hired by an agent; text escaped", () => {
  const at = (m) => new Date(Date.UTC(2026, 10, 27, 12, m)).toISOString();
  const roles = [
    { id: "admin", name: "Тёма", kind: "owner", state: "active" },
    { id: "strateg", name: "Стратег", kind: "ceo", state: "active", reports_to: "admin" },
    { id: "hr", name: "HR", kind: "worker", state: "active", reports_to: "strateg" },
  ];
  const work = {
    catchup: {
      role: "hr",
      since: at(0),
      counts: { queue: 1, review: 0, replies: 2, events: 3 },
      memo: { id: 9, text: "жду <b>ответа</b>", updated_at: at(1) },
    },
    runs: {
      role: "hr",
      days: 7,
      double_ms: 300000,
      last_run_at: at(30),
      week: { runs: 2, actions: 3, per_run: 1.5, doubles: 1, empty: 1 },
      more: 0,
      runs: [
        { at: at(30), events: [{ event: "mention", id: 662, no: 151 }], actions: 0, double: true },
        { at: at(5), events: [{ event: "task_assigned", id: 905, no: 214 }], actions: 3 },
      ],
      hire: { by: "strateg", by_agent: true, at: at(0), note: 942, check_at: "2026-12-11T12:00:00.000Z" },
    },
    errors: [],
  };
  const card = (w) =>
    roleBody({
      t: { roles },
      roles,
      base: "/admin/dashboard",
      id: "hr",
      work: w,
      tab: "all",
      tasks: [],
      now: Date.parse(at(40)),
    });
  const html = card(work);
  for (const h of [t("role.memo"), t("role.runsByDay"), t("role.nextRun"), t("role.hireByAgent")])
    assert.ok(html.includes(h), h);
  assert.ok(html.includes("не обновлена"), "the memo is older than the last run");
  assert.ok(html.includes("жду &lt;b&gt;ответа&lt;/b&gt;") && !html.includes("<b>ответа"), "the memo text is escaped");
  assert.ok(html.includes(t("role.emptyRun")) && html.includes("3 действия") && html.includes("двойной"));
  assert.ok(
    html.includes('href="/admin/team/board/task/151">№151') &&
      html.includes('href="/admin/dashboard/942">#942') &&
      !html.includes("/admin/dashboard/task/"),
    "a task is a page under the board, the thread of a note without a number is at the old address",
  );
  assert.match(html, /получит в начале запуска: \d+,\d КБ/);
  assert.ok(html.includes("11.12.2026"), "the metric check date");
  // runs grouped by day: a date, the runs, empty and double ones; task numbers as chips
  assert.deepEqual(
    runsByDay(work.runs.runs).map((d) => [d.day, d.runs, d.empty, d.doubles, d.actions]),
    [["2026-11-27", 2, 1, 1, 3]],
  );
  assert.ok(
    /<b class="mono">27\.11\.2026<\/b>: 2 запуска, <span class="warn">1 пустой<\/span>, <span class="down">1 двойной<\/span>/.test(
      html,
    ) && html.includes('<a class="chip" href="/admin/team/board/task/214">№214</a>'),
  );
  // the number strip: runs and empty runs over 7 days, the last run
  assert.ok(html.includes('class="rp-strip"') && html.includes(t("role.runsWeek")) && html.includes(t("role.lastRun")));
  const fresh = card({ ...work, catchup: { ...work.catchup, memo: { ...work.catchup.memo, updated_at: at(35) } } });
  assert.ok(!fresh.includes("не обновлена"), "updated after the run — no mark");
  const byOwner = card({ ...work, runs: { ...work.runs, hire: { ...work.runs.hire, by: "admin", by_agent: false } } });
  assert.ok(!byOwner.includes(t("role.hireByAgent")), "hired by Tyoma — no hiring block");
  assert.ok(card(null).includes("Запуски не получены"), "not received — said in words, the page does not crash");
});
