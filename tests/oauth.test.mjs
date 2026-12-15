// OAuth sign-in to MCP: authorization server data in the go worker's D1 (workers/go/src/oauth.mjs) and shared
// rules (shared/oauth.mjs) — registration, code, PKCE, exchange, refresh rotation, who is behind a token, revoking, cleanup. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import {
  register,
  resolveClient,
  checkRedirect,
  issueCode,
  token,
  whoisAccess,
  revokeToken,
  revokeGrant,
  listGrants,
  purgeOAuth,
  handleOAuth,
  MAX_DCR_CLIENTS,
  KEEP_MS,
  REUSE_GRACE_MS,
  OWNER_ID,
  ownerPw,
  epochPw,
} from "../workers/go/src/oauth.mjs";
import { tokenHash } from "../workers/go/src/team.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";
import { t } from "../shared/phrases/admin.mjs";
import {
  redirectAllowed,
  canonicalResource,
  endpoints,
  authServerMetadata,
  resourceMetadata,
  s256,
  CODE_TTL_MS,
  ACCESS_TTL_MS,
  ownerEpoch,
} from "../shared/oauth.mjs";

const ORIGIN = "https://daetotyoma.com";
const RESOURCE = `${ORIGIN}/mcp`;
const CB = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(43) + "-._~0123456789";
const iso = () => new Date().toISOString();

