// The board on real SQLite (D1 is SQLite too): the schema with late columns, the list, the tag filter and the archive
// (workers/go/src/board.mjs). The database is in memory, through node:sqlite; without it in this Node version the tests are skipped. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { viennaDay, addDays } from "../shared/days.mjs";
import {
  BOARD_SCHEMA,
  BOARD_EXTRA,
  createNote,
  listNotes,
  thread,
  archive,
  setStatus,
  setPlan,
  estimateOf,
  estimateParts,
} from "../workers/go/src/board.mjs";
import {
  TEAM_SCHEMA,
  TEAM_EXTRA,
  TEAM_FIXUPS,
  seedTeam,
  hire,
  whois,
  setState,
  updateRole,
  listRoles,
  teamStats,
  getRole,
  mayAssign,
  mayTransition,
  mayPause,
  newToken,
  tokenHash,
  listDepts,
  saveDept,
  removeDept,
  getDept,
} from "../workers/go/src/team.mjs";
// The site's code has no departments or team schema (everything is set up in Staff): the test staff is our own, here
const DEPTS = [
  { id: "hq", name: "Штаб" },
  { id: "revenue", name: "Доход" },
  { id: "audience", name: "Аудитория" },
  { id: "content", name: "Контент" },
  { id: "site", name: "Сайт" },
];
const PLANNED = [
  { id: "strateg", name: "Стратег-CEO", kind: "ceo", reports_to: "admin", dept: "hq", phase: 1 },
  { id: "fincontrol", name: "Финконтролёр", kind: "worker", reports_to: "strateg", dept: "hq", phase: 1 },
  { id: "revenue-head", name: "Руководитель дохода", kind: "lead", reports_to: "strateg", dept: "revenue", phase: 1 },
  {
    id: "audience-head",
    name: "Руководитель аудитории",
    kind: "lead",
    reports_to: "strateg",
    dept: "audience",
    phase: 1,
  },
  { id: "analyst", name: "Аналитик", kind: "worker", reports_to: "audience-head", dept: "audience", phase: 1 },
  { id: "content-head", name: "Руководитель контента", kind: "lead", reports_to: "strateg", dept: "content", phase: 3 },
  { id: "editor", name: "Монтажёр", kind: "worker", reports_to: "content-head", dept: "content", phase: 1 },
  { id: "site-lead", name: "Тимлид сайта", kind: "lead", reports_to: "strateg", dept: "site", phase: 1 },
];

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";

/** A pretend D1 over node:sqlite: prepare().bind().first() | all() | run() and batch(). */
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
/** The same sequence as the worker's ensureSchema: tables, then ALTER for each late column (a repeat is silently skipped). */
async function freshEnv() {
  const env = { DB: d1() };
  await env.DB.batch([...BOARD_SCHEMA, ...TEAM_SCHEMA].map((s) => env.DB.prepare(s)));
  for (let pass = 0; pass < 2; pass++)
    for (const col of BOARD_EXTRA)
      await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`)
        .run()
        .catch(() => {});
  for (const col of TEAM_EXTRA)
    await env.DB.prepare(`ALTER TABLE team_roles ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  await seedTeam(env); // system roles only: Tyoma and mail
  for (const d of DEPTS) {
    const r = await saveDept(env, d);
    if (r.status !== 201) throw new Error(`dept ${d.id}: ${r.body?.error}`);
  }
  const at = new Date().toISOString();
  for (const r of PLANNED)
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at, dept, phase, mode) VALUES (?1, ?2, ?3, ?4, 'planned', ?5, ?5, ?6, ?7, 'agent')",
    )
      .bind(r.id, r.name, r.kind, r.reports_to, at, r.dept, r.phase)
      .run();
  // staff for chain tests — four hired roles: ceo, the site lead (director), the worker (marketer), the controller (security)
  for (const r of [
    { id: "ceo", name: "ceo", kind: "ceo", reports_to: "admin", mode: "agent" },
    { id: "director", name: "директор", kind: "lead", reports_to: "ceo", mode: "agent" },
    { id: "marketer", name: "маркетолог", kind: "worker", reports_to: "director", mode: "agent" },
    { id: "security", name: "охрана", kind: "controller", reports_to: "ceo", mode: "agent" }, // the controller's usual label is taken by the schema: labels are compared case-insensitively; under ceo — only ceo reports to Tyoma
  ]) {
    const h = await hire(env, r, "тест");
    if (h.status !== 201) throw new Error(`hire ${r.id}: ${h.body?.error}`);
  }
  return env;
}
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const FUTURE = day(5),
  FUTURE2 = day(12);
const AGENT = { ip: "", ua: "", country: null, voter: "agent:маркетолог" };
const DIRECTOR = { ip: "", ua: "", country: null, voter: "agent:директор" };
// The lead (role director) writes: tasks go to the worker marketer unless said otherwise; notes of other kinds — no assignee
const post = async (env, fields) => {
  const r = await createNote(
    env,
    {
      board: "admin",
      actor_id: "director",
      ...(fields.kind === "task"
        ? { assignee: "marketer", due: FUTURE, expect: "готово", metric: "м · 1 · 2", estimate: "1" }
        : {}),
      ...fields,
    },
    DIRECTOR,
  );
  if (!r.body.note) throw new Error(`post: ${r.status} ${r.body.error}`);
  return r.body.note;
};
const ids = async (env, params) =>
  (await listNotes(env, new URLSearchParams({ board: "admin", ...params }))).notes
    .map((n) => n.id)
    .sort((a, b) => a - b);

test("schema: late archive columns are added to an old table, a repeated ALTER does no harm", { skip }, async () => {
  const env = await freshEnv();
  const cols = (await env.DB.prepare("PRAGMA table_info(board_notes)").all()).results.map((c) => c.name);
  for (const c of [
    "archived_at",
    "archived_by",
    "archive_note",
    "role",
    "human",
    "due",
    "level",
    "expect",
    "metric",
    "returns",
  ])
    assert.ok(cols.includes(c), c);
  assert.equal((await getRole(env, "director")).kind, "lead", "the test staff is hired");
  const planned = (await listRoles(env)).filter((r) => r.state === "planned");
  assert.equal(planned.length, PLANNED.length, "test roles are planned");
  assert.deepEqual([planned[0].has_token, planned.every((r) => r.dept && r.phase && r.mode)], [false, true]);
});

test("list: filter by a whole tag on real SQL", { skip }, async () => {
  const env = await freshEnv();
  const a = await post(env, { text: "ссылки в профиле", kind: "task", tags: "seo, рост" });
  const b = await post(env, { text: "другая задача", kind: "task", tags: "seo2" });
  const c = await post(env, { text: "для Тёмы", kind: "task", tags: "для_тёмы" });
  await post(env, { text: "похожий тег", kind: "task", tags: "дляхтёмы" });
  assert.deepEqual(await ids(env, { tag: "seo" }), [a.id]);
  assert.deepEqual(await ids(env, { tag: "SEO2" }), [b.id]);
  assert.deepEqual(await ids(env, { tag: "для_тёмы" }), [c.id], "«_» in a tag is a letter, not a wildcard");
});

test(
  "a task as a thread reply: on the board, in the assignee's queue, archived on its own (#110 → #111)",
  { skip },
  async () => {
    const env = await freshEnv();
    const root = await createNote(
      env,
      {
        board: "admin",
        actor_id: "ceo",
        text: "задача тимлиду",
        kind: "task",
        assignee: "director",
        due: FUTURE,
        expect: "готово",
        metric: "м · 1 · 2",
        estimate: "2 прогона",
      },
      { ...DIRECTOR, voter: "agent:ceo" },
    );
    assert.equal(root.status, 201, root.body.error);
    const sub = await post(env, { text: "раскладка на работника", kind: "task", parent: root.body.note.id });
    const note = await post(env, { text: "принял, в работе", kind: "report", parent: root.body.note.id });
    assert.equal(sub.parent_id, root.body.note.id, "the reply task stays in the thread");
    assert.deepEqual(
      await ids(env, { kind: "task" }),
      [root.body.note.id, sub.id],
      "the reply task is on the board next to the root",
    );
    assert.deepEqual(await ids(env, { assignee: "marketer" }), [sub.id], "and in the assignee's queue");
    assert.deepEqual(await ids(env, {}), [root.body.note.id, sub.id], "a plain reply is not listed, a task is");
    assert.ok(!(await ids(env, {})).includes(note.id));
    const t = await thread(env, root.body.note.id, new URLSearchParams({ board: "admin" }));
    assert.deepEqual(
      t.replies.map((r) => r.id),
      [sub.id, note.id],
      "in the thread, in order, as before",
    );

    const st = await setStatus(env, sub.id, { status: "doing", board: "admin", actor_id: "marketer" }, AGENT);
    assert.equal(st.status, 200, st.body.error);
    assert.equal(
      (await archive(env, note.id, { reason: "дубль", board: "admin", actor_id: "director" }, DIRECTOR)).status,
      400,
      "a plain reply is not archived on its own",
    );
    const a = await archive(env, sub.id, { reason: "не нужна", board: "admin", actor_id: "director" }, DIRECTOR);
    assert.deepEqual([a.status, a.body.note?.archived], [200, true], "the reply task is archived by itself");
    assert.deepEqual(await ids(env, { kind: "task" }), [root.body.note.id]);
    assert.deepEqual(await ids(env, { kind: "task", archived: "1" }), [sub.id], "and is seen in the archive");
  },
);

