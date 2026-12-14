// Вход через OAuth в MCP сайта (решение Тёмы 28.11.2026): HTTP сервера авторизации на daetotyoma.com — метаданные (/.well-known/*),
// регистрация клиента, экран входа, выдача и отзыв токенов (/oauth/*). Данные (клиенты, коды, подключения) — в D1 воркера go
// (workers/go/src/oauth.mjs, /api/oauth/* под паролем админки), общие правила — shared/oauth.mjs. Вход — только Тёма паролем админки;
// на экране входа он выбирает, от чьего имени работает клиент: сам (владелец, все команды) или нанятая роль (её права).
// Подробно — docs/MCP.md («Доступ»), docs/SECURITY.md (MCP).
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

export const REGISTER_PER_MINUTE = 10;
export const AUTHORIZE_PER_MINUTE = 30; // экран входа открыт без пароля и для CIMD качает чужой адрес: частоту держим до похода в воркер
const OWNER = "admin";
const KIND_NAMES = { ceo: "ceo", lead: "тимлид", worker: "работник", controller: "контролёр" };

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
/** Ответ воркера go, который нельзя отдать клиенту как есть (воркер недоступен, пароль сайта и воркера разошёлся, замок перебора). */
const goDown = (r) =>
  !r ||
  !r.status ||
  r.status >= 500 ||
  !r.data ||
  (r.status === 401 && r.data.error === "unauthorized" && !r.data.error_description) ||
  (r.status === 429 && r.data.error === LOCK_ERROR);
const unavailable = () =>
  oauthError(503, "temporarily_unavailable", "Сервер авторизации временно недоступен, попробуйте через минуту");
/** The reason go gives in error_description is a refusal with a code, whose phrase call() has put into its `error`
 *  (shared/phrases/refusals.mjs → spoken); a client reads error_description as a line (RFC 6749), so the phrase goes there. */
const described = (d) => {
  const why = d?.error_description;
  return why && typeof why === "object" ? why.error : why;
};
const forClient = (d) =>
  d?.error_description && typeof d.error_description === "object" ? { ...d, error_description: described(d) } : d;

