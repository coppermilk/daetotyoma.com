// MCP сайта на двух эпохах протокола (functions/mcp.js — входная дверь, functions/_lib/mcp-server.mjs — сервер на официальном SDK;
// решения Тёмы 28.11.2026 «сразу на последнюю версию» и «на основе гитхаба с MCP»): запрос с _meta.io.modelcontextprotocol/protocolVersion
// идёт по 2026-07-28 (server/discover, resultType, кэш, заголовки, коды -32020/-32022, 404 на неизвестный метод), запрос без него —
// по старым версиям через initialize, ответ JSON, как до SDK. Тест — договор: что видит клиент, а не как это устроено внутри SDK.
// Воркер go — настоящий (team.mjs на D1 понарошку), сайт зовёт его через подменённый fetch. Запуск: npm test.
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

/** Запрос новой эпохи: _meta в теле и заголовки, как шлёт SDK v2; over — правки тела, headers — правки заголовков. */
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

test("версии: новая — 2026-07-28 (server/discover), старые — 2025-11-25 и раньше (initialize)", async () => {
  assert.deepEqual(
    (await modern("server/discover")).body.result.supportedVersions,
    [V],
    "discover называет только новые: старые договариваются через initialize",
  );
  for (const v of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"])
    assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(v), v);
});

test("старая эпоха — как раньше: initialize договаривается о версии, ответ JSON без resultType, ping работает, пакет принимается", async () => {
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
  // «нет ресурса» — -32602 в обеих эпохах (SDK; старый код -32002 клиенты принимают как запасной, а этот — по спецификации 2026-07-28)
  assert.equal((await legacy("resources/read", { uri: "docs://nope" })).body.error.code, -32602);
  assert.equal(
    (await legacy("server/discover")).body.error.code,
    -32601,
    "без _meta discover — неизвестный метод старой эпохи",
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
    "агенты рутин шлют curl без Accept — ответ JSON, не поток",
  );
});

test("старая эпоха: незнакомая версия в MCP-Protocol-Version — 400 со списком версий; 2026-07-28 без _meta — 400", async () => {
  const bad = await legacy("tools/list", {}, { headers: { "MCP-Protocol-Version": "2024-01-01" } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /2024-01-01.*2025-11-25/, "отказ называет поддерживаемые версии");
  const noMeta = await legacy("tools/list", {}, { headers: { "MCP-Protocol-Version": V } });
  assert.deepEqual(
    [noMeta.status, noMeta.body.error.code],
    [400, -32602],
    "новый клиент без _meta — отказ, а не ответ старой эпохи",
  );
});

test("server/discover: версии, возможности, инструкция роли, serverInfo, resultType и подсказки кэша", async () => {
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
    "иконки сервера — иконки сайта",
  );
  const paused = await modern("server/discover", {}, { token: "dt_designer" });
  assert.match(paused.body.result.instructions, /Роль на паузе/);
});

test("новая эпоха: списки и чтение с resultType и кэшем; tools/call — результат с resultType; права те же, что в старой", async () => {
  const tools = await modern("tools/list");
  assert.deepEqual(
    [tools.body.result.resultType, tools.body.result.ttlMs, tools.body.result.cacheScope],
    ["complete", 60_000, "private"],
  );
  const old = await legacy("tools/list");
  assert.deepEqual(
    tools.body.result.tools.map((t) => t.name),
    old.body.result.tools.map((t) => t.name),
    "один список в обеих эпохах",
  );
  const pausedTools = (await modern("tools/list", {}, { token: "dt_designer" })).body.result.tools;
  assert.ok(
    pausedTools.every((t) => t.annotations.readOnlyHint),
    "пауза — только чтение и в новой эпохе",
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
  assert.equal(call.body.result.ttlMs, undefined, "вызов инструмента не кэшируется");
  const prompt = await modern("prompts/get", { name: "weekly_report" });
  assert.equal(prompt.body.result.resultType, "complete");
});

test("новая эпоха: заголовки сверяются с телом — нет или не совпал → 400 -32020; Mcp-Name в base64 принимается", async () => {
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
    "имена заголовков — без учёта регистра",
  );
});

test("новая эпоха: незнакомая версия — 400 -32022 со списком; нет clientCapabilities — 400 -32602; пакет — 400", async () => {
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

test("новая эпоха: неизвестный метод, ping, initialize, logging/setLevel — 404 -32601; «нет ресурса» — -32602", async () => {
  for (const m of ["nope/what", "ping", "initialize", "logging/setLevel"]) {
    const r = await modern(m);
    assert.deepEqual([r.status, r.body.error.code], [404, -32601], m);
  }
  const miss = await modern("resources/read", { uri: "docs://nope" });
  assert.deepEqual([miss.status, miss.body.error.code], [200, -32602]);
  const unknownTool = await modern("tools/call", { name: "nope", arguments: {} });
  assert.deepEqual([unknownTool.status, unknownTool.body.error.code], [200, -32602]);
});

test("Origin: пустой, https и localhost — можно; null и прочее — 403; уведомление новой эпохи — 202", async () => {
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

test("CORS: заголовки новой эпохи разрешены, Mcp-Session-Id больше не нужен", async () => {
  const res = await mcp({ request: new Request(`${ORIGIN}/mcp`, { method: "OPTIONS" }), env });
  const allow = res.headers.get("access-control-allow-headers");
  for (const h of ["Mcp-Method", "Mcp-Name", "MCP-Protocol-Version", "Authorization"]) assert.ok(allow.includes(h), h);
  assert.ok(!allow.includes("Mcp-Session-Id"));
});

test("ресурс docs://competitors: в resources/list и читается в обеих эпохах; текст берётся из базы при чтении", async () => {
  const listed = (await modern("resources/list")).body.result.resources.find((r) => r.uri === "docs://competitors");
  assert.ok(listed, "ресурс в списке");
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
  assert.equal(denied.isError, true, "работник — 403 на запись");
  assert.match(JSON.stringify(denied.content), /руководители отделов/);
});