test(
  "archive: management archives — department lead, ceo and Tyoma; a worker and the independent check do not (#107 → #113)",
  { skip },
  async () => {
    const env = await freshEnv();
    const t = await post(env, { text: "задача, которую заменили", kind: "task" });
    const as = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
    for (const id of ["marketer", "security"]) {
      const r = await archive(env, t.id, { reason: "заменена → #9", board: "admin", actor_id: id }, as(id));
      assert.deepEqual([r.status, r.body.error], [403, "org.archive_denied"], id);
    }
    // ceo also archives Tyoma's tasks
    const forOwner = await post(env, {
      text: "задача Тёме, которую заменили",
      kind: "task",
      assignee: "admin",
      due: undefined,
      metric: undefined,
      estimate: undefined,
    });
    assert.equal(forOwner.assignee, "admin");
    const byCeo = await archive(
      env,
      forOwner.id,
      { reason: "заменена → #113", board: "admin", actor_id: "ceo" },
      as("ceo"),
    );
    assert.deepEqual(
      [byCeo.status, byCeo.body.note?.archived, byCeo.body.note?.archived_by],
      [200, true, "ceo"],
      "ceo archives a task for Tyoma",
    );
    for (const id of ["ceo", "director", "admin"]) {
      const r = await archive(env, t.id, { reason: "заменена → #9", board: "admin", actor_id: id }, as(id));
      assert.deepEqual([r.status, r.body.note?.archived], [200, true], `${id} archives`);
      const back = await archive(env, t.id, { archived: false, board: "admin", actor_id: id }, as(id));
      assert.deepEqual([back.status, back.body.note?.archived], [200, false], `${id} restores`);
    }
  },
);

test(
  "Tyoma's tasks are moved by management: department lead and ceo across columns, a worker does not (decision 25.11.2026)",
  { skip },
  async () => {
    const env = await freshEnv();
    const as = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
    const r = await createNote(
      env,
      {
        board: "admin",
        actor_id: "director",
        text: "Тёме: положить ключ на Windows",
        kind: "task",
        assignee: "admin",
        expect: "ключ на месте",
      },
      as("director"),
    );
    assert.equal(r.status, 201, r.body.error);
    const id = r.body.note.id,
      move = (who, status) => setStatus(env, id, { status, board: "admin", actor_id: who }, as(who));
    const no = await move("marketer", "doing");
    assert.equal(no.status, 403, "a worker does not move Tyoma's task");
    assert.deepEqual(
      [(await move("director", "doing")).status, (await move("director", "done")).status],
      [200, 200],
      "department lead: to doing and to review",
    );
    const ok = await move("ceo", "approved");
    assert.deepEqual(
      [ok.status, ok.body.note.status, ok.body.note.approved_by],
      [200, "approved", "ceo"],
      "ceo approves",
    );
    assert.equal((await move("director", "open")).status, 200, "and returns it to the backlog");
    assert.equal((await move("security", "doing")).status, 403, "the independent check does not");
  },
);

test("a worker sets a task for Tyoma only through the boss (Tyoma's words 01.12.2026, №382)", { skip }, async () => {
  const env = await freshEnv();
  await env.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at, mode) VALUES ('solo', 'одиночка', 'worker', 'admin', 'active', ?1, ?1, 'agent')",
  )
    .bind(new Date().toISOString())
    .run();
  const as = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
  const toOwner = (who) =>
    createNote(
      env,
      { board: "admin", actor_id: who, text: `Тёме от ${who}`, kind: "task", assignee: "admin", expect: "готово" },
      as(who),
    );
  const denied = await toOwner("marketer");
  assert.equal(denied.status, 403, "a worker under a boss may not");
  assert.deepEqual(
    denied.body,
    { error: "team.owner_task_via_boss", params: { boss: "director" } },
    "the hint names the boss",
  );
  for (const who of ["solo", "director", "ceo", "security"])
    assert.equal((await toOwner(who)).status, 201, `${who} sets a task for Tyoma`);
  // a boss may reassign a task to Tyoma, as before
  const mine = await createNote(
    env,
    {
      board: "admin",
      actor_id: "director",
      text: "ЧТО: маркетологу",
      kind: "task",
      assignee: "marketer",
      due: FUTURE,
      expect: "x",
      metric: "м",
      estimate: "1",
    },
    as("director"),
  );
  const moved = await setPlan(env, mine.body.note.id, { assignee: "admin", board: "admin", actor_id: "director" });
  assert.equal(moved.status, 200, "the boss reassigns to Tyoma");
});

test("archive: with a reason it leaves the list, the thread stays open, it comes back", { skip }, async () => {
  const env = await freshEnv();
  const old = await post(env, { text: "старая формулировка задачи", kind: "task" });
  const fresh = await post(env, { text: "новая формулировка задачи", kind: "task" });
  const reply = await post(env, { text: "отчёт по старой задаче", kind: "report", parent: old.id });
  assert.deepEqual([old.archived, old.archive_note], [false, null]);

  assert.equal(
    (await archive(env, old.id, { board: "admin", actor_id: "director" }, DIRECTOR)).status,
    400,
    "no archiving without a reason",
  );
  assert.equal(
    (await archive(env, reply.id, { reason: "дубль", board: "admin", actor_id: "director" }, DIRECTOR)).status,
    400,
    "a reply is not archived on its own",
  );
  assert.equal(
    (await archive(env, old.id, { reason: "сделано", board: "public", actor_id: "director" }, DIRECTOR)).status,
    404,
    "a note cannot be touched from another board",
  );
  assert.equal((await archive(env, 9999, { reason: "сделано", actor_id: "director" }, DIRECTOR)).status, 404);

  const done = await archive(
    env,
    old.id,
    { reason: `  заменена → #${fresh.id}  `, board: "admin", actor_id: "director" },
    DIRECTOR,
  );
  assert.equal(done.status, 200);
  assert.deepEqual(
    [done.body.note.archived, done.body.note.archive_note, done.body.note.archived_by],
    [true, `заменена → #${fresh.id}`, "директор"],
  );
  assert.ok(done.body.note.archived_at);

  assert.deepEqual(await ids(env, {}), [fresh.id], "by default the archive is not listed");
  assert.deepEqual(await ids(env, { kind: "task", status: "open" }), [fresh.id], "nor in the list of open tasks");
  assert.deepEqual(await ids(env, { archived: "1" }), [old.id], "archived=1: only the archive");
  assert.deepEqual(await ids(env, { archived: "all" }), [old.id, fresh.id], "archived=all: everything together");
  const t = await thread(env, old.id, new URLSearchParams({ board: "admin" }));
  assert.deepEqual([t.note.archived, t.replies.length], [true, 1], "an archived note's thread opens with its replies");
  assert.deepEqual(
    (await listNotes(env, new URLSearchParams({ board: "admin", parent: String(old.id) }))).notes.map((n) => n.id),
    [reply.id],
    "an archived note's replies are readable",
  );

  const back = await archive(env, old.id, { archived: false, board: "admin", actor_id: "director" }, DIRECTOR);
  assert.deepEqual(
    [back.body.note.archived, back.body.note.archive_note, back.body.note.archived_by, back.body.note.archived_at],
    [false, null, null, null],
  );
  assert.deepEqual(await ids(env, {}), [old.id, fresh.id]);
});

