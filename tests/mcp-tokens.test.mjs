// Вход MCP по роли (functions/_lib/mcp-tokens.mjs) и права команд доски по роли (functions/_lib/commands.mjs). Решения Тёмы 21.11
// и 23.11.2026: один агент не подпишется другим, запись — только роли из команды, принимает работу тимлид. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveRole,
  canReview,
  OWNER,
  forgetRoles,
  bearerOf,
  refusalOf,
  REFUSALS,
} from "../functions/_lib/mcp-tokens.mjs";
import { run } from "../functions/_lib/commands.mjs";

const ROLES = {
  ceo: { id: "ceo", name: "ceo", kind: "ceo", state: "active" },
  director: { id: "director", name: "директор", kind: "lead", state: "active" },
  marketer: { id: "marketer", name: "маркетолог", kind: "worker", state: "paused", pause_note: "два прогона пусто" },
};
const byToken = { dt_ceo: ROLES.ceo, dt_dir: ROLES.director };
const fakeGo =
  (log = []) =>
  async (path, init) => {
    const body = JSON.parse(init.body);
    log.push(body);
    const role = body.token
      ? byToken[body.token]
      : Object.values(ROLES).find((r) => r.name === String(body.name).toLowerCase());
    return role ? { ok: true, status: 200, data: { role } } : { ok: false, status: 404, data: { error: "unknown" } };
  };

test("resolveRole: только токен роли из D1; пауза → только чтение; подпись и старые записи MCP_TOKENS не пускают", async () => {
  forgetRoles();
  const env = { MCP_TOKENS: "директор=tok-d:write; old-read" };
  const log = [];
  const ceo = await resolveRole(env, fakeGo(log), "Bearer dt_ceo");
  assert.deepEqual([ceo.id, ceo.kind, ceo.right], ["ceo", "ceo", "write"]);
  const dir = await resolveRole(env, fakeGo(log), "Bearer dt_dir");
  assert.deepEqual([dir.id, dir.kind, dir.right], ["director", "lead", "write"]);
  assert.equal(await resolveRole(env, fakeGo(log), "Bearer tok-d"), null, "запасной вход MCP_TOKENS убран");
  assert.equal(await resolveRole(env, fakeGo(log), "Bearer old-read"), null);
  assert.ok(
    log.every((b) => b.token && !("name" in b)),
    "воркеру уходит только токен, роль по подписи не ищется",
  );
  assert.equal(await resolveRole(env, fakeGo(log), "Bearer dt_unknown"), null);
  assert.equal(await resolveRole(env, fakeGo(log), ""), null);
  assert.equal(await resolveRole(env, fakeGo(log), "Basic xyz"), null);
  const n = log.length;
  await resolveRole(env, fakeGo(log), "Bearer dt_ceo");
  assert.equal(log.length, n, "повторный запрос — из кэша");
  assert.deepEqual([canReview(dir), canReview(ceo), canReview(OWNER), canReview(null)], [true, false, true, false]);
});

test("resolveRole: роль на паузе читает, но не пишет", async () => {
  forgetRoles();
  const go = async () => ({ ok: true, status: 200, data: { role: ROLES.marketer } });
  const paused = await resolveRole({}, go, "Bearer dt_m");
  assert.deepEqual([paused.id, paused.state, paused.right], ["marketer", "paused", "read"]);
});

function fakeCtx(role) {
  const calls = [];
  const ctx = {
    actor: role?.kind === "owner" ? "admin" : "mcp",
    agent: role?.name || null,
    agentVerified: !!role?.id,
    role,
    client: {},
    callGo: async (path, init) => {
      calls.push({ path, body: JSON.parse(init.body) });
      return { ok: true, status: 201, data: { note: { id: 7, score: 0, status: "approved" }, from: "done" } };
    },
  };
  return { ctx, calls };
}

