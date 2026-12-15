// OAuth sign-in to the site's MCP: the authorization server HTTP on daetotyoma.com — metadata (/.well-known/*), client registration,
// the sign-in screen, issuing and revoking tokens (/oauth/*). Data (clients, codes, connections) are in the go worker's D1
// (workers/go/src/oauth.mjs, /api/oauth/* under the admin password), shared rules — shared/oauth.mjs. Sign-in is only Tyoma with the
// admin password; on the sign-in screen he chooses on whose behalf the client works: himself (owner, all commands) or a hired role
// (its rights). Details — docs/MCP.md («Доступ»), docs/SECURITY.md (MCP).
import {
  STYLE_LINK,
  esc,
  safeEqual,
  throttle,
  authorized,
  foreignForm,
  text,
  call,
  goUrl,
  LOCK_ERROR,
} from "./html.mjs";
import {
  endpoints,
  canonicalResource,
  resourceMetadata,
  authServerMetadata,
  CHALLENGE_RE,
  AGENT_KINDS,
  epochHeaders,
} from "../../shared/oauth.mjs";
import { overRate } from "../../shared/rate.mjs";
import { t, htmlLang } from "../../shared/phrases/admin.mjs";

export const REGISTER_PER_MINUTE = 10;
export const AUTHORIZE_PER_MINUTE = 30; // the sign-in screen is open without a password and fetches a foreign address for CIMD: the rate is limited before calling the worker
const OWNER = "admin";
const KIND_NAMES = {
  ceo: "oauth.kindCeo",
  lead: "oauth.kindLead",
  worker: "oauth.kindWorker",
  controller: "oauth.kindController",
};
/** A kind of role in words (the language now); one the screen does not know is shown as it came. */
const kindName = (kind) => (Object.hasOwn(KIND_NAMES, kind) ? t(KIND_NAMES[kind]) : kind);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};
export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...CORS,
      ...headers,
    },
  });
const oauthError = (status, error, error_description, headers) => json({ error, error_description }, status, headers);
/** A go worker answer that cannot be passed to the client as is (worker unavailable, site and worker passwords differ, brute-force lock). */
const goDown = (r) =>
  !r ||
  !r.status ||
  r.status >= 500 ||
  !r.data ||
  (r.status === 401 && r.data.error === "unauthorized" && !r.data.error_description) ||
  (r.status === 429 && r.data.error === LOCK_ERROR);
const unavailable = () => oauthError(503, "temporarily_unavailable", t("oauth.unavailable"));
/** The reason go gives in error_description is a refusal with a code; call() has put its phrase there as a line (RFC 6749)
 *  and its code alongside in error_description_code (shared/phrases/refusals.mjs → spoken). A client of OAuth gets the
 *  line and only the fields of the RFC. */
const forClient = (d) => {
  if (!d || typeof d !== "object" || !("error_description_code" in d)) return d;
  const { error_description_code: _code, ...rfc } = d;
  return rfc;
};

