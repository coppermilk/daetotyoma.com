// Admin sign-in with Google: a session cookie with HMAC, state + PKCE, an address list, the password works as before.
// Run: npm test.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { REDIRECT_URI, acceptedEmail, handleGoogleLogin } from "../functions/_lib/google-login.mjs";
import { SESSION_COOKIE, sign, unsign, readSession, allowedEmails } from "../functions/_lib/session.mjs";
import { authorized, gate } from "../functions/_lib/html.mjs";
import { VERIFIER_RE } from "../shared/oauth.mjs";
import { t } from "../shared/phrases/admin.mjs";

const PASSWORD = "p".repeat(24);
const KEY = "k".repeat(64);
const ME = "tema@example.com";
const kv = () => {
  const m = new Map();
  return {
    get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null),
    put: async (k, v) => {
      m.set(k, v);
    },
  };
};
const env = (extra = {}) => ({
  DASHBOARD_PASSWORD: PASSWORD,
  GOOGLE_CLIENT_ID: "cid.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "csecret",
  ADMIN_SESSION_KEY: KEY,
  ADMIN_GOOGLE_EMAILS: `${ME}, second@example.com`,
  ADMIN_KV: kv(),
  ...extra,
});
const now = () => Math.floor(Date.now() / 1000);
const req = (path, headers = {}, init = {}) => new Request(`https://daetotyoma.com${path}`, { headers, ...init });
const withCookie = (path, cookie) => req(path, { cookie });
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (claims) => `${b64url({ alg: "RS256" })}.${b64url(claims)}.sig`;
const claims = (over = {}) => ({
  iss: "https://accounts.google.com",
  aud: "cid.apps.googleusercontent.com",
  sub: "1234",
  email: ME,
  email_verified: true,
  exp: now() + 300,
  ...over,
});
const cookiesOf = (res) => res.headers.getSetCookie();

/** Start the sign-in and return state, the verifier cookie and the Google address. */
async function begin(e) {
  const res = await handleGoogleLogin(req("/admin/auth/google"), e, "/auth/google");
  const loc = new URL(res.headers.get("location"));
  const cookie = cookiesOf(res).find((c) => c.startsWith("__Host-admin-google="));
  return { res, loc, state: loc.searchParams.get("state"), cookie: cookie.split(";")[0] };
}
/** Google's answer to the code: the token server is replaced. */
const googleSays = (c) => async (url, init) => {
  assert.equal(url, "https://oauth2.googleapis.com/token");
  assert.equal(new URLSearchParams(init.body).get("redirect_uri"), REDIRECT_URI);
  assert.ok(new URLSearchParams(init.body).get("code_verifier"), "PKCE: the verifier goes into the exchange");
  return new Response(JSON.stringify({ id_token: idToken(c) }), { headers: { "Content-Type": "application/json" } });
};
const finish = (e, state, cookie, c = claims()) =>
  handleGoogleLogin(
    req(`/admin/auth/google/callback?code=abc&state=${state}`, { cookie }),
    e,
    "/auth/google/callback",
    { fetch: googleSays(c) },
  );