test("board_post: роль уходит воркеру как actor_id, author из запроса не действует, план задачи передаётся", async () => {
  const { ctx, calls } = fakeCtx(ROLES.director);
  const r = await run("board_post", ctx, {
    text: "ЧТО: пост",
    author: "ceo",
    kind: "task",
    assignee: "marketer",
    due: "2026-11-30",
    expect: "вышел",
    metric: "м",
    board: "public",
  });
  assert.equal(r.ok, true);
  const b = calls[0].body;
  assert.deepEqual(
    [b.actor_id, b.voter, b.board, b.assignee, b.due, b.expect, b.metric],
    ["director", "agent:director", "admin", "marketer", "2026-11-30", "вышел", "м"],
  );
  assert.equal(b.author, "ceo", "author доезжает до воркера только как подсказка — подпись ставит воркер по роли");
  const none = await run("board_post", fakeCtx(null).ctx, { text: "без роли" });
  assert.match(none.error, /Нужна роль/);
});

test("board_status и board_archive: approved/rejected и архив — только тимлид, ceo, Тёма; работник до воркера не доходит", async () => {
  const worker = fakeCtx({ ...ROLES.marketer, state: "active" });
  assert.equal((await run("board_status", worker.ctx, { id: 7, status: "done" })).ok, true);
  assert.deepEqual([worker.calls[0].body.status, worker.calls[0].body.actor_id], ["done", "marketer"]);
  for (const status of ["approved", "rejected"]) {
    const r = await run("board_status", worker.ctx, { id: 7, status });
    assert.equal(r.ok, false, `работник не ставит ${status}`);
    assert.match(r.error, /тимлид/);
  }
  assert.equal(worker.calls.length, 1, "запрещённое до воркера не доходит");
  const no = await run("board_archive", worker.ctx, { id: 7, reason: "не нужна" });
  assert.match(no.error, /руководство/);

  const director = fakeCtx(ROLES.director);
  assert.equal((await run("board_status", director.ctx, { id: 7, status: "approved" })).ok, true);
  assert.equal((await run("board_archive", director.ctx, { id: 7, reason: "заменена → #9" })).ok, true);
  assert.deepEqual(
    [
      director.calls[1].path,
      director.calls[1].body.archived,
      director.calls[1].body.reason,
      director.calls[1].body.actor_id,
    ],
    ["/api/board/7/archive", true, "заменена → #9", "director"],
  );
  const admin = fakeCtx(OWNER);
  assert.equal(
    (await run("board_status", admin.ctx, { id: 7, status: "rejected" })).ok,
    true,
    "Тёма в админке может всё",
  );
  assert.equal(admin.calls[0].body.actor_id, "admin");
  const ceo = fakeCtx(ROLES.ceo);
  assert.equal(
    (await run("board_status", ceo.ctx, { id: 7, status: "approved" })).ok,
    true,
    "ceo доходит до воркера: тот решит, чья это задача",
  );
  assert.equal((await run("board_plan", ceo.ctx, { id: 7, due: "2026-12-01", expect: "" })).ok, true);
  assert.deepEqual(
    [ceo.calls[1].path, ceo.calls[1].body.due, ceo.calls[1].body.expect],
    ["/api/board/7/plan", "2026-12-01", ""],
  );
  // вышестоящее руководство убирает задачи в архив (решение 25.11.2026): ceo — как руководитель отдела
  assert.equal(
    (await run("board_archive", ceo.ctx, { id: 7, reason: "заменена → #9" })).ok,
    true,
    "ceo убирает в архив",
  );
  assert.deepEqual([ceo.calls[2].path, ceo.calls[2].body.actor_id], ["/api/board/7/archive", "ceo"]);
});

test("team_hire и team_update — только владелец; team_state уходит воркеру с ролью", async () => {
  const dir = fakeCtx(ROLES.director);
  dir.ctx.callGo = async (path, init) => {
    dir.calls.push({ path, body: JSON.parse(init.body) });
    return { ok: true, status: 200, data: { role: { id: "marketer", name: "маркетолог", state: "paused" } } };
  };
  assert.match((await run("team_hire", dir.ctx, { id: "seo", name: "сеошник" })).error, /только Тёма/);
  assert.match((await run("team_update", dir.ctx, { id: "seo", phase: 2 })).error, /только Тёма/);
  assert.equal(
    (await run("team_state", dir.ctx, { id: "marketer", action: "pause", note: "пусто два прогона" })).ok,
    true,
  );
  assert.deepEqual(
    [dir.calls[0].path, dir.calls[0].body.actor_id, dir.calls[0].body.note],
    ["/api/team/marketer/pause", "director", "пусто два прогона"],
  );
  assert.match((await run("team_state", dir.ctx, { id: "Bad Id", action: "pause" })).error, /латиница/);
});

