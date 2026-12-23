// OAuth sign-in to MCP on the site (functions/_lib/oauth.mjs, functions/mcp.js): metadata, the admin password sign-in screen, /token,
// /revoke and /mcp with an OAuth token. The go worker is real (workers/go/src/oauth.mjs and team.mjs on a pretend D1), the site calls
// it through a replaced fetch. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleOAuth } from "../workers/go/src/oauth.mjs";
import { handleTeam } from "../workers/go/src/team.mjs";
import {
  handleOAuthHttp,
  wellKnown,
  consentPage,
  REGISTER_PER_MINUTE,
  AUTHORIZE_PER_MINUTE,
} from "../functions/_lib/oauth.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { s256 } from "../shared/oauth.mjs";
import { SESSION_COOKIE, sign } from "../functions/_lib/session.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";
import { t } from "../shared/phrases/admin.mjs";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const CB = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "a".repeat(50);
const PW = "pw-site";

// the Cloudflare Cache API (the registration counter shared/rate.mjs) — in memory
const cacheStore = new Map();
globalThis.caches ??= {
  default: {
    match: async (r) => cacheStore.get(r.url)?.clone() ?? null,
    put: async (r, res) => {
      cacheStore.set(r.url, res);
    },
  },
};

let goEnv, env, kv;
async function goFetch(input, init = {}) {
  const url = new URL(typeof input === "string" ? input : input.url);
  const req = new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body });
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[1] === "oauth") return handleOAuth(req, goEnv, url, parts);
  if (parts[1] === "team") return handleTeam(req, goEnv, url, parts);
  return new Response('{"error":"not found"}', { status: 404 });
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) =>
  String(typeof input === "string" ? input : input.url).startsWith(GO) ? goFetch(input, init) : realFetch(input, init);

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = PW;
  const at = new Date().toISOString();
  for (const [id, name, kind, state] of [
    ["site-lead", "Тимлид сайта", "lead", "active"],
    ["designer", "Дизайнер", "worker", "paused"],
    ["gone", "Ушедший", "worker", "fired"],
  ]) {
    await goEnv.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
    )
      .bind(id, name, kind, state, at)
      .run();
  }
  kv = new Map();
  env = {
    DASHBOARD_PASSWORD: PW,
    GO_URL: GO,
    ADMIN_KV: {
      get: async (k) => kv.get(k) ?? null,
      put: async (k, v) => {
        kv.set(k, JSON.parse(v));
      },
    },
  };
  cacheStore.clear();
  forgetRoles();
});

const site = (path, init = {}) => handleOAuthHttp(new Request(`${ORIGIN}${path}`, init), env);
const form = (obj) => new URLSearchParams(obj);
async function register(over = {}) {
  const r = await site("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "1.1.1.1" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [CB], token_endpoint_auth_method: "none", ...over }),
  });
  return { status: r.status, body: await r.json() };
}
async function authParams(clientId, over = {}) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: CB,
    code_challenge: await s256(VERIFIER),
    code_challenge_method: "S256",
    state: "st-1",
    resource: `${ORIGIN}/mcp`,
    ...over,
  };
}
const approve = (params, over = {}, headers = {}) =>
  site("/oauth/authorize", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Sec-Fetch-Site": "same-origin",
      "cf-connecting-ip": "2.2.2.2",
      ...headers,
    },
    body: form({ ...params, principal: "admin", password: PW, action: "allow", ...over }),
  });
async function fullLogin(principal = "admin") {
  const { body: c } = await register();
  const p = await authParams(c.client_id);
  const res = await approve(p, { principal });
  assert.equal(res.status, 303, await res.clone().text());
  const code = new URL(res.headers.get("location")).searchParams.get("code");
  const t = await site("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({
      grant_type: "authorization_code",
      code,
      client_id: c.client_id,
      redirect_uri: CB,
      code_verifier: VERIFIER,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  assert.equal(t.status, 200);
  return { client: c, tokens: await t.json() };
}
const rpc = (token, method, params = {}) =>
  mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "3.3.3.3",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  });