test("sign-in start: PKCE S256, the exact return address, state in a signed __Host- cookie (Secure, HttpOnly, Lax)", async () => {
  const { res, loc, cookie } = await begin(env());
  assert.equal(res.status, 303);
  assert.equal(loc.origin + loc.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(loc.searchParams.get("redirect_uri"), "https://daetotyoma.com/admin/auth/google/callback");
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
  assert.match(loc.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(loc.searchParams.get("scope"), "openid email");
  const raw = cookiesOf(res)[0];
  for (const flag of ["Path=/", "Secure", "HttpOnly", "SameSite=Lax"])
    assert.ok(raw.includes(flag), `cookie state: ${flag}`);
  assert.ok(cookie.length > 40);
});

test("own account: a 12-hour session cookie, with it the gate lets in without a password", async () => {
  const e = env();
  const { state, cookie } = await begin(e);
  const res = await finish(e, state, cookie);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/admin/");
  const session = cookiesOf(res).find((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.includes("Max-Age=0"));
  assert.ok(session.includes("Max-Age=43200") && session.includes("HttpOnly") && session.includes("Secure"));
  assert.ok(
    cookiesOf(res).some((c) => c.startsWith("__Host-admin-google=;") && c.includes("Max-Age=0")),
    "state is one-time: the cookie is cleared",
  );
  const value = session.split(";")[0];
  assert.equal(await gate(e, withCookie("/admin/", value)), null);
  assert.equal(
    await authorized(e, withCookie("/oauth/authorize", value)),
    true,
    "the same check for the MCP sign-in screen",
  );
});

test("a foreign account, an unverified email, a foreign aud — 403 without a session cookie", async () => {
  for (const c of [
    claims({ email: "stranger@example.com" }),
    claims({ email_verified: false }),
    claims({ email_verified: "true" }),
    claims({ aud: "other" }),
    claims({ iss: "https://evil.example" }),
    claims({ exp: now() - 1 }),
  ]) {
    const e = env();
    const { state, cookie } = await begin(e);
    const res = await finish(e, state, cookie, c);
    assert.equal(res.status, 403, JSON.stringify(c));
    assert.ok(!cookiesOf(res).some((x) => x.startsWith(`${SESSION_COOKIE}=`)));
    assert.doesNotMatch(await res.text(), /stranger|example/, "the refusal has no details");
  }
});

test("state mismatch, no state cookie or a forged one — 400, no call to Google", async () => {
  const e = env();
  const { state, cookie } = await begin(e);
  const never = async () => {
    throw new Error("the code exchange must not start");
  };
  const hit = (q, c) =>
    handleGoogleLogin(req(`/admin/auth/google/callback?${q}`, c ? { cookie: c } : {}), e, "/auth/google/callback", {
      fetch: never,
    });
  assert.equal((await hit(`code=abc&state=${state}x`, cookie)).status, 400);
  assert.equal((await hit(`code=abc&state=${state}`)).status, 400);
  const mid = cookie.length - 10;
  const flipped = cookie.slice(0, mid) + (cookie[mid] === "A" ? "B" : "A") + cookie.slice(mid + 1);
  assert.equal((await hit(`code=abc&state=${state}`, flipped)).status, 400);
  assert.equal((await hit(`code=abc`, cookie)).status, 400);
});

test("a forged, expired or foreign-key-signed cookie — 401; an address removed from the list ends the session", async () => {
  const e = env();
  const good = `${SESSION_COOKIE}=${await sign(KEY, { sub: "1", email: ME, exp: now() + 600 })}`;
  assert.equal(await gate(e, withCookie("/admin/", good)), null);
  const forged = `${SESSION_COOKIE}=${await sign("other-key", { sub: "1", email: ME, exp: now() + 600 })}`;
  const expired = `${SESSION_COOKIE}=${await sign(KEY, { sub: "1", email: ME, exp: now() - 1 })}`;
  const tooLong = `${SESSION_COOKIE}=${await sign(KEY, { sub: "1", email: ME, exp: now() + 13 * 3600 })}`;
  const tampered = good.replace(
    /\.([A-Za-z0-9_-]+)\./,
    (m, body) =>
      `.${Buffer.from(JSON.stringify({ sub: "1", email: "x@y.z", exp: now() + 600 })).toString("base64url")}.`,
  );
  for (const c of [forged, expired, tooLong, tampered, `${SESSION_COOKIE}=garbage`])
    assert.equal((await gate(e, withCookie("/admin/", c))).status, 401, c);
  assert.equal(
    (await gate(env({ ADMIN_GOOGLE_EMAILS: "second@example.com" }), withCookie("/admin/", good))).status,
    401,
  );
  assert.equal(
    await readSession(env({ ADMIN_SESSION_KEY: "" }), withCookie("/admin/", good)),
    undefined,
    "no key — no sessions",
  );
});

test("the password works as before; the refusal screen has a Google button and no scripts", async () => {
  const e = env();
  const basic = { authorization: `Basic ${Buffer.from(`tema:${PASSWORD}`).toString("base64")}` };
  assert.equal(await gate(e, req("/admin/", basic)), null);
  const denied = await gate(e, req("/admin/"));
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get("www-authenticate"), /^Basic /, "the browser still asks for the password");
  const html = await denied.text();
  assert.ok(html.includes('href="/admin/auth/google"') && html.includes(t("shell.loginGoogle")));
  assert.doesNotMatch(html, /<script/);
  const plain = await gate({ DASHBOARD_PASSWORD: PASSWORD, ADMIN_KV: kv() }, req("/admin/"));
  assert.equal(plain.status, 401);
  assert.doesNotMatch(await plain.text(), /Google/, "Google not set up — no button");
});

test("sign-in not set up — 503; sign-out is only a POST from our own page and clears the cookie", async () => {
  const off = await handleGoogleLogin(req("/admin/auth/google"), { DASHBOARD_PASSWORD: PASSWORD }, "/auth/google");
  assert.equal(off.status, 503);
  assert.equal((await handleGoogleLogin(req("/admin/auth/logout"), env(), "/auth/logout")).status, 405);
  const foreign = await handleGoogleLogin(
    req("/admin/auth/logout", { "sec-fetch-site": "cross-site" }, { method: "POST" }),
    env(),
    "/auth/logout",
  );
  assert.equal(foreign.status, 403);
  const out = await handleGoogleLogin(
    req("/admin/auth/logout", { "sec-fetch-site": "same-origin" }, { method: "POST" }),
    env(),
    "/auth/logout",
  );
  assert.equal(out.status, 303);
  assert.ok(cookiesOf(out).some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && c.includes("Max-Age=0")));
  assert.equal(
    await handleGoogleLogin(req("/admin/overview/"), env(), "/overview"),
    null,
    "other addresses go on to the password",
  );
});

test("address list: exact, lowercase, masks do not work", () => {
  assert.deepEqual(allowedEmails({ ADMIN_GOOGLE_EMAILS: " Tema@Example.com ,*@example.com; bad, b@c.d" }), [
    "tema@example.com",
    "b@c.d",
  ]);
  const e = env();
  assert.equal(acceptedEmail(e, claims({ email: "TEMA@example.com" })), ME);
  assert.equal(acceptedEmail(e, claims({ email: "tema@example.com.evil" })), undefined);
});

test("admin router: /admin/auth/google is open before the password", async () => {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const res = await onRequest({ request: req("/admin/auth/google"), env: env() });
  assert.equal(res.status, 303);
  assert.match(res.headers.get("location"), /^https:\/\/accounts\.google\.com\//);
});

test("the signature only in canonical form: the padding low bits of the last base64url character give no second valid cookie", async () => {
  const value = await sign(KEY, { sub: "1", email: ME, exp: now() + 600 });
  assert.ok(await unsign(KEY, value));
  // 32 bytes of HMAC = 43 characters; the last character's 2 low bits are padding: a neighbouring character decodes to the same bytes
  const last = value.at(-1);
  const twin =
    value.slice(0, -1) +
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".indexOf(last) ^ 1
    ];
  assert.equal(await unsign(KEY, twin), undefined);
});

test("state and the PKCE verifier come from the shared randomToken generator (shared/oauth.mjs), the sign-in has no generator of its own", async () => {
  const src = readFileSync(new URL("../functions/_lib/google-login.mjs", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*\brandomToken\b[^}]*\} from "\.\.\/\.\.\/shared\/oauth\.mjs"/);
  assert.doesNotMatch(src, /getRandomValues/, "only randomToken takes random bytes");
  const e = env();
  const { state, cookie } = await begin(e);
  const saved = await unsign(KEY, decodeURIComponent(cookie.split("=").slice(1).join("=")));
  assert.match(state, /^[A-Za-z0-9_-]{43}$/, "state: 32 bytes of base64url without a prefix");
  assert.match(saved.verifier, VERIFIER_RE, "the verifier passes RFC 7636");
  assert.equal(saved.verifier.length, 64, "verifier: 48 bytes");
  assert.notEqual((await begin(e)).state, state, "every sign-in gets a new state");
});
