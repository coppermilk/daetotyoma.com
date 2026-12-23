// The wake on real SQLite (as board-db.test.mjs): a board record → an event → a run of the right role, the board_wakes log, the sweep.
// fetch is replaced, nothing goes to the network. Without node:sqlite in this Node version the tests are skipped. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_SCHEMA, BOARD_EXTRA, createNote, setStatus, setPlan } from "../workers/go/src/board.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, seedTeam, hire } from "../workers/go/src/team.mjs";
import { WAKE_SCHEMA, wakeAfter, sweep, handleWake } from "../workers/go/src/wake.mjs";
import { updateRole, getRole } from "../workers/go/src/team.mjs";
import { ROUTINES, TOKENS_VAR } from "../shared/wake.mjs";
import { refuse, fromText } from "../shared/refusal.mjs";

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
// The test's roles are not from the team schema: we give them routines in the registry (the file lives in its own process) and run tokens as secrets
Object.assign(ROUTINES, {
  ceo: "trig_ceo000",
  director: "trig_dir000",
  marketer: "trig_mkt000",
  growth: "trig_grw000",
});
const secrets = () => ({
  [TOKENS_VAR]: JSON.stringify(
    Object.fromEntries(["ceo", "director", "marketer", "growth"].map((id) => [id, "sk-ant-oat01-" + "y".repeat(20)])),
  ),
});
async function freshEnv(extra = {}) {
  const env = { DB: d1(), WAKE_QUIET: "off", ...secrets(), ...extra };
  await env.DB.batch([...BOARD_SCHEMA, ...TEAM_SCHEMA, ...WAKE_SCHEMA].map((s) => env.DB.prepare(s)));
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
    { id: "ceo", name: "ceo", kind: "ceo", reports_to: "admin", mode: "agent" },
    { id: "director", name: "директор", kind: "lead", reports_to: "ceo", mode: "agent" },
    { id: "marketer", name: "маркетолог", kind: "worker", reports_to: "director", mode: "agent" },
    { id: "growth", name: "рост", kind: "lead", reports_to: "ceo", mode: "agent" },
  ]) {
    const h = await hire(env, r, "тест");
    if (h.status !== 201) throw new Error(`hire ${r.id}: ${h.body?.error}`);
  }
  return env;
}
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const CLIENT = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
const PLAN = { due: day(5), expect: "готово", metric: "м · 1 · 2", estimate: "1" };

