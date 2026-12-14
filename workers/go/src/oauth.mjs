// Вход через OAuth в MCP сайта (решение Тёмы 28.11.2026): данные сервера авторизации — клиенты, коды и подключения. Сайт
// (functions/oauth/, functions/mcp.js) показывает экран входа, проверяет пароль админки и ходит сюда под тем же паролем
// (/api/oauth/*, как /api/team/whois). Правила, не зависящие от хранилища (адреса возврата, resource, PKCE), — shared/oauth.mjs.
//
// Кто стоит за подключением (principal): admin — Тёма-владелец (все команды, подпись «админ»), иначе id роли из team_roles
// (права роли; пауза — только чтение; увольнение гасит подключение сразу). Токены — только хешем SHA-256, как токены ролей.
// Владельческое подключение помнит отпечаток пароля админки (PBKDF2 с солью — id подключения): сменил DASHBOARD_PASSWORD — все
// входы владельца погасли. От имени роли входят только агенты (AGENT_KINDS): human и owner-по-роли — отказ.
// refresh-токен меняется при каждом обновлении; предыдущий, пришедший позже двух минут, гасит подключение целиком (утечка).
// Подробно — docs/MCP.md («Доступ»), workers/go/README.md («OAuth для MCP»).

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
export const MAX_DCR_CLIENTS = 200; // регистрация открыта (её ждёт claude.ai), поэтому строк не больше этого: старые без подключений вытесняются
export const KEEP_MS = 30 * 86_400_000; // отозванные, просроченные и неиспользованные записи живут 30 дней, затем уборка в 02:30
export const REUSE_GRACE_MS = 2 * 60_000; // повтор старого refresh в пределах двух минут — сетевой повтор клиента, а не утечка
export const CIMD_TTL_MS = 60 * 60_000; // документ клиента по адресу (CIMD) — кэш на час, в базе — только после «Разрешить»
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
const OWNER_PW_ITERATIONS = 100_000; // предел PBKDF2 в Workers; считается раз в минуту на подключение (кэш whois на сайте)

/**
 * Отпечаток пароля админки для владельческого подключения: смена пароля его гасит. PBKDF2-SHA256 с солью — id подключения, чтобы
 * утечка D1 не давала перебирать пароль одним проходом по всем строкам. Без пароля — null (вход владельца невозможен).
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
 * Пароль владельца не менялся с входа? Строки до 01.12.2026 хранят несолёный SHA-256("oauth:"+пароль): совпал — переписываем
 * солёным на месте, чтобы живые подключения не гасли молча. Ветку убрать, когда в базе не останется строк без OWNER_PW_PREFIX.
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

// ---------- клиенты ----------

/** Регистрация клиента (RFC 7591). Публичный клиент (none) — без секрета; client_secret_* — секрет выдаётся один раз, хранится хеш. */
export async function register(env, meta, { now = Date.now() } = {}) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta))
    return err(400, "invalid_client_metadata", refuse("oauth.metadata_not_object"));
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || uris.some((u) => typeof u !== "string"))
    return err(400, "invalid_redirect_uri", refuse("oauth.redirect_uris_count"));
  const bad = uris.filter((u) => !redirectAllowed(u));
  if (bad.length)
    return err(400, "invalid_redirect_uri", refuse("oauth.redirect_not_allowed", { uri: line(bad[0], 120) }));
  const method = meta.token_endpoint_auth_method ?? "client_secret_basic"; // умолчание RFC 7591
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

/** Места под нового клиента DCR: при MAX_DCR_CLIENTS вытесняется самый старый без подключений (старше 10 минут — не тот, кто входит прямо сейчас). */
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

