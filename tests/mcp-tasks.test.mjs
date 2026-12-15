// MCP tasks on Workflows (the io.modelcontextprotocol/tasks extension; workers/go/src/tasks.mjs, functions/_lib/mcp-server.mjs, the
// task field in the registry): the go worker creates a task and runs the allowed call, does not show another's task, removes old
// ones at night; new-era MCP for a client with the extension answers with a task and returns the result through tasks/get in the
// same format as a normal call; without the extension — at once. The Workflow is fake (Node has none): create/get/status/terminate
// as on the binding. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import {
  handleMcpTasks,
  checkCall,
  runCall,
  shouldRetry,
  taskStatusOf,
  createTask,
  getTask,
  cancelTask,
  purgeTasks,
  TASK_TTL_MS,
} from "../workers/go/src/tasks.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { COMMANDS, callWorker } from "../functions/_lib/commands.mjs";
import { refuse } from "../shared/refusal.mjs";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const SOCIAL = "https://social.test";
const V = "2026-07-28";
const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };
const META = (caps = TASKS) => ({
  "io.modelcontextprotocol/protocolVersion": V,
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": caps,
});

function fakeWorkflow() {
  const inst = new Map();
  return {
    inst,
    create: async ({ id, params }) => {
      inst.set(id, { params, status: "queued", output: undefined, error: undefined });
      return { id };
    },
    get: async (id) => {
      const i = inst.get(id);
      if (!i) throw new Error("instance.not_found");
      return {
        id,
        status: async () => ({ status: i.status, output: i.output, error: i.error }),
        terminate: async () => {
          i.status = "terminated";
        },
      };
    },
  };
}

let goEnv, env, social;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (href.startsWith(SOCIAL)) {
    social.push({ href, body: String(init.body ?? "") });
    return new Response(JSON.stringify({ message: "Фиды обновлены сразу" }), {
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  const parts = url.pathname.split("/").filter(Boolean);
  const req = new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body });
  if (parts[1] === "mcp-tasks") return handleMcpTasks(req, goEnv, url, parts);
  return handleTeam(req, goEnv, url, parts);
};

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
  goEnv.MCP_TASKS = fakeWorkflow();
  social = [];
  const at = new Date().toISOString();
  for (const id of ["analyst", "scout"]) {
    await goEnv.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
    )
      .bind(id, id, "worker", "active", await tokenHash(`dt_${id}`), at)
      .run();
  }
  const kv = new Map();
  env = {
    DASHBOARD_PASSWORD: "pw",
    GO_URL: GO,
    SOCIAL_URL: SOCIAL,
    ADMIN_KV: {
      get: async (k) => kv.get(k) ?? null,
      put: async (k, v) => {
        kv.set(k, JSON.parse(v));
      },
    },
    ASSETS: { fetch: async () => new Response('{"docs":{}}', { headers: { "Content-Type": "application/json" } }) },
  };
  forgetRoles();
});

async function rpc(method, params = {}, { token = "dt_analyst", meta = META(), name } = {}) {
  const n = name ?? params.name ?? params.taskId;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "MCP-Protocol-Version": V,
    "Mcp-Method": method,
    ...(n ? { "Mcp-Name": n } : {}),
  };
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
    }),
    env,
  });
  return { status: res.status, body: await res.json() };
}

test("registry: only long commands can run as a task; a normal call goes through the same task.call", async () => {
  assert.deepEqual(
    COMMANDS.filter((c) => c.task)
      .map((c) => c.name)
      .sort(),
    ["refresh", "sync_links", "traffic_sync"],
  );
  for (const c of COMMANDS.filter((x) => x.task))
    assert.ok(checkCall(c.task.call({})), `${c.name}: the call is allowed by the go worker`);
  assert.equal(
    checkCall(COMMANDS.find((c) => c.name === "traffic_sync").task.call({ backfill: true })).path,
    "/api/traffic/sync?backfill=1",
  );
  const seen = [];
  const r = await callWorker(
    {
      callSocial: async (path, init) => {
        seen.push([path, init]);
        return { ok: true, status: 200, data: {} };
      },
    },
    COMMANDS.find((c) => c.name === "refresh").task.call({ platform: "youtube" }),
  );
  assert.equal(r.status, 200);
  assert.deepEqual(
    [seen[0][0], seen[0][1].body, seen[0][1].headers["Content-Type"], seen[0][1].timeoutMs],
    ["/refresh", "platform=youtube", "application/x-www-form-urlencoded", 90_000],
  );
});