/** Replacing fetch + ctx.waitUntil: returns the runs and a "wait for background work" function. */
function rig() {
  const calls = [],
    pending = [],
    real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  return {
    calls,
    ctx: { waitUntil: (p) => pending.push(p) },
    settle: () => Promise.all(pending.splice(0)),
    restore: () => {
      globalThis.fetch = real;
    },
  };
}
const woken = (calls) => calls.map((c) => c.url.match(/trig_(\w+)\//)[1]);

test(
  "the chain on a real database: set → handed in → returned → accepted — each time the right role is woken",
  { skip },
  async () => {
    const env = await freshEnv(),
      t = rig();
    try {
      const wipe = () => env.DB.prepare("DELETE FROM board_wakes").run(); // the pause between runs gets in the way of running in a row in one test
      // ceo → lead
      let body = {
        board: "admin",
        actor_id: "ceo",
        text: "Нужен второй телеграм-канал",
        kind: "task",
        assignee: "director",
        ...PLAN,
      };
      let r = await createNote(env, body, CLIENT("ceo"));
      assert.equal(r.status, 201, r.body.error);
      wakeAfter(t.ctx, env, { action: "create", body, result: r });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["dir000"]);
      assert.match(
        t.calls[0].body.text,
        new RegExp(
          `№${r.body.note.task_no} \\(#${r.body.note.id}\\) · https://daetotyoma.com/admin/dashboard/task/${r.body.note.task_no}`,
        ),
        "a task is named by its №N and the /task/N address (#384)",
      );
      assert.doesNotMatch(t.calls[0].body.text, /телеграм-канал/, "no note text in the run");
      const lead = r.body.note;
      await env.DB.prepare("UPDATE board_notes SET metric = NULL WHERE id = ?").bind(lead.id).run(); // as before the measurement rule: the wake is checked here
      // lead → worker
      await wipe();
      t.calls.length = 0;
      body = {
        board: "admin",
        actor_id: "director",
        text: "Завести канал и подключить фид",
        kind: "task",
        assignee: "marketer",
        ...PLAN,
      };
      r = await createNote(env, body, CLIENT("director"));
      assert.equal(r.status, 201, r.body.error);
      wakeAfter(t.ctx, env, { action: "create", body, result: r });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["mkt000"]);
      const work = r.body.note;
      await env.DB.prepare("UPDATE board_notes SET metric = NULL WHERE id = ?").bind(work.id).run(); // as before the measurement rule: the wake is checked here
      // the worker moves to doing — silence, hands in — the lead (the acceptor) is woken
      await wipe();
      t.calls.length = 0;
      let s = await setStatus(env, work.id, { status: "doing", actor_id: "marketer" }, CLIENT("marketer"));
      assert.equal(s.status, 200, s.body.error);
      wakeAfter(t.ctx, env, { action: "status", body: { status: "doing", actor_id: "marketer" }, result: s });
      await t.settle();
      assert.deepEqual(woken(t.calls), []);
      s = await setStatus(env, work.id, { status: "done", actor_id: "marketer" }, CLIENT("marketer"));
      assert.equal(s.status, 200, s.body.error);
      wakeAfter(t.ctx, env, { action: "status", body: { status: "done", actor_id: "marketer" }, result: s });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["dir000"]);
      // the lead returns — the worker is woken; hands in again, the lead accepts — the poster (the lead) is woken → it is the author itself, silence
      await wipe();
      t.calls.length = 0;
      s = await setStatus(env, work.id, { status: "rejected", actor_id: "director" }, CLIENT("director"));
      assert.equal(s.status, 200, s.body.error);
      wakeAfter(t.ctx, env, { action: "status", body: { status: "rejected", actor_id: "director" }, result: s });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["mkt000"]);
      // the lead hands its own to ceo — ceo is woken; ceo accepts — the lead is woken
      await wipe();
      t.calls.length = 0;
      for (const to of ["doing", "done"]) {
        s = await setStatus(env, lead.id, { status: to, actor_id: "director" }, CLIENT("director"));
        assert.equal(s.status, 200, s.body.error);
      }
      wakeAfter(t.ctx, env, { action: "status", body: { status: "done", actor_id: "director" }, result: s });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["ceo000"]);
      await wipe();
      t.calls.length = 0;
      s = await setStatus(env, lead.id, { status: "approved", actor_id: "ceo" }, CLIENT("ceo"));
      assert.equal(s.status, 200, s.body.error);
      wakeAfter(t.ctx, env, { action: "status", body: { status: "approved", actor_id: "ceo" }, result: s });
      await t.settle();
      assert.deepEqual(woken(t.calls), []); // set by ceo and accepted by ceo — no one to wake
      const log = (await env.DB.prepare("SELECT role, state FROM board_wakes").all()).results;
      assert.ok(log.every((x) => x.state === "sent"));
    } finally {
      t.restore();
    }
  },
);

