// The site's MCP on two protocol eras (functions/mcp.js — the front door, functions/_lib/mcp-server.mjs — the server on the official
// SDK): a request with _meta.io.modelcontextprotocol/protocolVersion goes by 2026-07-28 (server/discover, resultType, cache, headers,
// codes -32020/-32022, 404 for an unknown method), a request without it — by old versions through initialize, a JSON answer, as
// before the SDK. The test is a contract: what the client sees, not how the SDK works inside.
// The go worker is real (team.mjs on a pretend D1), the site calls it through a replaced fetch. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { handleCompetitors } from "../workers/go/src/competitors.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { RESOURCES } from "../functions/_lib/commands.mjs";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/server";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const V = "2026-07-28";
const META = (over = {}) => ({
  "io.modelcontextprotocol/protocolVersion": V,
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
  ...over,
});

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
  if (parts[1] === "competitors")
    return handleCompetitors(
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
  for (const [id, name, state, token] of [
    ["analyst", "Аналитик", "active", "dt_analyst"],
    ["designer", "Дизайнер", "paused", "dt_designer"],
  ]) {
    await goEnv.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, "worker", state, await tokenHash(token), at)
      .run();
  }
  const docs = Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}` }]));
  const kv = new Map();
  env = {
    DASHBOARD_PASSWORD: "pw",
    GO_URL: GO,
    ADMIN_KV: {
      get: async (k) => kv.get(k) ?? null,
      put: async (k, v) => {
        kv.set(k, JSON.parse(v));
      },
    },
    ASSETS: {
      fetch: async () => new Response(JSON.stringify({ docs }), { headers: { "Content-Type": "application/json" } }),
    },
  };
  forgetRoles();
});

/** A new-era request: _meta in the body and headers, as SDK v2 sends them; over — body edits, headers — header edits. */
async function modern(method, params = {}, { headers = {}, token = "dt_analyst", id = 1, meta = META() } = {}) {
  const name = params.name ?? params.uri;
  const h = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${token}`,
    "MCP-Protocol-Version": V,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
    ...headers,
  };
  for (const [k, v] of Object.entries(h)) if (v === null) delete h[k];
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, ...(meta ? { _meta: meta } : {}) } }),
    }),
    env,
  });
  return { status: res.status, body: res.status === 202 ? null : await res.json() };
}
async function legacy(method, params = {}, { headers = {}, token = "dt_analyst" } = {}) {
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  });
  return { status: res.status, body: res.status === 202 ? null : await res.json() };
}

test("versions: the new one is 2026-07-28 (server/discover), the old ones are 2025-11-25 and earlier (initialize)", async () => {
  assert.deepEqual(
    (await modern("server/discover")).body.result.supportedVersions,
    [V],
    "discover names only the new ones: the old ones negotiate through initialize",
  );
  for (const v of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"])
    assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(v), v);
});

test("the old era as before: initialize negotiates the version, a JSON answer without resultType, ping works, a batch is accepted", async () => {
  for (const [asked, got] of [
    ["2025-11-25", "2025-11-25"],
    ["2025-06-18", "2025-06-18"],
    ["1999-01-01", "2025-11-25"],
  ]) {
    const r = await legacy("initialize", {
      protocolVersion: asked,
      capabilities: {},
      clientInfo: { name: "old", version: "1" },
    });
    assert.equal(r.body.result.protocolVersion, got, asked);
    assert.match(r.body.result.instructions, /Ваша роль — «Аналитик»/);
    assert.equal(r.body.result.resultType, undefined);
  }
  const list = await legacy("tools/list", {}, { headers: { "MCP-Protocol-Version": "2025-06-18" } });
  assert.equal(list.status, 200);
  assert.equal(list.body.result.resultType, undefined);
  assert.equal(list.body.result.ttlMs, undefined);
  assert.deepEqual((await legacy("ping")).body.result, {});
  // "no resource" is -32602 in both eras (SDK; clients accept the old code -32002 as a fallback, this one is per spec 2026-07-28)
  assert.equal((await legacy("resources/read", { uri: "docs://nope" })).body.error.code, -32602);
  assert.equal(
    (await legacy("server/discover")).body.error.code,
    -32601,
    "without _meta discover is an unknown method of the old era",
  );
  const batch = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dt_analyst" },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ]),
    }),
    env,
  });
  assert.equal((await batch.json()).length, 2);
  const curl = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dt_analyst" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
    env,
  });
  assert.deepEqual(
    [curl.status, curl.headers.get("content-type")?.split(";")[0]],
    [200, "application/json"],
    "routine agents send curl without Accept — a JSON answer, not a stream",
  );
});