test("разбор Bearer терпим к пробелам и двойному «Bearer»; причина 401 словами", async () => {
  assert.deepEqual(
    [
      bearerOf("Bearer tok-d  "),
      bearerOf("Bearer Bearer tok-d"),
      bearerOf("Basic abc"),
      bearerOf(""),
      bearerOf("Bearer"),
    ],
    ["tok-d", "tok-d", null, null, null],
  );
  forgetRoles();
  assert.equal(
    (await resolveRole({}, fakeGo(), "Bearer Bearer dt_ceo")).id,
    "ceo",
    "секрет окружения со словом Bearer внутри всё равно входит",
  );
  assert.equal(refusalOf("Basic abc"), REFUSALS.not_bearer);
  assert.equal(refusalOf(""), REFUSALS.not_bearer);
  assert.equal(refusalOf("Bearer dt_x"), REFUSALS.unknown_token);
  assert.match(REFUSALS.not_bearer, /Basic/);
  assert.match(REFUSALS.unknown_token, /новый токен/);
});

test("начало работы: board_post и board_plan передают start воркеру, схема MCP его описывает", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  const post = COMMANDS.find((c) => c.name === "board_post"),
    plan = COMMANDS.find((c) => c.name === "board_plan");
  assert.ok(post.input.properties.start && plan.input.properties.start, "поле start в обеих схемах");
  assert.match(post.description, /start — начало работы/, "агент из описания знает, что до start задача его не будит");
  const { ctx, calls } = fakeCtx(ROLES.director);
  assert.equal(
    (
      await run("board_post", ctx, {
        text: "ЧТО: позже",
        kind: "task",
        assignee: "marketer",
        due: "2026-12-05",
        start: "2026-12-01",
        expect: "есть",
        metric: "м",
      })
    ).ok,
    true,
  );
  assert.equal(calls[0].body.start, "2026-12-01");
  assert.equal((await run("board_plan", ctx, { id: 7, start: "" })).ok, true);
  assert.deepEqual(
    [calls[1].path, calls[1].body.start],
    ["/api/board/7/plan", ""],
    "пустая строка уходит как «убрать начало»",
  );
});

test("resolveRole: токен OAuth (dto_) — владелец со всеми командами, роль по своим правам; погасший — expired, без счёта перебора", async () => {
  forgetRoles();
  const seen = [];
  const go = async (path, init) => {
    const body = JSON.parse(init.body);
    seen.push([path, body.resource]);
    if (body.token === "dto_owner")
      return {
        ok: true,
        status: 200,
        data: { owner: true, grant: { id: "g_1", client_name: "Claude", expires_at: Date.now() + 3_600_000 } },
      };
    if (body.token === "dto_paused")
      return {
        ok: true,
        status: 200,
        data: {
          role: { id: "designer", name: "Дизайнер", kind: "worker", state: "paused", pause_note: "x" },
          grant: { id: "g_2", client_name: "Claude" },
        },
      };
    if (body.token === "dto_old") return { ok: false, status: 401, data: { error: "expired" } };
    return { ok: false, status: 404, data: { error: "unknown" } };
  };
  const owner = await resolveRole({}, go, "Bearer dto_owner", { resource: "https://daetotyoma.com/mcp" });
  assert.deepEqual(
    [owner.id, owner.kind, owner.right, owner.admin, owner.oauth.client],
    ["admin", "owner", "write", true, "Claude"],
  );
  assert.deepEqual(
    seen[0],
    ["/api/oauth/whois", "https://daetotyoma.com/mcp"],
    "воркеру уходит и адрес MCP — токен привязан к нему",
  );
  const paused = await resolveRole({}, go, "Bearer dto_paused");
  assert.deepEqual(
    [paused.id, paused.right, paused.admin],
    ["designer", "read", undefined],
    "роль через OAuth — не владелец, пауза — только чтение",
  );
  const old = await resolveRole({}, go, "Bearer dto_old");
  assert.deepEqual([old.expired, old.right], [true, null]);
  assert.match(refusalOf("Bearer dto_old", old), /просрочен/);
  assert.match(refusalOf("Bearer dto_nope", null), /Токен OAuth не найден/);
  assert.equal(await resolveRole({}, go, "Bearer dto_nope"), null);
  assert.equal(canReview(owner), true);
});