test("team: the chain — who sets tasks for whom, who changes statuses, who approves", { skip }, async () => {
  const env = await freshEnv();
  const by = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
  const post = (actor, fields) => createNote(env, { board: "admin", actor_id: actor, ...fields }, by(actor));
  // no anonymous users, no public board
  assert.equal((await createNote(env, { board: "admin", text: "без роли", author: "кто-то" }, by("x"))).status, 403);
  assert.equal(
    (await createNote(env, { board: "public", text: "публичная", actor_id: "admin" }, by("admin"))).status,
    410,
  );
  // a task without an assignee — not allowed; ceo to a worker — allowed (all departments are under ceo), to a controller — not;
  // ceo to a lead — allowed; a worker to Tyoma — allowed, the default level is `week`
  assert.equal((await post("ceo", { text: "ЧТО: задача", kind: "task" })).body.error, "board.assignee_required");
  const PLAN = { due: FUTURE, expect: "готово", metric: "м · 1 · 2", estimate: "2 прогона" };
  assert.equal((await post("ceo", { text: "ЧТО: задача", kind: "task", assignee: "marketer", ...PLAN })).status, 201);
  assert.equal(
    (await post("ceo", { text: "ЧТО: задача", kind: "task", assignee: "security", ...PLAN })).status,
    403,
    "the independent check takes no tasks from ceo",
  );
  // a task is not created without a plan: due, expect, metric; a due in the past or more than 60 days ahead — not either
  assert.equal(
    (await post("ceo", { text: "ЧТО: без плана", kind: "task", assignee: "director" })).body.error,
    "board.expect_required",
  );
  assert.equal(
    (await post("ceo", { text: "ЧТО: без срока", kind: "task", assignee: "director", expect: "x" })).body.error,
    "board.due_required",
  );
  assert.equal(
    (await post("ceo", { text: "ЧТО: прошлое", kind: "task", assignee: "director", expect: "x", due: "2020-01-01" }))
      .body.error,
    "board.due_passed",
  );
  const tooFar = (
    await post("ceo", { text: "ЧТО: далеко", kind: "task", assignee: "director", expect: "x", due: "2099-01-01" })
  ).body;
  assert.equal(tooFar.params.days, 60);
  assert.equal(tooFar.error, "board.due_too_far");
  assert.equal(
    (await post("ceo", { text: "ЧТО: без метрики", kind: "task", assignee: "director", expect: "x", due: FUTURE })).body
      .error,
    "board.metric_required",
  );
  assert.equal(
    (
      await post("ceo", {
        text: "ЧТО: без оценки",
        kind: "task",
        assignee: "director",
        expect: "x",
        due: FUTURE,
        metric: "м",
      })
    ).body.error,
    "board.estimate_required",
  );
  assert.equal(
    (
      await post("ceo", {
        text: "ЧТО: кривая оценка",
        kind: "task",
        assignee: "director",
        expect: "x",
        due: FUTURE,
        metric: "м",
        estimate: "много",
      })
    ).body.error,
    "board.estimate_invalid",
  );
  assert.equal(
    (await post("director", { text: "Тёме без ожидания", kind: "task", assignee: "admin" })).body.error,
    "board.expect_required",
  );
  const lead = (
    await post("ceo", {
      text: "ЧТО: узкое место недели",
      kind: "task",
      assignee: "director",
      due: FUTURE,
      expect: "ГОТОВО, КОГДА: отчёт с числом",
      metric: "письма · 3 · 6 · 28.11",
      estimate: "1",
    })
  ).body.note;
  assert.deepEqual(
    [lead.role, lead.author, lead.assignee, lead.due, lead.level, lead.expect, lead.human, lead.estimate],
    ["ceo", "ceo", "director", FUTURE, null, "ГОТОВО, КОГДА: отчёт с числом", false, "1 прогон"],
  );
  const own = (
    await post("director", {
      text: "для Тёмы: добавить BOARD_KEY",
      kind: "task",
      assignee: "admin",
      expect: "карточка NAS",
    })
  ).body.note;
  assert.deepEqual([own.assignee, own.level], ["admin", "week"]);
  const pri = (
    await post("director", {
      text: "ЧТО: с приоритетом",
      kind: "task",
      assignee: "marketer",
      due: FUTURE,
      expect: "x",
      metric: "м",
      estimate: "1",
      level: "urgent",
    })
  ).body.note;
  assert.equal(pri.level, "urgent", "priority is stored for a worker's task too, not only Tyoma's");
  assert.equal(
    (await post("marketer", { text: "работник тимлиду", kind: "task", assignee: "director", ...PLAN, due: FUTURE }))
      .status,
    403,
  );
  // the label comes from the role, not from the request; Tyoma behind the password — human
  assert.equal((await post("marketer", { text: "подпись", author: "директор" })).body.note.author, "маркетолог");
  const human = (await post("admin", { text: "слово Тёмы" })).body.note;
  assert.deepEqual([human.author, human.human, human.role], ["админ", true, "admin"]);
  // statuses: only the assignee moves to doing; only the lead accepts; a return is counted
  const task = (
    await post("director", {
      text: "ЧТО: пост в канал",
      kind: "task",
      assignee: "marketer",
      due: FUTURE,
      expect: "пост вышел",
      metric: "переходы · 19 · 40",
      estimate: "3 прогона",
    })
  ).body.note;
  assert.equal((await setStatus(env, task.id, { status: "doing", actor_id: "director" }, by("director"))).status, 403);
  assert.equal((await setStatus(env, task.id, { status: "doing", actor_id: "marketer" }, by("marketer"))).status, 200);
  // a task with a metric is not handed in without a measurement in the thread
  assert.equal(
    (await setStatus(env, task.id, { status: "done", actor_id: "marketer" }, by("marketer"))).body.error,
    "board.measurement_required",
  );
  await post("marketer", {
    kind: "report",
    parent: task.id,
    text: "до: 1 (инструмент, 7 дней)\nпосле: 2 (инструмент, 7 дней)",
  });
  assert.equal(
    (await setStatus(env, task.id, { status: "done", actor_id: "marketer" }, by("marketer"))).body.note.done_by,
    "маркетолог",
  );
  assert.equal(
    (await setStatus(env, task.id, { status: "approved", actor_id: "marketer" }, by("marketer"))).status,
    403,
  );
  assert.equal(
    (await setStatus(env, task.id, { status: "approved", actor_id: "ceo" }, by("ceo"))).status,
    403,
    "ceo does not approve the work, the lead does",
  );
  const back = await setStatus(env, task.id, { status: "rejected", actor_id: "director" }, by("director"));
  assert.deepEqual([back.status, back.body.note.returns, back.body.note.approved_by], [200, 1, "директор"]);
  // ceo accepts the lead's task
  await post("director", {
    kind: "report",
    parent: lead.id,
    text: "до: 1 (инструмент, 7 дней)\nпосле: 2 (инструмент, 7 дней)",
  });
  await setStatus(env, lead.id, { status: "done", actor_id: "director" }, by("director"));
  assert.equal(
    (await setStatus(env, lead.id, { status: "approved", actor_id: "director" }, by("director"))).status,
    403,
  );
  assert.equal((await setStatus(env, lead.id, { status: "approved", actor_id: "ceo" }, by("ceo"))).status, 200);
  // plan: the lead changes due and expect, the worker does not
  assert.equal((await setPlan(env, task.id, { due: "2026-11-30", actor_id: "marketer" })).status, 403);
  assert.equal(
    (await setPlan(env, task.id, { due: FUTURE2, expect: "пост вышел", actor_id: "director" })).body.note.due,
    FUTURE2,
  );
  assert.equal((await setPlan(env, task.id, { due: "завтра", actor_id: "director" })).body.error, "board.due_invalid");
  assert.equal(
    (await setPlan(env, task.id, { due: "", actor_id: "director" })).body.error,
    "board.due_required",
    "a worker's task due cannot be erased",
  );
  assert.equal((await setPlan(env, task.id, { metric: "", actor_id: "director" })).body.error, "board.metric_required");
  assert.equal((await setPlan(env, task.id, { estimate: "4 ч", actor_id: "director" })).body.note.estimate, "4 ч");
  // staff numbers
  const st = await teamStats(env, 30);
  const m = st.roles.find((r) => r.id === "marketer").stats;
  assert.deepEqual([m.returned, m.queue, m.tasks_for_owner], [1, 2, 0]); // in the queue — a priority task set from above and a task from ceo; a worker does not set tasks for Tyoma
  const lq = st.roles.find((r) => r.id === "director").stats;
  assert.deepEqual([lq.queue, lq.queue_runs], [0, 0], "the lead's task is approved, the queue is empty");
  assert.deepEqual(
    [estimateOf("2"), estimateOf("1.5 h"), estimateOf("45 мин"), estimateOf("x"), estimateOf("")],
    ["2 прогона", "1.5 ч", "45 мин", undefined, null],
  );
  assert.deepEqual([estimateParts("2 прогона"), estimateParts("30 мин")], [{ runs: 2 }, { hours: 0.5 }]);
  assert.ok(m.last_report);
  // list: filter by assignee
  assert.deepEqual(
    (await listNotes(env, new URLSearchParams({ board: "admin", assignee: "admin" }))).notes.map((n) => n.id),
    [own.id],
  );
});

