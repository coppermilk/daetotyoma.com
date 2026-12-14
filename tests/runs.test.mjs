// Карточка роли в «Штате» (№151, дополнение Тёмы #663): последние запуски роли по журналу будильника (workers/go/src/runs.mjs,
// GET /api/wake/runs) на настоящем SQLite и вкладка «Сейчас» страницы роли (functions/_lib/role.mjs). Без node:sqlite тесты на базе пропускаются.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_SCHEMA, BOARD_EXTRA, BOARD_LATE_INDEXES, createNote } from "../workers/go/src/board.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, seedTeam, hire } from "../workers/go/src/team.mjs";
import { WAKE_SCHEMA, POLICY, handleWake } from "../workers/go/src/wake.mjs";
import { roleRuns, runEvents, RUNS_MAX } from "../workers/go/src/runs.mjs";
import { teamTime } from "../workers/go/src/timesheet.mjs";
import { roleBody, runsByDay } from "../functions/_lib/role.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";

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

test("события запуска — из строки журнала; без них — главное событие строки", () => {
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
  "запуски роли: действия до следующего запуска, пустой и двойной запуск, неделя совпадает с табелем",
  { skip },
  async () => {
    const env = await freshEnv();
    const now = Date.now();
    const t1 = now - 300 * MIN,
      t2 = now - 120 * MIN,
      t3 = t2 + 2 * MIN; // t3 — через 2 минуты после t2: двойной
    const n = await note(env, "site-lead", now - 400 * MIN); // до первого запуска — в неделю, но ни в один запуск
    await wake(env, "site-lead", t1, "разбужена: task_assigned #905, reply #" + n);
    await wake(env, "site-lead", t2, "разбужена: mention #662");
    await wake(env, "site-lead", t3, "разбужена: reply #662");
    await wake(env, "site-lead", now - 60 * MIN, "сухой режим: reply #662", "dry"); // не настоящий запуск
    await wake(env, "site-lead", now - 8 * 86_400 * 1000, "разбужена: reply #1", "sent"); // старше недели
    await note(env, "site-lead", t1 + MIN);
    await note(env, "site-lead", t1 + 2 * MIN); // два действия первого запуска
    await note(env, "site-lead", t3 + MIN); // одно — третьего; второй пустой
    const r = await roleRuns(env, "site-lead", { now });
    assert.equal(r.week.runs, 3);
    assert.equal(r.week.actions, 4);
    assert.equal(r.week.per_run, 1.3);
    assert.equal(r.week.doubles, 1);
    assert.equal(r.week.empty, 1);
    assert.deepEqual(
      r.runs.map((x) => x.actions),
      [1, 0, 2],
      "новые сверху",
    );
    assert.equal(r.runs[0].double, true);
    assert.equal(r.runs[2].events[0].no, undefined, "у заметки без номера — только id");
    assert.equal(r.last_run_at, new Date(t3).toISOString());
    const tt = (await teamTime(env, 7, now)).roles.find((x) => x.id === "site-lead");
    assert.equal(tt.woken, r.week.runs, "запусков — как в табеле");
    assert.equal(tt.total, r.week.actions, "действий — как в табеле");
    assert.ok(!r.hire?.by_agent, "нанял не агент");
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
      "найм агентом: обоснование и проверка через 14 дней",
    );
    assert.ok(POLICY.runningMs > 2 * MIN, "двойной — ближе окна «сессия ещё идёт»");
  },
);

test("не больше 10 запусков, остальное — числом; HTTP: GET /api/wake/runs", { skip }, async () => {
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

test("команда runs: роль видит свои запуски, чужие — только Тёма", async () => {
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

test("страница роли: памятка (не обновлена), запуски по дням, полоса цифр, следующий запуск с размером, найм агентом; текст экранирован", () => {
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
  for (const h of ["Памятка роли", "Запуски по дням", "Что роль увидит в следующем запуске", "Найм агентом"])
    assert.ok(html.includes(h), h);
  assert.ok(html.includes("не обновлена"), "памятка старше последнего запуска");
  assert.ok(html.includes("жду &lt;b&gt;ответа&lt;/b&gt;") && !html.includes("<b>ответа"), "текст памятки экранирован");
  assert.ok(html.includes("пустой запуск") && html.includes("3 действия") && html.includes("двойной"));
  assert.ok(
    html.includes('href="/admin/team/board/task/151">№151') &&
      html.includes('href="/admin/dashboard/942">#942') &&
      !html.includes("/admin/dashboard/task/"),
    "задача — страницей под доской, тред заметки без номера — на прежнем адресе",
  );
  assert.match(html, /получит в начале запуска: \d+,\d КБ/);
  assert.ok(html.includes("11.12.2026"), "дата проверки метрики");
  // запуски собраны по дням: «27.11.2026: 2 запуска, 1 пустой, 1 двойной», номера задач — чипами
  assert.deepEqual(
    runsByDay(work.runs.runs).map((d) => [d.day, d.runs, d.empty, d.doubles, d.actions]),
    [["2026-11-27", 2, 1, 1, 3]],
  );
  assert.ok(
    /<b class="mono">27\.11\.2026<\/b>: 2 запуска, <span class="warn">1 пустой<\/span>, <span class="down">1 двойной<\/span>/.test(
      html,
    ) && html.includes('<a class="chip" href="/admin/team/board/task/214">№214</a>'),
  );
  // полоса цифр: запусков и пустых за 7 дней, последний пуск
  assert.ok(
    html.includes('class="rp-strip"') && html.includes("запусков за 7 дней") && html.includes("последний пуск"),
  );
  const fresh = card({ ...work, catchup: { ...work.catchup, memo: { ...work.catchup.memo, updated_at: at(35) } } });
  assert.ok(!fresh.includes("не обновлена"), "обновлена после запуска — без пометки");
  const byOwner = card({ ...work, runs: { ...work.runs, hire: { ...work.runs.hire, by: "admin", by_agent: false } } });
  assert.ok(!byOwner.includes("Найм агентом"), "нанял Тёма — блока найма нет");
  assert.ok(card(null).includes("Запуски не получены"), "не получили — сказано словами, страница не падает");
});