async function setup({ password = "pw-1" } = {}) {
  const env = await migratedEnv();
  env.DASHBOARD_PASSWORD = password;
  for (const [id, name, kind, state] of [
    ["site-lead", "Тимлид сайта", "lead", "active"],
    ["designer", "Дизайнер", "worker", "paused"],
    ["old", "Старый", "worker", "fired"],
    ["plan", "Будущий", "worker", "planned"],
  ]) {
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, pause_note, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, kind, state, state === "paused" ? "нет работы" : null, iso())
      .run();
  }
  return env;
}
async function client(env, over = {}) {
  const r = await register(env, {
    client_name: "Claude",
    redirect_uris: [CB],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    ...over,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
async function login(env, { principal = OWNER_ID, clientId, now } = {}) {
  const c = clientId ? { client_id: clientId } : await client(env);
  const code = await issueCode(
    env,
    {
      client_id: c.client_id,
      redirect_uri: CB,
      code_challenge: await s256(VERIFIER),
      code_challenge_method: "S256",
      resource: RESOURCE,
      principal,
    },
    { now },
  );
  assert.equal(code.status, 200, JSON.stringify(code.body));
  const t = await token(
    env,
    {
      grant_type: "authorization_code",
      code: code.body.code,
      client_id: c.client_id,
      redirect_uri: CB,
      code_verifier: VERIFIER,
      resource: RESOURCE,
    },
    { now },
  );
  assert.equal(t.status, 200, JSON.stringify(t.body));
  return { c, code: code.body.code, t: t.body };
}

test("redirect addresses: only claude.ai, claude.com, chatgpt.com, vscode.dev, loopback on any port and cursor://", () => {
  for (const ok of [
    CB,
    "https://claude.com/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "https://vscode.dev/redirect",
    "http://localhost:6274/oauth/callback",
    "http://127.0.0.1:53412/callback",
    "http://[::1]:9000/cb",
    "cursor://anysphere.cursor-retrieval/oauth/user-daetotyoma/callback",
  ])
    assert.ok(redirectAllowed(ok), ok);
  for (const bad of [
    "https://evil.example/cb",
    "http://claude.ai/cb",
    "https://claude.ai.evil.example/cb",
    "https://claude.ai:8443/cb",
    "https://user:pw@claude.ai/cb",
    "https://claude.ai/cb#frag",
    "javascript:alert(1)",
    "http://192.168.1.2/cb",
    "",
    "not a url",
  ])
    assert.ok(!redirectAllowed(bad), bad);
});

test("https redirect addresses are exact callbacks only: another path, query or slash on the same host is refused", () => {
  for (const bad of [
    "https://claude.ai/",
    "https://claude.ai/chat/phish",
    "https://claude.ai/api/mcp/auth_callback/",
    "https://claude.ai/api/mcp/auth_callback?next=x",
    "https://claude.ai/API/mcp/auth_callback",
    "https://chatgpt.com/cb",
    "https://vscode.dev/redirect/x",
    "https://claude.com/api/mcp/other",
  ])
    assert.ok(!redirectAllowed(bad), bad);
});

test("resource: this site's MCP address in any spelling; foreign is null; missing means the MCP address", () => {
  for (const ok of [RESOURCE, `${RESOURCE}/`, ORIGIN, `${ORIGIN}/`, "HTTPS://DaEtoTyoma.com/mcp", undefined, ""])
    assert.equal(canonicalResource(ok, ORIGIN), RESOURCE, String(ok));
  for (const bad of [
    "https://evil.example/mcp",
    `${ORIGIN}/admin`,
    `${RESOURCE}?x=1`,
    "http://daetotyoma.com/mcp",
    "мусор",
  ])
    assert.equal(canonicalResource(bad, ORIGIN), null, bad);
});

test("metadata: issuer is the origin, addresses inside it, only S256, CIMD and iss declared", () => {
  const as = authServerMetadata(ORIGIN),
    pr = resourceMetadata(ORIGIN),
    e = endpoints(ORIGIN);
  assert.equal(as.issuer, ORIGIN);
  for (const k of ["authorization_endpoint", "token_endpoint", "registration_endpoint", "revocation_endpoint"])
    assert.ok(as[k].startsWith(`${ORIGIN}/oauth/`), k);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.equal(as.authorization_response_iss_parameter_supported, true);
  assert.deepEqual([pr.resource, pr.authorization_servers], [RESOURCE, [ORIGIN]]);
  assert.equal(e.resourceMetadata, `${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
});

test("registration: a foreign redirect address is refused in words; a public client has no secret; client_secret_* gives the secret once, a hash is stored", async () => {
  const env = await setup();
  const bad = await register(env, { redirect_uris: ["https://evil.example/cb"] });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "invalid_redirect_uri");
  // error stays the code of RFC 6749; error_description is our refusal with a code, its phrase is put in at the edge
  assert.deepEqual(
    bad.body.error_description,
    refuse("oauth.redirect_not_allowed", { uri: "https://evil.example/cb" }),
  );
  assert.match(spoken(bad.body).error_description, /не в списке разрешённых.*https:\/\/evil\.example\/cb/);
  assert.equal(spoken(bad.body).error_description_code, "oauth.redirect_not_allowed");
  const pub = await client(env);
  assert.ok(pub.client_id.startsWith("dtcl_"));
  assert.equal(pub.client_secret, undefined);
  const conf = await register(env, { client_name: "X", redirect_uris: ["http://localhost:9999/cb"] }); // per RFC 7591 the default is client_secret_basic
  assert.equal(conf.body.token_endpoint_auth_method, "client_secret_basic");
  assert.ok(conf.body.client_secret.startsWith("dts_"));
  const row = await env.DB.prepare("SELECT secret_hash FROM oauth_clients WHERE id = ?")
    .bind(conf.body.client_id)
    .first();
  assert.notEqual(row.secret_hash, conf.body.client_secret);
  assert.equal((await register(env, { redirect_uris: [CB], grant_types: ["implicit"] })).status, 400);
  assert.equal(
    (await register(env, { redirect_uris: [CB], token_endpoint_auth_method: "private_key_jwt" })).status,
    400,
  );
  assert.equal((await register(env, [])).status, 400);
});

test("registration does not grow without bound: at the limit the oldest client without grants is evicted", async () => {
  const env = await setup();
  const now = Date.now();
  for (let i = 0; i < MAX_DCR_CLIENTS; i++)
    await env.DB.prepare(
      "INSERT INTO oauth_clients (id, kind, name, redirect_uris, created_at) VALUES (?1, 'dcr', 'x', '[]', ?2)",
    )
      .bind(`c${i}`, now - 3_600_000 + i)
      .run();
  await client(env);
  const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_clients WHERE kind = 'dcr'").first()).n;
  assert.equal(n, MAX_DCR_CLIENTS);
  assert.equal(
    await env.DB.prepare("SELECT id FROM oauth_clients WHERE id = 'c0'").first(),
    null,
    "the oldest is evicted",
  );
});

test("login screen: the client and the redirect address are checked before the redirect", async () => {
  const env = await setup();
  const c = await client(env);
  assert.deepEqual((await checkRedirect(env, c.client_id, CB)).client, {
    id: c.client_id,
    kind: "dcr",
    name: "Claude",
    redirect_host: "claude.ai",
  });
  assert.equal((await checkRedirect(env, c.client_id, "https://claude.com/other")).error, "oauth.redirect_mismatch");
  assert.equal((await checkRedirect(env, "dtcl_nope", CB)).error, "oauth.client_unknown");
});

test("client by address (CIMD): the document is fetched, client_id is checked, nothing is cached without Allow; IP and http are not fetched", async () => {
  const env = await setup();
  const id = "https://app.example/oauth/client.json";
  let calls = 0;
  const doc = {
    client_id: id,
    client_name: "App",
    redirect_uris: ["http://127.0.0.1:3000/callback"],
    token_endpoint_auth_method: "none",
  };
  const fetcher = async (url) => {
    calls++;
    assert.equal(url, id);
    return new Response(JSON.stringify(doc), { status: 200 });
  };
  const r = await checkRedirect(env, id, "http://127.0.0.1:3000/callback", { fetcher });
  assert.equal(r.client.kind, "cimd");
  await resolveClient(env, id, { fetcher });
  assert.equal(
    calls,
    2,
    "nothing in the database before the code: the second time it is fetched again (cache after Allow is test B1 below)",
  );
  const liar = async () =>
    new Response(JSON.stringify({ ...doc, client_id: "https://other.example/c.json" }), { status: 200 });
  assert.equal(
    (await resolveClient(env, "https://app2.example/c.json", { fetcher: liar })).error,
    "oauth.cimd_id_mismatch",
  );
  const big = async () => new Response("x".repeat(20_000), { status: 200 });
  assert.equal((await resolveClient(env, "https://app3.example/c.json", { fetcher: big })).error, "oauth.cimd_too_big");
  const never = async () => {
    throw new Error("must not be fetched");
  };
  for (const bad of [
    "http://app.example/c.json",
    "https://127.0.0.1/c.json",
    "https://localhost/c.json",
    "https://app.example/",
  ])
    assert.ok((await resolveClient(env, bad, { fetcher: never })).error, bad);
});

test("code: PKCE S256 required; the role is an agent, hired or paused; fired, planned, human and made-up roles are refused", async () => {
  const env = await setup();
  const c = await client(env);
  const base = {
    client_id: c.client_id,
    redirect_uri: CB,
    code_challenge: await s256(VERIFIER),
    code_challenge_method: "S256",
    resource: RESOURCE,
  };
  assert.equal((await issueCode(env, { ...base, principal: OWNER_ID })).status, 200);
  assert.equal((await issueCode(env, { ...base, principal: "site-lead" })).status, 200);
  assert.equal((await issueCode(env, { ...base, principal: "designer" })).status, 200);
  for (const p of ["old", "plan", "nobody", "mail"])
    assert.equal((await issueCode(env, { ...base, principal: p })).status, 400, p);
  assert.equal((await issueCode(env, { ...base, principal: OWNER_ID, code_challenge_method: "plain" })).status, 400);
  assert.equal((await issueCode(env, { ...base, principal: OWNER_ID, code_challenge: "short" })).status, 400);
  assert.equal(
    (await issueCode(env, { ...base, principal: OWNER_ID, redirect_uri: "https://evil.example/cb" })).status,
    400,
  );
});

test("code exchange: verifier, redirect_uri, client, resource and expiry are checked; a reused code revokes the issued grant", async () => {
  const env = await setup();
  const c = await client(env);
  const issue = async (now) =>
    (
      await issueCode(
        env,
        {
          client_id: c.client_id,
          redirect_uri: CB,
          code_challenge: await s256(VERIFIER),
          code_challenge_method: "S256",
          resource: RESOURCE,
          principal: OWNER_ID,
        },
        { now },
      )
    ).body.code;
  const tok = (code, over = {}, now) =>
    token(
      env,
      {
        grant_type: "authorization_code",
        code,
        client_id: c.client_id,
        redirect_uri: CB,
        code_verifier: VERIFIER,
        ...over,
      },
      { now },
    );
  const code = await issue();
  assert.equal((await tok(code, { code_verifier: "w".repeat(43) })).body.error, "invalid_grant");
  assert.equal((await tok(code, { redirect_uri: "https://claude.com/x" })).body.error, "invalid_grant");
  assert.equal((await tok(code, { client_id: "dtcl_other" })).body.error, "invalid_grant");
  assert.equal((await tok(code, { resource: "https://evil.example/mcp" })).body.error, "invalid_target");
  const ok = await tok(code);
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.token_type, ok.body.expires_in, ok.body.scope], ["Bearer", ACCESS_TTL_MS / 1000, "mcp"]);
  assert.ok(ok.body.access_token.startsWith("dto_") && ok.body.refresh_token.startsWith("dtr_"));
  assert.equal((await whoisAccess(env, ok.body.access_token, RESOURCE)).status, 200);
  const again = await tok(code);
  assert.equal(again.body.error, "invalid_grant");
  assert.deepEqual(
    (await whoisAccess(env, ok.body.access_token, RESOURCE)).body,
    { error: "revoked" },
    "the reused code revoked the grant",
  );
  const late = await issue(Date.now() - CODE_TTL_MS - 1000);
  assert.deepEqual((await tok(late)).body.error_description, refuse("oauth.code_expired"));
  assert.equal((await tok("dtc_nope")).body.error, "invalid_grant");
  assert.equal((await token(env, { grant_type: "password" })).body.error, "unsupported_grant_type");
});

test("confidential client: no exchange without the right client_secret", async () => {
  const env = await setup();
  const r = await register(env, {
    client_name: "Conf",
    redirect_uris: [CB],
    token_endpoint_auth_method: "client_secret_post",
  });
  const code = (
    await issueCode(env, {
      client_id: r.body.client_id,
      redirect_uri: CB,
      code_challenge: await s256(VERIFIER),
      code_challenge_method: "S256",
      resource: RESOURCE,
      principal: OWNER_ID,
    })
  ).body.code;
  const base = {
    grant_type: "authorization_code",
    code,
    client_id: r.body.client_id,
    redirect_uri: CB,
    code_verifier: VERIFIER,
  };
  assert.deepEqual(
    [(await token(env, { ...base, client_secret: "dts_wrong" })).status, (await token(env, base)).status],
    [401, 401],
  );
  assert.equal((await token(env, { ...base, client_secret: r.body.client_secret })).status, 200);
});

test("refresh: a new pair on every refresh; an old refresh within two minutes is a retry, later it revokes the grant", async () => {
  const env = await setup();
  const now = Date.now();
  const { c, t } = await login(env, { now });
  const ref = (rt, at) =>
    token(env, { grant_type: "refresh_token", refresh_token: rt, client_id: c.client_id }, { now: at });
  const r1 = await ref(t.refresh_token, now + 1000);
  assert.equal(r1.status, 200);
  assert.notEqual(r1.body.refresh_token, t.refresh_token);
  assert.equal(
    (await whoisAccess(env, t.access_token, RESOURCE, { now: now + 2000 })).status,
    404,
    "the old access is erased",
  );
  assert.equal((await whoisAccess(env, r1.body.access_token, RESOURCE, { now: now + 2000 })).status, 200);
  const retry = await ref(t.refresh_token, now + 30_000); // the client got no answer and retried
  assert.equal(retry.status, 200);
  const late = await ref(r1.body.refresh_token, now + 30_000 + REUSE_GRACE_MS + 1000); // r1 replaced by the retry — surfaced late
  assert.equal(late.body.error, "invalid_grant");
  assert.deepEqual(
    (await whoisAccess(env, retry.body.access_token, RESOURCE, { now: now + 40_000 })).body,
    { error: "revoked" },
    "the whole grant is revoked",
  );
  assert.equal((await ref(retry.body.refresh_token, now + 50_000)).body.error, "invalid_grant");
  assert.equal((await ref("dtr_nope", now)).body.error, "invalid_grant");
});

test("who is behind a token: owner, role, pause; expiry is expired; a foreign resource is not ours; revocation, firing and a password change revoke", async () => {
  const env = await setup();
  const now = Date.now();
  const owner = await login(env, { now });
  const w = await whoisAccess(env, owner.t.access_token, RESOURCE, { now });
  assert.deepEqual(
    [w.status, w.body.owner, w.body.grant.client_name, w.body.grant.redirect_host],
    [200, true, "Claude", "claude.ai"],
  );
  assert.equal(
    (await whoisAccess(env, owner.t.access_token, "https://preview.daetotyoma.pages.dev/mcp", { now })).status,
    404,
    "a token of another resource is not ours",
  );
  assert.deepEqual((await whoisAccess(env, owner.t.access_token, RESOURCE, { now: now + ACCESS_TTL_MS + 1 })).body, {
    error: "expired",
  });
  const lead = await login(env, { principal: "site-lead", now });
  assert.deepEqual((await whoisAccess(env, lead.t.access_token, RESOURCE, { now })).body.role, {
    id: "site-lead",
    name: "Тимлид сайта",
    kind: "lead",
    state: "active",
    pause_note: null,
    skills: [],
    grants: [],
  });
  const paused = await login(env, { principal: "designer", now });
  assert.equal((await whoisAccess(env, paused.t.access_token, RESOURCE, { now })).body.role.state, "paused");
  await env.DB.prepare("UPDATE team_roles SET state = 'fired' WHERE id = 'site-lead'").run();
  assert.deepEqual(
    (await whoisAccess(env, lead.t.access_token, RESOURCE, { now })).body,
    { error: "revoked" },
    "firing revokes at once",
  );
  env.DASHBOARD_PASSWORD = "pw-2";
  assert.deepEqual(
    (await whoisAccess(env, owner.t.access_token, RESOURCE, { now })).body,
    { error: "revoked" },
    "a new admin password revokes the owner's logins",
  );
  assert.equal((await whoisAccess(env, "dto_nope", RESOURCE, { now })).status, 404);
});

test("revocation: by token (RFC 7009) and from Staff; the grant list with names", async () => {
  const env = await setup();
  const a = await login(env);
  const b = await login(env, { principal: "designer" });
  assert.equal((await revokeToken(env, a.t.refresh_token)).status, 200);
  assert.deepEqual(
    (await whoisAccess(env, a.t.access_token, RESOURCE)).body,
    { error: "revoked" },
    "a revoked token is recognised: 401, not 'not ours'",
  );
  assert.equal((await revokeToken(env, "dto_unknown")).status, 200, "an unknown token is done too");
  const list = await listGrants(env);
  assert.equal(list.length, 2);
  // the owner's name is a label of the site: the worker gives the key, the command oauth_grants names him
  assert.deepEqual(
    list.map((g) => [g.principal_name, g.live]),
    [
      ["Дизайнер", true],
      ["admin", false],
    ],
    "live ones on top",
  );
  const { command } = await import("../functions/_lib/commands.mjs");
  const shown = await command("oauth_grants").run({
    role: { kind: "owner" },
    callGo: async () => ({ ok: true, status: 200, data: { grants: list } }),
  });
  assert.deepEqual(
    shown.data.grants.map((g) => [g.principal_name, g.live]),
    [
      ["Дизайнер", true],
      [t("registry.oauth_grants.owner"), false],
    ],
    "the command's answer names the owner in words",
  );
  assert.deepEqual(
    (await listGrants(env, { principal: "designer" })).map((g) => g.principal),
    ["designer"],
  );
  assert.equal(await revokeGrant(env, list[0].id), true);
  assert.equal(await revokeGrant(env, list[0].id), false, "the second time it is already revoked");
  assert.equal(
    (await whoisAccess(env, b.t.access_token, RESOURCE)).status,
    401,
    "a grant disconnected in Staff no longer lets in",
  );
});

test("cleanup: expired codes, old revoked grants and clients without grants; live ones stay", async () => {
  const env = await setup();
  const now = Date.now();
  const live = await login(env, { now });
  const dead = await login(env, { now });
  await revokeToken(env, dead.t.access_token, { now: now - KEEP_MS - 1000 });
  await env.DB.prepare(
    "INSERT INTO oauth_clients (id, kind, name, redirect_uris, created_at) VALUES ('stale', 'dcr', 'x', '[]', ?1)",
  )
    .bind(now - KEEP_MS - 1000)
    .run();
  await env.DB.prepare(
    "INSERT INTO oauth_codes (hash, client_id, redirect_uri, challenge, resource, principal, expires_at) VALUES ('h', 'c', 'r', 'x', 'r', 'admin', ?1)",
  )
    .bind(now - 2 * 86_400_000)
    .run();
  await purgeOAuth(env, { now });
  const grants = (await env.DB.prepare("SELECT id FROM oauth_grants").all()).results.length;
  assert.equal(grants, 1);
  assert.equal((await whoisAccess(env, live.t.access_token, RESOURCE, { now })).status, 200);
  assert.equal(await env.DB.prepare("SELECT id FROM oauth_clients WHERE id = 'stale'").first(), null);
  assert.equal(await env.DB.prepare("SELECT hash FROM oauth_codes WHERE hash = 'h'").first(), null);
  assert.ok(
    await env.DB.prepare("SELECT id FROM oauth_clients WHERE id = ?").bind(live.c.client_id).first(),
    "a client with a live grant stays",
  );
});

test("HTTP /api/oauth/*: registration 201, whois 401/404, list and revoke, a foreign method 405", async () => {
  const env = await setup();
  const call = (path, body, method = "POST") =>
    handleOAuth(
      new Request(`https://go.example${path}`, {
        method,
        ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
      }),
      env,
      new URL(`https://go.example${path}`),
      path.split("?")[0].split("/").filter(Boolean),
    );
  const reg = await call("/api/oauth/register", {
    client_name: "C",
    redirect_uris: [CB],
    token_endpoint_auth_method: "none",
  });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  assert.equal((await call("/api/oauth/client", { client_id, redirect_uri: CB })).status, 200);
  assert.equal((await call("/api/oauth/client", { client_id, redirect_uri: "https://evil.example/" })).status, 400);
  const { t } = await login(env, { clientId: client_id });
  assert.equal((await call("/api/oauth/whois", { token: t.access_token, resource: RESOURCE })).status, 200);
  assert.equal((await call("/api/oauth/whois", { token: "dto_x", resource: RESOURCE })).status, 404);
  const { grants } = await (await call("/api/oauth/grants?principal=admin", null, "GET")).json();
  assert.equal(grants.length, 1);
  assert.equal((await call(`/api/oauth/grants/${grants[0].id}/revoke`, {})).status, 200);
  assert.equal((await call("/api/oauth/whois", { token: t.access_token, resource: RESOURCE })).status, 401);
  assert.equal((await call("/api/oauth/register", null, "PUT")).status, 405);
});

// CIMD without sign-in must neither download without limit, nor write to the database, nor hint at the status of a foreign address.
const lazyBody = (total, chunk = 4096) => {
  const seen = { bytes: 0 };
  const body = new ReadableStream({
    pull(ctl) {
      if (seen.bytes >= total) return ctl.close();
      const n = Math.min(chunk, total - seen.bytes);
      seen.bytes += n;
      ctl.enqueue(new Uint8Array(n).fill(0x20));
    },
  });
  return { body, seen };
};

test("CIMD: an 8 MB body is cut at 16 KB, not fetched whole", async () => {
  const env = await setup();
  const { body, seen } = lazyBody(8 * 1024 * 1024);
  const r = await resolveClient(env, "https://big.example/c.json", {
    fetcher: async () => new Response(body, { status: 200 }),
  });
  assert.equal(r.error, "oauth.cimd_too_big");
  assert.ok(seen.bytes <= 16_384 + 4096 * 2, `${seen.bytes} bytes read`);
});

test("CIMD: the login screen writes nothing to the database without Allow — 250 foreign addresses give 0 rows; after the code there is one row", async () => {
  const env = await setup();
  const fetcher = async (url) =>
    new Response(
      JSON.stringify({ client_id: url, client_name: "X", redirect_uris: [CB], token_endpoint_auth_method: "none" }),
      { status: 200 },
    );
  for (let i = 0; i < 250; i++)
    assert.ok((await checkRedirect(env, `https://flood.example/c${i}`, CB, { fetcher })).client, String(i));
  const rows = async () =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_clients WHERE kind = 'cimd'").first()).n;
  assert.equal(await rows(), 0);
  const id = "https://flood.example/c0";
  const code = await issueCode(
    env,
    {
      client_id: id,
      redirect_uri: CB,
      code_challenge: await s256(VERIFIER),
      code_challenge_method: "S256",
      resource: RESOURCE,
      principal: OWNER_ID,
    },
    { fetcher },
  );
  assert.equal(code.status, 200, JSON.stringify(code.body));
  assert.equal(await rows(), 1);
  const t = await token(
    env,
    {
      grant_type: "authorization_code",
      code: code.body.code,
      client_id: id,
      redirect_uri: CB,
      code_verifier: VERIFIER,
      resource: RESOURCE,
    },
    {
      fetcher: async () => {
        throw new Error("from the cache");
      },
    },
  );
  assert.equal(t.status, 200, JSON.stringify(t.body));
});

test("CIMD: our own domain is not fetched, a foreign address's status is not named in the refusal", async () => {
  const env = await setup();
  const never = async () => {
    throw new Error("must not be fetched");
  };
  for (const own of ["https://daetotyoma.com/c.json", "https://go.daetotyoma.com/c.json", "https://DaEtoTyoma.com/x"])
    assert.ok((await resolveClient(env, own, { fetcher: never })).error, own);
  const r = await resolveClient(env, "https://app.example/c.json", {
    fetcher: async () => new Response("", { status: 403 }),
  });
  assert.ok(r.error);
  assert.doesNotMatch(r.error, /403/);
});

const pwOf = async (env, id) =>
  (await env.DB.prepare("SELECT pw FROM oauth_grants WHERE id = ?1").bind(id).first())?.pw;
const legacyPw = async (password) => tokenHash(`oauth:${password}`);

test("owner fingerprint: by the password epoch and the grant id — differs for two logins and is not the unsalted SHA-256", async () => {
  const env = await setup();
  await login(env);
  await login(env);
  const rows = (await env.DB.prepare("SELECT id, pw FROM oauth_grants WHERE principal = 'admin'").all()).results;
  assert.equal(rows.length, 2);
  for (const r of rows) assert.match(r.pw, /^p2:[0-9a-f]{64}$/, r.id);
  assert.notEqual(rows[0].pw, rows[1].pw, "the salt is the grant id");
  const epoch = await ownerEpoch(env.DASHBOARD_PASSWORD);
  assert.match(epoch, /^[0-9a-f]{64}$/);
  for (const r of rows)
    assert.equal(r.pw, await epochPw(epoch, r.id), "the worker's and the site's epochs are derived the same way");
  const legacy = await legacyPw(env.DASHBOARD_PASSWORD);
  assert.ok(!rows.some((r) => r.pw.includes(legacy)), "no unsalted SHA-256");
  assert.equal(
    (
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM oauth_grants WHERE pw IS NOT NULL AND principal != 'admin'",
      ).first()
    ).n,
    0,
    "roles have no fingerprint",
  );
});

