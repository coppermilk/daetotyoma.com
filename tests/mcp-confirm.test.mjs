// Confirmations of irreversible commands in MCP (a question mid-work, MRTR of protocol 2026-07-28; functions/_lib/mcp-server.mjs,
// the confirm field in the registry): the first call is a yes / no question and a signed requestState, only a repeat with "yes"
// and the same arguments runs; "no", a forged state and other arguments do not reach the command; a client without elicitation —
// -32021; the old era — as before. The go worker is real (team.mjs on a pretend D1), calls to it are counted. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const V = "2026-07-28";
const ELICIT = { elicitation: { form: {} } };
const META = (caps = ELICIT) => ({
  "io.modelcontextprotocol/protocolVersion": V,
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": caps,
});

let goEnv, env, calls;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[3] === "fire" || parts[3] === "pause") calls.push(`${parts[2]}/${parts[3]}`);
  return handleTeam(
    new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body }),
    goEnv,
    url,
    parts,
  );
};

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
  calls = [];
  const at = new Date().toISOString();
  for (const [id, name, kind] of [
    ["strateg", "Стратег", "ceo"],
    ["analyst", "Аналитик", "worker"],
  ]) {
    await goEnv.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, kind, "active", await tokenHash(`dt_${id}`), at)
      .run();
  }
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
    ASSETS: { fetch: async () => new Response('{"docs":{}}', { headers: { "Content-Type": "application/json" } }) },
  };
  forgetRoles();
});

async function call(args, { meta = META(), extra = {}, token = "dt_strateg" } = {}) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "MCP-Protocol-Version": V,
    "Mcp-Method": "tools/call",
    "Mcp-Name": "team_state",
  };
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "team_state", arguments: args, ...extra, _meta: meta },
      }),
    }),
    env,
  });
  return { status: res.status, body: await res.json() };
}
const yes = (requestState, confirm = true) => ({
  requestState,
  inputResponses: { confirm: { action: "accept", content: { confirm } } },
});
const FIRE = { id: "analyst", action: "fire" };

test("registry: confirm only on irreversible commands, and they carry destructiveHint", async () => {
  assert.deepEqual(
    COMMANDS.filter((c) => c.confirm)
      .map((c) => c.name)
      .sort(),
    ["delete_link", "oauth_revoke", "team_dept", "team_state", "wake_test"],
  );
  const tools = (
    await mcp({
      request: new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer dt_strateg" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      env,
    }).then((r) => r.json())
  ).result.tools;
  const t = tools.find((x) => x.name === "team_state");
  assert.equal(t.annotations.destructiveHint, true);
  assert.equal(tools.find((x) => x.name === "board_post").annotations.destructiveHint, false);
  const d = COMMANDS.find((c) => c.name === "team_state").confirm;
  assert.equal(d({ id: "x", action: "pause" }), null, "a pause is reversible: no question");
  assert.match(d(FIRE), /Уволить роль analyst/);
});

test("new era: first a question and a signed state, the command is not called; yes with the same state runs it", async () => {
  const ask = await call(FIRE);
  assert.equal(ask.status, 200);
  const r = ask.body.result;
  assert.equal(r.resultType, "input_required");
  assert.equal(r.inputRequests.confirm.method, "elicitation/create");
  assert.match(r.inputRequests.confirm.params.message, /Уволить роль analyst\?/);
  assert.equal(typeof r.requestState, "string");
  assert.deepEqual(calls, [], "the worker is not called before the answer");
  const done = await call(FIRE, { extra: yes(r.requestState) });
  assert.equal(done.body.result.resultType, "complete");
  assert.deepEqual(calls, ["analyst/fire"], "one call after yes");
});

test("no, decline and cancel do not run the command; a reversible action needs no question", async () => {
  const { requestState } = (await call(FIRE)).body.result;
  const no = await call(FIRE, { extra: yes(requestState, false) });
  assert.equal(no.body.result.isError, true);
  assert.match(no.body.result.content[0].text, /не подтверждено/);
  for (const action of ["decline", "cancel"]) {
    const r = await call(FIRE, { extra: { requestState, inputResponses: { confirm: { action } } } });
    assert.equal(r.body.result.isError, true, action);
  }
  assert.deepEqual(calls, []);
  const pause = await call({ id: "analyst", action: "pause", note: "тест: 0 задач за неделю" });
  assert.equal(pause.body.result.resultType, "complete");
  assert.deepEqual(calls, ["analyst/pause"]);
});

test("the state is signed and bound: a forgery is -32602, other arguments or another role get a new question, not a run", async () => {
  const { requestState } = (await call(FIRE)).body.result;
  const forged = await call(FIRE, { extra: yes(`${requestState.slice(0, -4)}AAAA`) });
  assert.equal(forged.body.error.code, -32602);
  const other = await call({ id: "strateg", action: "fire" }, { extra: yes(requestState) });
  assert.equal(other.body.result.resultType, "input_required", "confirming the analyst firing does not fire strateg");
  const stranger = await call(FIRE, { extra: yes(requestState), token: "dt_analyst" });
  assert.equal(stranger.body.error?.code, -32602, "the state is bound to the role: no good for another role");
  assert.deepEqual(calls, []);
});

test("a new-era client without elicitation gets -32021, the command is not called; the old era works as before, without a question", async () => {
  const r = await call(FIRE, { meta: META({}) });
  assert.equal(r.body.error?.code, -32021);
  assert.deepEqual(calls, []);
  const old = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dt_strateg" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "team_state", arguments: FIRE },
      }),
    }),
    env,
  });
  assert.equal(old.status, 200);
  assert.deepEqual(calls, ["analyst/fire"], "the old era has no mid-work questions");
});