/** Зов воркера go под паролем админки (как /api/team/whois у MCP). */
export const goCaller = (env) => (path, init) => call(env, `${goUrl(env)}${path}`, init);
const post = (callGo, path, body, headers = {}) =>
  callGo(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

// ---------- метаданные ----------

/** GET /.well-known/oauth-protected-resource[/mcp] и /.well-known/oauth-authorization-server; иное — дальше (статика сборки). */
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

/** Маршруты /oauth/*: register, authorize (GET — экран входа, POST — решение), token, revoke. deps.callGo — для тестов. */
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
      return errorPage("слишком много попыток входа с одного адреса, попробуйте через минуту", 429, {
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
    return oauthError(
      429,
      "temporarily_unavailable",
      "Слишком много регистраций с одного адреса, попробуйте через минуту",
      { "Retry-After": "60" },
    );
  const meta = await request.json().catch(() => null);
  if (!meta || typeof meta !== "object")
    return oauthError(400, "invalid_client_metadata", "Тело — JSON-объект метаданных клиента (RFC 7591)");
  const r = await post(callGo, "/api/oauth/register", meta);
  return goDown(r) ? unavailable() : json(forClient(r.data), r.status);
}

/** Тело формы или JSON (некоторые клиенты шлют /token JSON-ом). */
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
    return oauthError(400, "invalid_request", "client_id в форме и в Authorization разные");
  let resource = "";
  if (f.resource) {
    resource = canonicalResource(f.resource, url.origin);
    if (!resource) return oauthError(400, "invalid_target", "resource — не адрес MCP этого сайта");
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
  if (!f.token) return oauthError(400, "invalid_request", "нет token");
  const r = await post(callGo, "/api/oauth/revoke", { token: f.token });
  return goDown(r)
    ? unavailable()
    : new Response(null, { status: 200, headers: { "Cache-Control": "no-store", ...CORS } });
}

// ---------- экран входа ----------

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

/** Куда вернуть ответ: redirect_uri + code|error + state + iss (RFC 9207). */
function back(p, issuer, fields) {
  const u = new URL(p.redirect_uri);
  for (const [k, v] of Object.entries({ ...fields, ...(p.state ? { state: p.state } : {}), iss: issuer }))
    u.searchParams.set(k, v);
  return new Response(null, {
    status: 303,
    headers: { Location: u.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

/** Клиент и адрес возврата — у воркера go. До этой проверки никаких редиректов: отказ — страницей. */
async function checkClient(p, callGo) {
  if (!p.client_id || !p.redirect_uri) return { error: "в адресе нет client_id или redirect_uri" };
  const r = await post(callGo, "/api/oauth/client", { client_id: p.client_id, redirect_uri: p.redirect_uri });
  if (goDown(r)) return { error: "сервер авторизации временно недоступен, попробуйте через минуту", down: true };
  return r.ok && r.data?.client ? { client: r.data.client } : { error: r.data?.error || "клиент не найден" };
}

/** Остальные поля после проверенного адреса возврата: ошибка уходит клиенту редиректом (RFC 6749, 4.1.2.1). */
function paramProblem(p, origin) {
  if (p.response_type !== "code") return ["unsupported_response_type", "response_type — только code"];
  if (p.code_challenge_method !== "S256" || !CHALLENGE_RE.test(p.code_challenge))
    return ["invalid_request", "нужен PKCE: code_challenge с методом S256"];
  if (!canonicalResource(p.resource, origin)) return ["invalid_target", "resource — не адрес MCP этого сайта"];
  if (p.scope && !p.scope.split(/\s+/).every((s) => s === "mcp" || s === ""))
    return ["invalid_scope", "scope — только mcp"];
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
  if (foreign) return text(`Вход не принят: ${foreign}. Начните подключение в приложении заново.`, 403);
  const f = await request.formData().catch(() => null);
  if (!f) return errorPage("форма не разобралась", 400);
  const p = pick(f);
  const c = await checkClient(p, callGo);
  if (c.error) return errorPage(c.error, c.down ? 503 : 400);
  const bad = paramProblem(p, url.origin);
  if (bad) return back(p, url.origin, { error: bad[0], error_description: bad[1] });
  if (f.get("action") !== "allow")
    return back(p, url.origin, { error: "access_denied", error_description: "Тёма отказал в доступе" });
  const principal = String(f.get("principal") || OWNER).toLowerCase();
  const password = String(f.get("password") || "");
  // Пароль в форме или вход в админку (cookie Google, тот же authorized(), что у /admin). Токен владельца — только паролем:
  // иначе чужая ссылка /oauth/authorize при открытой сессии выдала бы права владельца одним кликом (ревью site-security #1654).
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
          ? "Пароль админки на сайте не задан"
          : owner && !password
            ? "Для «Я сам — владелец» нужен пароль админки"
            : "Неверный пароль админки",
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
  if (goDown(r)) return errorPage("сервер авторизации временно недоступен, попробуйте через минуту", 503);
  if (!r.ok || !r.data?.code)
    return consentPage({
      p,
      client: c.client,
      roles: await agentRoles(callGo),
      origin: url.origin,
      principal,
      error: described(r.data) || "Код не выдан",
      status: 400,
    });
  return back(p, url.origin, { code: r.data.code });
}

/** Роли агентов для выбора «от имени»: нанятые и на паузе (пауза — только чтение). Список не пришёл — остаётся «я сам». */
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

/** Документ экрана входа: без скриптов и меню админки, кадрировать нельзя, форма — на себя и на адрес возврата (иначе браузер
 *  по form-action не пустит редирект после формы). */
function doc(title, body, { status = 200, formTarget = null, headers = {} } = {}) {
  const csp = `default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; form-action 'self'${formTarget ? ` ${formTarget}` : ""}; frame-ancestors 'none'; base-uri 'none'`;
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} — daetotyoma.com</title>${STYLE_LINK}</head>
<body><header class="top"><span class="brand">да это Тёма · вход в MCP<i>_</i></span></header><main class="oauth">${body}</main></body></html>`;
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
    "Подключение не начато",
    `<h1>Подключение не начато</h1><p class="msg err">${esc(reason)}</p><p class="muted">Начните подключение в приложении заново. Как подключить — <a href="/developers/">/developers/</a>.</p>`,
    { status, headers },
  );
}
/** Источник для form-action: origin https/http адреса возврата или схема приложения (cursor:). */
function formTargetOf(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : u.protocol;
  } catch {
    return null;
  }
}

/** Экран входа: кто просит (имя — со слов клиента), куда вернётся код, от чьего имени, пароль админки. */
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
    opt(OWNER, "Я сам — Тёма (владелец)", principal === OWNER),
    ...roles.map((r) =>
      opt(
        r.id,
        `${r.name} — ${KIND_NAMES[r.kind] || r.kind}${r.dept ? `, ${r.dept}` : ""}${r.paused ? " (пауза: только чтение)" : ""}`,
        principal === r.id,
      ),
    ),
  ].join("");
  const body = `<h1>Подключить приложение к MCP</h1>
<div class="card"><p class="who">Приложение называет себя: <b>${esc(client.name)}</b>${client.kind === "cimd" ? ` (${esc(client.id)})` : ""}</p>
<p class="who">Ответ со входом уйдёт на:</p><p class="host">${esc(client.redirect_host)}</p>
<p class="muted">Разрешайте, только если сами только что начали подключение в этом приложении. Ресурс: ${esc(endpoints(origin).resource)}</p></div>
${error ? `<p class="msg err" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize">${hidden}
<label>От чьего имени работает приложение<select name="principal">${options}</select></label>
<ul><li>«Я сам» — все команды реестра, включая найм, увольнение и удаление ссылок; подпись на доске — «админ».</li><li>Роль — её права и её подпись на доске; роль на паузе только читает.</li><li>Отключить — «Команда» → «Штат» → карточка роли, блок «Подключения OAuth».</li></ul>
${signedIn ? `<label>Пароль админки — только для «Я сам — владелец»; для роли агента хватает входа в админку<input type="password" name="password" autocomplete="current-password"></label>` : `<label>Пароль админки<input type="password" name="password" autocomplete="current-password" required></label>`}
<div class="acts"><button type="submit" name="action" value="allow">Разрешить</button><button type="submit" class="light" name="action" value="deny" formnovalidate>Отказать</button></div>
</form>`;
  return doc("Подключение к MCP", body, { status, formTarget: formTargetOf(p.redirect_uri) });
}
