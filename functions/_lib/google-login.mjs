// Вход в админку через Google (задача №332, просьба Тёмы №277): кнопка на экране входа → Google → /admin/auth/google/callback →
// cookie сессии (functions/_lib/session.mjs). Пускает только адреса из ADMIN_GOOGLE_EMAILS; пароль админки работает как раньше.
// OAuth 2.0 с PKCE S256 и одноразовым state в подписанной cookie; адрес возврата — точная строка от SITE_URL, не из заголовка Host.
// id_token приходит прямо с токен-сервера Google по TLS в обмен на код с секретом клиента (OpenID Connect Core 3.1.3.7: подпись
// тогда можно не сверять), проверяем iss, aud, exp и email_verified. Настройка для Тёмы — docs/ADMIN.md, «Вход через Google».
import { SITE_URL } from "../../shared/site.mjs";
import { text, throttle, foreignForm, redirect } from "./html.mjs";
import { SESSION_COOKIE, SESSION_SECONDS, sign, unsign, allowedEmails, cookieValue, setCookie, decodeJson, googleReady } from "./session.mjs";

export const REDIRECT_URI = `${SITE_URL}/admin/auth/google/callback`;
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const STATE_COOKIE = "__Host-admin-google";
const STATE_SECONDS = 600;

const random = (bytes = 32) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function challenge(verifier) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const withCookies = (res, ...cookies) => { for (const c of cookies) res.headers.append("Set-Cookie", c); return res; };
const clearState = () => setCookie(STATE_COOKIE, "", 0);

/** Маршруты /admin/auth/*: google (начать вход), google/callback (ответ Google), logout (POST, выход). Иное — null. */
export async function handleGoogleLogin(request, env, sub, deps = {}) {
  if (sub === "/auth/logout") {
    if (request.method !== "POST") return text("method", 405, { Allow: "POST" });
    const foreign = foreignForm(request, new URL(request.url));
    if (foreign) return text(`Выход не принят: ${foreign}.`, 403);
    return withCookies(redirect("/admin/"), setCookie(SESSION_COOKIE, "", 0));
  }
  if (sub !== "/auth/google" && sub !== "/auth/google/callback") return null;
  if (request.method !== "GET") return text("method", 405, { Allow: "GET" });
  if (!googleReady(env)) return text("Вход через Google на сайте не настроен: войдите паролем админки.", 503);
  return sub === "/auth/google" ? start(env) : callback(request, env, deps.fetch || fetch);
}

async function start(env) {
  const state = random(), verifier = random(48);
  const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: "code", scope: "openid email", state, code_challenge: await challenge(verifier), code_challenge_method: "S256", prompt: "select_account" });
  const saved = await sign(env.ADMIN_SESSION_KEY, { state, verifier, exp: Math.floor(Date.now() / 1000) + STATE_SECONDS });
  return withCookies(redirect(`${AUTH_URL}?${q}`), setCookie(STATE_COOKIE, saved, STATE_SECONDS));
}

async function callback(request, env, fetcher) {
  const url = new URL(request.url);
  const saved = await unsign(env.ADMIN_SESSION_KEY, cookieValue(request, STATE_COOKIE));
  const state = url.searchParams.get("state") || "";
  if (!saved || saved.exp <= Date.now() / 1000 || !state || state !== saved.state) return withCookies(text("Вход не начат или устарел: откройте /admin/ и нажмите «Войти через Google» ещё раз.", 400), clearState());
  const code = url.searchParams.get("code");
  if (!code) return withCookies(text("Google не выдал код входа: вход отменён.", 400), clearState());
  const claims = await exchange(env, code, saved.verifier, fetcher);
  if (!claims) return withCookies(text("Google не подтвердил вход, попробуйте ещё раз через минуту.", 502), clearState());
  const email = acceptedEmail(env, claims);
  if (!email) {
    console.log("admin: вход через Google отклонён — аккаунта нет в списке или адрес не подтверждён");
    const refused = await throttle(env, request, () => false, () => text("Этому аккаунту вход в админку закрыт.", 403), () => true);
    return withCookies(refused, clearState());
  }
  const session = await sign(env.ADMIN_SESSION_KEY, { sub: String(claims.sub || ""), email, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS });
  return withCookies(redirect("/admin/"), clearState(), setCookie(SESSION_COOKIE, session, SESSION_SECONDS));
}

/** Код → утверждения id_token; Google не ответил как надо — undefined. */
async function exchange(env, code, verifier, fetcher) {
  const body = new URLSearchParams({ code, code_verifier: verifier, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: REDIRECT_URI, grant_type: "authorization_code" });
  const res = await fetcher(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  const payload = String(data?.id_token || "").split(".")[1];
  if (!payload) return undefined;
  try { return decodeJson(payload); } catch { return undefined; }
}

/** Адрес из id_token, если его пускают: выдал Google, нам, не просрочен, подтверждён и есть в списке Тёмы. */
export function acceptedEmail(env, claims, now = Date.now()) {
  const email = String(claims?.email || "").toLowerCase();
  const ok = ISSUERS.includes(claims?.iss) && claims?.aud === env.GOOGLE_CLIENT_ID && Number(claims?.exp) > now / 1000
    && claims?.email_verified === true && allowedEmails(env).includes(email);
  return ok ? email : undefined;
}
