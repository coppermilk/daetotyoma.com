// The MCP call counter (workers/go/src/mcpcalls.mjs, functions/_lib/mcp-server.mjs → countCall): the go worker accepts only
// names from the registry and commands, adds calls to the day's sum and returns them per tool over a period; the site sends a call
// after each tools/call — with the role by token and an error flag — in the background (waitUntil), not delaying the answer. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { parseCall, recordCall, callStats, handleMcpCalls } from "../workers/go/src/mcpcalls.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const DAY = 86_400_000;
const NOW = new Date("2026-12-01T12:00:00Z");

let goEnv;

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
});

test("parseCall: tool and role names only from registry characters; ok defaults to true", () => {
  assert.deepEqual(parseCall({ tool: "board_post", actor: "senior-dev" }), {
    tool: "board_post",
    actor: "senior-dev",
    ok: true,
  });
  assert.equal(parseCall({ tool: "board", actor: "analyst", ok: false }).ok, false);
  for (const bad of [
    null,
    "x",
    {},
    { tool: "board" },
    { tool: "Board", actor: "a1" },
    { tool: "board", actor: "<script>" },
    { tool: "x".repeat(41), actor: "ceo" },
    { tool: "drop table", actor: "ceo" },
  ]) {
    assert.equal(parseCall(bad), null, JSON.stringify(bad));
  }
});

test("recordCall: one day × tool × role is one row; errors are counted separately, last_at is the last call", async () => {
  await recordCall(goEnv, { tool: "board", actor: "ceo", ok: true }, NOW);
  await recordCall(goEnv, { tool: "board", actor: "ceo", ok: false }, new Date(NOW.getTime() + 60_000));
  await recordCall(goEnv, { tool: "board", actor: "ceo", ok: true }, new Date(NOW.getTime() + DAY)); // another day — its own row
  const rows = goEnv.DB.raw.prepare("SELECT * FROM mcp_calls ORDER BY day").all();
  assert.equal(rows.length, 2);
  assert.deepEqual(
    { ...rows[0] },
    { day: "2026-12-01", tool: "board", actor: "ceo", n: 2, errors: 1, last_at: "2026-12-01T12:01:00.000Z" },
  );
});

test("callStats: period totals by tool and role, most frequent first; older than the period is left out; days within bounds", async () => {
  const at = (d) => new Date(NOW.getTime() - d * DAY);
  for (let i = 0; i < 3; i++) await recordCall(goEnv, { tool: "start", actor: "analyst", ok: true }, at(0));
  await recordCall(goEnv, { tool: "start", actor: "ceo", ok: true }, at(6));
  await recordCall(goEnv, { tool: "board", actor: "ceo", ok: false }, at(1));
  await recordCall(goEnv, { tool: "links", actor: "ceo", ok: true }, at(7)); // eight days ago — outside the 7 days
  const s = await callStats(goEnv, 7, NOW);
  assert.deepEqual([s.days, s.since, s.total], [7, "2026-11-25", 5]);
  assert.deepEqual(
    s.tools.map((t) => [t.tool, t.n, t.errors]),
    [
      ["start", 4, 0],
      ["board", 1, 1],
    ],
  );
  assert.deepEqual(
    s.tools[0].actors.map((a) => [a.actor, a.n]),
    [
      ["analyst", 3],
      ["ceo", 1],
    ],
  );
  // errors per actor: the share of failed calls of one role is what the short-list experiment watches (docs/MCP.md)
  assert.deepEqual(
    s.tools.flatMap((t) => t.actors.map((a) => [t.tool, a.actor, a.n, a.errors])),
    [
      ["start", "analyst", 3, 0],
      ["start", "ceo", 1, 0],
      ["board", "ceo", 1, 1],
    ],
  );
  assert.equal(s.tools[0].last_at, NOW.toISOString());
  assert.equal((await callStats(goEnv, 8, NOW)).total, 6);
  assert.equal((await callStats(goEnv, "x", NOW)).days, 7);
  assert.equal((await callStats(goEnv, 99999, NOW)).days, 3660);
  assert.equal((await callStats(goEnv, -5, NOW)).days, 1);
});

test("go worker: POST records, a bad body is 400, GET returns totals, another method is 405", async () => {
  const url = new URL(`${GO}/api/mcp-calls?days=7`);
  const post = (body) => handleMcpCalls(new Request(url, { method: "POST", body }), goEnv, url);
  assert.equal((await post(JSON.stringify({ tool: "team", actor: "ceo", ok: true }))).status, 201);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post(JSON.stringify({ tool: "../x", actor: "ceo" }))).status, 400);
  const got = await (await handleMcpCalls(new Request(url), goEnv, url)).json();
  assert.deepEqual(
    got.tools.map((t) => [t.tool, t.n]),
    [["team", 1]],
  );
  assert.equal((await handleMcpCalls(new Request(url, { method: "DELETE" }), goEnv, url)).status, 405);
});

test("site: tools/call writes the call to the counter in the background: role by token, tool name, a command error → ok=false", async () => {
  const at = new Date().toISOString();
  await goEnv.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
  )
    .bind("analyst", "analyst", "worker", "active", await tokenHash("dt_analyst"), at)
    .run();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const href = String(typeof input === "string" ? input : input.url);
    if (!href.startsWith(GO)) return realFetch(input, init);
    const url = new URL(href);
    const parts = url.pathname.split("/").filter(Boolean);
    const req = new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body });
    if (parts[1] === "mcp-calls") return handleMcpCalls(req, goEnv, url);
    if (parts[1] === "board") return new Response(JSON.stringify({ error: "no such note" }), { status: 404 });
    return handleTeam(req, goEnv, url, parts);
  };
  forgetRoles();
  const kv = new Map();
  const env = {
    DASHBOARD_PASSWORD: "pw",
    GO_URL: GO,
    ADMIN_KV: {
      get: async (k) => kv.get(k) ?? null,
      put: async (k, v) => {
        kv.set(k, JSON.parse(v));
      },
    },
    ASSETS: { fetch: async () => new Response('{"docs":{}}', { headers: { "Content-Type": "application/json" } }) },
  };
  const deferred = [];
  const rpc = async (name, args) => {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer dt_analyst",
      "MCP-Protocol-Version": "2025-06-18",
    };
    const request = new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const res = await mcp({ request, env, waitUntil: (p) => deferred.push(p) });
    return res.json();
  };
  try {
    const ok = await rpc("team", {});
    assert.ok(!ok.error && !ok.result.isError, JSON.stringify(ok).slice(0, 300));
    const failed = await rpc("board", { id: 999999 });
    assert.equal(failed.result.isError, true);
    assert.equal(deferred.length, 2, "each call is one background write via waitUntil");
    await Promise.all(deferred);
    const s = await callStats(goEnv, 1);
    assert.deepEqual(s.tools.map((t) => [t.tool, t.n, t.errors, t.actors[0].actor]).sort(), [
      ["board", 1, 1, "analyst"],
      ["team", 1, 0, "analyst"],
    ]);
  } finally {
    globalThis.fetch = realFetch;
    forgetRoles();
  }
});