test("metadata: /.well-known gives RFC 9728 and RFC 8414 from the request origin, with CORS; the rest goes on to the static files", async () => {
  const pr = wellKnown(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`));
  assert.equal(pr.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual((await pr.json()).authorization_servers, [ORIGIN]);
  assert.equal(
    (await wellKnown(new Request(`${ORIGIN}/.well-known/oauth-protected-resource`)).json()).resource,
    `${ORIGIN}/mcp`,
  );
  const as = await wellKnown(new Request("http://localhost:8788/.well-known/oauth-authorization-server")).json();
  assert.equal(as.issuer, "http://localhost:8788", "locally its own origin, not production");
  assert.equal(wellKnown(new Request(`${ORIGIN}/.well-known/security.txt`)), null);
});

test("registration through the site: 201 and client_id; a foreign redirect address — 400; more than 10 a minute from an address — 429", async () => {
  const ok = await register();
  assert.equal(ok.status, 201);
  assert.ok(ok.body.client_id.startsWith("dtcl_"));
  const evil = await register({ redirect_uris: ["https://evil.example/cb"] });
  assert.equal(evil.status, 400);
  assert.equal(
    evil.body.error_description,
    refusalPhrase("oauth.redirect_not_allowed", { uri: "https://evil.example/cb" }),
  );
  for (let i = 0; i < REGISTER_PER_MINUTE; i++) await register();
  assert.equal((await register()).status, 429);
});

test("sign-in screen: an unknown client and a foreign redirect_uri — a page without a redirect; bad PKCE — an error redirected to the client", async () => {
  const { body: c } = await register();
  const unknown = await site(`/oauth/authorize?${form(await authParams("dtcl_nope"))}`);
  assert.equal(unknown.status, 400);
  assert.equal(unknown.headers.get("location"), null);
  assert.match(await unknown.text(), /не зарегистрирован/);
  const foreign = await site(
    `/oauth/authorize?${form(await authParams(c.client_id, { redirect_uri: "https://evil.example/cb" }))}`,
  );
  assert.equal(foreign.status, 400);
  assert.equal(foreign.headers.get("location"), null);
  const plain = await site(
    `/oauth/authorize?${form(await authParams(c.client_id, { code_challenge_method: "plain" }))}`,
  );
  assert.equal(plain.status, 303);
  const loc = new URL(plain.headers.get("location"));
  assert.deepEqual(
    [loc.origin, loc.searchParams.get("error"), loc.searchParams.get("state"), loc.searchParams.get("iss")],
    ["https://claude.ai", "invalid_request", "st-1", ORIGIN],
  );
});

test("sign-in screen: the client name is escaped, the return host is large, the «on behalf of» choice is me and the hired roles; no scripts, no framing", async () => {
  const { body: c } = await register({ client_name: "<script>alert(1)</script>" });
  const page = await site(`/oauth/authorize?${form(await authParams(c.client_id))}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(!html.includes("<script>alert"), "the client name is escaped");
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /class="host">claude\.ai</);
  assert.match(html, /value="admin" selected>Я сам — Тёма \(владелец\)/);
  assert.match(html, /value="site-lead">Тимлид сайта — тимлид/);
  assert.match(html, /value="designer">Дизайнер — работник \(пауза: только чтение\)/);
  assert.ok(!html.includes("Ушедший"), "a fired role is not in the list");
  assert.ok(!/<script/i.test(html.replace(/&lt;script&gt;/g, "")));
  const csp = page.headers.get("content-security-policy");
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self' https:\/\/claude\.ai;/, "the form can redirect only to the return address");
  assert.equal(page.headers.get("x-frame-options"), "DENY");
});

