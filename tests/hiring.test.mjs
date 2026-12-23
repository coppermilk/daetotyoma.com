// Hiring by agents on justification (workers/go/src/hiring.mjs): ceo and the hr role hire from the plan only an agent, only by a
// justification note with numbers older than 24 h, without an objection and at most once in 7 days; the agent gets no token, Tyoma
// gets a someday task, after 14 days the wake calls the hirer. The database is node:sqlite in memory (as board-db.test.mjs); without it the tests are skipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_SCHEMA, BOARD_EXTRA } from "../workers/go/src/board.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, seedTeam, hire, getRole, handleTeam, setState } from "../workers/go/src/team.mjs";
import {
  justificationProblem,
  hireLines,
  taskRefs,
  hireChecks,
  isObjection,
  HIRE_RULES,
} from "../workers/go/src/hiring.mjs";
import { sweep, memoryStore } from "../workers/go/src/wake.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const HOUR = 3_600_000,
  DAY = 24 * HOUR;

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

const GOOD = [
  "Обоснование найма аналитика-2.",
  "НАГРУЗКА: за 14 дней на роль пришлись бы №101, №102, №103, #104, №105",
  "ПОЧЕМУ НЕ ДРУГИЕ: у аналитика очередь 6 задач при отдаче 1,4 действия на запуск (team_time, 7 дней)",
  "МЕТРИКА: нажатия Telegram на сайте · 1 за 7 дней · 5 · проверка 11.12",
  "ИЗДЕРЖКА: 2 запуска в сутки, 5 минут Тёмы на подключение",
].join("\n");

async function freshEnv() {
  const env = { DB: d1() };
  await env.DB.batch([...BOARD_SCHEMA, ...TEAM_SCHEMA].map((s) => env.DB.prepare(s)));
  for (const col of BOARD_EXTRA)
    await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  for (const col of TEAM_EXTRA)
    await env.DB.prepare(`ALTER TABLE team_roles ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  await seedTeam(env);
  for (const r of [
    { id: "strateg", name: "Стратег", kind: "ceo", reports_to: "admin", mode: "agent" },
    { id: "lead", name: "Тимлид", kind: "lead", reports_to: "strateg", mode: "agent" },
    { id: "dev", name: "Разработчик", kind: "worker", reports_to: "lead", mode: "agent" },
  ]) {
    const h = await hire(env, r, "тест");
    if (h.status !== 201) throw new Error(`hire ${r.id}: ${h.body?.error}`);
  }
  for (const r of [
    { id: "analyst-2", name: "Аналитик-2", mode: "agent" },
    { id: "scout", name: "Ищейка", mode: "agent" },
    { id: "courier", name: "Курьер", mode: "human" },
    { id: "pair", name: "Вместе", mode: "mixed" },
  ]) {
    const h = await hire(env, { ...r, reports_to: "lead", planned: "on" }, "тест");
    if (h.status !== 201) throw new Error(`plan ${r.id}: ${h.body?.error}`);
  }
  return env;
}
/** A note straight into the database: this is how its age is set. */
async function note(
  env,
  { role = "strateg", kind = "report", tags = "найм", text = GOOD, hoursAgo = 25, parent = null } = {},
) {
  const at = new Date(Date.now() - hoursAgo * HOUR).toISOString();
  const r = await env.DB.prepare(
    "INSERT INTO board_notes (board, parent_id, kind, author, text, tags, voter, created_at, updated_at, role) VALUES ('admin', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(parent, kind, role, text, tags, `agent:${role}`, at, at, role)
    .run();
  return r.meta.last_row_id;
}
const activate = (env, id, actor, noteId) =>
  handleTeam(
    new Request(`https://go.test/api/team/${id}/activate`, {
      method: "POST",
      body: JSON.stringify({ actor_id: actor, note: noteId == null ? undefined : String(noteId) }),
    }),
    env,
    new URL(`https://go.test/api/team/${id}/activate`),
    ["api", "team", id, "activate"],
  ).then(async (res) => ({ status: res.status, body: await res.json() }));

