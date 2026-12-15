// MCP app windows (MCP Apps, the io.modelcontextprotocol/ui extension; the app field in the registry, src/mcp-apps/,
// src/pages/admin/mcp-apps.json.ts, functions/_lib/mcp-server.mjs): the build puts one HTML per window with the script and styles
// inside, no external files or network; tools with a window carry _meta.ui.resourceUri (and the old key ui/resourceUri) in both
// eras; ui://daetotyoma/<name>.html is read with MIME text/html;profile=mcp-app and is not in resources/list. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { GET as buildApps } from "../src/pages/admin/mcp-apps.json.ts";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const V = "2026-07-28";
const MIME = "text/html;profile=mcp-app";
const META = {
  "io.modelcontextprotocol/protocolVersion": V,
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [MIME] } } },
};
const APPS = {
  generated_at: "a1",
  apps: { growth: { title: "Рост", tool: "growth", html: "<!doctype html><title>g</title>" } },
};

let goEnv, env;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  return handleTeam(
    new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body }),
    goEnv,
    url,
    url.pathname.split("/").filter(Boolean),
  );
};

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
  const at = new Date().toISOString();
  await goEnv.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES ('analyst', 'Аналитик', 'worker', 'active', ?1, ?2, ?2)",
  )
    .bind(await tokenHash("dt_analyst"), at)
    .run();
  env = {
    DASHBOARD_PASSWORD: "pw",
    GO_URL: GO,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: {
      fetch: async (u) =>
        new Response(
          JSON.stringify(new URL(String(u.url ?? u)).pathname === "/admin/mcp-apps.json" ? APPS : { docs: {} }),
          { headers: { "Content-Type": "application/json" } },
        ),
    },
  };
  forgetRoles();
});

async function modern(method, params = {}) {
  const name = params.name ?? params.uri;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer dt_analyst",
    "MCP-Protocol-Version": V,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
  };
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
    }),
    env,
  });
  return await res.json();
}
async function legacy(method, params = {}) {
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dt_analyst" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  });
  return await res.json();
}

test("registry: windows for growth, board and link; each has a source in src/mcp-apps", () => {
  const withApp = COMMANDS.filter((c) => c.app);
  assert.deepEqual(withApp.map((c) => c.name).sort(), ["board", "growth", "link"]);
  for (const c of withApp) {
    assert.equal(c.scope, "read", `${c.name}: only read commands have a window`);
    assert.ok(fs.existsSync(new URL(`../src/mcp-apps/${c.app}.mjs`, import.meta.url)), c.app);
  }
});

test("build: one HTML per window — script and styles inside, no external files, no network and no innerHTML with data", async () => {
  const { apps } = await (await buildApps({})).json();
  assert.deepEqual(Object.keys(apps).sort(), ["board", "growth", "link"]);
  for (const [name, a] of Object.entries(apps)) {
    const h = a.html;
    assert.match(h, /^<!doctype html><html lang="ru">/, name);
    assert.equal((h.match(/<script>/g) || []).length, 1, `${name}: one inline script`);
    assert.equal((h.match(/<\/script>/gi) || []).length, 1, `${name}: only one closing tag — escaped inside the code`);
    assert.ok(
      !/<script[^>]+src=|<link[^>]+href=|@import|url\(/i.test(h),
      `${name}: no external files (the host CSP would block them)`,
    );
    assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket/.test(h), `${name}: no network — the host gives the data`);
    assert.ok(!h.includes("↗"), `${name}: the arrow is ARROW, not the character`);
    assert.ok(h.length < 30_000, `${name}: ${h.length} bytes`);
    assert.ok(
      h.includes("ui/initialize") && h.includes("ui/notifications/size-changed"),
      `${name}: handshake and height`,
    );
  }
});

test("MCP: tools with a window carry _meta.ui.resourceUri in both epochs; the rest have no window", async () => {
  for (const tools of [(await modern("tools/list")).result.tools, (await legacy("tools/list")).result.tools]) {
    for (const name of ["growth", "board", "link"]) {
      const t = tools.find((x) => x.name === name);
      assert.equal(t._meta?.ui?.resourceUri, `ui://daetotyoma/${name}.html`, name);
      assert.equal(t._meta["ui/resourceUri"], `ui://daetotyoma/${name}.html`, `${name}: the old key for old hosts`);
    }
    assert.equal(tools.find((x) => x.name === "overview")._meta, undefined);
  }
});

test("MCP: ui:// is read with the mcp-app MIME, it is not in resources/list, an unknown window gives -32602; the extension is declared", async () => {
  const read = (await modern("resources/read", { uri: "ui://daetotyoma/growth.html" })).result.contents[0];
  assert.deepEqual([read.mimeType, read.text, read._meta.ui.prefersBorder], [MIME, APPS.apps.growth.html, true]);
  assert.equal(
    (await legacy("resources/read", { uri: "ui://daetotyoma/growth.html" })).result.contents[0].mimeType,
    MIME,
  );
  assert.equal((await modern("resources/read", { uri: "ui://daetotyoma/nope.html" })).error.code, -32602);
  assert.ok(
    !(await modern("resources/list")).result.resources.some((r) => r.uri.startsWith("ui://")),
    "the roles' resource list is clean",
  );
  assert.ok(
    (await modern("resources/templates/list")).result.resourceTemplates.some(
      (t) => t.uriTemplate === "ui://daetotyoma/{name}.html",
    ),
  );
  assert.ok((await modern("server/discover")).result.capabilities.extensions["io.modelcontextprotocol/ui"]);
  assert.ok(
    (
      await legacy("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "old", version: "1" },
      })
    ).result.capabilities.extensions["io.modelcontextprotocol/ui"],
  );
});