/** A go worker call under the admin password (like /api/team/whois for MCP). */
export const goCaller = (env) => (path, init) => call(env, `${goUrl(env)}${path}`, init);
const post = (callGo, path, body, headers = {}) =>
  callGo(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

// ---------- metadata ----------

/** GET /.well-known/oauth-protected-resource[/mcp] and /.well-known/oauth-authorization-server; anything else — further on (build static). */
export function wellKnown(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  let doc = null;
  if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")
    doc = resourceMetadata(url.origin);
  if (path === "/.well-known/oauth-authorization-server") doc = authServerMetadata(url.origin);
  if (!doc) return null;
  if (request.method !== "GET" && request.method !== "HEAD")
    return json({ error: "method" }, 405, { Allow: "GET, OPTIONS" });
  return json(doc, 200, { "Cache-Control": "public, max-age=3600" });
}

// ---------- /oauth/* ----------

/** /oauth/* routes: register, authorize (GET — the sign-in screen, POST — the decision), token, revoke. deps.callGo — for tests. */
export async function handleOAuthHttp(request, env, deps = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const callGo = deps.callGo || goCaller(env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (path === "/oauth/register")
    return request.method === "POST"
      ? registerClient(request, callGo)
      : json({ error: "method" }, 405, { Allow: "POST" });
  if (path === "/oauth/authorize") {
    if (
      (request.method === "GET" || request.method === "POST") &&
      (await overRate(request, "oauth-auth", AUTHORIZE_PER_MINUTE))
    )
      return errorPage(t("oauth.tooManyLogins"), 429, {
        "Retry-After": "60",
      });
    if (request.method === "GET") return authorizeGet(url, url.searchParams, callGo, await authorized(env, request));
    if (request.method === "POST") return authorizePost(request, env, url, callGo);
    return text("method", 405, { Allow: "GET, POST" });
  }
  if (path === "/oauth/token")
    return request.method === "POST"
      ? tokenEndpoint(request, url, callGo, env)
      : json({ error: "method" }, 405, { Allow: "POST" });
  if (path === "/oauth/revoke")
    return request.method === "POST"
      ? revokeEndpoint(request, callGo)
      : json({ error: "method" }, 405, { Allow: "POST" });
  return text("not found", 404);
}

async function registerClient(request, callGo) {
  if (await overRate(request, "oauth-reg", REGISTER_PER_MINUTE))
    return oauthError(429, "temporarily_unavailable", t("oauth.tooManyRegistrations"), { "Retry-After": "60" });
  const meta = await request.json().catch(() => null);
  if (!meta || typeof meta !== "object") return oauthError(400, "invalid_client_metadata", t("oauth.badMetadata"));
  const r = await post(callGo, "/api/oauth/register", meta);
  return goDown(r) ? unavailable() : json(forClient(r.data), r.status);
}

/** Form body or JSON (some clients send /token as JSON). */
async function formOf(request) {
  const type = request.headers.get("content-type") || "";
  if (/json/i.test(type)) {
    const j = await request.json().catch(() => null);
    return j && typeof j === "object"
      ? Object.fromEntries(Object.entries(j).map(([k, v]) => [k, v == null ? "" : String(v)]))
      : {};
  }
  const f = await request.formData().catch(() => null);
  return f ? Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v)])) : {};
}
/** client_secret_basic: Authorization: Basic base64(urlencode(id):urlencode(secret)) (RFC 6749, 2.3.1). */
function basicClient(request) {
  const m = (request.headers.get("authorization") || "").match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  try {
    const raw = new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
    const i = raw.indexOf(":");
    if (i < 0) return null;
    const dec = (s) => decodeURIComponent(s.replace(/\+/g, " "));
    return { client_id: dec(raw.slice(0, i)), client_secret: dec(raw.slice(i + 1)) };
  } catch {
    return null;
  }
}

async function tokenEndpoint(request, url, callGo, env) {
  const f = await formOf(request);
  const basic = basicClient(request);
  if (basic && f.client_id && f.client_id !== basic.client_id)
    return oauthError(400, "invalid_request", t("oauth.clientIdMismatch"));
  let resource = "";
  if (f.resource) {
    resource = canonicalResource(f.resource, url.origin);
    if (!resource) return oauthError(400, "invalid_target", t("oauth.badResource"));
  }
  const r = await post(
    callGo,
    "/api/oauth/token",
    {
      grant_type: f.grant_type,
      code: f.code,
      redirect_uri: f.redirect_uri,
      code_verifier: f.code_verifier,
      refresh_token: f.refresh_token,
      client_id: basic?.client_id || f.client_id,
      client_secret: basic?.client_secret || f.client_secret,
      resource,
    },
    // the owner epoch: go checks that the password has not changed since the login, without knowing the password
    await epochHeaders(env?.DASHBOARD_PASSWORD),
  );
  if (goDown(r)) return unavailable();
  return json(
    forClient(r.data),
    r.status,
    r.status === 401 && basic ? { "WWW-Authenticate": 'Basic realm="daetotyoma-oauth"' } : {},
  );
}

async function revokeEndpoint(request, callGo) {
  const f = await formOf(request);
  if (!f.token) return oauthError(400, "invalid_request", t("oauth.noToken"));
  const r = await post(callGo, "/api/oauth/revoke", { token: f.token });
  return goDown(r)
    ? unavailable()
    : new Response(null, { status: 200, headers: { "Cache-Control": "no-store", ...CORS } });
}

// ---------- sign-in screen ----------

const PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
];
const pick = (src) =>
  Object.fromEntries(
    PARAMS.map((k) => [k, String((typeof src.get === "function" ? src.get(k) : src[k]) ?? "").slice(0, 2048)]),
  );