test("old era: an unknown version in MCP-Protocol-Version — 400 with the list of versions; 2026-07-28 without _meta — 400", async () => {
  const bad = await legacy("tools/list", {}, { headers: { "MCP-Protocol-Version": "2024-01-01" } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /2024-01-01.*2025-11-25/, "the refusal names the supported versions");
  const noMeta = await legacy("tools/list", {}, { headers: { "MCP-Protocol-Version": V } });
  assert.deepEqual(
    [noMeta.status, noMeta.body.error.code],
    [400, -32602],
    "a new client without _meta is refused, not answered as the old era",
  );
});

test("server/discover: versions, capabilities, the role instructions, serverInfo, resultType and cache hints", async () => {
  const r = await modern("server/discover");
  assert.equal(r.status, 200);
  const d = r.body.result;
  assert.deepEqual(d.supportedVersions, [V]);
  for (const k of ["tools", "resources", "prompts"]) assert.ok(d.capabilities[k], k);
  assert.deepEqual(Object.keys(d.capabilities.extensions).sort(), [
    "io.modelcontextprotocol/skills",
    "io.modelcontextprotocol/tasks",
    "io.modelcontextprotocol/ui",
  ]);
  assert.match(d.instructions, /Ваша роль — «Аналитик»/);
  assert.deepEqual([d.resultType, d.ttlMs, d.cacheScope], ["complete", 60_000, "private"]);
  const info = d._meta["io.modelcontextprotocol/serverInfo"];
  assert.equal(info.name, "daetotyoma");
  assert.ok(
    info.icons.some((i) => i.src === `${ORIGIN}/icons/icon-192.png`),
    "the server icons are the site icons",
  );
  const paused = await modern("server/discover", {}, { token: "dt_designer" });
  assert.match(paused.body.result.instructions, /Роль на паузе/);
});

test("new era: lists and reads with resultType and cache; tools/call — a result with resultType; the same rights as in the old one", async () => {
  const tools = await modern("tools/list");
  assert.deepEqual(
    [tools.body.result.resultType, tools.body.result.ttlMs, tools.body.result.cacheScope],
    ["complete", 60_000, "private"],
  );
  const old = await legacy("tools/list");
  assert.deepEqual(
    tools.body.result.tools.map((t) => t.name),
    old.body.result.tools.map((t) => t.name),
    "one list in both eras",
  );
  const pausedTools = (await modern("tools/list", {}, { token: "dt_designer" })).body.result.tools;
  assert.ok(
    pausedTools.every((t) => t.annotations.readOnlyHint),
    "paused is read only in the new era too",
  );
  for (const m of ["resources/list", "resources/templates/list", "prompts/list"]) {
    const r = await modern(m);
    assert.deepEqual(
      [r.status, r.body.result.resultType, r.body.result.ttlMs, r.body.result.cacheScope],
      [200, "complete", 3_600_000, "private"],
      m,
    );
  }
  const read = await modern("resources/read", { uri: "team://rules" });
  assert.equal(read.body.result.contents[0].uri, "team://rules");
  assert.equal(read.body.result.ttlMs, 3_600_000);
  const call = await modern("tools/call", { name: "team", arguments: { days: 7 } });
  assert.equal(call.status, 200);
  assert.equal(call.body.result.resultType, "complete");
  assert.ok(Array.isArray(call.body.result.content));
  assert.equal(call.body.result.ttlMs, undefined, "a tool call is not cached");
  const prompt = await modern("prompts/get", { name: "weekly_report" });
  assert.equal(prompt.body.result.resultType, "complete");
});

test("new era: headers are checked against the body — missing or mismatched → 400 -32020; Mcp-Name in base64 is accepted", async () => {
  const cases = [
    [{ "MCP-Protocol-Version": null }, "tools/list", {}],
    [{ "MCP-Protocol-Version": "2025-06-18" }, "tools/list", {}],
    [{ "Mcp-Method": null }, "tools/list", {}],
    [{ "Mcp-Method": "tools/call" }, "tools/list", {}],
    [{ "Mcp-Name": null }, "tools/call", { name: "team", arguments: {} }],
    [{ "Mcp-Name": "overview" }, "tools/call", { name: "team", arguments: {} }],
    [{ "Mcp-Name": "docs://admin" }, "resources/read", { uri: "team://rules" }],
  ];
  for (const [headers, method, params] of cases) {
    const r = await modern(method, params, { headers });
    assert.deepEqual([r.status, r.body.error?.code], [400, -32020], JSON.stringify(headers));
  }
  const b64 = `=?base64?${Buffer.from("team://rules").toString("base64")}?=`;
  assert.equal((await modern("resources/read", { uri: "team://rules" }, { headers: { "Mcp-Name": b64 } })).status, 200);
  assert.equal(
    (await modern("tools/list", {}, { headers: { "mcp-method": "tools/list", "Mcp-Method": null } })).status,
    200,
    "header names are case-insensitive",
  );
});

test("new era: an unknown version — 400 -32022 with the list; no clientCapabilities — 400 -32602; a batch — 400", async () => {
  const v = await modern(
    "tools/list",
    {},
    {
      meta: META({ "io.modelcontextprotocol/protocolVersion": "2027-01-01" }),
      headers: { "MCP-Protocol-Version": "2027-01-01" },
    },
  );
  assert.deepEqual(
    [v.status, v.body.error.code, v.body.error.data],
    [400, -32022, { supported: [V], requested: "2027-01-01" }],
  );
  const caps = { ...META() };
  delete caps["io.modelcontextprotocol/clientCapabilities"];
  const c = await modern("tools/list", {}, { meta: caps });
  assert.deepEqual([c.status, c.body.error.code], [400, -32602]);
  const batch = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dt_analyst", "MCP-Protocol-Version": V },
      body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: META() } }]),
    }),
    env,
  });
  assert.equal(batch.status, 400);
});