test(
  "a reply in a thread wakes the assignee; a «для-role» tag wakes the addressee; a repeat of the same note is not an event",
  { skip },
  async () => {
    const env = await freshEnv(),
      t = rig();
    try {
      let body = {
        board: "admin",
        actor_id: "director",
        text: "Задача работнику",
        kind: "task",
        assignee: "marketer",
        ...PLAN,
      };
      let r = await createNote(env, body, CLIENT("director"));
      const task = r.body.note;
      await env.DB.prepare("UPDATE board_notes SET metric = NULL WHERE id = ?").bind(task.id).run(); // as before the measurement rule: the wake is checked here
      await env.DB.prepare("DELETE FROM board_wakes").run();
      body = {
        board: "admin",
        actor_id: "director",
        text: "Уточни, кому показывать черновик",
        kind: "question",
        parent: task.id,
      };
      r = await createNote(env, body, CLIENT("director"));
      assert.equal(r.status, 201, r.body.error);
      wakeAfter(t.ctx, env, { action: "create", body, result: r });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["mkt000"]);
      // a worker calls another department's boss with a tag
      await env.DB.prepare("DELETE FROM board_wakes").run();
      t.calls.length = 0;
      body = {
        board: "admin",
        actor_id: "marketer",
        text: "Нужна правка в сайте",
        kind: "question",
        tags: "заявка, для-ceo",
      };
      r = await createNote(env, body, CLIENT("marketer"));
      assert.equal(r.status, 201, r.body.error);
      wakeAfter(t.ctx, env, { action: "create", body, result: r });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["ceo000"]);
      // the same note a second time (a duplicate) — the board returns existing, the wake is silent
      await env.DB.prepare("DELETE FROM board_wakes").run();
      t.calls.length = 0;
      const again = await createNote(env, body, CLIENT("marketer"));
      assert.equal(again.body.existing, true);
      wakeAfter(t.ctx, env, { action: "create", body, result: again });
      await t.settle();
      assert.deepEqual(woken(t.calls), []);
    } finally {
      t.restore();
    }
  },
);

test(
  "an assignee change through the plan wakes the new one; a board refusal (403) wakes nobody",
  { skip },
  async () => {
    const env = await freshEnv(),
      t = rig();
    try {
      let body = { board: "admin", actor_id: "director", text: "Задача", kind: "task", assignee: "marketer", ...PLAN };
      const task = (await createNote(env, body, CLIENT("director"))).body.note;
      await env.DB.prepare("DELETE FROM board_wakes").run();
      // a worker tries to accept its own work — the board refuses, the wake is silent
      const bad = await setStatus(env, task.id, { status: "approved", actor_id: "marketer" }, CLIENT("marketer"));
      assert.ok(bad.status >= 400);
      wakeAfter(t.ctx, env, { action: "status", body: { status: "approved", actor_id: "marketer" }, result: bad });
      await t.settle();
      assert.deepEqual(woken(t.calls), []);
      // ceo hands the task to another assignee (the lead): the board accepted the plan — the new assignee is woken, and only it
      body = { actor_id: "ceo", assignee: "director" };
      const p = await setPlan(env, task.id, body);
      assert.equal(p.status, 200, p.body.error);
      wakeAfter(t.ctx, env, { action: "plan", body, result: p });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["dir000"]);
      // the board rejected the plan (a worker does not change the plan of another's task) — silence
      t.calls.length = 0;
      await env.DB.prepare("DELETE FROM board_wakes").run();
      body = { actor_id: "marketer", assignee: "ceo" };
      const deny = await setPlan(env, task.id, body);
      assert.equal(deny.status, 403);
      wakeAfter(t.ctx, env, { action: "plan", body, result: deny });
      await t.settle();
      assert.deepEqual(woken(t.calls), []);
    } finally {
      t.restore();
    }
  },
);