test("decision: a foreign form — 403; «Deny» — access_denied; a wrong password — 401 and the counter; the right one — code, state and iss", async () => {
  const { body: c } = await register();
  const p = await authParams(c.client_id);
  const cross = await approve(p, {}, { "Sec-Fetch-Site": "cross-site" });
  assert.equal(cross.status, 403);
  const deny = await approve(p, { action: "deny", password: "" });
  assert.equal(new URL(deny.headers.get("location")).searchParams.get("error"), "access_denied");
  const wrong = await approve(p, { password: "nope" });
  assert.equal(wrong.status, 401);
  assert.ok((await wrong.text()).includes(t("oauth.wrongPassword")));
  assert.equal(kv.get("auth:2.2.2.2").n, 1, "a wrong password goes into the shared brute-force counter");
  const ok = await approve(p);
  assert.equal(ok.status, 303);
  const loc = new URL(ok.headers.get("location"));
  assert.ok(loc.href.startsWith(CB));
  assert.ok(loc.searchParams.get("code").startsWith("dtc_"));
  assert.deepEqual([loc.searchParams.get("state"), loc.searchParams.get("iss")], ["st-1", ORIGIN]);
  const fired = await approve(p, { principal: "gone" });
  assert.equal(fired.status, 400, "not on behalf of a fired role");
});

test("an admin sign-in (Google cookie) is enough for an agent role; «Me — the owner» only with the password", async () => {
  Object.assign(env, { ADMIN_SESSION_KEY: "k".repeat(64), ADMIN_GOOGLE_EMAILS: "tema@example.com" });
  const cookie = `${SESSION_COOKIE}=${await sign(env.ADMIN_SESSION_KEY, { sub: "1", email: "tema@example.com", exp: Math.floor(Date.now() / 1000) + 600 })}`;
  const { body: c } = await register();
  const p = await authParams(c.client_id);
  const page = await site(`/oauth/authorize?${form(p)}`, { headers: { cookie } });
  assert.match(await page.text(), /name="password"/, "the password field is there even when signed in — for the owner");
  const owner = await approve(p, { password: "" }, { cookie });
  assert.equal(owner.status, 401, "the owner token is not issued on a cookie alone");
  assert.match(await owner.text(), /пароль/i);
  assert.equal((await approve(p, { password: PW }, { cookie })).status, 303);
  assert.equal(
    (await approve(p, { principal: "site-lead", password: "" }, { cookie })).status,
    303,
    "an agent role — by the cookie",
  );
});

test("/token: exchange with PKCE, refresh, RFC 6749 JSON errors; a foreign resource — invalid_target; /revoke revokes", async () => {
  const { client, tokens } = await fullLogin();
  assert.deepEqual(Object.keys(tokens).sort(), ["access_token", "expires_in", "refresh_token", "scope", "token_type"]);
  const tok = (body) =>
    site("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form(body),
    });
  const bad = await tok({ grant_type: "refresh_token", refresh_token: "dtr_nope", client_id: client.client_id });
  assert.equal(bad.status, 400);
  // the worker refuses with a code; the client gets error_description as a line (RFC 6749): the phrase, word for word
  assert.deepEqual(await bad.json(), {
    error: "invalid_grant",
    error_description: refusalPhrase("oauth.refresh_not_found"),
  });
  assert.equal(bad.headers.get("cache-control"), "no-store");
  assert.equal(
    (
      await (
        await tok({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: client.client_id,
          resource: "https://evil.example/mcp",
        })
      ).json()
    ).error,
    "invalid_target",
  );
  const fresh = await (
    await tok({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })
  ).json();
  assert.ok(fresh.access_token.startsWith("dto_"));
  const rv = await site("/oauth/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({ token: fresh.refresh_token }),
  });
  assert.equal(rv.status, 200);
  assert.equal((await rpc(fresh.access_token, "tools/list")).status, 401);
});