test("team: hiring gives the token once, pause locks writing, firing revokes the token", { skip }, async () => {
  const env = await freshEnv();
  const by = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
  const hired = await hire(
    env,
    { id: "seo", name: "сеошник", kind: "worker", reports_to: "director", zone: "поиск по бренду" },
    "админ",
  );
  assert.equal(hired.status, 201);
  assert.match(hired.body.token, /^dt_[A-Za-z0-9_-]{40,}$/);
  assert.deepEqual(
    [hired.body.role.state, hired.body.role.has_token, "trial_until" in hired.body.role],
    ["active", true, false],
    "a hired role works at once: there is no trial period",
  );
  assert.equal((await whois(env, hired.body.token)).id, "seo");
  assert.ok((await getRole(env, "seo")).last_seen_at, "a successful token login is marked in last_seen_at");
  assert.equal(await whois(env, "dt_wrong"), null);
  assert.equal((await hire(env, { id: "seo", name: "другой" })).status, 409, "id taken");
  assert.equal(
    (await hire(env, { id: "seo2", name: "Сеошник" })).status,
    409,
    "label taken (case-insensitive for Cyrillic too)",
  );
  assert.equal((await hire(env, { id: "X!", name: "плохой" })).body.error, "team.id_invalid");
  assert.equal((await hire(env, { id: "boss", name: "хозяин", kind: "owner" })).status, 400);
  // pause rules: Tyoma and ceo — any role except themselves
  const owner = await getRole(env, "admin"),
    ceo = await getRole(env, "ceo"),
    sec = await getRole(env, "security"),
    seo = await getRole(env, "seo");
  assert.deepEqual(
    [
      mayPause(owner, seo, "pause"),
      mayPause(ceo, seo, "pause"),
      mayPause(ceo, sec, "pause"),
      mayPause(ceo, seo, "resume"),
      mayPause(owner, owner, "pause"),
      mayPause(ceo, ceo, "pause"),
    ],
    [true, true, true, true, false, false],
  );
  assert.equal((await setState(env, "seo", "pause", { by: "ceo" })).status, 400, "pause without a reason");
  const paused = await setState(env, "seo", "pause", { by: "ceo", note: "два прогона подряд ничего не сдано" });
  assert.deepEqual([paused.body.role.state, paused.body.role.paused_by], ["paused", "ceo"]);
  const w = await createNote(env, { board: "admin", actor_id: "seo", text: "пишу на паузе" }, by("seo"));
  assert.deepEqual([w.status, w.body.error], [423, "board.role_paused_write_note"]);
  assert.equal(w.body.params.note, "два прогона подряд ничего не сдано", "the pause reason is in the refusal");
  assert.equal((await setState(env, "seo", "resume")).body.role.state, "active", "a lifted pause means active again");
  assert.equal((await setState(env, "seo", "confirm")).status, 400, "the trial-passed action is gone");
  const rotated = await setState(env, "seo", "rotate");
  assert.notEqual(rotated.body.token, hired.body.token);
  assert.equal(rotated.body.role.last_seen_at, null, "a new token has no logins yet");
  assert.equal(await whois(env, hired.body.token), null, "the old token is revoked");
  assert.equal((await whois(env, rotated.body.token)).id, "seo");
  const fired = await setState(env, "seo", "fire", { note: "не тянет" });
  assert.deepEqual([fired.body.role.state, fired.body.role.has_token], ["fired", false]);
  assert.equal(await whois(env, rotated.body.token), null);
  assert.equal(
    (await createNote(env, { board: "admin", actor_id: "seo", text: "после увольнения" }, by("seo"))).status,
    401,
  );
  assert.equal((await setState(env, "admin", "pause", { note: "x" })).status, 400, "the owner is not touched");
  // pure chain rules
  const lead = await getRole(env, "director"),
    worker = await getRole(env, "marketer");
  assert.deepEqual(
    [
      mayAssign(ceo, lead),
      mayAssign(ceo, worker),
      mayAssign(ceo, sec),
      mayAssign(lead, worker),
      mayAssign(worker, owner),
      mayAssign(worker, lead),
      mayAssign(sec, owner),
      mayAssign(owner, sec),
    ],
    [true, true, false, true, false, false, true, true],
  );
  assert.equal(
    mayTransition(lead, { assignee: "marketer", assignee_kind: "worker", status: "done" }, "approved"),
    null,
  );
  assert.equal(
    mayTransition(worker, { assignee: "marketer", assignee_kind: "worker", status: "done" }, "approved")?.error,
    "team.own_task_review",
    "the assignee does not approve their own work",
  );
  assert.equal(
    mayTransition(worker, { assignee: "seo", assignee_kind: "worker", status: "done" }, "approved")?.error,
    "team.review_lead_only",
    "nor someone else's: only the lead",
  );
  // no one accepts their own work: not the assignee, ceo's tasks — only Tyoma, a lead's tasks — ceo
  assert.equal(
    mayTransition(lead, { assignee: "director", assignee_kind: "lead", status: "done" }, "approved")?.error,
    "team.own_task_review",
  );
  assert.equal(
    mayTransition(lead, { assignee: "ceo", assignee_kind: "ceo", status: "done" }, "approved")?.error,
    "team.ceo_task_review",
  );
  assert.equal(mayTransition(owner, { assignee: "ceo", assignee_kind: "ceo", status: "done" }, "approved"), null);
  // ceo accepts ITS OWN task if Tyoma set it (poster = admin); no one else and nothing else
  const ceoOwn = (poster, status = "done") => ({ assignee: "ceo", assignee_kind: "ceo", status, poster });
  assert.equal(mayTransition(ceo, ceoOwn("admin"), "approved"), null, "ceo approves its own task from Tyoma");
  assert.equal(mayTransition(ceo, ceoOwn("admin"), "doing"), null, "and returns it to doing");
  assert.equal(
    mayTransition(ceo, ceoOwn("director"), "approved")?.error,
    "team.own_task_review",
    "ceo, a task not from Tyoma: no",
  );
  assert.equal(
    mayTransition(ceo, ceoOwn("admin"), "rejected")?.error,
    "team.own_task_review",
    "rejecting its own: no, Tyoma returns it",
  );
  assert.equal(
    mayTransition(ceo, ceoOwn("admin", "doing"), "approved")?.error,
    "team.own_task_review",
    "approves only what is done",
  );
  assert.equal(
    mayTransition(lead, { assignee: "director", assignee_kind: "lead", status: "done", poster: "admin" }, "approved")
      ?.error,
    "team.own_task_review",
    "lead, its own from Tyoma: 403",
  );
  assert.equal(
    mayTransition(
      worker,
      { assignee: "marketer", assignee_kind: "worker", status: "done", poster: "admin" },
      "approved",
    )?.error,
    "team.own_task_review",
    "worker, its own from Tyoma: 403",
  );
  assert.equal(
    mayTransition(lead, ceoOwn("admin"), "approved")?.error,
    "team.ceo_task_review",
    "a lead does not approve ceo's task",
  );
  assert.deepEqual(
    [mayAssign(lead, lead), mayAssign(ceo, ceo), mayAssign(worker, worker)],
    [false, false, false],
    "only Tyoma sets a task for himself",
  );
  // departments set tasks for each other through bosses: a boss → the boss of another department; the poster accepts
  const lead2 = { id: "growth", kind: "lead", name: "рост" };
  assert.deepEqual(
    [mayAssign(lead, lead2), mayAssign(lead2, lead), mayAssign(worker, lead2), mayAssign(sec, lead2)],
    [true, true, false, false],
  );
  assert.equal(
    mayTransition(lead, { assignee: "growth", assignee_kind: "lead", status: "done", poster: "director" }, "approved"),
    null,
    "the lead who set it approves",
  );
  assert.equal(
    mayTransition(ceo, { assignee: "growth", assignee_kind: "lead", status: "done", poster: "director" }, "rejected"),
    null,
    "ceo too",
  );
  assert.equal(
    mayTransition(
      { id: "third", kind: "lead" },
      { assignee: "growth", assignee_kind: "lead", status: "done", poster: "director" },
      "approved",
    )?.error,
    "team.lead_task_review",
    "a third lead does not",
  );
  assert.equal(
    mayTransition(lead2, { assignee: "growth", assignee_kind: "lead", status: "done", poster: "director" }, "approved")
      ?.error,
    "team.own_task_review",
    "not oneself",
  );
  // Tyoma's tasks are moved by management — ceo and department bosses, to any column; a worker and a controller — not
  const forOwner = (status) => ({ assignee: "admin", assignee_kind: "owner", status, poster: "marketer" });
  for (const [from, to] of [
    ["open", "doing"],
    ["doing", "done"],
    ["done", "approved"],
    ["done", "rejected"],
    ["approved", "open"],
    ["doing", "open"],
  ]) {
    for (const who of [lead, ceo])
      assert.equal(mayTransition(who, forOwner(from), to), null, `${who.kind}: ${from} → ${to}`);
    for (const who of [worker, sec])
      assert.ok(mayTransition(who, forOwner(from), to), `${who.kind} does not move Tyoma's task: ${from} → ${to}`);
  }
  assert.equal(await tokenHash("a"), await tokenHash("a"));
  assert.ok(newToken() !== newToken());
});

test(
  "staff as a graph: no cycles, the owner on top, the boss is hired and not a human, firing moves reports up",
  { skip },
  async () => {
    const env = await freshEnv();
    const boss = async (id) => (await getRole(env, id)).reports_to;
    // hiring without a boss — under ceo (a hired ceo outranks a planned Strategist); not under a human or a departed role;
    // not under a nonexistent one either
    const lone = await hire(env, { id: "lone", name: "одиночка", kind: "worker" });
    assert.equal(lone.body.role.reports_to, "ceo", "under ceo by default");
    // only ceo reports to Tyoma, a department boss reports only to ceo
    assert.equal(
      (await hire(env, { id: "on-owner", name: "на Тёме", reports_to: "admin" })).body.error,
      "org.owner_over_ceo_only",
    );
    assert.equal((await updateRole(env, "marketer", { reports_to: "admin" })).body.error, "org.owner_over_ceo_only");
    assert.equal((await updateRole(env, "director", { reports_to: "security" })).body.error, "org.lead_under_ceo_only");
    assert.equal((await updateRole(env, "ceo", { reports_to: "strateg" })).body.error, "org.ceo_under_owner_only");
    assert.equal(
      (await hire(env, { id: "under-mail", name: "под почтой", reports_to: "mail" })).body.error,
      "org.boss_human",
    );
    assert.equal(
      (await hire(env, { id: "ghost", name: "призрак", reports_to: "nobody" })).body.error,
      "org.boss_not_found",
    );
    // moving: the marketer from under the director — under ceo
    assert.equal((await updateRole(env, "marketer", { reports_to: "ceo" })).status, 200);
    assert.equal(await boss("marketer"), "ceo");
    // a loop: ceo under its own subordinate (direct and through the chain), and under itself
    assert.equal((await updateRole(env, "ceo", { reports_to: "marketer" })).body.error, "org.boss_cycle");
    assert.equal((await updateRole(env, "ceo", { reports_to: "director" })).body.error, "org.boss_cycle");
    assert.equal((await updateRole(env, "ceo", { reports_to: "ceo" })).body.error, "org.boss_self");
    assert.equal(await boss("ceo"), "admin", "after the refusals nothing changed");
    // a non-owner must have a boss; the owner cannot get a boss; a human is not a boss
    assert.equal((await updateRole(env, "director", { reports_to: "" })).body.error, "org.boss_required");
    assert.equal((await updateRole(env, "admin", { reports_to: "ceo" })).body.error, "team.owner_has_no_boss");
    assert.equal((await updateRole(env, "director", { reports_to: "mail" })).body.error, "org.boss_human");
    assert.equal((await updateRole(env, "director", { reports_to: "nobody" })).body.error, "org.boss_not_found");
    // the same boss is not a check error but "nothing to change"; editing the zone without changing the boss passes
    assert.equal((await updateRole(env, "director", { reports_to: "ceo" })).body.error, "team.nothing_to_change");
    assert.equal((await updateRole(env, "director", { reports_to: "ceo", phase: 2 })).body.role.phase, 2);
    assert.equal(
      (await updateRole(env, "director", { zone: "новая зона" })).body.error,
      "team.nothing_to_change",
      "the zone is not stored on the site: the prompt is the source of truth (24.11.2026)",
    );
    // the "human" kind cannot be given to a role with subordinates
    assert.equal((await updateRole(env, "ceo", { kind: "human" })).body.error, "team.human_with_reports");
    // firing: subordinates go to the nearest active boss, the token dies, history stays
    await hire(env, { id: "junior", name: "младший", kind: "worker", reports_to: "director" });
    const fired = await setState(env, "director", "fire", { note: "реорганизация" });
    assert.deepEqual(
      [fired.body.role.state, fired.body.moved.slice().sort(), fired.body.moved_to],
      ["fired", ["junior"], "ceo"],
    );
    assert.equal(await boss("junior"), "ceo");
    assert.equal(await boss("director"), "ceo", "the fired role keeps its boss record");
    assert.equal(
      (await updateRole(env, "junior", { reports_to: "director" })).body.error,
      "org.boss_fired",
      "cannot report to a fired role",
    );
    assert.equal((await setState(env, "junior", "fire")).body.moved.length, 0);
    // firing mid-chain: a departed boss passes its subordinates up, even if they already hung on it
    await hire(env, { id: "deep", name: "глубокий", kind: "worker", reports_to: "marketer" });
    await setState(env, "marketer", "fire");
    assert.equal(await boss("deep"), "ceo");
    assert.deepEqual(
      (await listRoles(env)).filter((r) => r.state !== "fired").every((r) => r.kind === "owner" || r.reports_to),
      true,
      "every live role has a boss",
    );
  },
);