test("justification lines and task numbers are read from the text", () => {
  const l = hireLines(GOOD);
  assert.deepEqual(Object.keys(l), ["НАГРУЗКА", "ПОЧЕМУ НЕ ДРУГИЕ", "МЕТРИКА", "ИЗДЕРЖКА"]);
  assert.equal(taskRefs(l["НАГРУЗКА"]), 5);
  assert.equal(taskRefs("№1, №1, #2"), 2, "one number twice is one task");
  assert.equal(hireLines("НАГРУЗКАХ: 5").НАГРУЗКА, undefined, "the line name is a whole word");
});

test("justification: tag, author, age, lines, load", () => {
  const base = {
    id: 7,
    board: "admin",
    kind: "report",
    role: "strateg",
    tags: "найм",
    text: GOOD,
    created_at: new Date(Date.now() - 25 * HOUR).toISOString(),
    hidden: 0,
    archived_at: null,
  };
  const me = { id: "strateg" };
  assert.equal(justificationProblem(base, me), null);
  assert.equal(justificationProblem({ ...base, kind: "note" }, me)?.error, "hiring.note_not_report");
  assert.deepEqual(justificationProblem({ ...base, tags: "отчёт" }, me), {
    error: "hiring.note_without_tag",
    params: { id: 7, tag: "найм" },
  });
  assert.equal(justificationProblem({ ...base, role: "lead" }, me)?.error, "hiring.note_by_other_role");
  assert.deepEqual(justificationProblem({ ...base, created_at: new Date(Date.now() - 23 * HOUR).toISOString() }, me), {
    error: "hiring.note_too_fresh",
    params: { id: 7, hours: 23 },
  });
  assert.deepEqual(justificationProblem({ ...base, text: GOOD.replace(/^ИЗДЕРЖКА.*$/m, "") }, me), {
    error: "hiring.lines_empty",
    params: { id: 7, lines: "ИЗДЕРЖКА" },
  });
  assert.deepEqual(justificationProblem({ ...base, text: GOOD.replace(/^МЕТРИКА.*$/m, "МЕТРИКА: станет лучше") }, me), {
    error: "hiring.lines_without_numbers",
    params: { id: 7, lines: "МЕТРИКА" },
  });
  assert.deepEqual(justificationProblem({ ...base, text: GOOD.replace("#104, №105", "") }, me), {
    error: "hiring.load_too_small",
    params: { id: 7, load: 3, min: 5 },
  });
  assert.equal(justificationProblem({ ...base, archived_at: "2026-11-27" }, me)?.error, "hiring.note_archived");
  assert.equal(justificationProblem(null, me)?.error, "hiring.note_not_found");
});

test("an objection is the objection tag and a number", () => {
  assert.equal(isObjection({ tags: "против-найма", text: "у аналитика очередь 2, хватит" }), true);
  assert.equal(
    isObjection({ tags: "против-найма", text: "не нужно" }),
    false,
    "without a number it is an opinion, not an objection",
  );
  assert.equal(isObjection({ tags: "найм", text: "очередь 2" }), false);
});