test("old-style fingerprint: a live grant is not revoked but rewritten salted; with another password it is revoked", async () => {
  const env = await setup();
  const now = Date.now();
  const a = await login(env, { now });
  const ga = (await listGrants(env))[0].id;
  await env.DB.prepare("UPDATE oauth_grants SET pw = ?1 WHERE id = ?2")
    .bind(await legacyPw("pw-1"), ga)
    .run();
  assert.equal(
    (await whoisAccess(env, a.t.access_token, RESOURCE, { now })).status,
    200,
    "an old fingerprint with the right password lets in",
  );
  assert.match(await pwOf(env, ga), /^p2:/, "and is rewritten with the epoch fingerprint at once");
  assert.equal((await whoisAccess(env, a.t.access_token, RESOURCE, { now })).status, 200, "lets in after the rewrite");
  await env.DB.prepare("UPDATE oauth_grants SET pw = ?1 WHERE id = ?2")
    .bind(await legacyPw("pw-0"), ga)
    .run();
  assert.deepEqual(
    (await whoisAccess(env, a.t.access_token, RESOURCE, { now })).body,
    { error: "revoked" },
    "an old password's fingerprint revokes",
  );
  assert.equal(await pwOf(env, ga), null, "a revoked grant's fingerprint is erased");
});

