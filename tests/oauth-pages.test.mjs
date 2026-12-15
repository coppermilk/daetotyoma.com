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

test("метаданные: /.well-known отдаёт RFC 9728 и RFC 8414 от origin запроса, с CORS; прочее — дальше в статику", async () => {
  const pr = wellKnown(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`));
  assert.equal(pr.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual((await pr.json()).authorization_servers, [ORIGIN]);
  assert.equal(
    (await wellKnown(new Request(`${ORIGIN}/.well-known/oauth-protected-resource`)).json()).resource,
    `${ORIGIN}/mcp`,
  );
  const as = await wellKnown(new Request("http://localhost:8788/.well-known/oauth-authorization-server")).json();
  assert.equal(as.issuer, "http://localhost:8788", "локально — свой origin, не боевой");
  assert.equal(wellKnown(new Request(`${ORIGIN}/.well-known/security.txt`)), null);
});

test("регистрация через сайт: 201 и client_id; чужой адрес возврата — 400; больше 10 в минуту с адреса — 429", async () => {
  const ok = await register();
  assert.equal(ok.status, 201);
  assert.ok(ok.body.client_id.startsWith("dtcl_"));
  const evil = await register({ redirect_uris: ["https://evil.example/cb"] });
  assert.equal(evil.status, 400);
  assert.equal(
    evil.body.error_description,
    "Адрес возврата не в списке разрешённых (колбэки claude.ai, claude.com, chatgpt.com, vscode.dev, loopback, cursor://): https://evil.example/cb. Добавить клиента — PR в shared/oauth.mjs",
  );
  for (let i = 0; i < REGISTER_PER_MINUTE; i++) await register();
  assert.equal((await register()).status, 429);
});

test("экран входа: неизвестный клиент и чужой redirect_uri — страница без редиректа; плохой PKCE — ошибка редиректом на клиента", async () => {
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

test("экран входа: имя клиента экранировано, хост возврата крупно, выбор «от имени» — я сам и нанятые роли; без скриптов, кадрировать нельзя", async () => {
  const { body: c } = await register({ client_name: "<script>alert(1)</script>" });
  const page = await site(`/oauth/authorize?${form(await authParams(c.client_id))}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(!html.includes("<script>alert"), "имя клиента экранировано");
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /class="host">claude\.ai</);
  assert.match(html, /value="admin" selected>Я сам — Тёма \(владелец\)/);
  assert.match(html, /value="site-lead">Тимлид сайта — тимлид/);
  assert.match(html, /value="designer">Дизайнер — работник \(пауза: только чтение\)/);
  assert.ok(!html.includes("Ушедший"), "уволенной роли в списке нет");
  assert.ok(!/<script/i.test(html.replace(/&lt;script&gt;/g, "")));
  const csp = page.headers.get("content-security-policy");
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self' https:\/\/claude\.ai;/, "форма может уйти редиректом только на адрес возврата");
  assert.equal(page.headers.get("x-frame-options"), "DENY");
});

test("решение: чужая форма — 403; «Отказать» — access_denied; неверный пароль — 401 и счётчик; верный — код, state и iss", async () => {
  const { body: c } = await register();
  const p = await authParams(c.client_id);
  const cross = await approve(p, {}, { "Sec-Fetch-Site": "cross-site" });
  assert.equal(cross.status, 403);
  const deny = await approve(p, { action: "deny", password: "" });
  assert.equal(new URL(deny.headers.get("location")).searchParams.get("error"), "access_denied");
  const wrong = await approve(p, { password: "nope" });
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /Неверный пароль админки/);
  assert.equal(kv.get("auth:2.2.2.2").n, 1, "неверный пароль — в общий счётчик перебора");
  const ok = await approve(p);
  assert.equal(ok.status, 303);
  const loc = new URL(ok.headers.get("location"));
  assert.ok(loc.href.startsWith(CB));
  assert.ok(loc.searchParams.get("code").startsWith("dtc_"));
  assert.deepEqual([loc.searchParams.get("state"), loc.searchParams.get("iss")], ["st-1", ORIGIN]);
  const fired = await approve(p, { principal: "gone" });
  assert.equal(fired.status, 400, "от имени уволенной роли — нельзя");
});

test("вход в админку (cookie Google) хватает для роли агента; «Я сам — владелец» — только с паролем", async () => {
  Object.assign(env, { ADMIN_SESSION_KEY: "k".repeat(64), ADMIN_GOOGLE_EMAILS: "tema@example.com" });
  const cookie = `${SESSION_COOKIE}=${await sign(env.ADMIN_SESSION_KEY, { sub: "1", email: "tema@example.com", exp: Math.floor(Date.now() / 1000) + 600 })}`;
  const { body: c } = await register();
  const p = await authParams(c.client_id);
  const page = await site(`/oauth/authorize?${form(p)}`, { headers: { cookie } });
  assert.match(await page.text(), /name="password"/, "поле пароля есть и при входе — для владельца");
  const owner = await approve(p, { password: "" }, { cookie });
  assert.equal(owner.status, 401, "токен владельца по одной cookie не выдаётся");
  assert.match(await owner.text(), /пароль/i);
  assert.equal((await approve(p, { password: PW }, { cookie })).status, 303);
  assert.equal(
    (await approve(p, { principal: "site-lead", password: "" }, { cookie })).status,
    303,
    "роль агента — по cookie",
  );
});

test("/token: обмен с PKCE, refresh, ошибки JSON RFC 6749; чужой resource — invalid_target; /revoke гасит", async () => {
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
  assert.deepEqual(await bad.json(), { error: "invalid_grant", error_description: "refresh_token не найден" });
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

test("/mcp: без токена — 401 с resource_metadata; владелец по OAuth видит команды admin, роль — нет", async () => {
  const none = await rpc(null, "tools/list");
  assert.equal(none.status, 401);
  const www = none.headers.get("www-authenticate");
  assert.match(www, /resource_metadata="https:\/\/daetotyoma\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.ok(!/invalid_token/.test(www), "без токена — просто вызов войти");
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
    "роль на паузе — только чтение",
  );
});

test("/mcp: погашенный токен OAuth — 401 invalid_token без счёта перебора; выдуманный — со счётом", async () => {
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
  assert.equal(kv.get("auth:3.3.3.3"), undefined, "отозванный токен воркер узнаёт — это не перебор");
  assert.equal((await rpc("dto_made_up", "tools/list")).status, 401);
  assert.equal(kv.get("auth:3.3.3.3").n, 1, "выдуманный токен — в счётчик");
});

test("consentPage: адрес возврата приложения (cursor://) попадает в form-action схемой", () => {
  const res = consentPage({
    p: { redirect_uri: "cursor://anysphere.cursor-retrieval/oauth/cb" },
    client: { name: "Cursor", kind: "dcr", redirect_host: "cursor://anysphere.cursor-retrieval" },
    origin: ORIGIN,
  });
  assert.match(res.headers.get("content-security-policy"), /form-action 'self' cursor:;/);
});

test("экран входа: больше AUTHORIZE_PER_MINUTE в минуту с адреса — 429 до похода в воркер (GET и POST — один счётчик)", async () => {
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
    "чужой адрес не задет",
  );
});