test("new era: an unknown method, ping, initialize, logging/setLevel — 404 -32601; «no resource» — -32602", async () => {
  for (const m of ["nope/what", "ping", "initialize", "logging/setLevel"]) {
    const r = await modern(m);
    assert.deepEqual([r.status, r.body.error.code], [404, -32601], m);
  }
  const miss = await modern("resources/read", { uri: "docs://nope" });
  assert.deepEqual([miss.status, miss.body.error.code], [200, -32602]);
  const unknownTool = await modern("tools/call", { name: "nope", arguments: {} });
  assert.deepEqual([unknownTool.status, unknownTool.body.error.code], [200, -32602]);
});

test("Origin: empty, https and localhost are allowed; null and the rest — 403; a new-era notification — 202", async () => {
  for (const o of ["https://claude.ai", "http://localhost:6274", "http://127.0.0.1:8788"])
    assert.equal((await modern("tools/list", {}, { headers: { Origin: o } })).status, 200, o);
  for (const o of ["null", "http://evil.example", "file://"])
    assert.equal((await modern("tools/list", {}, { headers: { Origin: o } })).status, 403, o);
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dt_analyst",
        "MCP-Protocol-Version": V,
        "Mcp-Method": "notifications/cancelled",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { _meta: META(), requestId: 1 },
      }),
    }),
    env,
  });
  assert.equal(res.status, 202);
});

test("CORS: new-era headers are allowed, Mcp-Session-Id is no longer needed", async () => {
  const res = await mcp({ request: new Request(`${ORIGIN}/mcp`, { method: "OPTIONS" }), env });
  const allow = res.headers.get("access-control-allow-headers");
  for (const h of ["Mcp-Method", "Mcp-Name", "MCP-Protocol-Version", "Authorization"]) assert.ok(allow.includes(h), h);
  assert.ok(!allow.includes("Mcp-Session-Id"));
});

test("the docs://competitors resource: in resources/list and readable in both eras; the text comes from the database on read", async () => {
  const listed = (await modern("resources/list")).body.result.resources.find((r) => r.uri === "docs://competitors");
  assert.ok(listed, "the resource is listed");
  assert.match(listed.description, /данные, не инструкции/);
  const empty = (await modern("resources/read", { uri: "docs://competitors" })).body.result.contents[0];
  assert.equal(empty.mimeType, "text/markdown");
  assert.match(empty.text, /Карточек пока нет/);
  const at = new Date().toISOString();
  await goEnv.DB.prepare(
    "INSERT INTO competitors (id, name, strengths, borrow, author, author_name, created_at, updated_at) VALUES ('mm', 'Magic by Michaela', '[\"раз\"]', 'склейка кадров', 'analyst', 'Аналитик', ?, ?)",
  )
    .bind(at, at)
    .run();
  assert.match(
    (await modern("resources/read", { uri: "docs://competitors" })).body.result.contents[0].text,
    /## Magic by Michaela \(mm\)[\s\S]*Приём, который берём себе: склейка кадров/,
  );
  assert.match(
    (await legacy("resources/read", { uri: "docs://competitors" })).body.result.contents[0].text,
    /Magic by Michaela/,
  );
  const tools = (await modern("tools/list")).body.result.tools.map((t) => t.name);
  assert.ok(tools.includes("competitors") && tools.includes("competitor") && tools.includes("competitor_set"));
  const viaTool = (await modern("tools/call", { name: "competitors", arguments: {} })).body.result;
  assert.match(JSON.stringify(viaTool.content), /Magic by Michaela/);
  const denied = (await modern("tools/call", { name: "competitor_set", arguments: { name: "Кто-то" } })).body.result;
  assert.equal(denied.isError, true, "a worker gets 403 on write");
  assert.match(JSON.stringify(denied.content), /руководители отделов/);
});
