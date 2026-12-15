// OAuth sign-in to the site's MCP: authorization server data — clients, codes and connections. The site
// (functions/oauth/, functions/mcp.js) shows the sign-in screen, checks the admin password and calls here under the same password
// (/api/oauth/*, like /api/team/whois). Rules that do not depend on storage (redirect addresses, resource, PKCE) — shared/oauth.mjs.
//
// Who stands behind a connection (principal): admin — Tyoma the owner (all commands, signed «админ»), otherwise a role id from team_roles
// (the role's rights; paused — read only; firing kills the connection at once). Tokens are stored only as SHA-256 hashes, like role tokens.
// An owner connection remembers a fingerprint of the admin password (PBKDF2 salted with the connection id): change DASHBOARD_PASSWORD and all
// owner sign-ins die. Only agents (AGENT_KINDS) sign in as a role: human and owner-by-role are refused.
// The refresh token changes on every refresh; a previous one arriving later than two minutes kills the whole connection (a leak).
// Details — docs/MCP.md («Доступ»), workers/go/README.md («OAuth для MCP»).

import { grantsForRole } from "./grants.mjs";
import { tokenHash, getRole } from "./team.mjs";
import {
  SCOPE,
  AGENT_KINDS,
  CODE_TTL_MS,
  ACCESS_TTL_MS,
  REFRESH_TTL_MS,
  VERIFIER_RE,
  CHALLENGE_RE,
  redirectAllowed,
  redirectHost,
  randomToken,
  s256,
  OWNER_EPOCH_HEADER,
  ownerEpoch,
  epochOf,
} from "../../../shared/oauth.mjs";
import { safeEqual } from "../../../shared/auth.mjs";
import { LINK_DOMAIN } from "../../../shared/site.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const OWNER_ID = "admin";
export const MAX_DCR_CLIENTS = 200; // registration is open (claude.ai expects it), so there are at most this many rows: old ones without connections are pushed out
export const KEEP_MS = 30 * 86_400_000; // revoked, expired and unused records live 30 days, then the 02:30 cleanup
export const REUSE_GRACE_MS = 2 * 60_000; // a repeat of an old refresh within two minutes is a client's network retry, not a leak
export const CIMD_TTL_MS = 60 * 60_000; // a client document by address (CIMD) — cached for an hour, in the database only after "Allow"
const CIMD_MAX_BYTES = 16_384;

export const OAUTH_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', redirect_uris TEXT NOT NULL DEFAULT '[]', auth_method TEXT NOT NULL DEFAULT 'none', secret_hash TEXT, created_at INTEGER NOT NULL, fetched_at INTEGER, last_used_at INTEGER)",
  "CREATE INDEX IF NOT EXISTS oauth_clients_kind ON oauth_clients (kind, created_at)",
  "CREATE TABLE IF NOT EXISTS oauth_codes (hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, resource TEXT NOT NULL, principal TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, grant_id TEXT)",
  "CREATE INDEX IF NOT EXISTS oauth_codes_expires ON oauth_codes (expires_at)",
  "CREATE TABLE IF NOT EXISTS oauth_grants (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, client_name TEXT NOT NULL DEFAULT '', redirect_host TEXT NOT NULL DEFAULT '', principal TEXT NOT NULL, resource TEXT NOT NULL, access_hash TEXT, access_expires INTEGER, refresh_hash TEXT, prev_refresh_hash TEXT, refresh_expires INTEGER, refreshed_at INTEGER, pw TEXT, created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER)",
  "CREATE INDEX IF NOT EXISTS oauth_grants_access ON oauth_grants (access_hash)",
  "CREATE INDEX IF NOT EXISTS oauth_grants_refresh ON oauth_grants (refresh_hash)",
  "CREATE INDEX IF NOT EXISTS oauth_grants_prev ON oauth_grants (prev_refresh_hash)",
  "CREATE INDEX IF NOT EXISTS oauth_grants_principal ON oauth_grants (principal)",
  "CREATE INDEX IF NOT EXISTS oauth_grants_client ON oauth_grants (client_id)",
];

const AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"];
const line = (s, max) =>
  String(s ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
// error — the code of RFC 6749 the client reads; error_description — our reason as a refusal with a code (shared/refusal.mjs),
// which the site turns into the phrase before the client gets it (functions/_lib/oauth.mjs), or a plain English line
const err = (status, error, error_description) => ({ status, body: { error, error_description } });
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

const OWNER_PW_PREFIX = "p1:"; // fingerprint the worker computed from its own password (rows before the owner epoch)
const OWNER_EPOCH_PREFIX = "p2:"; // fingerprint of the owner epoch the site sends: the worker does not need the password

/** Fingerprint of the owner epoch for one connection: SHA-256 over the epoch and the connection id. */
export const epochPw = async (epoch, grantId) =>
  OWNER_EPOCH_PREFIX + (await tokenHash(`owner-epoch:${epoch}:${grantId}`));
/**
 * The owner epoch for this call: the one the site sent, otherwise the worker's own (same derivation, shared/oauth.mjs) while
 * it still has the password. Once the password leaves the worker, only the site's epoch remains. "" — there is none.
 */
const epochFor = async (env, given) => given || (await ownerEpoch(env.DASHBOARD_PASSWORD));
/** What a new owner connection remembers: the fingerprint of the epoch; no epoch — null (the owner cannot log in). */
const ownerFingerprint = async (env, grantId, given) => {
  const epoch = await epochFor(env, given);
  return epoch ? epochPw(epoch, grantId) : null;
};
const OWNER_PW_ITERATIONS = 100_000; // the PBKDF2 limit in Workers; computed once a minute per connection (whois cache on the site)

/**
 * Admin password fingerprint for an owner connection: changing the password kills it. PBKDF2-SHA256 salted with the connection id, so that
 * a D1 leak does not allow brute-forcing the password in one pass over all rows. Without a password — null (owner sign-in impossible).
 */
export async function ownerPw(env, grantId) {
  if (!env.DASHBOARD_PASSWORD) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(env.DASHBOARD_PASSWORD), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(`oauth-owner:${grantId}`), iterations: OWNER_PW_ITERATIONS },
    key,
    256,
  );
  return OWNER_PW_PREFIX + Array.from(new Uint8Array(bits), (x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * Has the owner password stayed the same since sign-in? Older rows store an unsalted SHA-256("oauth:"+password): on a match it is rewritten
 * salted in place, so live connections do not die silently. Remove the branch when no rows without OWNER_PW_PREFIX are left in the database.
 */
async function ownerPwOk(env, g, given = "") {
  if (!g.pw) return false;
  const epoch = await epochFor(env, given);
  // p2: the fingerprint of the epoch. With no epoch at all (the call carries none and the worker has no password) there is
  // nothing to compare with: null — "cannot tell", the connection is neither confirmed nor revoked.
  if (g.pw.startsWith(OWNER_EPOCH_PREFIX)) return epoch ? safeEqual(g.pw, await epochPw(epoch, g.id)) : null;
  // Rows written before the owner epoch: checked against the worker's own password while it still has one and rewritten
  // in place to the epoch form, so that they outlive the password in this worker.
  if (!env.DASHBOARD_PASSWORD) return false;
  const ok = g.pw.startsWith(OWNER_PW_PREFIX)
    ? g.pw === (await ownerPw(env, g.id))
    : g.pw === (await tokenHash(`oauth:${env.DASHBOARD_PASSWORD}`));
  if (!ok) return false;
  await env.DB.prepare("UPDATE oauth_grants SET pw = ?1 WHERE id = ?2")
    .bind(await epochPw(epoch, g.id), g.id)
    .run();
  return true;
}

// ---------- clients ----------

/** Client registration (RFC 7591). A public client (none) — no secret; client_secret_* — the secret is issued once, the hash is stored. */
export async function register(env, meta, { now = Date.now() } = {}) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta))
    return err(400, "invalid_client_metadata", refuse("oauth.metadata_not_object"));
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || uris.some((u) => typeof u !== "string"))
    return err(400, "invalid_redirect_uri", refuse("oauth.redirect_uris_count"));
  const bad = uris.filter((u) => !redirectAllowed(u));
  if (bad.length)
    return err(400, "invalid_redirect_uri", refuse("oauth.redirect_not_allowed", { uri: line(bad[0], 120) }));
  const method = meta.token_endpoint_auth_method ?? "client_secret_basic"; // RFC 7591 default
  if (!AUTH_METHODS.includes(method))
    return err(400, "invalid_client_metadata", `token_endpoint_auth_method: ${AUTH_METHODS.join(", ")}`);
  const grants = meta.grant_types ?? ["authorization_code"];
  if (!Array.isArray(grants) || grants.some((g) => !["authorization_code", "refresh_token"].includes(g)))
    return err(400, "invalid_client_metadata", "grant_types: authorization_code, refresh_token");
  const responses = meta.response_types ?? ["code"];
  if (!Array.isArray(responses) || responses.some((r) => r !== "code"))
    return err(400, "invalid_client_metadata", "response_types: code");
  if (!(await makeRoom(env, now))) return err(503, "temporarily_unavailable", refuse("oauth.too_many_registrations"));
  const id = randomToken("dtcl_", 16);
  const secret = method === "none" ? null : randomToken("dts_");
  const name = line(meta.client_name, 100) || "без имени";
  await env.DB.prepare(
    "INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, secret_hash, created_at) VALUES (?1, 'dcr', ?2, ?3, ?4, ?5, ?6)",
  )
    .bind(id, name, JSON.stringify(uris), method, secret ? await tokenHash(secret) : null, now)
    .run();
  return {
    status: 201,
    body: {
      client_id: id,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(now / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: grants,
      response_types: responses,
      token_endpoint_auth_method: method,
    },
  };
}

