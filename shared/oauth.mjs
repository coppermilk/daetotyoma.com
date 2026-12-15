// OAuth sign-in to the site's MCP: shared rules for the site (functions/oauth/, functions/.well-known/, functions/mcp.js) and
// the go worker (workers/go/src/oauth.mjs, which holds the data). Only what does not depend on storage lives here: server
// addresses by the request origin, the list of allowed redirect addresses, the canonical resource (RFC 8707), PKCE S256 and
// RFC 9728 / RFC 8414 metadata. Details — docs/MCP.md («Доступ»), docs/SECURITY.md (MCP).
//
// Addresses are built from the request origin, not written by hand: on the live site it is SITE_URL (shared/site.mjs), locally
// the wrangler pages dev address. A token is bound to the resource it was issued for: the live /mcp rejects a preview build's
// token.

export const SCOPE = "mcp";
/** Role kinds that may sign in through OAuth: the team's agents. The owner signs in separately (principal admin); human and
 *  owner-by-role are refused both on the sign-in screen (functions/_lib/oauth.mjs) and in the go worker when issuing a code
 *  and on every whois. */
export const AGENT_KINDS = ["ceo", "lead", "worker", "controller"];
export const MCP_PATH = "/mcp";
/** Lifetimes: code — 5 minutes, access token — an hour, refresh token — 90 days from the last refresh. */
export const CODE_TTL_MS = 5 * 60_000;
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 90 * 86_400_000;

/**
 * Where a client may return the code (redirect_uri). The list is closed: a phishing sign-in link that redirects to a foreign
 * site fails even if Tyoma enters the password. Adding a client — a PR here and a line in docs/MCP.md.
 * https — only exact callback addresses (the whole string, RFC 9700 4.1.3): any other path on the same hosts is refused, which
 * shrinks the surface for consent phishing; http — only loopback on any port (Claude Code, Inspector, Cursor on a computer: the
 * code stays on the machine of whoever signs in); custom app schemes — only those listed.
 */
export const REDIRECT_URIS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://vscode.dev/redirect",
];
export const REDIRECT_SCHEMES = ["cursor:"];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Is the redirect address allowed? A string without a fragment: one of the exact https addresses, http loopback or an allowed scheme. */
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
/** Host of the redirect address for the sign-in screen and the connection list: claude.ai, localhost, cursor://… */
export function redirectHost(uri) {
  try {
    const u = new URL(String(uri));
    return u.protocol === "https:" || u.protocol === "http:" ? u.host : `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

/** Server addresses by the request origin: issuer, MCP (resource), metadata. */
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
 * resource from the client's request → the canonical MCP address of this site, or null (a foreign resource). Tolerant of scheme
 * and host case, a trailing slash and the site address without /mcp (clients send what a person typed). No resource — the MCP
 * address (old clients do not send it).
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

/** Protected resource metadata (RFC 9728): where the authorization server is and which scopes. */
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

/** Authorization server metadata (RFC 8414). issuer — the same origin: the client checks it against the address it fetched the document from. */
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

// ---------- PKCE and random values ----------

export const b64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
/** A random value with a prefix: dto_ — access, dtr_ — refresh, dtc_ — code, dtcl_ — client, dts_ — client secret. */
export const randomToken = (prefix, bytes = 32) => `${prefix}${b64url(crypto.getRandomValues(new Uint8Array(bytes)))}`;
/** PKCE (RFC 7636): verifier — 43–128 characters [A-Za-z0-9-._~]; challenge — base64url of SHA-256. */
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