test("cleanup rewrites old-style fingerprints of unused owner logins and erases them from revoked ones", async () => {
  const env = await setup();
  const now = Date.now();
  await login(env, { now });
  await login(env, { now });
  await login(env, { now });
  const ids = (await env.DB.prepare("SELECT id FROM oauth_grants ORDER BY id").all()).results.map((r) => r.id);
  await env.DB.prepare("UPDATE oauth_grants SET pw = ?1")
    .bind(await legacyPw("pw-1"))
    .run();
  await env.DB.prepare("UPDATE oauth_grants SET pw = ?1 WHERE id = ?2")
    .bind(await legacyPw("pw-0"), ids[1])
    .run();
  await env.DB.prepare("UPDATE oauth_grants SET revoked_at = ?1 WHERE id = ?2").bind(now, ids[2]).run();
  await purgeOAuth(env, { now });
  const rows = Object.fromEntries(
    (await env.DB.prepare("SELECT id, pw, revoked_at FROM oauth_grants").all()).results.map((r) => [r.id, r]),
  );
  assert.match(rows[ids[0]].pw, /^p2:/, "live with the right password: rewritten");
  assert.deepEqual([rows[ids[1]].pw, Boolean(rows[ids[1]].revoked_at)], [null, true], "with an old password: revoked");
  assert.equal(rows[ids[2]].pw, null, "revoked: erased");
  assert.equal(
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_grants WHERE pw IS NOT NULL AND pw NOT LIKE 'p2:%'").first())
      .n,
    0,
  );
});