/** Room for a new DCR client: at MAX_DCR_CLIENTS the oldest one without connections is pushed out (older than 10 minutes — not the one signing in right now). */
async function makeRoom(env, now) {
  const n =
    (
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM oauth_clients /* scan: не больше MAX_DCR_CLIENTS строк */ WHERE kind = 'dcr'",
      ).first()
    )?.n || 0;
  if (n < MAX_DCR_CLIENTS) return true;
  const old = await env.DB.prepare(
    `SELECT c.id FROM oauth_clients c /* scan: не больше MAX_DCR_CLIENTS строк */ WHERE c.kind = 'dcr' AND c.created_at < ?1
    AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.id) ORDER BY c.created_at LIMIT 1`,
  )
    .bind(now - 10 * 60_000)
    .first();
  if (!old) return false;
  await env.DB.prepare("DELETE FROM oauth_clients WHERE id = ?").bind(old.id).run();
  return true;
}

const clientShape = (r) =>
  r && {
    id: r.id,
    kind: r.kind,
    name: r.name,
    redirect_uris: JSON.parse(r.redirect_uris || "[]"),
    auth_method: r.auth_method,
    secret_hash: r.secret_hash || null,
  };

/** client_id is an https address with a path: a client by metadata document (CIMD). */
export const isCimdId = (id) => {
  try {
    const u = new URL(String(id)),
      host = u.hostname;
    const own = host === LINK_DOMAIN || host.endsWith(`.${LINK_DOMAIN}`); // our own zone is not fetched: the worker does not call itself and does not serve as a scout
    return (
      u.protocol === "https:" &&
      u.pathname.length > 1 &&
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.port &&
      !own &&
      !/^[\d.]+$|^\[|^localhost$/i.test(host)
    );
  } catch {
    return false;
  }
};

/** Response body as text, but at most max bytes: reading stops after that (null), so a foreign server cannot pump megabytes through the worker. */
async function readCapped(res, max) {
  if (Number(res.headers.get("content-length")) > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader(),
    parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Client document by address (CIMD): https only, no IP, localhost or own zone, 5 seconds, the body is cut at 16 KB, no redirects; client_id is the same address. */
async function fetchCimd(id, fetcher) {
  let res;
  const unavailable = refuse("oauth.cimd_unavailable"); // no status or error text: the sign-in screen is not a scout of foreign addresses
  try {
    res = await fetcher(id, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    return unavailable;
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return unavailable;
  }
  const text = await readCapped(res, CIMD_MAX_BYTES).catch(() => undefined);
  if (text === undefined) return unavailable;
  if (text === null) return refuse("oauth.cimd_too_big");
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return refuse("oauth.cimd_not_json");
  }
  if (!doc || doc.client_id !== id) return refuse("oauth.cimd_id_mismatch");
  if (
    !Array.isArray(doc.redirect_uris) ||
    !doc.redirect_uris.length ||
    doc.redirect_uris.some((u) => typeof u !== "string")
  )
    return refuse("oauth.cimd_no_redirect_uris");
  const method = doc.token_endpoint_auth_method ?? "none";
  if (method !== "none") return refuse("oauth.cimd_not_public");
  return {
    doc: {
      name: line(doc.client_name, 100) || new URL(id).host,
      redirect_uris: doc.redirect_uris.slice(0, 10).map(String),
    },
  };
}

// { error, params } below is a refusal with a code (shared/refusal.mjs): the site puts its phrase in.
/**
 * Client by client_id: registered (DCR) or by address (CIMD, the document is cached for an hour). { client } or { error }.
 * A CIMD document is written to the database only with persist (the code after "Allow") or over an already written one: the sign-in screen is open without a password,
 * and without this foreign addresses /c1, /c2… would fill oauth_clients past MAX_DCR_CLIENTS.
 */
export async function resolveClient(env, clientId, { now = Date.now(), fetcher = fetch, persist = false } = {}) {
  const id = String(clientId || "");
  if (!id || id.length > 512) return refuse("oauth.client_id_missing");
  const row = await env.DB.prepare("SELECT * FROM oauth_clients WHERE id = ?").bind(id).first();
  if (row && (row.kind === "dcr" || now - (row.fetched_at || 0) < CIMD_TTL_MS)) return { client: clientShape(row) };
  if (!isCimdId(id)) return refuse("oauth.client_unknown");
  const got = await fetchCimd(id, fetcher);
  if (got.error) return refuse(got.error, got.params);
  if (persist || row)
    await env.DB.prepare(
      `INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, created_at, fetched_at) VALUES (?1, 'cimd', ?2, ?3, 'none', ?4, ?4)
    ON CONFLICT(id) DO UPDATE SET name = ?2, redirect_uris = ?3, fetched_at = ?4`,
    )
      .bind(id, got.doc.name, JSON.stringify(got.doc.redirect_uris), now)
      .run();
  return {
    client: clientShape({
      id,
      kind: "cimd",
      name: got.doc.name,
      redirect_uris: JSON.stringify(got.doc.redirect_uris),
      auth_method: "none",
    }),
  };
}

/** Client and redirect address for the sign-in screen: the address must belong to the client and be in the allowed list. { client } or { error }. */
export async function checkRedirect(env, clientId, redirectUri, opts) {
  const r = await resolveClient(env, clientId, opts);
  if (r.error) return r;
  if (!r.client.redirect_uris.includes(String(redirectUri))) return refuse("oauth.redirect_mismatch");
  if (!redirectAllowed(redirectUri)) return refuse("oauth.redirect_not_listed");
  return {
    client: { id: r.client.id, kind: r.client.kind, name: r.client.name, redirect_host: redirectHost(redirectUri) },
  };
}

/** Client check on /token: a public one needs no secret, a confidential one needs the one issued at registration. */
async function clientAuth(env, clientId, secret, opts) {
  const r = await resolveClient(env, clientId, opts);
  if (r.error) return { error: err(401, "invalid_client", refuse(r.error, r.params)) };
  if (r.client.auth_method !== "none") {
    if (!secret || (await tokenHash(secret)) !== r.client.secret_hash)
      return { error: err(401, "invalid_client", refuse("oauth.secret_invalid")) };
  }
  return { client: r.client };
}

// ---------- who stands behind a connection ----------

/** A role one may connect as: an agent (AGENT_KINDS), hired (active) or paused (paused — read only). The owner is admin. */
async function principalOk(env, principal) {
  if (principal === OWNER_ID) return { id: OWNER_ID, owner: true };
  const role = await getRole(env, String(principal || "").toLowerCase());
  if (!role || !AGENT_KINDS.includes(role.kind) || !["active", "paused"].includes(role.state)) return null;
  return { id: role.id, owner: false, role };
}

// ---------- code ----------

/** The code after "Allow" (the site has already checked the password). Client, redirect address, PKCE and resource are checked here once more. */
export async function issueCode(env, input, { now = Date.now(), fetcher } = {}) {
  const ok = await checkRedirect(env, input.client_id, input.redirect_uri, { now, fetcher, persist: true });
  if (ok.error) return err(400, "invalid_request", refuse(ok.error, ok.params));
  if (input.code_challenge_method !== "S256" || !CHALLENGE_RE.test(String(input.code_challenge || "")))
    return err(400, "invalid_request", refuse("oauth.pkce_required"));
  if (!input.resource) return err(400, "invalid_target", refuse("oauth.resource_missing"));
  const who = await principalOk(env, input.principal);
  if (!who) return err(400, "invalid_request", refuse("oauth.principal_invalid"));
  const code = randomToken("dtc_");
  await env.DB.prepare(
    "INSERT INTO oauth_codes (hash, client_id, redirect_uri, challenge, resource, principal, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
  )
    .bind(
      await tokenHash(code),
      ok.client.id,
      String(input.redirect_uri),
      String(input.code_challenge),
      String(input.resource),
      who.id,
      now + CODE_TTL_MS,
    )
    .run();
  return { status: 200, body: { code, expires_in: CODE_TTL_MS / 1000 } };
}

// ---------- tokens ----------

const tokenBody = (access, refresh) => ({
  access_token: access,
  token_type: "Bearer",
  expires_in: ACCESS_TTL_MS / 1000,
  refresh_token: refresh,
  scope: SCOPE,
});

/** /token: code exchange (authorization_code) or refresh (refresh_token). The answer is an RFC 6749 body and a status. */
export async function token(env, input, opts = {}) {
  const now = opts.now ?? Date.now();
  if (input.grant_type === "authorization_code") return exchange(env, input, { ...opts, now });
  if (input.grant_type === "refresh_token") return refresh(env, input, { ...opts, now });
  return err(400, "unsupported_grant_type", refuse("oauth.grant_type_invalid"));
}

async function exchange(env, input, opts) {
  const { now } = opts;
  const code = await env.DB.prepare("SELECT * FROM oauth_codes WHERE hash = ?")
    .bind(await tokenHash(String(input.code || "")))
    .first();
  if (!code) return err(400, "invalid_grant", refuse("oauth.code_not_found"));
  if (code.used) {
    // a repeated code is a sign of interception: kill what was issued for it (RFC 6749, 4.1.2)
    if (code.grant_id) await revokeGrant(env, code.grant_id, { now });
    return err(400, "invalid_grant", refuse("oauth.code_used"));
  }
  if (code.expires_at < now) return err(400, "invalid_grant", refuse("oauth.code_expired"));
  if (String(input.client_id || "") !== code.client_id)
    return err(400, "invalid_grant", refuse("oauth.code_other_client"));
  const auth = await clientAuth(env, code.client_id, input.client_secret, opts);
  if (auth.error) return auth.error;
  if (String(input.redirect_uri || "") !== code.redirect_uri)
    return err(400, "invalid_grant", refuse("oauth.redirect_changed"));
  if (!VERIFIER_RE.test(String(input.code_verifier || "")) || (await s256(input.code_verifier)) !== code.challenge)
    return err(400, "invalid_grant", refuse("oauth.verifier_invalid"));
  if (input.resource && input.resource !== code.resource)
    return err(400, "invalid_target", refuse("oauth.resource_changed"));
  const who = await principalOk(env, code.principal);
  if (!who) return err(400, "invalid_grant", refuse("oauth.role_gone"));
  const won = await env.DB.prepare("UPDATE oauth_codes SET used = 1 WHERE hash = ?1 AND used = 0")
    .bind(code.hash)
    .run();
  if (won.meta?.changes !== 1) return err(400, "invalid_grant", refuse("oauth.code_used"));
  const id = randomToken("g_", 9);
  const access = randomToken("dto_"),
    refreshTok = randomToken("dtr_");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO oauth_grants (id, client_id, client_name, redirect_host, principal, resource, access_hash, access_expires, refresh_hash, refresh_expires, refreshed_at, pw, created_at, last_used_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?11, ?11)`,
    ).bind(
      id,
      code.client_id,
      auth.client.name,
      redirectHost(code.redirect_uri),
      who.id,
      code.resource,
      await tokenHash(access),
      now + ACCESS_TTL_MS,
      await tokenHash(refreshTok),
      now + REFRESH_TTL_MS,
      now,
      who.owner ? await ownerFingerprint(env, id, opts.epoch) : null,
    ),
    env.DB.prepare("UPDATE oauth_codes SET grant_id = ?1 WHERE hash = ?2").bind(id, code.hash),
    env.DB.prepare("UPDATE oauth_clients SET last_used_at = ?1 WHERE id = ?2").bind(now, code.client_id),
  ]);
  return { status: 200, body: tokenBody(access, refreshTok) };
}

/** The connection is still alive: not revoked, the role is in place, the owner's password has not changed. Otherwise kill it and return null. */
async function stillValid(env, g, now, epoch = "") {
  if (g.revoked_at) return false;
  if (g.principal === OWNER_ID) {
    const ok = await ownerPwOk(env, g, epoch);
    if (ok === null) return false; // cannot tell without the epoch: refuse this call, keep the connection
    if (!ok) {
      await revokeGrant(env, g.id, { now });
      return false;
    }
    return true;
  }
  if (!(await principalOk(env, g.principal))) {
    await revokeGrant(env, g.id, { now });
    return false;
  }
  return true;
}

async function refresh(env, input, opts) {
  const { now } = opts;
  const h = await tokenHash(String(input.refresh_token || ""));
  let g = await env.DB.prepare("SELECT * FROM oauth_grants WHERE refresh_hash = ?").bind(h).first();
  if (!g) {
    const prev = await env.DB.prepare("SELECT * FROM oauth_grants WHERE prev_refresh_hash = ?").bind(h).first();
    if (!prev) return err(400, "invalid_grant", refuse("oauth.refresh_not_found"));
    if (prev.revoked_at || now - (prev.refreshed_at || 0) > REUSE_GRACE_MS) {
      // an old refresh surfaced later — a leak: kill the connection
      await revokeGrant(env, prev.id, { now });
      return err(400, "invalid_grant", refuse("oauth.refresh_reused"));
    }
    g = prev; // a network retry within the first two minutes — issue a new pair once more
  }
  if (String(input.client_id || "") !== g.client_id)
    return err(400, "invalid_grant", refuse("oauth.refresh_other_client"));
  const auth = await clientAuth(env, g.client_id, input.client_secret, opts);
  if (auth.error) return auth.error;
  if (g.revoked_at) return err(400, "invalid_grant", refuse("oauth.grant_revoked"));
  if ((g.refresh_expires || 0) < now) return err(400, "invalid_grant", refuse("oauth.refresh_expired"));
  if (input.resource && input.resource !== g.resource)
    return err(400, "invalid_target", refuse("oauth.resource_changed"));
  if (!(await stillValid(env, g, now, opts.epoch))) return err(400, "invalid_grant", refuse("oauth.grant_invalid"));
  const access = randomToken("dto_"),
    refreshTok = randomToken("dtr_");
  const won = await env.DB.prepare(
    `UPDATE oauth_grants SET access_hash = ?1, access_expires = ?2, prev_refresh_hash = refresh_hash, refresh_hash = ?3, refresh_expires = ?4, refreshed_at = ?5
    WHERE id = ?6 AND refresh_hash = ?7 AND revoked_at IS NULL`,
  )
    .bind(
      await tokenHash(access),
      now + ACCESS_TTL_MS,
      await tokenHash(refreshTok),
      now + REFRESH_TTL_MS,
      now,
      g.id,
      g.refresh_hash,
    )
    .run();
  if (won.meta?.changes !== 1) return err(400, "invalid_grant", refuse("oauth.refresh_replaced"));
  return { status: 200, body: tokenBody(access, refreshTok) };
}

/**
 * Who is behind an access token. 200 — { grant, owner: true } or { grant, role }; 401 — the token is known but expired or the connection
 * is killed ({ error: "expired" | "revoked" }: the site does not count such refusals as brute force — the client refreshes the token itself or asks to sign in);
 * 404 — not our token. resource — the MCP address the token came to: a foreign resource counts as not our token.
 */
export async function whoisAccess(env, accessToken, resource, { now = Date.now(), epoch = "" } = {}) {
  const g = await env.DB.prepare("SELECT * FROM oauth_grants WHERE access_hash = ?")
    .bind(await tokenHash(String(accessToken || "")))
    .first();
  if (!g || (resource && g.resource !== resource)) return { status: 404, body: { error: "unknown" } };
  if (g.revoked_at) return { status: 401, body: { error: "revoked" } };
  if ((g.access_expires || 0) < now) return { status: 401, body: { error: "expired" } };
  if (!(await stillValid(env, g, now, epoch))) return { status: 401, body: { error: "revoked" } };
  if (!g.last_used_at || now - g.last_used_at > 60_000)
    await env.DB.prepare("UPDATE oauth_grants SET last_used_at = ?1 WHERE id = ?2")
      .bind(now, g.id)
      .run()
      .catch(() => {});
  const grant = { id: g.id, client_name: g.client_name, redirect_host: g.redirect_host, expires_at: g.access_expires };
  if (g.principal === OWNER_ID) return { status: 200, body: { grant, owner: true } };
  const role = (await principalOk(env, g.principal)).role;
  return {
    status: 200,
    body: {
      grant,
      role: {
        id: role.id,
        name: role.name,
        kind: role.kind,
        state: role.state,
        pause_note: role.pause_note ?? null,
        skills: role.skills || [],
        grants: await grantsForRole(env, role.id),
      },
    },
  };
}

/** Revocation by token (RFC 7009): access or refresh — the whole connection dies. An unknown token is "done" too (as the RFC says). */
export async function revokeToken(env, tok, { now = Date.now() } = {}) {
  const h = await tokenHash(String(tok || ""));
  const g =
    (await env.DB.prepare("SELECT id FROM oauth_grants WHERE access_hash = ?1").bind(h).first()) ||
    (await env.DB.prepare("SELECT id FROM oauth_grants WHERE refresh_hash = ?1").bind(h).first());
  if (g) await revokeGrant(env, g.id, { now });
  return { status: 200, body: {} };
}

/** Kill a connection (the password fingerprint is erased at once): the row with hashes stays 30 days — for the list on the staff page and so a dead token is recognised (401, not brute force). */
export async function revokeGrant(env, id, { now = Date.now() } = {}) {
  const r = await env.DB.prepare(
    "UPDATE oauth_grants SET revoked_at = ?1, pw = NULL WHERE id = ?2 AND revoked_at IS NULL",
  )
    .bind(now, String(id))
    .run();
  return r.meta?.changes === 1;
}

/** Connections for the staff page: live ones first; principal — only of this role (admin — the owner). */
export async function listGrants(env, { principal = null, now = Date.now() } = {}) {
  const sql = `SELECT g.*, r.name AS principal_name FROM oauth_grants g LEFT JOIN team_roles r ON r.id = g.principal
    ${principal ? "WHERE g.principal = ?1" : "/* scan: подключений единицы, отозванные живут 30 дней */"} ORDER BY g.revoked_at IS NOT NULL, g.created_at DESC LIMIT 100`;
  const rows =
    (await (principal ? env.DB.prepare(sql).bind(String(principal).toLowerCase()) : env.DB.prepare(sql)).all())
      .results || [];
  return rows.map((g) => ({
    id: g.id,
    client_name: g.client_name,
    redirect_host: g.redirect_host,
    principal: g.principal,
    // the owner's name is a label of the site: the worker gives the key (OWNER_ID), the command oauth_grants names it
    principal_name: g.principal === OWNER_ID ? OWNER_ID : g.principal_name || g.principal,
    created_at: iso(g.created_at),
    last_used_at: iso(g.last_used_at),
    refresh_expires: iso(g.refresh_expires),
    revoked_at: iso(g.revoked_at),
    live: !g.revoked_at && (g.refresh_expires || 0) > now,
  }));
}

/**
 * The 02:30 cleanup: expired codes; revoked and expired connections older than 30 days; clients without connections older than 30 days.
 * Also old-style password fingerprints (unsalted SHA-256): erased on dead connections, rewritten salted or killed on live ones.
 */
export async function purgeOAuth(env, { now = Date.now() } = {}) {
  const old = now - KEEP_MS;
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE oauth_grants /* scan: подключений единицы */ SET pw = NULL WHERE revoked_at IS NOT NULL AND pw IS NOT NULL",
    ),
    env.DB.prepare("DELETE FROM oauth_codes WHERE expires_at < ?1").bind(now - 86_400_000),
    env.DB.prepare(
      "DELETE FROM oauth_grants /* scan: подключений единицы */ WHERE (revoked_at IS NOT NULL AND revoked_at < ?1) OR refresh_expires < ?1",
    ).bind(old),
    env.DB.prepare(
      `DELETE FROM oauth_clients /* scan: не больше MAX_DCR_CLIENTS строк и кэш CIMD */ WHERE COALESCE(last_used_at, created_at) < ?1
      AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_clients.id)`,
    ).bind(old),
  ]);
  const legacy =
    (
      await env.DB.prepare(
        `SELECT id, pw FROM oauth_grants /* scan: подключений единицы */ WHERE principal = ?1 AND revoked_at IS NULL
    AND pw IS NOT NULL AND pw NOT LIKE '${OWNER_PW_PREFIX}%' AND pw NOT LIKE '${OWNER_EPOCH_PREFIX}%'`,
      )
        .bind(OWNER_ID)
        .all()
    ).results || [];
  for (const g of legacy) if ((await ownerPwOk(env, g)) === false) await revokeGrant(env, g.id, { now });
}

// ---------- HTTP: /api/oauth/* (under the admin password, called only by the site) ----------

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const out = (r) => json(r.body, r.status);

/**
 * POST /api/oauth/register (client metadata) · POST /api/oauth/client { client_id, redirect_uri } · POST /api/oauth/code
 * { client_id, redirect_uri, code_challenge, code_challenge_method, resource, principal } · POST /api/oauth/token (/token form fields)
 * · POST /api/oauth/whois { token, resource } · POST /api/oauth/revoke { token } · GET /api/oauth/grants?principal= ·
 * POST /api/oauth/grants/<id>/revoke.
 */
export async function handleOAuth(request, env, url, parts, { fetcher = fetch } = {}) {
  const sub = parts[2] || "";
  if (sub === "grants" && request.method === "GET" && !parts[3])
    return json({ grants: await listGrants(env, { principal: url.searchParams.get("principal") || null }) });
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = (await request.json().catch(() => null)) || {};
  const epoch = epochOf(request.headers.get(OWNER_EPOCH_HEADER)); // the owner epoch from the site (shared/oauth.mjs)
  if (sub === "register") return out(await register(env, body));
  if (sub === "client") {
    const r = await checkRedirect(env, body.client_id, body.redirect_uri, { fetcher });
    return r.error ? json(refuse(r.error, r.params), 400) : json(r);
  }
  if (sub === "code") return out(await issueCode(env, body, { fetcher }));
  if (sub === "token") return out(await token(env, body, { fetcher, epoch }));
  if (sub === "whois") return out(await whoisAccess(env, body.token, body.resource, { epoch }));
  if (sub === "revoke") return out(await revokeToken(env, body.token));
  if (sub === "grants" && parts[3] && parts[4] === "revoke")
    return (await revokeGrant(env, parts[3]))
      ? json({ ok: true, id: parts[3] })
      : json(refuse("oauth.grant_not_found"), 404);
  return json({ error: "not found" }, 404);
}