/** client_id — адрес https с путём: клиент по документу метаданных (CIMD). */
export const isCimdId = (id) => {
  try {
    const u = new URL(String(id)),
      host = u.hostname;
    const own = host === LINK_DOMAIN || host.endsWith(`.${LINK_DOMAIN}`); // свою зону не качаем: воркер не ходит сам к себе и не служит разведчиком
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

/** Тело ответа текстом, но не больше max байт: дальше чтение обрывается (null), чтобы чужой сервер не прокачал через воркер мегабайты. */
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

/** Документ клиента по адресу (CIMD): только https, без IP, localhost и своей зоны, 5 секунд, тело обрывается на 16 КБ, без редиректов; client_id — тот же адрес. */
async function fetchCimd(id, fetcher) {
  let res;
  const unavailable = refuse("oauth.cimd_unavailable"); // без статуса и текста ошибки: экран входа — не разведчик чужих адресов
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
 * Клиент по client_id: зарегистрированный (DCR) или по адресу (CIMD, документ кэшируется на час). { client } или { error }.
 * Документ CIMD пишется в базу только с persist (код после «Разрешить») или поверх уже записанного: экран входа открыт без пароля,
 * и без этого чужие адреса /c1, /c2… забили бы oauth_clients мимо MAX_DCR_CLIENTS.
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

/** Клиент и адрес возврата для экрана входа: адрес должен быть у клиента и в списке разрешённых. { client } или { error }. */
export async function checkRedirect(env, clientId, redirectUri, opts) {
  const r = await resolveClient(env, clientId, opts);
  if (r.error) return r;
  if (!r.client.redirect_uris.includes(String(redirectUri))) return refuse("oauth.redirect_mismatch");
  if (!redirectAllowed(redirectUri)) return refuse("oauth.redirect_not_listed");
  return {
    client: { id: r.client.id, kind: r.client.kind, name: r.client.name, redirect_host: redirectHost(redirectUri) },
  };
}

/** Проверка клиента на /token: публичному секрет не нужен, конфиденциальному — тот, что выдан при регистрации. */
async function clientAuth(env, clientId, secret, opts) {
  const r = await resolveClient(env, clientId, opts);
  if (r.error) return { error: err(401, "invalid_client", refuse(r.error, r.params)) };
  if (r.client.auth_method !== "none") {
    if (!secret || (await tokenHash(secret)) !== r.client.secret_hash)
      return { error: err(401, "invalid_client", refuse("oauth.secret_invalid")) };
  }
  return { client: r.client };
}

// ---------- кто стоит за подключением ----------

/** Роль, от имени которой можно подключиться: агент (AGENT_KINDS), нанят (active) или на паузе (paused — только чтение). Владелец — admin. */
async function principalOk(env, principal) {
  if (principal === OWNER_ID) return { id: OWNER_ID, owner: true };
  const role = await getRole(env, String(principal || "").toLowerCase());
  if (!role || !AGENT_KINDS.includes(role.kind) || !["active", "paused"].includes(role.state)) return null;
  return { id: role.id, owner: false, role };
}

// ---------- код ----------

/** Код после «Разрешить» (пароль сайт уже проверил). Клиент, адрес возврата, PKCE и resource проверяются здесь же ещё раз. */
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

// ---------- токены ----------

const tokenBody = (access, refresh) => ({
  access_token: access,
  token_type: "Bearer",
  expires_in: ACCESS_TTL_MS / 1000,
  refresh_token: refresh,
  scope: SCOPE,
});

/** /token: обмен кода (authorization_code) или обновление (refresh_token). Ответ — тело RFC 6749 и статус. */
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
    // повтор кода — признак перехвата: гасим выданное по нему (RFC 6749, 4.1.2)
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

/** Подключение ещё живо: не отозвано, роль на месте, у владельца не сменился пароль. Иначе — гасим и null. */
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
      // старый refresh всплыл позже — утечка: гасим подключение
      await revokeGrant(env, prev.id, { now });
      return err(400, "invalid_grant", refuse("oauth.refresh_reused"));
    }
    g = prev; // сетевой повтор в первые две минуты — выдаём новую пару ещё раз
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
 * Кто за access-токеном. 200 — { grant, owner: true } или { grant, role }; 401 — токен известен, но просрочен или подключение
 * погашено ({ error: "expired" | "revoked" }: такие отказы сайт не считает перебором — клиент сам обновит токен или позовёт войти);
 * 404 — токен не наш. resource — адрес MCP, куда пришёл токен: чужой ресурс — как не наш токен.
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

/** Отзыв по токену (RFC 7009): access или refresh — гаснет всё подключение. Неизвестный токен — тоже «готово» (так велит RFC). */
export async function revokeToken(env, tok, { now = Date.now() } = {}) {
  const h = await tokenHash(String(tok || ""));
  const g =
    (await env.DB.prepare("SELECT id FROM oauth_grants WHERE access_hash = ?1").bind(h).first()) ||
    (await env.DB.prepare("SELECT id FROM oauth_grants WHERE refresh_hash = ?1").bind(h).first());
  if (g) await revokeGrant(env, g.id, { now });
  return { status: 200, body: {} };
}

/** Погасить подключение (отпечаток пароля стирается сразу): строка с хешами остаётся 30 дней — для списка в «Штате» и чтобы погасший токен узнавался (401, не перебор). */
export async function revokeGrant(env, id, { now = Date.now() } = {}) {
  const r = await env.DB.prepare(
    "UPDATE oauth_grants SET revoked_at = ?1, pw = NULL WHERE id = ?2 AND revoked_at IS NULL",
  )
    .bind(now, String(id))
    .run();
  return r.meta?.changes === 1;
}

/** Подключения для «Штата»: живые сверху; principal — только этой роли (admin — владелец). */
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
 * Уборка в 02:30: просроченные коды; отозванные и истёкшие подключения старше 30 дней; клиенты без подключений старше 30 дней.
 * Заодно — отпечатки пароля старого вида (несолёный SHA-256): у погашенных стираются, живые переписываются солёными или гаснут.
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

// ---------- HTTP: /api/oauth/* (под паролем админки, зовёт только сайт) ----------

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
 * POST /api/oauth/register (метаданные клиента) · POST /api/oauth/client { client_id, redirect_uri } · POST /api/oauth/code
 * { client_id, redirect_uri, code_challenge, code_challenge_method, resource, principal } · POST /api/oauth/token (поля формы /token)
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
