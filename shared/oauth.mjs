// Вход через OAuth в MCP сайта (решение Тёмы 28.11.2026): общие правила для сайта (functions/oauth/, functions/.well-known/,
// functions/mcp.js) и воркера go (workers/go/src/oauth.mjs, там данные). Здесь только то, что от хранилища не зависит: адреса
// сервера по origin запроса, список разрешённых адресов возврата, канонический resource (RFC 8707), PKCE S256 и метаданные
// RFC 9728 / RFC 8414. Подробно — docs/MCP.md («Доступ»), docs/SECURITY.md (MCP).
//
// Адреса строятся от origin запроса, а не записываются руками: на боевом сайте это SITE_URL (shared/site.mjs), локально — адрес
// wrangler pages dev. Токен привязан к resource, на котором его выдали: токен превью-сборки боевой /mcp не примет.

export const SCOPE = "mcp";
/** Виды ролей, от имени которых можно войти через OAuth: агенты команды. Владелец входит отдельно (principal admin); human и
 *  owner-по-роли — отказ и на экране входа (functions/_lib/oauth.mjs), и в воркере go при выдаче кода и на каждом whois. */
export const AGENT_KINDS = ["ceo", "lead", "worker", "controller"];
export const MCP_PATH = "/mcp";
/** Сроки: код — 5 минут, access-токен — час, refresh-токен — 90 дней от последнего обновления. */
export const CODE_TTL_MS = 5 * 60_000;
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 90 * 86_400_000;

/**
 * Куда клиент может вернуть код (redirect_uri). Список закрытый: фишинговая ссылка на вход с возвратом на чужой сайт не пройдёт,
 * даже если Тёма введёт пароль. Добавить клиента — PR сюда и строка в docs/MCP.md.
 * https — только точные адреса колбэков (строка целиком, RFC 9700 4.1.3): любой другой путь на тех же хостах — отказ, так у
 * фишинга согласия меньше поверхности; http — только loopback на любом порту (Claude Code, Inspector, Cursor на компьютере: код
 * остаётся на машине того, кто входит); свои схемы приложений — только перечисленные.
 */
export const REDIRECT_URIS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://vscode.dev/redirect",
];
export const REDIRECT_SCHEMES = ["cursor:"];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Адрес возврата разрешён? Строка без фрагмента: один из точных адресов https, loopback по http или разрешённая схема. */
export function redirectAllowed(uri) {
  const s = String(uri || "");
  if (!s || s.length > 512 || s.includes("#")) return false;
  let u;
  try {
    u = new URL(s);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (u.protocol === "https:") return REDIRECT_URIS.includes(s);
  if (u.protocol === "http:") return LOOPBACK.has(u.hostname);
  return REDIRECT_SCHEMES.includes(u.protocol);
}
/** Хост адреса возврата для экрана входа и списка подключений: claude.ai, localhost, cursor://… */
export function redirectHost(uri) {
  try {
    const u = new URL(String(uri));
    return u.protocol === "https:" || u.protocol === "http:" ? u.host : `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

/** Адреса сервера по origin запроса: issuer, MCP (resource), метаданные. */
export function endpoints(origin) {
  const o = String(origin).replace(/\/+$/, "");
  return {
    issuer: o,
    resource: `${o}${MCP_PATH}`,
    resourceMetadata: `${o}/.well-known/oauth-protected-resource${MCP_PATH}`,
    authorize: `${o}/oauth/authorize`,
    token: `${o}/oauth/token`,
    register: `${o}/oauth/register`,
    revoke: `${o}/oauth/revoke`,
  };
}

/**
 * resource из запроса клиента → канонический адрес MCP этого сайта или null (чужой ресурс). Терпимо к регистру схемы и хоста,
 * слешу на конце и адресу сайта без /mcp (клиенты шлют то, что ввёл человек). Нет resource — адрес MCP (старые клиенты его не шлют).
 */
export function canonicalResource(given, origin) {
  const mine = endpoints(origin).resource;
  if (given == null || given === "") return mine;
  let u;
  try {
    u = new URL(String(given));
  } catch {
    return null;
  }
  if (u.search || u.hash) return null;
  const path = u.pathname.replace(/\/+$/, "");
  const at = `${u.protocol}//${u.host}`.toLowerCase();
  if (at !== new URL(mine).origin.toLowerCase()) return null;
  return path === "" || path === MCP_PATH ? mine : null;
}

/** Метаданные защищённого ресурса (RFC 9728): где сервер авторизации и какие права. */
export function resourceMetadata(origin) {
  const e = endpoints(origin);
  return {
    resource: e.resource,
    authorization_servers: [e.issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Да это Тёма: аналитика сайта и соцсетей",
    resource_documentation: `${e.issuer}/developers/`,
  };
}

/** Метаданные сервера авторизации (RFC 8414). issuer — тот же origin: клиент сверяет его с адресом, откуда взял документ. */
export function authServerMetadata(origin) {
  const e = endpoints(origin);
  return {
    issuer: e.issuer,
    authorization_endpoint: e.authorize,
    token_endpoint: e.token,
    registration_endpoint: e.register,
    revocation_endpoint: e.revoke,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${e.issuer}/developers/`,
  };
}

// ---------- PKCE и случайные значения ----------

export const b64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
/** Случайное значение с префиксом: dto_ — access, dtr_ — refresh, dtc_ — код, dtcl_ — клиент, dts_ — секрет клиента. */
export const randomToken = (prefix, bytes = 32) => `${prefix}${b64url(crypto.getRandomValues(new Uint8Array(bytes)))}`;
/** PKCE (RFC 7636): verifier — 43–128 знаков [A-Za-z0-9-._~]; challenge — base64url от SHA-256. */
export const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
export const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43}$/;
export async function s256(verifier) {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(verifier)))));
}

// ---------- owner epoch ----------

/** Header the site sends to the worker go with the owner epoch (calls that create or check an owner connection). */
export const OWNER_EPOCH_HEADER = "X-Owner-Epoch";
const EPOCH_ITERATIONS = 100_000; // the PBKDF2 limit in Workers
let epochMemo = null; // { password, epoch }: derived once per isolate

/**
 * The owner epoch: a slow hash of the admin password (PBKDF2-SHA256, hex). The site computes it and sends it to the
 * worker go, which stores only its per-connection fingerprint: go checks "the password has not changed since the login"
 * without knowing the password. A new password is a new epoch, and every owner connection goes out.
 * No password - "" (an owner login is impossible).
 */
export async function ownerEpoch(password) {
  if (!password) return "";
  if (epochMemo?.password === password) return epochMemo.epoch;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(String(password)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode("daetotyoma:oauth-owner-epoch"), iterations: EPOCH_ITERATIONS },
    key,
    256,
  );
  const epoch = Array.from(new Uint8Array(bits), (x) => x.toString(16).padStart(2, "0")).join("");
  epochMemo = { password, epoch };
  return epoch;
}
/** The header with the epoch for a call to the worker go; no password - no header. */
export const epochHeaders = async (password) => {
  const epoch = await ownerEpoch(password);
  return epoch ? { [OWNER_EPOCH_HEADER]: epoch } : {};
};
/** A well-formed epoch as it arrives in the header: 64 hex characters; anything else is no epoch. */
export const epochOf = (value) => (/^[0-9a-f]{64}$/.test(String(value || "")) ? String(value) : "");