test(
  "a plan with the same assignee (the form sends the whole plan) does not wake; an assignee change wakes only the new one",
  { skip },
  async () => {
    const env = await freshEnv(),
      t = rig();
    try {
      const task = (
        await createNote(
          env,
          { board: "admin", actor_id: "director", text: "Задача", kind: "task", assignee: "marketer", ...PLAN },
          CLIENT("director"),
        )
      ).body.note;
      await env.DB.prepare("DELETE FROM board_wakes").run();
      let body = { actor_id: "director", assignee: "marketer", due: day(6) };
      const same = await setPlan(env, task.id, body);
      assert.equal(same.status, 200, same.body.error);
      assert.deepEqual(same.body.changed, ["due"]);
      wakeAfter(t.ctx, env, { action: "plan", body, result: same });
      await t.settle();
      assert.deepEqual(woken(t.calls), [], "the same assignee and a new due — 0 signals");
      body = { actor_id: "director", assignee: "growth", due: day(6) };
      const moved = await setPlan(env, task.id, body);
      assert.equal(moved.status, 200, moved.body.error);
      wakeAfter(t.ctx, env, { action: "plan", body, result: moved });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["grw000"], "the assignee changed — one signal to the new one");
    } finally {
      t.restore();
    }
  },
);

test("dry mode and the log: GET /api/wake without tokens; a manual run POST /api/wake/<role>", { skip }, async () => {
  const env = await freshEnv({ WAKE_DRY_RUN: "1" }),
    t = rig();
  try {
    const body = { board: "admin", actor_id: "ceo", text: "Сухой прогон", kind: "task", assignee: "director", ...PLAN };
    const r = await createNote(env, body, CLIENT("ceo"));
    wakeAfter(t.ctx, env, { action: "create", body, result: r });
    await t.settle();
    assert.equal(t.calls.length, 0, "no network in dry mode");
    const res = await handleWake(new Request("https://go.test/api/wake"), env, new URL("https://go.test/api/wake"), [
      "api",
      "wake",
    ]);
    const j = await res.json();
    assert.equal(j.dry, true);
    assert.deepEqual(
      Object.keys(j.tokens).sort(),
      ["ceo", "director", "growth", "marketer"],
      "the worker has tokens only for roles with a secret, no tokens in the answer",
    );
    assert.ok(!JSON.stringify(j).includes("sk-ant-"));
    assert.ok(!JSON.stringify(j).includes("sk-ant"), "tokens are not given out");
    assert.equal(j.recent[0].state, "dry");
    assert.equal(j.recent[0].role, "director");
    const manual = await handleWake(
      new Request("https://go.test/api/wake/marketer", { method: "POST" }),
      env,
      new URL("https://go.test/api/wake/marketer"),
      ["api", "wake", "marketer"],
    );
    assert.equal((await manual.json()).result.state, "dry");
  } finally {
    t.restore();
  }
});

test("the sweep on a real database: an overdue task wakes the assignee once a day", { skip }, async () => {
  const env = await freshEnv(),
    t = rig();
  try {
    const r = await createNote(
      env,
      { board: "admin", actor_id: "director", text: "Скоро срок", kind: "task", assignee: "marketer", ...PLAN },
      CLIENT("director"),
    );
    await env.DB.prepare("UPDATE board_notes SET due = ? WHERE id = ?").bind(day(-2), r.body.note.id).run();
    const res = await sweep(env);
    assert.deepEqual(
      res.map((x) => `${x.role}:${x.state}`),
      ["marketer:sent"],
    );
    assert.match(t.calls[0].body.text, /срок проверки прошёл/);
    assert.deepEqual(await sweep(env, { now: Date.now() + 3_600_000 }), [], "again the same day — silent");
  } finally {
    t.restore();
  }
});

