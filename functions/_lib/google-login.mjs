// Admin sign-in through Google: a button on the sign-in screen → Google → /admin/auth/google/callback → a session cookie
// (functions/_lib/session.mjs). Only addresses from ADMIN_GOOGLE_EMAILS are let in; the admin password works as before.
// OAuth 2.0 with PKCE S256 and a one-time state in a signed cookie; the return address is an exact string from SITE_URL, not from the
// Host header. The id_token comes straight from Google's token server over TLS in exchange for the code with the client secret
// (OpenID Connect Core 3.1.3.7: the signature need not be checked then); we check iss, aud, exp and email_verified. Setup for Tyoma —
// docs/ADMIN.md, «Вход через Google».
import { SITE_URL } from "../../shared/site.mjs";
import { randomToken, s256 } from "../../shared/oauth.mjs";
import { text, throttle, foreignForm, redirect } from "./html.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import {
  SESSION_COOKIE,
  SESSION_SECONDS,
  sign,
  unsign,
  allowedEmails,
  cookieValue,
  setCookie,
  decodeJson,
  googleReady,
} from "./session.mjs";

export const REDIRECT_URI = `${SITE_URL}/admin/auth/google/callback`;
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const STATE_COOKIE = "__Host-admin-google";
const STATE_SECONDS = 600;

const withCookies = (res, ...cookies) => {
  for (const c of cookies) res.headers.append("Set-Cookie", c);
  return res;
};
const clearState = () => setCookie(STATE_COOKIE, "", 0);

/** /admin/auth/* routes: google (start sign-in), google/callback (Google's answer), logout (POST, sign out). Anything else — null. */
export async function handleGoogleLogin(request, env, sub, deps = {}) {
  if (sub === "/auth/logout") {
    if (request.method !== "POST") return text("method", 405, { Allow: "POST" });
    const foreign = foreignForm(request, new URL(request.url));
    if (foreign) return text(t("shell.logoutRefused", { why: foreign }), 403);
    return withCookies(redirect("/admin/"), setCookie(SESSION_COOKIE, "", 0));
  }
  if (sub !== "/auth/google" && sub !== "/auth/google/callback") return null;
  if (request.method !== "GET") return text("method", 405, { Allow: "GET" });
  if (!googleReady(env)) return text(t("shell.googleOff"), 503);
  return sub === "/auth/google" ? start(env) : callback(request, env, deps.fetch || fetch);
}

async function start(env) {
  const state = randomToken(""),
    verifier = randomToken("", 48);
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid email",
    state,
    code_challenge: await s256(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  const saved = await sign(env.ADMIN_SESSION_KEY, {
    state,
    verifier,
    exp: Math.floor(Date.now() / 1000) + STATE_SECONDS,
  });
  return withCookies(redirect(`${AUTH_URL}?${q}`), setCookie(STATE_COOKIE, saved, STATE_SECONDS));
}

async function callback(request, env, fetcher) {
  const url = new URL(request.url);
  const saved = await unsign(env.ADMIN_SESSION_KEY, cookieValue(request, STATE_COOKIE));
  const state = url.searchParams.get("state") || "";
  if (!saved || saved.exp <= Date.now() / 1000 || !state || state !== saved.state)
    return withCookies(text(t("shell.googleStale"), 400), clearState());
  const code = url.searchParams.get("code");
  if (!code) return withCookies(text(t("shell.googleNoCode"), 400), clearState());
  const claims = await exchange(env, code, saved.verifier, fetcher);
  if (!claims) return withCookies(text(t("shell.googleUnconfirmed"), 502), clearState());
  const email = acceptedEmail(env, claims);
  if (!email) {
    console.log("admin: вход через Google отклонён — аккаунта нет в списке или адрес не подтверждён");
    const refused = await throttle(
      env,
      request,
      () => false,
      () => text(t("shell.googleClosed"), 403),
      () => true,
    );
    return withCookies(refused, clearState());
  }
  const session = await sign(env.ADMIN_SESSION_KEY, {
    sub: String(claims.sub || ""),
    email,
    exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS,
  });
  return withCookies(redirect("/admin/"), clearState(), setCookie(SESSION_COOKIE, session, SESSION_SECONDS));
}

/** Code → id_token claims; Google did not answer properly — undefined. */
async function exchange(env, code, verifier, fetcher) {
  const body = new URLSearchParams({
    code,
    code_verifier: verifier,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: REDIRECT_URI,
    grant_type: "authorization_code",
  });
  const res = await fetcher(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  const payload = String(data?.id_token || "").split(".")[1];
  if (!payload) return undefined;
  try {
    return decodeJson(payload);
  } catch {
    return undefined;
  }
}

/** The address from the id_token if it is allowed: issued by Google, to us, not expired, verified and in Tyoma's list. */
export function acceptedEmail(env, claims, now = Date.now()) {
  const email = String(claims?.email || "").toLowerCase();
  const ok =
    ISSUERS.includes(claims?.iss) &&
    claims?.aud === env.GOOGLE_CLIENT_ID &&
    Number(claims?.exp) > now / 1000 &&
    claims?.email_verified === true &&
    allowedEmails(env).includes(email);
  return ok ? email : undefined;
}