test("ceo hiring: every ban is 403 with a reason", { skip }, async () => {
  const env = await freshEnv();
  assert.equal((await activate(env, "analyst-2", "strateg")).body.error, "hiring.note_required");
  assert.equal((await activate(env, "analyst-2", "strateg")).status, 403, "no justification");
  const young = await note(env, { hoursAgo: 3 });
  assert.deepEqual(
    [
      (await activate(env, "analyst-2", "strateg", young)).status,
      (await activate(env, "analyst-2", "strateg", young)).body.error,
    ],
    [403, "hiring.note_too_fresh"],
  );
  const foreign = await note(env, { role: "lead" });
  assert.equal((await activate(env, "analyst-2", "strateg", foreign)).body.error, "hiring.note_by_other_role");
  const good = await note(env);
  assert.equal(
    (await activate(env, "courier", "strateg", good)).body.error,
    "hiring.agents_hire_agents_only",
    "a person only by Tyoma",
  );
  assert.equal((await activate(env, "pair", "strateg", good)).status, 403, "mixed mode only by Tyoma");
  assert.equal(
    (await activate(env, "analyst-2", "dev", good)).body.error,
    "team.activate_denied",
    "a worker does not hire",
  );
  const objected = await note(env);
  await note(env, {
    role: "lead",
    kind: "note",
    tags: "против-найма",
    text: "очередь аналитика — 2 задачи",
    hoursAgo: 1,
    parent: objected,
  });
  const refused = (await activate(env, "analyst-2", "strateg", objected)).body;
  assert.deepEqual([refused.error, refused.params.tag], ["hiring.objection", "против-найма"]);
  assert.ok(refused.params.objection > objected, "the refusal names the objection number");
  assert.equal((await getRole(env, "analyst-2")).state, "planned", "after the refusals the role is still planned");
});

test(
  "ceo hiring on justification: works without a token, a someday task for Tyoma, a second one within 7 days is 403",
  { skip },
  async () => {
    const env = await freshEnv();
    const good = await note(env);
    const r = await activate(env, "analyst-2", "strateg", `#${good}`);
    assert.equal(r.status, 200, r.body.error);
    assert.deepEqual(
      [r.body.role.state, r.body.token, r.body.role.has_token, r.body.role.hired_by, r.body.role.hire_note],
      ["active", null, false, "strateg", good],
    );
    const t = r.body.owner_task;
    assert.deepEqual(
      [t.kind, t.assignee, t.level, t.parent_id, t.role, t.estimate],
      ["task", "admin", "someday", good, "strateg", "1 мин"],
    );
    assert.match(
      t.text,
      new RegExp(`Нанята роль Аналитик-2 \\(analyst-2\\), обоснование #${good}\\. Отменить — «расстаться» в «Штате»`),
    );
    // Tyoma issues the token when connecting the routine
    assert.ok((await setState(env, "analyst-2", "rotate")).body.token);
    // a second agent hire within 7 days — no, even with a good justification
    const second = await note(env);
    assert.deepEqual((await activate(env, "scout", "strateg", second)).body, {
      error: "hiring.weekly_limit",
      params: { roles: "analyst-2", max: 1 },
    });
    // a hire by Tyoma does not touch the limit and needs no justification; the token — at once
    const own = await activate(env, "scout", "admin");
    assert.deepEqual([own.status, !!own.body.token, own.body.role.hired_by], [200, true, "admin"]);
  },
);

test("the hr role hires like ceo; after 7 days the limit lets it through again", { skip }, async () => {
  const env = await freshEnv();
  assert.equal(
    (await hire(env, { id: "hr", name: "Кадры", kind: "worker", reports_to: "strateg", mode: "agent" }, "тест")).status,
    201,
  );
  const old = new Date(Date.now() - 8 * DAY).toISOString();
  await env.DB.prepare("UPDATE team_roles SET hired_by = 'strateg', hired_at = ? WHERE id = 'lead'").bind(old).run(); // a hire by an agent 8 days ago
  const r = await activate(env, "analyst-2", "hr", await note(env, { role: "hr" }));
  assert.deepEqual([r.status, r.body.role?.hired_by], [200, "hr"], r.body.error);
});