test(
  "department → department through the leads: a task to another department's lead wakes him, the handover wakes the setter, the setter accepts",
  { skip },
  async () => {
    const env = await freshEnv(),
      t = rig();
    try {
      const wipe = () => env.DB.prepare("DELETE FROM board_wakes").run();
      let body = {
        board: "admin",
        actor_id: "director",
        text: "Нужна ссылка на канал на странице сайта",
        kind: "task",
        assignee: "growth",
        tags: "цель-5",
        ...PLAN,
      };
      let r = await createNote(env, body, CLIENT("director"));
      assert.equal(r.status, 201, r.body.error);
      wakeAfter(t.ctx, env, { action: "create", body, result: r });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["grw000"]);
      const task = r.body.note;
      await env.DB.prepare("UPDATE board_notes SET metric = NULL WHERE id = ?").bind(task.id).run(); // as before the measurement rule: the wake is checked here
      // to itself and to a role without the right — the board refuses
      assert.equal(
        (await createNote(env, { ...body, actor_id: "growth", assignee: "growth" }, CLIENT("growth"))).status,
        403,
        "a lead does not set a task to himself",
      );
      assert.equal(
        (await createNote(env, { ...body, actor_id: "marketer", assignee: "growth" }, CLIENT("marketer"))).status,
        403,
        "a worker does not set tasks to a lead",
      );
      // an assignee that is a boss hands in — the boss who set it is woken, not ceo
      await wipe();
      t.calls.length = 0;
      for (const to of ["doing", "done"]) {
        var s = await setStatus(env, task.id, { status: to, actor_id: "growth" }, CLIENT("growth"));
        assert.equal(s.status, 200, s.body.error);
      }
      wakeAfter(t.ctx, env, { action: "status", body: { status: "done", actor_id: "growth" }, result: s });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["dir000"]);
      // the boss who set it accepts; the assignee itself does not
      assert.equal(
        (await setStatus(env, task.id, { status: "approved", actor_id: "growth" }, CLIENT("growth"))).status,
        403,
      );
      const ok = await setStatus(env, task.id, { status: "approved", actor_id: "director" }, CLIENT("director"));
      assert.equal(ok.status, 200, ok.body.error);
      await wipe();
      t.calls.length = 0;
      wakeAfter(t.ctx, env, { action: "status", body: { status: "approved", actor_id: "director" }, result: ok });
      await t.settle();
      assert.deepEqual(woken(t.calls), [], "accepted — the setter accepted it himself, nobody to wake");
    } finally {
      t.restore();
    }
  },
);

test(
  "the routine address changes in the role card: a new address works at once, empty brings back the starting one, a malformed one is refused",
  { skip },
  async () => {
    const NEW = "trig_01NEWNEWNEWNEWNEWNEWNEWN";
    const env = await freshEnv(),
      t = rig();
    try {
      const manual = async (role) => {
        const r = await handleWake(
          new Request(`https://go.test/api/wake/${role}`, { method: "POST" }),
          env,
          new URL(`https://go.test/api/wake/${role}`),
          ["api", "wake", role],
        );
        return (await r.json()).result;
      };
      assert.equal((await manual("director")).state, "sent");
      assert.deepEqual(woken(t.calls), ["dir000"], "first the starting address from the repository");
      const wipe = () => env.DB.prepare("DELETE FROM board_wakes").run();
      // a link from the address bar is accepted and the id is saved
      let u = await updateRole(env, "director", { routine: `https://claude.ai/code/routines/${NEW}` });
      assert.equal(u.status, 200, u.body?.error);
      assert.equal(u.body.role.routine, NEW);
      assert.equal((await getRole(env, "director")).routine, NEW);
      await wipe();
      t.calls.length = 0;
      assert.equal((await manual("director")).state, "sent");
      assert.deepEqual(woken(t.calls), [NEW.slice(5)], "the new routine is woken now, without a deploy");
      // the same address a second time — not an error
      u = await updateRole(env, "director", { routine: NEW });
      assert.equal(u.status, 200);
      // a malformed address: a refusal, the previous one stays
      u = await updateRole(env, "director", { routine: "https://evil.example/routines/" + NEW });
      assert.equal(u.status, 400);
      assert.equal(u.body.error, "wake.routine_invalid");
      assert.equal((await getRole(env, "director")).routine, NEW);
      // GET /api/wake: tokens exist, the answer has neither the addresses nor the tokens
      const j = await (
        await handleWake(new Request("https://go.test/api/wake"), env, new URL("https://go.test/api/wake"), [
          "api",
          "wake",
        ])
      ).json();
      assert.equal(j.tokens.director.shape, "ok");
      assert.ok(!JSON.stringify(j).includes("sk-ant-"));
      // empty — the starting address
      u = await updateRole(env, "director", { routine: "" });
      assert.equal(u.status, 200);
      assert.equal(u.body.role.routine, null);
      await wipe();
      t.calls.length = 0;
      assert.equal((await manual("director")).state, "sent");
      assert.deepEqual(woken(t.calls), ["dir000"]);
      // a role has no address anywhere — not woken, the reason is named
      await updateRole(env, "growth", { routine: NEW });
      const old = ROUTINES.growth;
      delete ROUTINES.growth;
      try {
        await updateRole(env, "growth", { routine: "" });
        const res = await manual("growth");
        assert.equal(res.state, "skipped");
        assert.deepEqual(res.detail, refuse("wake.no_routine", { role: "growth", secret: TOKENS_VAR }));
      } finally {
        ROUTINES.growth = old;
      }
    } finally {
      t.restore();
    }
  },
);