test(
  "planned roles: no token, no tasks for them, may be a boss; hiring gives a token; rights by checkboxes; reporting by department",
  { skip },
  async () => {
    const env = await freshEnv();
    const by = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
    const analyst = await getRole(env, "analyst");
    assert.deepEqual(
      [analyst.state, analyst.dept, analyst.phase, analyst.mode, analyst.mentor, analyst.reports_to, analyst.has_token],
      ["planned", "audience", 1, "agent", undefined, "audience-head", false],
    );
    // a task for a planned role — no; reporting to a planned role — yes: structure is a plan too
    const r = await createNote(
      env,
      {
        board: "admin",
        actor_id: "admin",
        text: "ЧТО: отчёт",
        kind: "task",
        assignee: "analyst",
        due: FUTURE,
        expect: "x",
        metric: "м",
        estimate: "1",
      },
      by("admin"),
    );
    assert.deepEqual([r.status, r.body.error], [400, "board.assignee_planned_hire"]);
    assert.equal(
      (await updateRole(env, "marketer", { reports_to: "audience-head" })).body.role.reports_to,
      "audience-head",
    );
    // hiring: a human (hired by hand without a token) — active without a token; an agent — a token, and active at once; again — 409
    await hire(env, { id: "courier", name: "Курьер", mode: "human", planned: "on", dept: "content" }, "админ");
    assert.deepEqual(
      [(await setState(env, "courier", "activate")).body.role.state, (await getRole(env, "courier")).has_token],
      ["active", false],
    );
    const hired = await setState(env, "analyst", "activate");
    assert.deepEqual([hired.body.role.state, !!hired.body.token, hired.body.role.has_token], ["active", true, true]);
    assert.equal((await whois(env, hired.body.token)).id, "analyst");
    assert.equal((await setState(env, "analyst", "activate")).status, 409);
    assert.equal(
      (await setState(env, "fincontrol", "rotate")).status,
      409,
      "a planned role gets a token only by hiring",
    );
    // now it can get tasks (the boss of its department is planned too, so Tyoma sets them)
    assert.equal(
      (
        await createNote(
          env,
          {
            board: "admin",
            actor_id: "admin",
            text: "ЧТО: отчёт",
            kind: "task",
            assignee: "analyst",
            due: FUTURE,
            expect: "x",
            metric: "м",
            estimate: "1",
          },
          by("admin"),
        )
      ).status,
      201,
    );
    // a form without words about the kind: who does it + checkboxes → rights
    assert.deepEqual(
      (
        await hire(
          env,
          {
            id: "ops-lead",
            name: "Руководитель операций",
            mode: "agent",
            leads: "on",
            dept: "hq",
            phase: 2,
            planned: "on",
          },
          "админ",
        )
      ).body,
      { error: "org.head_taken", params: { dept: "hq", head: "Стратег-CEO" } },
      "a department has one lead",
    );
    assert.deepEqual(
      (
        await hire(
          env,
          { id: "ops-lead", name: "Руководитель операций", mode: "agent", leads: "on", dept: "content", planned: "on" },
          "админ",
        )
      ).body,
      { error: "org.head_taken", params: { dept: "content", head: "Руководитель контента" } },
    );
    const lead = await hire(
      env,
      {
        id: "ops-lead",
        name: "Руководитель операций",
        mode: "agent",
        leads: "on",
        phase: 2,
        planned: "on",
        mentor: "Друкер",
      },
      "админ",
    ); // mentor is silently not accepted
    assert.deepEqual(
      [
        lead.body.role.kind,
        lead.body.role.state,
        lead.body.token,
        lead.body.role.dept,
        lead.body.role.phase,
        lead.body.role.reports_to,
      ],
      ["lead", "planned", null, null, 2, "ceo"],
    );
    // a department role goes under its boss by itself; under ceo bypassing the boss — no; department changed — the boss changed by itself
    const pr = await hire(env, { id: "pr", name: "Пиарщик", mode: "agent", dept: "audience" }, "админ");
    assert.equal(pr.body.role.reports_to, "audience-head", "in a department with a lead a new role reports to it");
    const underHead = (await updateRole(env, "pr", { reports_to: "ceo" })).body;
    assert.equal(underHead.error, "org.dept_under_head");
    assert.equal(underHead.params.head, "Руководитель аудитории");
    assert.deepEqual(
      [(await updateRole(env, "pr", { dept: "revenue" })).body.role.reports_to, (await getRole(env, "pr")).dept],
      ["revenue-head", "revenue"],
    );
    // dragged onto another department's boss — the role moved to that department
    const moved = await updateRole(env, "pr", { reports_to: "site-lead" });
    assert.deepEqual([moved.body.role.reports_to, moved.body.role.dept], ["site-lead", "site"]);
    // a department without a boss: roles under ceo; a role without a department — under ceo or a boss
    await saveDept(env, { id: "ops", name: "Операции" });
    assert.equal((await updateRole(env, "pr", { dept: "ops" })).body.role.reports_to, "ceo");
    assert.equal(
      (await updateRole(env, "pr", { reports_to: "director" })).body.error,
      "org.dept_without_head_under_ceo",
    );
    assert.equal(
      (await hire(env, { id: "auditor", name: "Аудитор", mode: "agent", controls: "on" }, "админ")).body.role.kind,
      "controller",
    );
    assert.equal(
      (await hire(env, { id: "helper", name: "Помощник", mode: "human", leads: "on" }, "админ")).body.role.kind,
      "human",
      "a human without a token is never a boss, even with the checkbox",
    );
    assert.equal(
      (await hire(env, { id: "x1", name: "Икс", dept: "nowhere" }, "админ")).body.error,
      "team.dept_unknown",
    );
  },
);

test(
  "departments live only in the database: a new database has none; create, rename, remove only an empty one; a role with an unknown department is 400",
  { skip },
  async () => {
    const env = await freshEnv();
    // a new database has no departments and no roles except system ones: everything is set up in Staff
    const bare = { DB: d1() };
    await bare.DB.batch(TEAM_SCHEMA.map((x) => bare.DB.prepare(x)));
    for (const col of TEAM_EXTRA)
      await bare.DB.prepare(`ALTER TABLE team_roles ADD COLUMN ${col}`)
        .run()
        .catch(() => {});
    await seedTeam(bare);
    assert.deepEqual(
      [(await listDepts(bare)).length, (await listRoles(bare)).map((r) => r.id).sort()],
      [0, ["admin", "mail"]],
      "the code has no departments and no team schema",
    );
    assert.deepEqual(
      (await listDepts(env)).map((d) => d.id),
      DEPTS.map((d) => d.id),
      "created departments, in order",
    );
    assert.equal((await teamStats(env)).departments.find((d) => d.id === "audience").planned, 2);
    const add = await saveDept(env, { id: "Sales", name: "Продажи", note: "сделки" });
    assert.deepEqual(
      [add.status, add.body.dept.id, add.body.dept.name, add.body.dept.sort > 50],
      [201, "sales", "Продажи", true],
    );
    assert.equal((await saveDept(env, { id: "sales", name: "Ещё" })).status, 409, "id taken");
    assert.equal(
      (await saveDept(env, { id: "sales2", name: "продажи" })).status,
      409,
      "the name is taken, case-insensitive",
    );
    assert.equal((await saveDept(env, { id: "X!", name: "Плохой" })).body.error, "team.dept_id_invalid");
    const ren = await saveDept(env, { name: "Сделки", sort: 5 }, { existing: await getDept(env, "sales") });
    assert.deepEqual(
      [ren.body.dept.name, (await listDepts(env))[0].id],
      ["Сделки", "sales"],
      "renamed and moved up by sort",
    );
    // a role in a new department; an unknown department — 400
    assert.equal((await updateRole(env, "marketer", { dept: "sales" })).body.role.dept, "sales");
    assert.equal((await updateRole(env, "marketer", { dept: "nowhere" })).body.error, "team.dept_unknown");
    assert.equal((await getRole(env, "marketer")).dept_name, "Сделки", "the role has the department name");
    // removing: not with roles, empty — allowed
    assert.equal((await removeDept(env, "sales")).status, 409);
    await updateRole(env, "marketer", { dept: "" });
    assert.deepEqual((await removeDept(env, "sales")).body, { removed: "sales" });
    assert.equal((await removeDept(env, "sales")).status, 404);
  },
);