test("owner epoch: a worker without the password checks a login by the epoch from the site; another epoch revokes, no epoch refuses without revoking", async () => {
  const env = await setup();
  const now = Date.now();
  const a = await login(env, { now });
  const id = (await listGrants(env))[0].id;
  const epoch = await ownerEpoch("pw-1");
  // the password left the worker: the check is only by the epoch the site sent
  delete env.DASHBOARD_PASSWORD;
  assert.equal(
    (await whoisAccess(env, a.t.access_token, RESOURCE, { now, epoch })).status,
    200,
    "the site's epoch lets in",
  );
  const blind = await whoisAccess(env, a.t.access_token, RESOURCE, { now });
  assert.equal(blind.status, 401, "without an epoch there is nothing to check: refused");
  assert.match(await pwOf(env, id), /^p2:/, "but the grant is not revoked and the fingerprint is in place");
  assert.equal(
    (await whoisAccess(env, a.t.access_token, RESOURCE, { now, epoch })).status,
    200,
    "with the epoch it lets in again",
  );
  // the password changed on the site — another epoch: the connection dies
  const changed = await whoisAccess(env, a.t.access_token, RESOURCE, { now, epoch: await ownerEpoch("pw-2") });
  assert.deepEqual(changed.body, { error: "revoked" });
  assert.equal(await pwOf(env, id), null, "a revoked grant's fingerprint is erased");
});

