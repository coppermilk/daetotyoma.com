// Password check and brute-force counter: one definition for the Pages functions and both workers.
// Before this module each of the three had its own copy of the limits, of the Basic parser and of the
// constant-time comparison (docs/ARCHITECTURE.md, issue 2).
//
// What lives here is pure: the limits, the parser, the comparison and the counter step. Where the counter
// is stored stays with the caller — the Pages functions keep it in KV, the worker go in D1 (one atomic
// statement), the worker social in the data-centre cache — because each of them has a different store at hand.

/** Failed attempts with an Authorization header from one key before the lock. */
export const FAIL_LIMIT = 10;
/** How long the lock lasts, seconds. */
export const LOCK_SECONDS = 3600;

const encoder = new TextEncoder();
const bytes = (v) => (v instanceof Uint8Array ? v : encoder.encode(String(v ?? "")));

/** Constant-time comparison of two strings or byte arrays: the time does not depend on where they differ. */
export function safeEqual(a, b) {
  const x = bytes(a),
    y = bytes(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

/**
 * Password bytes from "Authorization: Basic …": everything after the first colon, the user name is ignored.
 * null — no header, another scheme or broken base64.
 */
export function basicPassword(request) {
  const m = (request.headers.get("authorization") || "").match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  try {
    const raw = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    return raw.slice(raw.indexOf(58) + 1);
  } catch {
    return null;
  }
}

/** Does the request carry this password (Basic)? An empty expected password never matches. */
export function passwordMatches(request, password) {
  if (!password) return false;
  const given = basicPassword(request);
  return given !== null && safeEqual(given, password);
}

/**
 * Log line a worker writes each time the password opens a closed address from outside (never for the build key or for
 * calls through the Internal entrypoint). It is the evidence for the switch API_PASSWORD=off: no such lines in the
 * worker's logs over the observation period — nothing outside depends on the password any more
 * (docs/DEPLOY.md, «Trust boundaries»). The line carries the method and the path only: no query, no address of the caller.
 */
export const PASSWORD_LOGIN = "auth: password";
export const passwordLoginLine = (request) => `${PASSWORD_LOGIN} ${request.method} ${new URL(request.url).pathname}`;

/** Token from "Authorization: Bearer …", or "" when there is none. */
export function bearerToken(request) {
  const m = (request.headers.get("authorization") || "").match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : "";
}

/** Does the request carry this key as a Bearer token? An empty expected key never matches. */
export const keyMatches = (request, key) => !!key && safeEqual(bearerToken(request), key);

/** Is the counter locked at this moment? */
export const isLocked = (rec, now = Date.now()) => (rec?.until || 0) > now;

/** The counter after one more failed attempt: the limit reached — lock for LOCK_SECONDS and start over. */
export function failStep(rec, now = Date.now()) {
  const n = (rec?.n || 0) + 1;
  return n >= FAIL_LIMIT ? { n: 0, until: now + LOCK_SECONDS * 1000 } : { n, until: rec?.until || 0 };
}

/**
 * Counter store in the Cloudflare cache of the current data centre: no setup and no KV writes, but every
 * data centre counts on its own. `name` separates the counters of different services.
 */
export function cacheFailStore(name, cache = null) {
  const keyOf = (key) => new Request(`https://${name}.invalid/${encodeURIComponent(key)}`);
  // asked on every call, not when the module loads: the cache belongs to the request, not to the start-up
  const store = () => cache ?? globalThis.caches?.default ?? null;
  return {
    async read(key) {
      const hit = await store()
        ?.match(keyOf(key))
        .catch(() => null);
      return hit ? await hit.json().catch(() => ({ n: 0, until: 0 })) : { n: 0, until: 0 };
    },
    async write(key, rec) {
      await store()
        ?.put(
          keyOf(key),
          new Response(JSON.stringify(rec), {
            headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${LOCK_SECONDS}` },
          }),
        )
        .catch(() => {});
    },
  };
}

/**
 * One gate for a counter kept in a read/write store (KV, cache): { locked } — refuse with 429, { ok: true } —
 * let through, { ok: false } — refuse; a failed attempt is counted only when `attempted` (a boolean, or a function
 * asked after the check has failed): a request without credentials is the browser's first probe, not an attempt.
 * @param {{ read: (key: string) => Promise<any>, write: (key: string, rec: any) => Promise<any> }} store
 * @param {string} key
 * @param {() => boolean | Promise<boolean>} check
 * @param {{ attempted?: boolean | (() => boolean), now?: number }} [opts]
 */
export async function countedGate(store, key, check, { attempted = true, now = Date.now() } = {}) {
  const rec = await store.read(key);
  if (isLocked(rec, now)) return { locked: true };
  if (await check()) return { ok: true };
  if (typeof attempted === "function" ? attempted() : attempted) await store.write(key, failStep(rec, now));
  return { ok: false };
}
