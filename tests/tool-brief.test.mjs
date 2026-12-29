// The short mode of the MCP tool list (functions/_lib/commands/brief.mjs; docs/ARCHITECTURE.md, phase 2; docs/MCP.md, «Короткие
// описания»): every command has a brief, the list with short descriptions fits the budget and is half the size of the full one,
// and the full description takes one call (tool_help, the docs://tools/<name> resource). Who gets the short list — BRIEF_ROLES. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import {
  COMMANDS,
  RESOURCES,
  BRIEF_ROLES,
  BRIEF_MAX,
  BRIEF_HINT,
  TOOL_LIST_BUDGET,
  isBrief,
  listSize,
  estimateTokens,
  toolDoc,
  toolDocUri,
  run,
} from "../functions/_lib/commands.mjs";

test("every command has a short description: one line, no longer than the limit and no longer than the full one", () => {
  for (const c of COMMANDS) {
    assert.equal(typeof c.brief, "string", `${c.name}: no brief`);
    assert.ok(c.brief.length >= 20, `${c.name}: the brief is too short to tell what the command does`);
    assert.ok(
      c.brief.length <= BRIEF_MAX,
      `${c.name}: brief is ${c.brief.length} characters, the limit is ${BRIEF_MAX}`,
    );
    assert.ok(!/[\n\r]/.test(c.brief), `${c.name}: brief is one line`);
    assert.ok(c.brief.endsWith("."), `${c.name}: brief ends with a period`);
    assert.ok(c.brief.length <= c.description.length, `${c.name}: brief is longer than the full description`);
  }
  const briefs = COMMANDS.map((c) => c.brief);
  assert.equal(new Set(briefs).size, briefs.length, "short descriptions differ: tools are chosen by them");
});

test('the "Tyoma only" mark in a short description is on the owner\'s commands and only on them', () => {
  for (const c of COMMANDS)
    assert.equal(
      c.brief.startsWith("Только Тёма"),
      c.scope === "admin",
      `${c.name}: right ${c.scope}, but the brief starts with "${c.brief.slice(0, 14)}"`,
    );
});

test("budget: the owner's short list is no more than 14.3k tokens and half the full one", () => {
  const owned = COMMANDS.filter((c) => c.scope !== "public"), // the public entry is not on the owner's list
    full = listSize(owned, false),
    short = listSize(owned, true);
  assert.ok(short.tokens <= TOOL_LIST_BUDGET, `short list ${short.tokens} tokens, budget ${TOOL_LIST_BUDGET}`);
  assert.ok(short.tokens * 2 <= full.tokens, `short ${short.tokens}, full ${full.tokens}: must be half as long`);
  assert.ok(short.chars < full.chars);
  // the estimate is the same as in measurement A3: Cyrillic 2.6 characters per token, the rest 3.6
  assert.equal(Math.round(estimateTokens("а".repeat(26))), 10);
  assert.equal(Math.round(estimateTokens("a".repeat(36))), 10);
});

test("who gets the short list is decided by one role list", () => {
  for (const id of BRIEF_ROLES) assert.match(id, /^(\*|[a-z][a-z0-9-]*)$/, `BRIEF_ROLES: ${id} — a role id or *`);
  for (const id of BRIEF_ROLES.filter((r) => r !== "*")) assert.equal(isBrief({ id }), true, id);
  if (!BRIEF_ROLES.includes("*")) {
    assert.equal(isBrief({ id: "нет-такой-роли" }), false);
    assert.equal(isBrief(null), false, "no role — the full list");
  }
});

test('the owner keeps the full list unless the role list names "admin"; "*" is every role except the owner', () => {
  const owner = { id: "admin", kind: "owner" };
  assert.equal(isBrief(owner), BRIEF_ROLES.includes("admin"));
  if (BRIEF_ROLES.includes("*") && !BRIEF_ROLES.includes("admin")) {
    assert.equal(isBrief(owner), false, "the owner is not in the short mode under *");
    assert.equal(isBrief({ id: "any-role", kind: "worker" }), true);
  }
});

test("tool_help gives the full description and the input schema; an unknown name is a coded refusal", async () => {
  const r = await run("tool_help", {}, { name: "board_post" });
  const c = COMMANDS.find((x) => x.name === "board_post");
  assert.equal(r.ok, true);
  assert.equal(r.data.description, c.description);
  assert.deepEqual(r.data.input_schema, c.input);
  assert.equal(r.data.resource, toolDocUri("board_post"));
  const miss = await run("tool_help", {}, { name: "nope" });
  assert.deepEqual([miss.ok, miss.code, miss.params.name], [false, "unknown_command", "nope"]);
  assert.equal((await run("tool_help", {}, {})).code, "unknown_command");
  assert.ok(toolDoc(c).includes(c.description) && toolDoc(c).includes('"required"'));
});