test(
  "№160 on a real database: two board records in a row — one run; a reply in a thread where the role is only the author goes to the inbox until its run",
  { skip },
  async () => {
    const env = await freshEnv(),
      t = rig();
    try {
      // the lead sets two tasks for a worker in a row: two waitUntil run at once, one takes the place in the log (INSERT … WHERE NOT EXISTS)
      const notes = [];
      for (const text of ["Первая", "Вторая"]) {
        const body = { board: "admin", actor_id: "director", text, kind: "task", assignee: "marketer", ...PLAN };
        const r = await createNote(env, body, CLIENT("director"));
        assert.equal(r.status, 201, r.body.error);
        notes.push(r.body.note);
        wakeAfter(t.ctx, env, { action: "create", body, result: r });
      }
      await t.settle();
      assert.deepEqual(woken(t.calls), ["mkt000"], "one session, not two");
      const log = (
        await env.DB.prepare("SELECT state, detail FROM board_wakes WHERE role = 'marketer' ORDER BY id").all()
      ).results;
      assert.deepEqual(
        log.map((x) => x.state),
        ["sent", "held", "deferred"],
        "the deferred second task is in the inbox: the next signal names its address",
      );
      assert.equal(fromText(log[2].detail).error, "wake.row_parallel_signal");
      // a worker replies in the thread of ceo's question — ceo is only the author: no run, a row in the backlog
      await env.DB.prepare("DELETE FROM board_wakes").run();
      t.calls.length = 0;
      const ask = (
        await createNote(
          env,
          { board: "admin", actor_id: "ceo", text: "Как дела с каналом?", kind: "question" },
          CLIENT("ceo"),
        )
      ).body.note;
      const body = { board: "admin", actor_id: "marketer", text: "Канал заведён", kind: "report", parent: ask.id };
      const r = await createNote(env, body, CLIENT("marketer"));
      assert.equal(r.status, 201, r.body.error);
      wakeAfter(t.ctx, env, { action: "create", body, result: r });
      await t.settle();
      assert.deepEqual(woken(t.calls), []);
      assert.deepEqual(
        (await env.DB.prepare("SELECT role, state, note_id FROM board_wakes").all()).results.map((x) => ({ ...x })),
        [{ role: "ceo", state: "held", note_id: ask.id }],
      );
      // the next real reason for ceo — a run, with the backlog in the text
      const req = await createNote(
        env,
        { board: "admin", actor_id: "growth", text: "Заявка", kind: "question", tags: "заявка, для-ceo" },
        CLIENT("growth"),
      );
      wakeAfter(t.ctx, env, { action: "create", body: {}, result: req });
      await t.settle();
      assert.deepEqual(woken(t.calls), ["ceo000"]);
      assert.match(t.calls[0].body.text, new RegExp(`ответ в треде · #${ask.id}`));
    } finally {
      t.restore();
    }
  },
);