/** Where to return the answer: redirect_uri + code|error + state + iss (RFC 9207). */
function back(p, issuer, fields) {
  const u = new URL(p.redirect_uri);
  for (const [k, v] of Object.entries({ ...fields, ...(p.state ? { state: p.state } : {}), iss: issuer }))
    u.searchParams.set(k, v);
  return new Response(null, {
    status: 303,
    headers: { Location: u.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

/** The client and the return address are checked at the go worker. No redirects before this check: a refusal is a page. */
async function checkClient(p, callGo) {
  if (!p.client_id || !p.redirect_uri) return { error: t("oauth.noClient") };
  const r = await post(callGo, "/api/oauth/client", { client_id: p.client_id, redirect_uri: p.redirect_uri });
  if (goDown(r)) return { error: t("oauth.unavailablePage"), down: true };
  return r.ok && r.data?.client ? { client: r.data.client } : { error: r.data?.error || t("oauth.clientNotFound") };
}

/** The other fields after a checked return address: an error goes to the client by redirect (RFC 6749, 4.1.2.1). */
function paramProblem(p, origin) {
  if (p.response_type !== "code") return ["unsupported_response_type", t("oauth.codeOnly")];
  if (p.code_challenge_method !== "S256" || !CHALLENGE_RE.test(p.code_challenge))
    return ["invalid_request", t("oauth.needPkce")];
  if (!canonicalResource(p.resource, origin)) return ["invalid_target", t("oauth.badResource")];
  if (p.scope && !p.scope.split(/\s+/).every((s) => s === "mcp" || s === ""))
    return ["invalid_scope", t("oauth.scopeOnly")];
  return null;
}

async function authorizeGet(url, q, callGo, signedIn) {
  const p = pick(q);
  const c = await checkClient(p, callGo);
  if (c.error) return errorPage(c.error, c.down ? 503 : 400);
  const bad = paramProblem(p, url.origin);
  if (bad) return back(p, url.origin, { error: bad[0], error_description: bad[1] });
  return consentPage({ p, client: c.client, roles: await agentRoles(callGo), origin: url.origin, signedIn });
}

async function authorizePost(request, env, url, callGo) {
  const foreign = foreignForm(request, url);
  if (foreign) return text(t("oauth.foreign", { reason: foreign }), 403);
  const f = await request.formData().catch(() => null);
  if (!f) return errorPage(t("oauth.badForm"), 400);
  const p = pick(f);
  const c = await checkClient(p, callGo);
  if (c.error) return errorPage(c.error, c.down ? 503 : 400);
  const bad = paramProblem(p, url.origin);
  if (bad) return back(p, url.origin, { error: bad[0], error_description: bad[1] });
  if (f.get("action") !== "allow")
    return back(p, url.origin, { error: "access_denied", error_description: t("oauth.denied") });
  const principal = String(f.get("principal") || OWNER).toLowerCase();
  const password = String(f.get("password") || "");
  // The password in the form, or an admin sign-in (Google cookie, the same authorized() as /admin). An owner token only by password:
  // otherwise a foreign /oauth/authorize link with an open session would grant owner rights in one click.
  const owner = principal === OWNER;
  const blocked = await throttle(
    env,
    request,
    async () =>
      (!!env.DASHBOARD_PASSWORD && safeEqual(password, env.DASHBOARD_PASSWORD)) || (!owner && authorized(env, request)),
    async () =>
      consentPage({
        p,
        client: c.client,
        roles: await agentRoles(callGo),
        origin: url.origin,
        principal,
        signedIn: await authorized(env, request),
        error: !env.DASHBOARD_PASSWORD
          ? t("oauth.noPassword")
          : owner && !password
            ? t("oauth.ownerNeedsPassword")
            : t("oauth.wrongPassword"),
        status: 401,
      }),
    () => true,
  );
  if (blocked) return blocked;
  const r = await post(callGo, "/api/oauth/code", {
    client_id: p.client_id,
    redirect_uri: p.redirect_uri,
    code_challenge: p.code_challenge,
    code_challenge_method: p.code_challenge_method,
    resource: canonicalResource(p.resource, url.origin),
    principal,
  });
  if (goDown(r)) return errorPage(t("oauth.unavailablePage"), 503);
  if (!r.ok || !r.data?.code)
    return consentPage({
      p,
      client: c.client,
      roles: await agentRoles(callGo),
      origin: url.origin,
      principal,
      error: r.data?.error_description || t("oauth.noCode"),
      status: 400,
    });
  return back(p, url.origin, { code: r.data.code });
}

/** Agent roles for «on behalf of»: hired and paused (pause — read only). The list did not come — «myself» remains. */
async function agentRoles(callGo) {
  const r = await callGo("/api/team?days=1").catch(() => null);
  const roles = r?.ok ? r.data?.roles || [] : [];
  return roles
    .filter((x) => AGENT_KINDS.includes(x.kind) && ["active", "paused"].includes(x.state))
    .map((x) => ({
      id: x.id,
      name: x.name,
      kind: x.kind,
      dept: x.dept_name || x.dept || "",
      paused: x.state === "paused",
    }));
}

/** The sign-in screen document: no scripts and no admin menu, cannot be framed, the form posts to itself and to the return address
 *  (otherwise the browser would not allow the redirect after the form by form-action). */
function doc(title, body, { status = 200, formTarget = null, headers = {} } = {}) {
  const csp = `default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; form-action 'self'${formTarget ? ` ${formTarget}` : ""}; frame-ancestors 'none'; base-uri 'none'`;
  const html = `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} — daetotyoma.com</title>${STYLE_LINK}</head>
<body><header class="top"><span class="brand">${t("oauth.brand")}<i>_</i></span></header><main class="oauth">${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": csp,
      ...headers,
    },
  });
}
function errorPage(reason, status, headers) {
  return doc(
    t("oauth.notStarted"),
    `<h1>${t("oauth.notStarted")}</h1><p class="msg err">${esc(reason)}</p><p class="muted">${t("oauth.restartHtml")}</p>`,
    { status, headers },
  );
}
/** The source for form-action: the https/http origin of the return address or the app scheme (cursor:). */
function formTargetOf(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : u.protocol;
  } catch {
    return null;
  }
}

/** Sign-in screen: who asks (the name as the client says it), where the code returns, on whose behalf, the admin password. */
export function consentPage({
  p,
  client,
  roles = [],
  origin,
  principal = OWNER,
  error = "",
  status = 200,
  signedIn = false,
}) {
  const hidden = PARAMS.map((k) => `<input type="hidden" name="${k}" value="${esc(p[k])}">`).join("");
  const opt = (v, label, on) => `<option value="${esc(v)}"${on ? " selected" : ""}>${esc(label)}</option>`;
  const options = [
    opt(OWNER, t("oauth.owner"), principal === OWNER),
    ...roles.map((r) =>
      opt(
        r.id,
        `${r.name} — ${kindName(r.kind)}${r.dept ? `, ${r.dept}` : ""}${r.paused ? ` ${t("oauth.pausedReadOnly")}` : ""}`,
        principal === r.id,
      ),
    ),
  ].join("");
  const body = `<h1>${t("oauth.connect")}</h1>
<div class="card"><p class="who">${t("oauth.appNameHtml", { name: esc(client.name) })}${client.kind === "cimd" ? ` (${esc(client.id)})` : ""}</p>
<p class="who">${t("oauth.redirectTo")}</p><p class="host">${esc(client.redirect_host)}</p>
<p class="muted">${t("oauth.allowOnly", { resource: esc(endpoints(origin).resource) })}</p></div>
${error ? `<p class="msg err" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize">${hidden}
<label>${t("oauth.principal")}<select name="principal">${options}</select></label>
<ul><li>${t("oauth.ownerRights")}</li><li>${t("oauth.roleRights")}</li><li>${t("oauth.disconnect")}</li></ul>
${signedIn ? `<label>${t("oauth.passwordOwnerOnly")}<input type="password" name="password" autocomplete="current-password"></label>` : `<label>${t("oauth.password")}<input type="password" name="password" autocomplete="current-password" required></label>`}
<div class="acts"><button type="submit" name="action" value="allow">${t("oauth.allow")}</button><button type="submit" class="light" name="action" value="deny" formnovalidate>${t("oauth.deny")}</button></div>
</form>`;
  return doc(t("oauth.consentTitle"), body, { status, formTarget: formTargetOf(p.redirect_uri) });
}
