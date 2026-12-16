// MCP brute-force lock (functions/mcp.js, throttle in functions/_lib/html.mjs): only a token the go worker answered "unknown"
// to counts as a wrong attempt. A go worker that did not answer (down, 5xx, platform 429) must not lock valid roles (task 708).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { FAIL_LIMIT } from "../shared/auth.mjs";

const GO = "https://go.test";
const realFetch = globalThis.fetch;
let goMode; // "ok" | "down" | "limit"
const ROLE = { id: "ceo", name: "ceo", kind: "ceo", state: "active" };
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (!href.startsWith(GO)) return realFetch(input, init);
  if (goMode === "down") throw new Error("worker unreachable");
  if (goMode === "limit") return new Response("{}", { status: 429 });
  const { token } = JSON.parse(init.body);
  return token === "dt_ceo" ? Response.json({ role: ROLE }) : Response.json({ error: "unknown" }, { status: 404 });
};

const store = new Map();
const env = {
  GO_URL: GO,
  ADMIN_KV: {
    get: async (k) => store.get(k) ?? null,
    put: async (k, v) => void store.set(k, JSON.parse(v)),
  },
};
const post = (token, ip = "203.0.113.7") =>
  mcp({
    request: new Request("https://daetotyoma.com/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }),
    env,
  });
const statuses = async (n, token, ip) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    forgetRoles();
    out.push((await post(token, ip)).status);
  }
  return out;
};

beforeEach(() => {
  store.clear();
  forgetRoles();
  goMode = "ok";
});

test("a valid token never locks while the go worker is down: 503, not 401, and no counted attempts", async () => {
  goMode = "down";
  const seen = await statuses(FAIL_LIMIT * 2, "dt_ceo");
  assert.deepEqual([...new Set(seen)], [503]);
  goMode = "ok";
  assert.equal((await post("dt_ceo")).status, 200, "the same IP signs in at once when the worker is back");
});

test("a platform 429 from the go worker is not a wrong attempt either", async () => {
  goMode = "limit";
  assert.deepEqual([...new Set(await statuses(FAIL_LIMIT * 2, "dt_ceo"))], [503]);
  goMode = "ok";
  assert.equal((await post("dt_ceo")).status, 200);
});

test("a wrong token is still locked after FAIL_LIMIT attempts, valid tokens from that IP too", async () => {
  const seen = await statuses(FAIL_LIMIT + 1, "dt_nope");
  assert.deepEqual(seen.slice(0, FAIL_LIMIT), Array(FAIL_LIMIT).fill(401));
  assert.equal(seen[FAIL_LIMIT], 429);
  forgetRoles();
  assert.equal((await post("dt_ceo")).status, 429, "the lock is per IP, as before");
  assert.equal((await post("dt_ceo", "198.51.100.9")).status, 200, "another IP is not affected");
});
