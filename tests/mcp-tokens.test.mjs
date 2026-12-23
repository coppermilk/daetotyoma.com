// MCP sign-in by role (functions/_lib/mcp-tokens.mjs) and board command rights by role (functions/_lib/commands.mjs): one agent
// cannot sign as another, only team roles write, the lead accepts work. Run: npm test.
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

test("resolveRole: only a role token from D1; pause → read-only; a signature and old MCP_TOKENS entries do not let in", async () => {
  forgetRoles();
  const env = { MCP_TOKENS: "директор=tok-d:write; old-read" };
  const log = [];
  const ceo = await resolveRole(env, fakeGo(log), "Bearer dt_ceo");
  assert.deepEqual([ceo.id, ceo.kind, ceo.right], ["ceo", "ceo", "write"]);
  const dir = await resolveRole(env, fakeGo(log), "Bearer dt_dir");
  assert.deepEqual([dir.id, dir.kind, dir.right], ["director", "lead", "write"]);
  assert.equal(await resolveRole(env, fakeGo(log), "Bearer tok-d"), null, "the fallback MCP_TOKENS sign-in is gone");
  assert.equal(await resolveRole(env, fakeGo(log), "Bearer old-read"), null);
  assert.ok(
    log.every((b) => b.token && !("name" in b)),
    "only the token goes to the worker, the role is not looked up by signature",
  );
  assert.equal(await resolveRole(env, fakeGo(log), "Bearer dt_unknown"), null);
  assert.equal(await resolveRole(env, fakeGo(log), ""), null);
  assert.equal(await resolveRole(env, fakeGo(log), "Basic xyz"), null);
  const n = log.length;
  await resolveRole(env, fakeGo(log), "Bearer dt_ceo");
  assert.equal(log.length, n, "a repeated request comes from the cache");
  assert.deepEqual([canReview(dir), canReview(ceo), canReview(OWNER), canReview(null)], [true, false, true, false]);
});

test("resolveRole: a paused role reads but does not write", async () => {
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

test("board_post: the role goes to the worker as actor_id, author from the request has no effect, the task plan is passed", async () => {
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
  assert.equal(b.author, "ceo", "author reaches the worker only as a hint — the worker signs by role");
  const none = await run("board_post", fakeCtx(null).ctx, { text: "без роли" });
  assert.match(none.error, /Нужна роль/);
});

test("board_status and board_archive: approved/rejected and archive only for a lead, ceo, Tyoma; a worker does not reach the worker service", async () => {
  const worker = fakeCtx({ ...ROLES.marketer, state: "active" });
  assert.equal((await run("board_status", worker.ctx, { id: 7, status: "done" })).ok, true);
  assert.deepEqual([worker.calls[0].body.status, worker.calls[0].body.actor_id], ["done", "marketer"]);
  for (const status of ["approved", "rejected"]) {
    const r = await run("board_status", worker.ctx, { id: 7, status });
    assert.equal(r.ok, false, `a worker cannot set ${status}`);
    assert.match(r.error, /тимлид/);
  }
  assert.equal(worker.calls.length, 1, "what is forbidden does not reach the worker");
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
    "Tyoma in the admin can do everything",
  );
  assert.equal(admin.calls[0].body.actor_id, "admin");
  const ceo = fakeCtx(ROLES.ceo);
  assert.equal(
    (await run("board_status", ceo.ctx, { id: 7, status: "approved" })).ok,
    true,
    "ceo reaches the worker: it decides whose task this is",
  );
  assert.equal((await run("board_plan", ceo.ctx, { id: 7, due: "2026-12-01", expect: "" })).ok, true);
  assert.deepEqual(
    [ceo.calls[1].path, ceo.calls[1].body.due, ceo.calls[1].body.expect],
    ["/api/board/7/plan", "2026-12-01", ""],
  );
  // higher management archives tasks: ceo — as a department boss
  assert.equal((await run("board_archive", ceo.ctx, { id: 7, reason: "заменена → #9" })).ok, true, "ceo archives");
  assert.deepEqual([ceo.calls[2].path, ceo.calls[2].body.actor_id], ["/api/board/7/archive", "ceo"]);
});

test("team_hire and team_update are owner-only; team_state goes to the worker with the role", async () => {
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

test("Bearer parsing tolerates spaces and a double «Bearer»; the 401 reason in words", async () => {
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
    "an environment secret with the word Bearer inside still signs in",
  );
  assert.equal(refusalOf("Basic abc"), REFUSALS.not_bearer);
  assert.equal(refusalOf(""), REFUSALS.not_bearer);
  assert.equal(refusalOf("Bearer dt_x"), REFUSALS.unknown_token);
  assert.match(REFUSALS.not_bearer, /Basic/);
  assert.match(REFUSALS.unknown_token, /новый токен/);
});

test("start of work: board_post and board_plan pass start to the worker, the MCP schema describes it", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  const post = COMMANDS.find((c) => c.name === "board_post"),
    plan = COMMANDS.find((c) => c.name === "board_plan");
  assert.ok(post.input.properties.start && plan.input.properties.start, "the start field is in both schemas");
  assert.match(
    post.description,
    /start — начало работы/,
    "from the description the agent knows the task does not wake it before start",
  );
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
    "an empty string goes as «remove the start»",
  );
});

test("resolveRole: an OAuth token (dto_) is the owner with all commands, a role with its own rights; an expired one gives expired, without counting a brute-force attempt", async () => {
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
    "the MCP address goes to the worker too — the token is bound to it",
  );
  const paused = await resolveRole({}, go, "Bearer dto_paused");
  assert.deepEqual(
    [paused.id, paused.right, paused.admin],
    ["designer", "read", undefined],
    "a role through OAuth is not the owner, pause means read-only",
  );
  const old = await resolveRole({}, go, "Bearer dto_old");
  assert.deepEqual([old.expired, old.right], [true, null]);
  assert.match(refusalOf("Bearer dto_old", old), /просрочен/);
  assert.match(refusalOf("Bearer dto_nope", null), /Токен OAuth не найден/);
  assert.equal(await resolveRole({}, go, "Bearer dto_nope"), null);
  assert.equal(canReview(owner), true);
});
