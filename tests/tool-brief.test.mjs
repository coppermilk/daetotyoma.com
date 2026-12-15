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

test("у каждой команды есть короткое описание: одна строка, не длиннее предела и не длиннее полного", () => {
  for (const c of COMMANDS) {
    assert.equal(typeof c.brief, "string", `${c.name}: нет brief`);
    assert.ok(c.brief.length >= 20, `${c.name}: brief слишком короткий, из него не понять, что делает команда`);
    assert.ok(c.brief.length <= BRIEF_MAX, `${c.name}: brief ${c.brief.length} знаков, предел ${BRIEF_MAX}`);
    assert.ok(!/[\n\r]/.test(c.brief), `${c.name}: brief — одна строка`);
    assert.ok(c.brief.endsWith("."), `${c.name}: brief заканчивается точкой`);
    assert.ok(c.brief.length <= c.description.length, `${c.name}: brief длиннее полного описания`);
  }
  const briefs = COMMANDS.map((c) => c.brief);
  assert.equal(new Set(briefs).size, briefs.length, "короткие описания разные: по ним выбирают инструмент");
});

test("«Только Тёма» в коротком описании стоит у команд владельца и только у них", () => {
  for (const c of COMMANDS)
    assert.equal(
      c.brief.startsWith("Только Тёма"),
      c.scope === "admin",
      `${c.name}: право ${c.scope}, а brief начинается с «${c.brief.slice(0, 14)}»`,
    );
});

test("бюджет: короткий список владельца — не больше 14 тыс. токенов и вдвое короче полного", () => {
  const full = listSize(COMMANDS, false),
    short = listSize(COMMANDS, true);
  assert.ok(short.tokens <= TOOL_LIST_BUDGET, `короткий список ${short.tokens} токенов, бюджет ${TOOL_LIST_BUDGET}`);
  assert.ok(
    short.tokens * 2 <= full.tokens,
    `короткий ${short.tokens}, полный ${full.tokens}: должен быть вдвое короче`,
  );
  assert.ok(short.chars < full.chars);
  // the estimate is the same as in measurement A3: Cyrillic 2.6 characters per token, the rest 3.6
  assert.equal(Math.round(estimateTokens("а".repeat(26))), 10);
  assert.equal(Math.round(estimateTokens("a".repeat(36))), 10);
});

test("кому короткий список — решает один список ролей", () => {
  for (const id of BRIEF_ROLES) assert.match(id, /^(\*|[a-z][a-z0-9-]*)$/, `BRIEF_ROLES: ${id} — id роли или *`);
  for (const id of BRIEF_ROLES.filter((r) => r !== "*")) assert.equal(isBrief({ id }), true, id);
  if (!BRIEF_ROLES.includes("*")) {
    assert.equal(isBrief({ id: "нет-такой-роли" }), false);
    assert.equal(isBrief(null), false, "без роли — полный список");
  }
});

test("tool_help отдаёт полное описание и схему входа; неизвестное имя — отказ с кодом", async () => {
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

test("роль с коротким списком: в tools/list — brief, в инструкции — где полное описание, отказ ведёт к tool_help", async (t) => {
  if (!SHORT) return t.skip("короткий список никому не включён");
  const tools = (await rpc(SHORT, "tools/list")).result.tools;
  assert.ok(tools.length > 20);
  for (const tool of tools) {
    const c = COMMANDS.find((x) => x.name === tool.name);
    assert.equal(tool.description, c.brief, `${tool.name}: в коротком списке — brief`);
    assert.deepEqual(tool.inputSchema, c.input, `${tool.name}: схема входа та же, что в полном списке`);
  }
  assert.ok(
    tools.some((x) => x.name === "tool_help"),
    "tool_help виден роли",
  );
  assert.ok((await init(SHORT)).result.instructions.endsWith(BRIEF_HINT));
  const failed = (await rpc(SHORT, "tools/call", { name: "board", arguments: {} })).result;
  assert.equal(failed.isError, true, "воркер в тесте не знает доску — команда отвечает отказом");
  assert.match(failed.content.at(-1).text, /tool_help, name=board\./);
  const help = (await rpc(SHORT, "tools/call", { name: "tool_help", arguments: { name: "memo" } })).result;
  assert.equal(help.structuredContent.description, COMMANDS.find((x) => x.name === "memo").description);
});

test("роль с полным списком: описания прежние, подсказки про короткий режим нет", async (t) => {
  if (!FULL) return t.skip("короткий список включён всем");
  const tools = (await rpc(FULL, "tools/list")).result.tools;
  for (const tool of tools)
    assert.equal(tool.description, COMMANDS.find((x) => x.name === tool.name).description, tool.name);
  assert.ok(!(await init(FULL)).result.instructions.includes(BRIEF_HINT));
  const failed = (await rpc(FULL, "tools/call", { name: "board", arguments: {} })).result;
  assert.equal(failed.isError, true);
  assert.ok(!failed.content.some((x) => /tool_help/.test(x.text)));
});

test("ресурс docs://tools/<имя> — полное описание любой команды; в resources/list его нет", async (t) => {
  const role = FULL || SHORT;
  if (!role) return t.skip("нет роли для входа");
  const read = (await rpc(role, "resources/read", { uri: "docs://tools/board_post" })).result.contents[0];
  assert.equal(read.mimeType, "text/markdown");
  assert.equal(read.text, toolDoc(COMMANDS.find((x) => x.name === "board_post")));
  assert.equal((await rpc(role, "resources/read", { uri: "docs://tools/nope" })).error.code, -32602);
  const listed = (await rpc(role, "resources/list")).result.resources.map((r) => r.uri);
  assert.ok(
    !listed.some((u) => u.startsWith("docs://tools/")),
    "полные описания — шаблоном, список ресурсов не растёт",
  );
  const templates = (await rpc(role, "resources/templates/list")).result.resourceTemplates.map((r) => r.uriTemplate);
  assert.ok(templates.includes("docs://tools/{name}"));
});
