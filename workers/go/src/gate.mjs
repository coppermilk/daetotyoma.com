// Password and token brute force: after FAIL_LIMIT wrong attempts from one key — a 429 refusal for LOCK_SECONDS (counter in D1, table auth_fail).
// Only requests with an Authorization header count: the first 401 to a browser (without the header) is not an attempt.
//
// The counter key (failKey): for people — the IP (cf-connecting-ip). For the site's subrequests (admin Pages Functions and MCP) the IP is Cloudflare's shared
// outgoing address, shared with others' workers: their wrong passwords locked our site. Cloudflare sets the CF-Worker header with the
// sender's zone on worker subrequests; if it is the site's zone, the key is `w:<zone>`: our site is locked only by its own wrong
// passwords. Foreign CF-Worker values do not change the key (it stays the IP), so a forged header gives no new counters for brute force.
// CF-Worker is trusted only if cf-connecting-ip is a Cloudflare address (the Cloudflare edge sets it, an outside client cannot forge it): otherwise
// ten curls with "CF-Worker: <site zone>" from any address would lock the admin and MCP for all roles.
import { LINK_DOMAIN } from "../../../shared/site.mjs";
import { FAIL_LIMIT, LOCK_SECONDS } from "../../../shared/auth.mjs";

// The limits are shared with the Pages functions and the worker social (shared/auth.mjs); the counter itself stays in D1.
export { FAIL_LIMIT, LOCK_SECONDS };
export const AUTH_FAIL_SCHEMA =
  "CREATE TABLE IF NOT EXISTS auth_fail (ip TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0)";

// Cloudflare ranges — https://www.cloudflare.com/ips/ (ips-v4, ips-v6). Worker subrequests come
// from 2a06:98c0::/29. Remaining risk: a subrequest from any foreign worker can send "CF-Worker" with the site's zone — the same circle as before
// this change (an own worker on a Cloudflare address); fully closed by a service binding Pages → go (a protected change, Tyoma decides).
export const CLOUDFLARE_IPS = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
];

/** Address to a number (BigInt) and its width in bits; null — not an address. */
function ipBits(ip) {
  const s = String(ip || "")
    .trim()
    .toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
    const parts = s.split(".").map(Number);
    if (parts.some((n) => n > 255)) return null;
    return { v: parts.reduce((a, n) => (a << 8n) + BigInt(n), 0n), w: 32 };
  }
  if (!s.includes(":") || !/^[0-9a-f:]+$/.test(s)) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [],
    tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return { v: groups.reduce((a, g) => (a << 16n) + BigInt(parseInt(g, 16)), 0n), w: 128 };
}

const RANGES = CLOUDFLARE_IPS.map((cidr) => {
  const [addr, len] = cidr.split("/"),
    b = ipBits(addr),
    n = Number(len);
  return { ...b, n, shift: BigInt(b.w - n) };
});

/** Is the address within Cloudflare's ranges. */
export function isCloudflareIp(ip) {
  const b = ipBits(ip);
  if (!b) return false;
  return RANGES.some((r) => r.w === b.w && b.v >> r.shift === r.v >> r.shift);
}

/** The wrong-attempt counter key: `w:<site zone>` for the site's subrequests, otherwise the IP. siteZone — for tests. */
export function failKey(request, siteZone = LINK_DOMAIN) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const worker = (request.headers.get("cf-worker") || "").trim().toLowerCase();
  if (worker && siteZone && worker === siteZone && isCloudflareIp(ip)) return `w:${worker}`;
  return ip;
}

/** The lock before the check: locked — { locked }, password correct — { ok: true }, wrong — { ok: false } (and counter +1). */
export async function gate(env, request, check, { now = Date.now(), siteZone = LINK_DOMAIN } = {}) {
  const key = failKey(request, siteZone);
  const rec = (await env.DB.prepare("SELECT n, until FROM auth_fail WHERE ip = ?").bind(key).first()) || {
    n: 0,
    until: 0,
  };
  if (rec.until > now) return { locked: true };
  if (check(env, request)) return { ok: true };
  if (request.headers.get("authorization")) {
    // in one query: the counter grows in the database, not from a read value — parallel attempts do not slip past the limit
    const r = await env.DB.prepare(
      "INSERT INTO auth_fail (ip, n, until, at) VALUES (?1, 1, 0, ?2) ON CONFLICT(ip) DO UPDATE SET " +
        "n = CASE WHEN auth_fail.n + 1 >= ?3 THEN 0 ELSE auth_fail.n + 1 END, until = CASE WHEN auth_fail.n + 1 >= ?3 THEN ?4 ELSE auth_fail.until END, at = ?2 RETURNING until",
    )
      .bind(key, now, FAIL_LIMIT, now + LOCK_SECONDS * 1000)
      .first();
    if (r?.until > now) return { locked: true };
  }
  return { ok: false };
}