test(
  "no trial period: ensureSchema turns old trial roles into active, a repeated run breaks nothing",
  { skip },
  async () => {
    const env = await freshEnv();
    await env.DB.prepare("UPDATE team_roles SET state = 'trial' WHERE id IN ('marketer', 'director')").run(); // as in the database before departments moved to Staff
    for (let pass = 0; pass < 2; pass++) for (const sql of TEAM_FIXUPS) await env.DB.prepare(sql).run();
    const states = Object.fromEntries(
      (await listRoles(env)).filter((r) => ["marketer", "director", "ceo"].includes(r.id)).map((r) => [r.id, r.state]),
    );
    assert.deepEqual(states, { ceo: "active", director: "active", marketer: "active" });
    assert.ok(
      !(await listRoles(env)).some((r) => r.state === "trial" || "trial_until" in r),
      "neither the trial state nor the trial_until field goes out",
    );
  },
);

test(
  "owner presence: POST /api/team/presence marks last_seen_at only for the owner role, at most once a minute",
  { skip },
  async () => {
    const { touchOwner } = await import("../workers/go/src/team.mjs");
    const env = await freshEnv();
    assert.equal((await getRole(env, "admin")).last_seen_at, null, "no mark until the admin is opened");
    const first = await touchOwner(env);
    assert.deepEqual([first.ok, first.id], [true, "admin"]);
    const saved = (await getRole(env, "admin")).last_seen_at;
    assert.ok(saved && Math.abs(Date.now() - Date.parse(saved)) < 5000, "the mark is the current time");
    await touchOwner(env);
    assert.equal(
      (await getRole(env, "admin")).last_seen_at,
      saved,
      "the record does not change more often than once a minute",
    );
    await env.DB.prepare("UPDATE team_roles SET last_seen_at = ? WHERE id = 'admin'")
      .bind(new Date(Date.now() - 120_000).toISOString())
      .run();
    await touchOwner(env);
    assert.ok(
      Date.now() - Date.parse((await getRole(env, "admin")).last_seen_at) < 5000,
      "a minute later the mark is updated",
    );
    const seo = await hire(
      env,
      { id: "seo", name: "сеошник", kind: "ceo", reports_to: "admin", zone: "поиск" },
      "админ",
    );
    assert.equal(seo.status, 201, JSON.stringify(seo.body));
    await touchOwner(env);
    assert.equal(
      (await getRole(env, "seo")).last_seen_at,
      null,
      "agents are marked only by token login (whois), not by owner presence",
    );
    await env.DB.prepare("UPDATE team_roles SET state = 'fired' WHERE id = 'admin'").run();
    assert.equal((await touchOwner(env)).ok, false, "without an active owner there is nobody to mark");
  },
);

test(
  "start: stored with the task, not after the due and not beyond 60 days; a plan edit changes and clears it and says what changed",
  { skip },
  async () => {
    const env = await freshEnv();
    const t = await post(env, { text: "с началом через два дня", kind: "task", start: day(2) });
    assert.equal(t.start, day(2), "start in the answer and in the database");
    const plain = await post(env, { text: "без начала", kind: "task" });
    assert.equal(plain.start, null, "optional field: null without it");
    const late = await createNote(
      env,
      {
        board: "admin",
        actor_id: "director",
        text: "начало позже срока",
        kind: "task",
        assignee: "marketer",
        due: FUTURE,
        start: day(7),
        expect: "готово",
        metric: "м · 1 · 2",
        estimate: "1",
      },
      DIRECTOR,
    );
    assert.deepEqual([late.status, late.body.error], [400, "board.start_after_due"]);
    const far = await createNote(
      env,
      {
        board: "admin",
        actor_id: "director",
        text: "Тёме через сто дней",
        kind: "task",
        assignee: "admin",
        start: day(100),
        expect: "готово",
      },
      DIRECTOR,
    );
    assert.deepEqual(
      [far.status, far.body.error, far.body.params.days],
      [400, "board.start_too_far", 60],
      "the horizon is the same as the due's, also for Tyoma's tasks without a due",
    );
    const junk = await createNote(
      env,
      {
        board: "admin",
        actor_id: "director",
        text: "мусор в дате",
        kind: "task",
        assignee: "marketer",
        due: FUTURE,
        start: "завтра",
        expect: "готово",
        metric: "м · 1 · 2",
        estimate: "1",
      },
      DIRECTOR,
    );
    assert.deepEqual([junk.status, junk.body.error], [400, "board.start_invalid"]);
    const moved = await setPlan(env, t.id, {
      board: "admin",
      actor_id: "director",
      start: day(0),
      due: FUTURE,
      expect: "готово",
    });
    assert.equal(moved.status, 200, moved.body.error);
    assert.deepEqual(
      [moved.body.note.start, moved.body.changed],
      [day(0), ["start"]],
      "the form sends the whole plan, only the start changed",
    );
    const cleared = await setPlan(env, t.id, { board: "admin", actor_id: "director", start: "" });
    assert.deepEqual(
      [cleared.body.note.start, cleared.body.changed],
      [null, ["start"]],
      "an empty string clears the start",
    );
    assert.equal(
      (await setPlan(env, t.id, { board: "admin", actor_id: "director", start: FUTURE2 })).status,
      400,
      "an edit cannot move the start past the due",
    );
    assert.deepEqual(
      (await setPlan(env, plain.id, { board: "admin", actor_id: "director", due: FUTURE })).body.changed,
      [],
      "nothing changed: an empty list",
    );
  },
);

test(
  "role rating (№346): first-time approvals, metric shift, returns, overdue — from the board over 30 days",
  { skip },
  async () => {
    const env = await freshEnv();
    const by = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
    const PLAN = { kind: "task", due: FUTURE, expect: "готово", metric: "м · 1 · 2", estimate: "1" };
    // tasks without a metric in the database (as before the measurement rule): the rating is counted here, not the measurement
    const task = async (assignee, text) => {
      const note = (
        await createNote(env, { board: "admin", actor_id: "director", assignee, text, ...PLAN }, by("director"))
      ).body.note;
      await env.DB.prepare("UPDATE board_notes SET metric = NULL WHERE id = ?").bind(note.id).run();
      return note;
    };
    const move = (id, actor, status) => setStatus(env, id, { status, actor_id: actor }, by(actor));
    // marketer: two tasks accepted the first time, one with a "before → after" report; the third accepted after a return
    const a = await task("marketer", "ЧТО: первая"),
      b = await task("marketer", "ЧТО: вторая"),
      c = await task("marketer", "ЧТО: третья");
    await createNote(
      env,
      { board: "admin", actor_id: "marketer", parent: a.id, kind: "report", text: "переходы 19 → 40 за 7 дней" },
      by("marketer"),
    );
    await createNote(
      env,
      { board: "admin", actor_id: "marketer", parent: b.id, kind: "report", text: "сделано, чисел нет" },
      by("marketer"),
    );
    await createNote(
      env,
      { board: "admin", actor_id: "director", parent: a.id, kind: "report", text: "чужой отчёт 1 → 2" },
      by("director"),
    );
    for (const t of [a, b, c]) {
      await move(t.id, "marketer", "done");
    }
    await move(c.id, "director", "rejected");
    await move(c.id, "director", "open");
    await move(c.id, "marketer", "done");
    for (const t of [a, b, c]) assert.equal((await move(t.id, "director", "approved")).status, 200);
    // ceo (Tyoma sets the task — in the test no one else can set one for ceo): overdue — an open task with a due in the past
    const late = (
      await createNote(
        env,
        { board: "admin", actor_id: "ceo", assignee: "director", text: "ЧТО: просрочка", ...PLAN },
        by("ceo"),
      )
    ).body.note;
    await env.DB.prepare("UPDATE board_notes SET due = ? WHERE id = ?").bind(day(-2), late.id).run();
    const st = await teamStats(env, 30);
    const m = st.roles.find((r) => r.id === "marketer"),
      d = st.roles.find((r) => r.id === "director");
    assert.deepEqual(
      [m.stats.first_time, m.stats.metric_moved, m.stats.returned, m.stats.overdue],
      [2, 1, 1, 0],
      "metric shift counts only the role's own report with a «до → после» number",
    );
    assert.deepEqual([d.stats.first_time, d.stats.overdue], [0, 1]);
    assert.equal(m.rating.score, 2 * 3 + 1 * 2 - 1 * 2, "score by the formula in docs/BOARD.md");
    assert.deepEqual([m.rating.place, d.rating.score], [1, -1]);
    const rated = st.roles
      .filter((r) => r.rating)
      .map((r) => r.id)
      .sort();
    assert.deepEqual(
      rated,
      ["ceo", "director", "marketer", "security"],
      "the rating holds hired agents: no Tyoma, no mail, no planned roles",
    );
    assert.ok(st.roles.filter((r) => r.rating).every((r) => r.rating.of === 4));
  },
);