// ---------- the server: what a role with the short list and a role with the full one see ----------
const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const SHORT = BRIEF_ROLES.find((r) => r !== "*" && r !== "admin") || (BRIEF_ROLES.includes("*") ? "short-role" : null);
const FULL = BRIEF_ROLES.includes("*") ? null : "full-role";

let goEnv, env;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[1] === "team")
    return handleTeam(
      new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body }),
      goEnv,
      url,
      parts,
    );
  return new Response('{"error":"not found"}', { status: 404 });
};

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
  const at = new Date().toISOString();
  for (const id of [SHORT, FULL].filter(Boolean))
    await goEnv.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?1, 'worker', 'active', ?2, ?3, ?3)",
    )
      .bind(id, await tokenHash(`dt_${id}`), at)
      .run();
  const docs = Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}` }]));
  env = {
    DASHBOARD_PASSWORD: "pw",
    GO_URL: GO,
    ASSETS: {
      fetch: async () => new Response(JSON.stringify({ docs }), { headers: { "Content-Type": "application/json" } }),
    },
  };
  forgetRoles();
});

async function rpc(role, method, params = {}) {
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer dt_${role}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  });
  return res.json();
}
const init = (role) =>
  rpc(role, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });

test("a role with the short list: brief in tools/list, the instruction says where the full description is, a refusal leads to tool_help", async (t) => {
  if (!SHORT) return t.skip("короткий список никому не включён");
  const tools = (await rpc(SHORT, "tools/list")).result.tools;
  assert.ok(tools.length > 20);
  for (const tool of tools) {
    const c = COMMANDS.find((x) => x.name === tool.name);
    assert.equal(tool.description, c.brief, `${tool.name}: brief in the short list`);
    assert.deepEqual(tool.inputSchema, c.input, `${tool.name}: the input schema is the same as in the full list`);
  }
  assert.ok(
    tools.some((x) => x.name === "tool_help"),
    "tool_help is visible to the role",
  );
  assert.ok((await init(SHORT)).result.instructions.endsWith(BRIEF_HINT));
  const failed = (await rpc(SHORT, "tools/call", { name: "board", arguments: {} })).result;
  assert.equal(
    failed.isError,
    true,
    "the worker in the test does not know the board — the command answers with a refusal",
  );
  assert.match(failed.content.at(-1).text, /tool_help, name=board\./);
  const help = (await rpc(SHORT, "tools/call", { name: "tool_help", arguments: { name: "memo" } })).result;
  assert.equal(help.structuredContent.description, COMMANDS.find((x) => x.name === "memo").description);
});

test("a role with the full list: descriptions as before, no hint about the short mode", async (t) => {
  if (!FULL) return t.skip("короткий список включён всем");
  const tools = (await rpc(FULL, "tools/list")).result.tools;
  for (const tool of tools)
    assert.equal(tool.description, COMMANDS.find((x) => x.name === tool.name).description, tool.name);
  assert.ok(!(await init(FULL)).result.instructions.includes(BRIEF_HINT));
  const failed = (await rpc(FULL, "tools/call", { name: "board", arguments: {} })).result;
  assert.equal(failed.isError, true);
  assert.ok(!failed.content.some((x) => /tool_help/.test(x.text)));
});

test("the docs://tools/<name> resource is the full description of any command; it is not in resources/list", async (t) => {
  const role = FULL || SHORT;
  if (!role) return t.skip("нет роли для входа");
  const read = (await rpc(role, "resources/read", { uri: "docs://tools/board_post" })).result.contents[0];
  assert.equal(read.mimeType, "text/markdown");
  assert.equal(read.text, toolDoc(COMMANDS.find((x) => x.name === "board_post")));
  assert.equal((await rpc(role, "resources/read", { uri: "docs://tools/nope" })).error.code, -32602);
  const listed = (await rpc(role, "resources/list")).result.resources.map((r) => r.uri);
  assert.ok(
    !listed.some((u) => u.startsWith("docs://tools/")),
    "full descriptions as a template, the resource list does not grow",
  );
  const templates = (await rpc(role, "resources/templates/list")).result.resourceTemplates.map((r) => r.uriTemplate);
  assert.ok(templates.includes("docs://tools/{name}"));
});
