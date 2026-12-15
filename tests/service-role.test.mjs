// Служебная учётка (вид роли service, №399): программа без ИИ с токеном — читает доску и пишет только question, report, note;
// задач, статусов, памятки, catchup, рейтинга и будильника у неё нет, начальником не бывает. Чистые правила (shared/org.mjs,
// workers/go/src/team.mjs, wake.mjs) и проверка перед записью на настоящем SQLite. Без node:sqlite тесты на базе пропускаются.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_SCHEMA, BOARD_EXTRA, BOARD_LATE_INDEXES, createNote, handleBoard } from "../workers/go/src/board.mjs";
import {
  TEAM_SCHEMA,
  TEAM_EXTRA,
  seedTeam,
  hire,
  updateRole,
  validateRole,
  mayAssign,
  mayTransition,
  mayEditBrief,
  mayAssignSkills,
} from "../workers/go/src/team.mjs";
import { KIND_NAMES } from "../functions/_lib/team.mjs";
import { WAKE_SCHEMA, canWake } from "../workers/go/src/wake.mjs";
import { kindFor, rated, bossProblem, mayTuneWake, rankRoles, SERVICE_NOTE_KINDS } from "../shared/org.mjs";
import { RIGHTS } from "../functions/_lib/labels.mjs";

const OWNER = { id: "admin", name: "админ", kind: "owner", state: "active" };
const BOT = {
  id: "userbot",
  name: "Юзербот",
  kind: "service",
  reports_to: "site-lead",
  state: "active",
  mode: "agent",
  has_token: true,
};
const LEAD = {
  id: "site-lead",
  name: "Тимлид сайта",
  kind: "lead",
  reports_to: "strateg",
  state: "active",
  mode: "agent",
  dept: "site",
};
const CEO = { id: "strateg", name: "Стратег", kind: "ceo", reports_to: "admin", state: "active", mode: "agent" };

test("вид service: права словами, галочка формы, имя вида", () => {
  assert.match(RIGHTS.service, /служебная учётка/);
  assert.equal(kindFor({ service: true }), "service");
  assert.equal(
    kindFor({ service: true, leads: true, controls: true }),
    "service",
    "служебная учётка не руководитель и не проверка",
  );
  assert.equal(kindFor({ service: true, mode: "human" }), "human", "человек без токена остаётся человеком");
  assert.equal(validateRole({ id: "userbot", name: "Юзербот", service: "1" }).role.kind, "service");
  assert.equal(KIND_NAMES.service, "сервис");
  assert.deepEqual(SERVICE_NOTE_KINDS, ["question", "report", "note"]);
});

test("вид service: без задач, рейтинга, будильника, брифа, скиллов и расписания; начальником не бывает", () => {
  assert.equal(mayAssign(OWNER, BOT), false, "даже Тёма не ставит задачу служебной учётке");
  assert.equal(mayAssign(CEO, BOT), false);
  assert.equal(mayAssign(LEAD, BOT), false);
  assert.equal(mayAssign(BOT, OWNER), false, "служебная учётка не ставит задач и Тёме");
  assert.equal(
    mayTransition(BOT, { assignee: "admin", assignee_kind: "owner", status: "open" }, "done").error,
    "org.service_denied",
  );
  assert.equal(mayEditBrief(OWNER, BOT), false);
  assert.equal(mayAssignSkills(OWNER, BOT), false);
  assert.equal(mayTuneWake(OWNER, BOT), false);
  assert.equal(canWake(BOT), false);
  assert.equal(rated(BOT), false);
  const ranks = rankRoles([CEO, LEAD, BOT]);
  assert.equal(ranks.has("userbot"), false);
  assert.equal(ranks.get("site-lead").of, 2, "служебная учётка не увеличивает «из скольких»");
  const roles = [OWNER, CEO, LEAD, BOT];
  assert.equal(bossProblem(roles, "new", "userbot", { kind: "worker", dept: null }).error, "org.boss_service");
});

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
    { id: "astro-dev", name: "Разработчик", kind: "worker", reports_to: "site-lead", mode: "agent" },
  ]) {
    const h = await hire(env, r, "тест");
    if (h.status !== 201) throw new Error(`hire ${r.id}: ${h.body?.error}`);
  }
  return env;
}
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const CLIENT = (id) => ({ ip: "", ua: "", country: null, voter: `agent:${id}` });
const PLAN = { due: day(2), expect: "готово", metric: "м · 1 · 2", estimate: "1 прогон" };
async function api(env, path, body = null, query = "") {
  const url = new URL(`https://go.test/api/board/${path}${query}`);
  const req = new Request(
    url,
    body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {},
  );
  const res = await handleBoard(req, env, url, url.pathname.split("/").filter(Boolean), null);
  return { status: res.status, body: await res.json() };
}
const post = (env, actor, extra) => createNote(env, { board: "admin", actor_id: actor, ...extra }, CLIENT(actor));

test("найм service: галочкой формы, с токеном, сразу работает", { skip }, async () => {
  const env = await freshEnv();
  const h = await hire(env, { id: "userbot", name: "Юзербот", service: "1", reports_to: "site-lead" }, "тест");
  assert.equal(h.status, 201, h.body.error);
  assert.equal(h.body.role.kind, "service");
  assert.equal(h.body.role.state, "active");
  assert.match(h.body.token, /^dt_/);
});

test("service пишет только question, report, note; задачу, идею, памятку и catchup — 403", { skip }, async () => {
  const env = await freshEnv();
  await hire(env, { id: "userbot", name: "Юзербот", kind: "service", reports_to: "site-lead" }, "тест");
  for (const kind of SERVICE_NOTE_KINDS) {
    const r = await post(env, "userbot", { kind, text: `автопост: ${kind}` });
    assert.equal(r.status, 201, `${kind}: ${r.body.error}`);
    assert.equal(r.body.note.author, "Юзербот");
  }
  const idea = await post(env, "userbot", { kind: "idea", text: "идея бота" });
  assert.equal(idea.status, 403);
  const task = await post(env, "userbot", {
    kind: "task",
    text: "Тёме: проверь пост",
    assignee: "admin",
    level: "week",
    expect: "готово",
  });
  assert.equal(task.status, 403);
  assert.equal(task.body.error, "org.service_denied");
  const memo = await api(env, "memo", { actor_id: "userbot", text: "памятка бота" });
  assert.equal(memo.status, 403);
  const cu = await api(env, "catchup", null, "?role=userbot&mark=1");
  assert.equal(cu.status, 403);
  assert.equal(cu.body.error, "org.service_denied");
});

test("задачу service не поставить (403) — ни Тёме, ни руководителю; в начальники не назначить", { skip }, async () => {
  const env = await freshEnv();
  await hire(env, { id: "userbot", name: "Юзербот", kind: "service", reports_to: "site-lead" }, "тест");
  for (const actor of ["admin", "site-lead"]) {
    const r = await post(env, actor, { kind: "task", text: "опубликуй пост", assignee: "userbot", ...PLAN });
    assert.equal(r.status, 403, `${actor}: ${r.body.error}`);
    assert.equal(r.body.error, "board.assignee_service");
  }
  const boss = await updateRole(env, "astro-dev", { reports_to: "userbot" });
  assert.equal(boss.status, 400);
  assert.equal(boss.body.error, "org.boss_service");
  const demote = await updateRole(env, "site-lead", { kind: "service" });
  assert.equal(demote.status, 400, "роль с подчинёнными в служебную учётку не перевести");
});