// ---------- task type, parent and "related to" ----------

test(
  "type and links: epic, subtask by parent number, links are symmetric, a tree in the thread",
  { skip },
  async () => {
    const env = await freshEnv();
    const epic = await post(env, { text: "эпик: ссылки в профиле", kind: "task", type: "epic" });
    const a = await post(env, { text: "подзадача А", kind: "task", parent_no: `№${epic.task_no}` });
    const bug = await post(env, {
      text: "дефект Б",
      kind: "task",
      type: "defect",
      parent_no: epic.task_no,
      related: String(a.task_no),
    });
    assert.deepEqual(
      [epic.type, a.type, a.parent_no, bug.type, bug.parent_no],
      ["epic", null, epic.task_no, "defect", epic.task_no],
    );
    const t = await thread(env, epic.id, new URLSearchParams());
    assert.deepEqual(
      t.tree.children.map((c) => [c.task_no, c.type, c.status, c.title]),
      [
        [a.task_no, null, "open", "подзадача А"],
        [bug.task_no, "defect", "open", "дефект Б"],
      ],
    );
    assert.equal(t.tree.parent, null);
    const ta = await thread(env, a.id, new URLSearchParams());
    assert.deepEqual(
      [ta.note.related, ta.tree.parent.task_no, ta.tree.related.map((r) => r.task_no)],
      [[bug.task_no], epic.task_no, [bug.task_no]],
      "the link is seen from both sides",
    );
    const list = await listNotes(env, new URLSearchParams(`board=admin&kind=task&parent_no=${epic.task_no}`));
    assert.deepEqual(list.notes.map((n) => [n.task_no, n.related]).sort(), [
      [a.task_no, [bug.task_no]],
      [bug.task_no, [a.task_no]],
    ]);
    assert.deepEqual(
      (await listNotes(env, new URLSearchParams("board=admin&type=defect"))).notes.map((n) => n.id),
      [bug.id],
    );
    assert.deepEqual(
      (await listNotes(env, new URLSearchParams("board=admin&type=task"))).notes.map((n) => n.id).sort(),
      [a.id],
      "no type means task",
    );
  },
);

test("type and links: garbage, a foreign number, a self link and a parent cycle are 400", { skip }, async () => {
  const env = await freshEnv();
  const base = {
    board: "admin",
    actor_id: "director",
    kind: "task",
    assignee: "marketer",
    due: FUTURE,
    expect: "готово",
    metric: "м · 1 · 2",
    estimate: "1",
  };
  assert.deepEqual((await createNote(env, { ...base, text: "сага", type: "saga" }, DIRECTOR)).body, {
    error: "board.type_invalid",
    params: { types: "epic, task, defect" },
  });
  assert.deepEqual((await createNote(env, { ...base, text: "родитель мимо", parent_no: 999 }, DIRECTOR)).body, {
    error: "board.parent_not_found",
    params: { parent: 999 },
  });
  assert.equal(
    (await createNote(env, { ...base, text: "связь мимо", related: "998, x" }, DIRECTOR)).body.error,
    "board.related_invalid",
  );
  const note = await post(env, { text: "просто заметка" });
  assert.equal(note.task_no, null);
  const one = await post(env, { text: "один", kind: "task" });
  const two = await post(env, { text: "два", kind: "task", parent_no: one.task_no });
  const three = await post(env, { text: "три", kind: "task", parent_no: two.task_no });
  assert.equal(
    (await setPlan(env, one.id, { parent_no: three.task_no, actor_id: "director" })).body.error,
    "board.parent_cycle",
  );
  assert.equal(
    (await setPlan(env, one.id, { parent_no: one.task_no, actor_id: "director" })).body.error,
    "board.parent_self",
  );
  assert.equal(
    (await setPlan(env, one.id, { related: [one.task_no], actor_id: "director" })).body.error,
    "board.related_self",
  );
  assert.equal(
    (await setPlan(env, one.id, { type: "epic", actor_id: "marketer" })).status,
    403,
    "type and links are changed by whoever changes the plan",
  );
});

test(
  "type and links: a link is written on both sides; a linked task has at most 20 links; an existing link does not count",
  { skip },
  async () => {
    const env = await freshEnv();
    const hub = await post(env, { text: "хаб", kind: "task" });
    const others = [];
    for (let i = 0; i < 21; i++) others.push(await post(env, { text: `задача ${i}`, kind: "task" }));
    const first20 = others.slice(0, 20);
    for (const o of first20)
      assert.equal((await setPlan(env, o.id, { related: String(hub.task_no), actor_id: "director" })).status, 200);
    assert.equal((await thread(env, hub.id, new URLSearchParams())).note.related.length, 20);
    const extra = others[20];
    const r = await setPlan(env, extra.id, { related: String(hub.task_no), actor_id: "director" });
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { error: "board.related_full", params: { tasks: `№${hub.task_no}`, max: 20 } });
    assert.equal(
      (
        await createNote(
          env,
          {
            board: "admin",
            actor_id: "director",
            kind: "task",
            assignee: "marketer",
            due: FUTURE,
            expect: "готово",
            metric: "м · 1 · 2",
            estimate: "1",
            text: "новая к хабу",
            related: String(hub.task_no),
          },
          DIRECTOR,
        )
      ).status,
      400,
      "and on creation",
    );
    assert.equal(
      (await setPlan(env, first20[0].id, { related: String(hub.task_no), actor_id: "director" })).status,
      200,
      "repeating the same link is not a new one",
    );
  },
);

test(
  "type and links: board_plan changes the type, parent and links of an old overdue task; empty clears",
  { skip },
  async () => {
    const env = await freshEnv();
    const epic = await post(env, { text: "эпик", kind: "task", type: "epic" });
    const old = await post(env, { text: "старая задача", kind: "task" });
    const other = await post(env, { text: "соседняя", kind: "task" });
    await env.DB.prepare("UPDATE board_notes SET due = ?, metric = NULL WHERE id = ?").bind("2026-01-01", old.id).run(); // set before the plan rules
    const r = await setPlan(env, old.id, {
      type: "defect",
      parent_no: String(epic.task_no),
      related: `${other.task_no}`,
      actor_id: "director",
    });
    assert.equal(r.status, 200, r.body.error);
    assert.deepEqual(
      [r.body.note.type, r.body.note.parent_no, r.body.changed.sort()],
      ["defect", epic.task_no, ["parent_no", "type"]],
    );
    assert.deepEqual((await thread(env, other.id, new URLSearchParams())).note.related, [old.task_no]);
    const c = await setPlan(env, old.id, { type: "", parent_no: "", related: "", actor_id: "director" });
    assert.deepEqual([c.body.note.type, c.body.note.parent_no], [null, null]);
    assert.deepEqual(
      (await thread(env, other.id, new URLSearchParams())).note.related,
      [],
      "the link is removed on both sides",
    );
    assert.deepEqual((await thread(env, epic.id, new URLSearchParams())).tree.children, []);
  },
);