test("after 14 days, one signal to the hirer to check the METRIC line", { skip }, async () => {
  const now = Date.parse("2026-11-20T11:00:00Z"); // noon Vienna time: quiet hours do not defer the signal
  const roles = [
    { id: "strateg", kind: "ceo", state: "active", mode: "agent" },
    { id: "admin", kind: "owner", state: "active", mode: "human" },
    {
      id: "a",
      kind: "worker",
      state: "active",
      hired_by: "strateg",
      hired_at: new Date(now - 14 * DAY - HOUR).toISOString(),
      hire_note: 9,
    },
    {
      id: "b",
      kind: "worker",
      state: "active",
      hired_by: "strateg",
      hired_at: new Date(now - 13 * DAY).toISOString(),
      hire_note: 10,
    },
    {
      id: "c",
      kind: "worker",
      state: "active",
      hired_by: "admin",
      hired_at: new Date(now - 14 * DAY - HOUR).toISOString(),
    },
    {
      id: "d",
      kind: "worker",
      state: "fired",
      hired_by: "strateg",
      hired_at: new Date(now - 14 * DAY - HOUR).toISOString(),
      hire_note: 11,
    },
  ];
  const byId = new Map(roles.map((r) => [r.id, r]));
  assert.deepEqual(hireChecks(roles, byId, now), [{ role: "strateg", event: "hire_check", note: 9, urgent: false }]);
  assert.deepEqual(
    hireChecks(roles, byId, now + DAY + HIRE_RULES.checkWindowMs),
    [],
    "the window has passed for both: no wake",
  );
  // the sweep: the signal goes once per window
  const env = { WAKE_DRY_RUN: "1" },
    store = memoryStore();
  const run = (at) =>
    sweep(env, {
      now: at,
      store,
      roles: roles.map((r) => ({ ...r, routine: "trig_01ABCDEFGHJKMNPQRSTVWXYZ1" })),
      tasks: [],
    });
  await run(now);
  assert.equal(await store.sentFor("strateg", "hire_check", 9, 0), true, "the signal is recorded as sent");
  await run(now + 21 * HOUR); // a normal reminder would repeat after 20 h, the hire check does not
  assert.equal(await store.sentFor("strateg", "hire_check", 9, now + HOUR), false, "no second signal");
});

test(
  "two simultaneous agent hires: one passes, the other gets 403 already hired, one task for Tyoma",
  { skip },
  async () => {
    const env = await freshEnv();
    assert.equal(
      (await hire(env, { id: "hr", name: "Кадры", kind: "worker", reports_to: "strateg", mode: "agent" }, "тест"))
        .status,
      201,
    );
    const byCeo = await note(env),
      byHr = await note(env, { role: "hr" }); // notes in advance: both activate start in one tick
    const [a, b] = await Promise.all([
      activate(env, "analyst-2", "strateg", byCeo),
      activate(env, "scout", "hr", byHr),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 403], `${a.body.error || ""} ${b.body.error || ""}`);
    const lost = a.status === 403 ? a : b;
    assert.equal(lost.body.error, "hiring.weekly_limit");
    const tasks = await env.DB.prepare("SELECT id FROM board_notes WHERE kind = 'task' AND assignee = 'admin'").all();
    assert.equal(tasks.results.length, 1, "a task for Tyoma only for the hire that passed");
  },
);

test("two simultaneous activate calls do not hire one role twice", { skip }, async () => {
  const env = await freshEnv();
  const good = await note(env);
  const [a, b] = await Promise.all([
    activate(env, "analyst-2", "strateg", good),
    activate(env, "analyst-2", "strateg", good),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
});

test("one justification, one hire", { skip }, async () => {
  const env = await freshEnv();
  const good = await note(env);
  assert.equal((await activate(env, "analyst-2", "strateg", good)).status, 200);
  await env.DB.prepare("UPDATE team_roles SET hired_at = ? WHERE id = 'analyst-2'")
    .bind(new Date(Date.now() - 8 * DAY).toISOString())
    .run(); // the weekly limit has passed
  assert.deepEqual((await activate(env, "scout", "strateg", good)).body, {
    error: "hiring.note_used",
    params: { id: good, role: "analyst-2" },
  });
});