test("go worker: only what is on the list is allowed; Workflow status → task status; retries only on 5xx and a dropped connection for retryable ones", () => {
  for (const bad of [
    null,
    { worker: "go", method: "POST", path: "/api/links/x" },
    { worker: "social", method: "GET", path: "/refresh" },
    { worker: "evil", method: "POST", path: "/refresh" },
    { worker: "go", method: "POST", path: "/api/traffic/sync?backfill=1&x=2" },
  ]) {
    assert.equal(checkCall(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(["queued", "running", "waiting", "paused", "complete", "errored", "terminated"].map(taskStatusOf), [
    "working",
    "working",
    "working",
    "working",
    "completed",
    "failed",
    "cancelled",
  ]);
  const refresh = checkCall({ worker: "social", method: "POST", path: "/refresh" }),
    sync = checkCall({ worker: "go", method: "POST", path: "/api/sync" });
  assert.equal(shouldRetry(refresh, { status: 0 }), false, "refresh rebuilds the site — no retries");
  assert.deepEqual(
    [
      shouldRetry(sync, { status: 0 }),
      shouldRetry(sync, { status: 503 }),
      shouldRetry(sync, { status: 400 }),
      shouldRetry(sync, { status: 200 }),
    ],
    [true, true, false, false],
  );
});

test("worker go: a task call reaches go through its own internal entry without a password; social over the binding, or over HTTP with the password", async () => {
  let got;
  const r = await runCall(
    { DASHBOARD_PASSWORD: "pw" },
    checkCall({ worker: "go", method: "POST", path: "/api/sync" }),
    {
      goFetch: async (req) => {
        got = req;
        return new Response('{"videos":3}');
      },
    },
  );
  assert.deepEqual([r.ok, r.status, r.data.videos], [true, 200, 3]);
  assert.equal(got.headers.get("authorization"), null, "the internal entry needs no password");
  assert.match(got.url, /\/api\/sync$/);

  // social without a binding: public address, password in the header; a dropped connection is status 0
  const refresh = checkCall({ worker: "social", method: "POST", path: "/refresh", body: "platform=all" });
  let sent;
  const http = await runCall({ DASHBOARD_PASSWORD: "pw" }, refresh, {
    fetchFn: async (url, init) => {
      sent = { url, init };
      return new Response('{"ok":true}');
    },
  });
  assert.equal(http.ok, true);
  assert.equal(sent.init.headers.Authorization, `Basic ${Buffer.from("admin:pw").toString("base64")}`);
  assert.match(sent.url, /\/refresh$/);
  const s = await runCall({ DASHBOARD_PASSWORD: "pw" }, refresh, {
    fetchFn: async () => {
      throw new Error("reset");
    },
  });
  assert.deepEqual([s.ok, s.status, s.error], [false, 0, "reset"]);

  // social with a binding: the binding is called, nothing goes to the network and no password is attached
  let bound;
  const viaBinding = await runCall(
    {
      DASHBOARD_PASSWORD: "pw",
      SOCIAL_API: {
        fetch: async (url, init) => {
          bound = { url, init };
          return new Response('{"ok":true}');
        },
      },
    },
    refresh,
    {
      fetchFn: async () => {
        throw new Error("the network must not be used when the binding exists");
      },
    },
  );
  assert.equal(viaBinding.ok, true);
  assert.equal(bound.init.headers.Authorization, undefined);
  assert.equal(bound.init.body, "platform=all");
});

test("go worker: a task is visible only to its creator; the result is the raw answer; cancel; cleanup after 3 days; without the binding — 503", async () => {
  const call = { worker: "go", method: "POST", path: "/api/sync" };
  const early = Date.now() - TASK_TTL_MS + 60_000; // created almost 3 days ago: it expires in a minute
  const made = await createTask(goEnv, { who: "analyst", command: "sync_links", call }, early);
  assert.equal(made.status, 201);
  const id = made.body.task.id;
  assert.equal(goEnv.MCP_TASKS.inst.get(id).params.call.path, "/api/sync");
  assert.equal((await getTask(goEnv, id, "scout")).status, 404, "someone else's is like a non-existent one");
  assert.equal((await getTask(goEnv, id, "analyst")).body.task.status, "working");
  Object.assign(goEnv.MCP_TASKS.inst.get(id), {
    status: "complete",
    output: { ok: true, status: 200, data: { videos: 3 } },
  });
  const done = (await getTask(goEnv, id, "analyst")).body.task;
  assert.deepEqual([done.status, done.output.data.videos], ["completed", 3]);
  assert.ok(done.updated_at > early, "the status change is remembered");
  const second = (await createTask(goEnv, { who: "analyst", command: "sync_links", call })).body.task.id;
  assert.equal((await cancelTask(goEnv, second, "scout")).status, 404);
  assert.equal((await cancelTask(goEnv, second, "analyst")).body.task.status, "cancelled");
  assert.equal(goEnv.MCP_TASKS.inst.get(second).status, "terminated");
  assert.equal(
    (
      await createTask(goEnv, {
        who: "analyst",
        command: "sync_links",
        call: { worker: "go", method: "DELETE", path: "/api/links/a" },
      })
    ).status,
    400,
  );
  assert.equal(
    await purgeTasks(goEnv, Date.now() + 120_000),
    1,
    "the first task is past the limit — removed, the second stays",
  );
  assert.equal((await getTask(goEnv, id, "analyst")).status, 404);
  assert.equal(
    (await createTask({ ...goEnv, MCP_TASKS: undefined }, { who: "analyst", command: "sync_links", call })).status,
    503,
  );
  // a refusal is a code (shared/refusal.mjs); the site puts the phrase together
  assert.deepEqual((await getTask(goEnv, id, "analyst")).body, refuse("tasks.not_found"));
  assert.deepEqual((await cancelTask(goEnv, id, "analyst")).body, refuse("tasks.not_found"));
  assert.deepEqual(
    (await createTask(goEnv, { who: "analyst", command: "sync_links", call: { ...call, method: "DELETE" } })).body,
    refuse("tasks.call_not_allowed"),
  );
  assert.deepEqual(
    (await createTask({ ...goEnv, MCP_TASKS: undefined }, { who: "analyst", command: "sync_links", call })).body,
    refuse("tasks.not_connected"),
  );
  // a failed task: the words of the Workflow's error stay as they are, our own reason is a code
  const failing = (await createTask(goEnv, { who: "analyst", command: "sync_links", call })).body.task.id;
  Object.assign(goEnv.MCP_TASKS.inst.get(failing), {
    status: "errored",
    error: { name: "Error", message: "HTTP 503" },
  });
  assert.equal((await getTask(goEnv, failing, "analyst")).body.task.error, "HTTP 503");
  const silent = (await createTask(goEnv, { who: "analyst", command: "sync_links", call })).body.task.id;
  Object.assign(goEnv.MCP_TASKS.inst.get(silent), { status: "errored" });
  const failed = (await getTask(goEnv, silent, "analyst")).body.task;
  assert.deepEqual([failed.status, failed.error, failed.params], ["failed", "tasks.step_failed", {}]);
});

test("MCP: a client with tasks gets a task, the result via tasks/get in the same form; someone else's — «no such»; cancel", async () => {
  const d = (await rpc("server/discover")).body.result;
  assert.ok(d.capabilities.extensions["io.modelcontextprotocol/tasks"], "the extension is declared");
  const start = await rpc("tools/call", { name: "refresh", arguments: { platform: "tiktok" } });
  const t = start.body.result;
  assert.equal(t.resultType, "task");
  assert.match(t.taskId, /^t_/);
  assert.deepEqual([t.status, t.ttlMs, t.pollIntervalMs], ["working", 3 * 24 * 3600 * 1000, 5000]);
  assert.deepEqual(social, [], "the site did not wait for the social worker — the call went to the Workflow");
  const inst = goEnv.MCP_TASKS.inst.get(t.taskId);
  assert.deepEqual(
    [inst.params.call.worker, inst.params.call.path, inst.params.call.body],
    ["social", "/refresh", "platform=tiktok"],
  );
  assert.equal((await rpc("tasks/get", { taskId: t.taskId })).body.result.status, "working");
  assert.equal(
    (await rpc("tasks/get", { taskId: t.taskId }, { token: "dt_scout" })).body.error.code,
    -32602,
    "someone else's task",
  );
  Object.assign(inst, { status: "complete", output: { ok: true, status: 200, data: { message: "Фиды обновлены" } } });
  const done = (await rpc("tasks/get", { taskId: t.taskId })).body.result;
  assert.equal(done.status, "completed");
  assert.match(done.result.content[0].text, /^Фиды обновлены/, "the command summary is as for a normal call");
  assert.deepEqual(done.result.structuredContent, { message: "Фиды обновлены" });
  Object.assign(inst, { status: "errored", error: { name: "Error", message: "HTTP 503" } });
  assert.equal(
    (await rpc("tasks/get", { taskId: t.taskId })).body.result.status,
    "completed",
    "a final status does not change",
  );
  const other = (await rpc("tools/call", { name: "sync_links", arguments: {} })).body.result.taskId;
  assert.equal((await rpc("tasks/update", { taskId: other, inputResponses: {} })).status, 200);
  assert.equal((await rpc("tasks/cancel", { taskId: other })).status, 200);
  assert.equal((await rpc("tasks/get", { taskId: other })).body.result.status, "cancelled");
});

test("MCP: without the extension, in the old era and without Workflow the command runs at once", async () => {
  const plain = await rpc("tools/call", { name: "refresh", arguments: {} }, { meta: META({}) });
  assert.equal(plain.body.result.resultType, "complete");
  assert.match(plain.body.result.content[0].text, /Фиды обновлены сразу/);
  const old = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dt_analyst" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "refresh", arguments: {} } }),
    }),
    env,
  });
  assert.match((await old.json()).result.content[0].text, /Фиды обновлены сразу/);
  goEnv.MCP_TASKS = undefined;
  const noWf = await rpc("tools/call", { name: "refresh", arguments: {} });
  assert.equal(noWf.body.result.resultType, "complete", "Workflow is not connected — not a task but an answer");
  assert.equal(social.length, 3);
  const init = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dt_analyst" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "old", version: "1" } },
      }),
    }),
    env,
  });
  assert.equal(
    (await init.json()).result.capabilities.extensions["io.modelcontextprotocol/tasks"],
    undefined,
    "tasks are not declared to the old era",
  );
});