test("type and links: new columns are added to a table with data without loss", { skip }, async () => {
  const env = { DB: d1() };
  await env.DB.batch(BOARD_SCHEMA.map((s) => env.DB.prepare(s)));
  const before = BOARD_EXTRA.filter((c) => !/^(type|parent_no) /.test(c));
  for (const col of before) await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`).run();
  await env.DB.prepare(
    "INSERT INTO board_notes (board, kind, status, text, voter, created_at, updated_at, task_no) VALUES ('admin', 'task', 'doing', 'старая', 'agent:t', 'x', 'x', 7)",
  ).run();
  for (const col of BOARD_EXTRA)
    await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  const row = await env.DB.prepare("SELECT text, status, task_no, type, parent_no FROM board_notes").first();
  assert.deepEqual({ ...row }, { text: "старая", status: "doing", task_no: 7, type: null, parent_no: null });
});

test(
  "measurement (decision 15.12): a task with a metric does not go to done or approved without a «до» and «после» report",
  { skip },
  async () => {
    const env = await freshEnv();
    const by = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
    const PLAN = { kind: "task", due: FUTURE, expect: "готово", metric: "м · 1 · 2", estimate: "1" };
    const make = async (text, extra = {}) =>
      (
        await createNote(
          env,
          { board: "admin", actor_id: "director", assignee: "marketer", text, ...PLAN, ...extra },
          by("director"),
        )
      ).body.note;
    const move = (id, actor, status) => setStatus(env, id, { status, actor_id: actor }, by(actor));
    const report = (task, text, kind = "report") =>
      createNote(env, { board: "admin", actor_id: "marketer", parent: task.id, kind, text }, by("marketer"));
    const t = await make("ЧТО: первая");
    // doing and open need no measurement
    assert.equal((await move(t.id, "marketer", "doing")).status, 200);
    // a report without «до» and «после», only «до», a plain note with the same words — not a measurement
    await report(t, "сделано, переходов стало больше");
    await report(t, "до: 19 (links_stats, 7 дней)");
    await report(t, "до: 19 · после: 40", "note");
    const refused = await move(t.id, "marketer", "done");
    assert.deepEqual([refused.status, refused.body.error], [422, "board.measurement_required"]);
    assert.equal(refused.body.params.metric, "м · 1 · 2");
    // «до» inside a word («дождь», «подробно») and with no number in the line — does not count
    await report(t, "дождь 5\nподробно после этого 7");
    assert.equal((await move(t.id, "marketer", "done")).body.error, "board.measurement_required");
    await report(t, "до: 19 (links_stats, 7 дней)\nпосле: 40 (links_stats, 7 дней)");
    assert.equal((await move(t.id, "marketer", "done")).status, 200);
    assert.equal((await move(t.id, "director", "approved")).status, 200);
    // a task done before the rule is accepted only with a measurement: approved is checked too
    const old = await make("ЧТО: старая");
    await move(old.id, "marketer", "doing");
    await env.DB.prepare("UPDATE board_notes SET metric = NULL WHERE id = ?").bind(old.id).run();
    await move(old.id, "marketer", "done");
    await env.DB.prepare("UPDATE board_notes SET metric = 'м · 1 · 2' WHERE id = ?").bind(old.id).run();
    assert.equal((await move(old.id, "director", "approved")).body.error, "board.measurement_required");
    // rejecting and returning need no measurement
    assert.equal((await move(old.id, "director", "rejected")).status, 200);
    assert.equal((await move(old.id, "director", "open")).status, 200);
    // a task for Tyoma and a task without a metric need no measurement
    const owner = (
      await createNote(
        env,
        { board: "admin", actor_id: "director", assignee: "admin", kind: "task", text: "ЧТО: Тёме", expect: "готово" },
        by("director"),
      )
    ).body.note;
    assert.equal((await move(owner.id, "admin", "done")).status, 200);
  },
);

test(
  "measurement: a reply task takes the report from the root thread if it holds its number «№N»",
  { skip },
  async () => {
    const env = await freshEnv();
    const by = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
    const root = (
      await createNote(env, { board: "admin", actor_id: "director", kind: "note", text: "корень" }, by("director"))
    ).body.note;
    const PLAN = { kind: "task", due: FUTURE, expect: "готово", metric: "м · 1 · 2", estimate: "1" };
    const task = (
      await createNote(
        env,
        { board: "admin", actor_id: "director", assignee: "marketer", parent: root.id, text: "ЧТО: ответ", ...PLAN },
        by("director"),
      )
    ).body.note;
    const move = (actor, status) => setStatus(env, task.id, { status, actor_id: actor }, by(actor));
    const report = (text) =>
      createNote(env, { board: "admin", actor_id: "marketer", parent: task.id, kind: "report", text }, by("marketer"));
    await move("marketer", "doing");
    // a report without the task number belongs to another task
    await report("до: 1 (инструмент, 7 дней)\nпосле: 0 (инструмент, 7 дней)");
    assert.equal((await move("marketer", "done")).body.error, "board.measurement_required");
    // another number (№N1 is not №N) — does not count either
    await report(`\u2116${task.task_no}0 · до: 1 (инструмент, 7 дней)\nпосле: 0 (инструмент, 7 дней)`);
    assert.equal((await move("marketer", "done")).body.error, "board.measurement_required");
    await report(`\u2116${task.task_no} · до: 1 (инструмент, 7 дней)\nпосле: 0 (инструмент, 7 дней)`);
    assert.equal((await move("marketer", "done")).status, 200);
  },
);

test("similar tasks over 30 days: creation takes a second call with dup_checked", { skip }, async () => {
  const env = await freshEnv();
  const by = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
  const PLAN = { kind: "task", due: FUTURE, expect: "готово", metric: "м · 1 · 2", estimate: "1" };
  const post = (text, extra = {}) =>
    createNote(
      env,
      { board: "admin", actor_id: "director", assignee: "marketer", text, ...PLAN, dup_gate: true, ...extra },
      by("director"),
    );
  const first = await post("ЧТО: переписать описание профиля тикток\nЗАЧЕМ: переходы из профиля", { tags: "био" });
  assert.equal(first.status, 201);
  // another topic — passes on the first call
  assert.equal((await post("ЧТО: снять ролик про каналы\nЗАЧЕМ: просмотры")).status, 201);
  // similar text — a refusal with numbers
  const again = await post("ЧТО: переписать описание профиля тикток ещё раз\nЗАЧЕМ: переходы из профиля");
  assert.deepEqual([again.status, again.body.error], [409, "board.similar_tasks"]);
  assert.deepEqual(
    again.body.similar.map((x) => x.no),
    [first.body.note.task_no],
  );
  assert.match(again.body.params.list, new RegExp(`№${first.body.note.task_no} \\(open\\)`));
  // a shared tag and two shared words — similar too
  const tagged = await post("ЧТО: описание профиля заменить", { tags: "био" });
  assert.equal(tagged.body.error, "board.similar_tasks");
  // the second call with dup_checked passes
  assert.equal(
    (await post("ЧТО: переписать описание профиля тикток ещё раз\nЗАЧЕМ: переходы из профиля", { dup_checked: true }))
      .status,
    201,
  );
  // notes and replies are not checked; without dup_gate (the worker's internal calls) there is no check
  assert.equal(
    (
      await createNote(
        env,
        {
          board: "admin",
          actor_id: "director",
          kind: "note",
          text: "переписать описание профиля тикток",
          dup_gate: true,
        },
        by("director"),
      )
    ).status,
    201,
  );
  assert.equal(
    (await post("ЧТО: переписать описание профиля тикток внутренний\nЗАЧЕМ: переходы из профиля", { dup_gate: false }))
      .status,
    201,
  );
  // older than 30 days — not counted
  await env.DB.prepare("UPDATE board_notes SET created_at = '2020-01-01T00:00:00.000Z' WHERE kind = 'task'").run();
  assert.equal((await post("ЧТО: переписать описание профиля тикток снова\nЗАЧЕМ: переходы из профиля")).status, 201);
});

test(
  "repeat_days: 1..60 or empty; closing a repeating task makes one open copy (start = closing day + N, same span, related), a second close makes none",
  { skip },
  async () => {
    const env = await freshEnv();
    const asAdmin = { ip: "", ua: "", country: null, voter: "agent:admin" };
    const make = (extra = {}) =>
      createNote(
        env,
        { board: "admin", actor_id: "admin", kind: "task", assignee: "admin", expect: "done", ...extra },
        asAdmin,
      );
    for (const bad of [0, 61, 1.5, "abc", -3]) {
      const r = await make({ text: `repeat ${bad}`, repeat_days: bad });
      assert.deepEqual([r.status, r.body.error], [400, "board.repeat_days_invalid"], `repeat_days=${bad}`);
    }
    const plain = (await make({ text: "no repeat" })).body.note;
    assert.equal(plain.repeat_days, null);
    const t = (await make({ text: "competitor check", repeat_days: 5, start: day(0), due: day(2) })).body.note;
    assert.equal(t.repeat_days, 5);
    // a plan edit changes and clears the field
    const edit = await setPlan(env, t.id, { board: "admin", actor_id: "admin", repeat_days: 7 });
    assert.equal(edit.body.note.repeat_days, 7);
    assert.deepEqual(edit.body.changed, ["repeat_days"]);
    await setPlan(env, t.id, { board: "admin", actor_id: "admin", repeat_days: 5 });
    // closing a task without repeat makes nothing
    const noRepeat = await setStatus(env, plain.id, { status: "done", board: "admin", actor_id: "admin" }, asAdmin);
    assert.equal(noRepeat.body.next, undefined);
    const done = await setStatus(env, t.id, { status: "done", board: "admin", actor_id: "admin" }, asAdmin);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    const copy = await env.DB.prepare("SELECT * FROM board_notes WHERE task_no = ? AND board = 'admin'")
      .bind(done.body.next)
      .first();
    const link = await env.DB.prepare("SELECT a, b FROM board_links WHERE board = 'admin'").first();
    assert.deepEqual([link.a, link.b], [t.task_no, copy.task_no], "the copy is related to the closed task");
    assert.equal(copy.status, "open");
    assert.equal(copy.assignee, "admin");
    assert.equal(copy.text, t.text);
    assert.equal(copy.repeat_days, 5);
    // the closing day is a day in Vienna (shared/days.mjs), not a UTC day: the two differ for an hour or two before midnight UTC
    const closed = viennaDay(Date.now());
    assert.equal(copy.start, addDays(closed, 5), "start = closing day + repeat_days");
    assert.equal(copy.due, addDays(closed, 7), "the span between start and due of the original (2 days) is kept");
    // closing the same task again (done → open → done) does not make a second copy
    await setStatus(env, t.id, { status: "open", board: "admin", actor_id: "admin" }, asAdmin).catch(() => {});
    const again = await setStatus(env, t.id, { status: "done", board: "admin", actor_id: "admin" }, asAdmin);
    assert.equal(again.body.next, undefined, "no second copy");
    const copies = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_notes WHERE ref = ?")
      .bind(`repeat:${t.task_no}`)
      .first();
    assert.equal(copies.n, 1);
  },
);