test("owner epoch: an old-style row (p1) is rewritten with the epoch fingerprint while the worker has the password", async () => {
  const env = await setup();
  const now = Date.now();
  const a = await login(env, { now });
  const id = (await listGrants(env))[0].id;
  await env.DB.prepare("UPDATE oauth_grants SET pw = ?1 WHERE id = ?2")
    .bind(await ownerPw(env, id), id)
    .run();
  assert.match(await pwOf(env, id), /^p1:/);
  assert.equal((await whoisAccess(env, a.t.access_token, RESOURCE, { now })).status, 200);
  assert.equal(
    await pwOf(env, id),
    await epochPw(await ownerEpoch("pw-1"), id),
    "rewritten with the epoch fingerprint",
  );
  // cleanup leaves such rows alone: without an epoch and a password there is nothing to check against, and they must not be killed
  delete env.DASHBOARD_PASSWORD;
  await purgeOAuth(env, { now });
  assert.match(await pwOf(env, id), /^p2:/, "cleanup without the password does not revoke the epoch fingerprint");
  assert.equal((await listGrants(env)).length, 1);
});

test("owner epoch: the header from the site reaches the check and the new login (HTTP)", async () => {
  const { OWNER_EPOCH_HEADER, epochOf, epochHeaders } = await import("../shared/oauth.mjs");
  assert.equal(epochOf("zz"), "", "not 64 hex: no epoch");
  assert.deepEqual(await epochHeaders(""), {}, "no header without the password");
  const headers = await epochHeaders("pw-1");
  assert.equal(headers[OWNER_EPOCH_HEADER], await ownerEpoch("pw-1"));
  const env = await setup();
  const now = Date.now();
  const a = await login(env, { now });
  delete env.DASHBOARD_PASSWORD; // the worker does not know the password
  const ask = (h) =>
    handleOAuth(
      new Request("https://go.daetotyoma.com/api/oauth/whois", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...h },
        body: JSON.stringify({ token: a.t.access_token, resource: RESOURCE }),
      }),
      env,
      new URL("https://go.daetotyoma.com/api/oauth/whois"),
      ["api", "oauth", "whois"],
    );
  assert.equal((await ask(headers)).status, 200, "with the epoch header: the owner");
  assert.equal((await ask({})).status, 401, "without the header: refused");
  assert.equal((await ask(headers)).status, 200, "and the grant stays live");
});

test("a role turned human loses its OAuth login: whois is revoked, refresh is refused", async () => {
  const env = await setup();
  const now = Date.now();
  const lead = await login(env, { principal: "site-lead", now });
  await env.DB.prepare("UPDATE team_roles SET kind = 'human' WHERE id = 'site-lead'").run();
  assert.deepEqual((await whoisAccess(env, lead.t.access_token, RESOURCE, { now })).body, { error: "revoked" });
  assert.equal(
    (
      await token(
        env,
        { grant_type: "refresh_token", refresh_token: lead.t.refresh_token, client_id: lead.c.client_id },
        { now },
      )
    ).status,
    400,
  );
});