test("/mcp: without a token — 401 with resource_metadata; the owner via OAuth sees the admin commands, a role does not", async () => {
  const none = await rpc(null, "tools/list");
  assert.equal(none.status, 401);
  const www = none.headers.get("www-authenticate");
  assert.match(www, /resource_metadata="https:\/\/daetotyoma\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.ok(!/invalid_token/.test(www), "without a token — just a call to sign in");
  assert.equal(none.headers.get("access-control-expose-headers"), "WWW-Authenticate");
  const owner = await fullLogin("admin");
  const ownerTools = (await (await rpc(owner.tokens.access_token, "tools/list")).json()).result.tools.map(
    (t) => t.name,
  );
  for (const n of ["team_hire", "delete_link", "oauth_grants", "oauth_revoke", "board_post", "overview"])
    assert.ok(ownerTools.includes(n), n);
  const init = await (
    await rpc(owner.tokens.access_token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    })
  ).json();
  assert.match(init.result.instructions, /от имени Тёмы — владельца/);
  const lead = await fullLogin("site-lead");
  const leadTools = (await (await rpc(lead.tokens.access_token, "tools/list")).json()).result.tools.map((t) => t.name);
  assert.ok(
    leadTools.includes("board_post") && !leadTools.includes("team_hire") && !leadTools.includes("oauth_revoke"),
  );
  const call = await (await rpc(lead.tokens.access_token, "tools/call", { name: "team_hire", arguments: {} })).json();
  assert.match(call.error.message, /только Тёме/);
  const paused = await fullLogin("designer");
  const pausedTools = (await (await rpc(paused.tokens.access_token, "tools/list")).json()).result.tools;
  assert.ok(
    pausedTools.every((t) => t.annotations.readOnlyHint),
    "a paused role — read only",
  );
});

test("/mcp: a revoked OAuth token — 401 invalid_token without counting brute force; a made-up one — counted", async () => {
  const { tokens } = await fullLogin();
  await site("/oauth/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({ token: tokens.access_token }),
  });
  forgetRoles();
  const gone = await rpc(tokens.access_token, "tools/list");
  assert.equal(gone.status, 401);
  assert.match(gone.headers.get("www-authenticate"), /error="invalid_token"/);
  assert.match(await gone.text(), /Токен OAuth не найден/);
  assert.equal(kv.get("auth:3.3.3.3"), undefined, "the worker recognises a revoked token — not brute force");
  assert.equal((await rpc("dto_made_up", "tools/list")).status, 401);
  assert.equal(kv.get("auth:3.3.3.3").n, 1, "a made-up token goes into the counter");
});

test("consentPage: an app return address (cursor://) gets into form-action as a scheme", () => {
  const res = consentPage({
    p: { redirect_uri: "cursor://anysphere.cursor-retrieval/oauth/cb" },
    client: { name: "Cursor", kind: "dcr", redirect_host: "cursor://anysphere.cursor-retrieval" },
    origin: ORIGIN,
  });
  assert.match(res.headers.get("content-security-policy"), /form-action 'self' cursor:;/);
});

test("sign-in screen: more than AUTHORIZE_PER_MINUTE a minute from an address — 429 before going to the worker (GET and POST share one counter)", async () => {
  const { body: c } = await register();
  const p = await authParams(c.client_id);
  const get = () => site(`/oauth/authorize?${form(p)}`, { headers: { "cf-connecting-ip": "4.4.4.4" } });
  for (let i = 0; i < AUTHORIZE_PER_MINUTE; i++) assert.equal((await get()).status, 200, String(i));
  const over = await get();
  assert.equal(over.status, 429);
  assert.equal(over.headers.get("retry-after"), "60");
  assert.equal((await approve(p, {}, { "cf-connecting-ip": "4.4.4.4" })).status, 429);
  assert.equal(
    (await site(`/oauth/authorize?${form(p)}`, { headers: { "cf-connecting-ip": "5.5.5.5" } })).status,
    200,
    "another address is not affected",
  );
});
