// The Google sign-in session for the admin: a signed cookie instead of a password on every request.
// The value is «v1.<data>.<signature>»: data — JSON { sub, email, exp } in base64url, signature — HMAC-SHA256 with the ADMIN_SESSION_KEY secret.
// The signature is checked by crypto.subtle.verify (constant-time comparison). A session lives at most SESSION_SECONDS and ends at
// once if the address was removed from ADMIN_GOOGLE_EMAILS: the list is read on every request. No dependency on html.mjs — authorized() calls it.
import { b64url } from "../../shared/oauth.mjs";

export const SESSION_COOKIE = "__Host-admin";
export const SESSION_SECONDS = 12 * 3600;

const enc = new TextEncoder();
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const encodeJson = (data) => b64url(enc.encode(JSON.stringify(data)));
export const decodeJson = (s) => JSON.parse(new TextDecoder().decode(unb64url(s)));

const hmacKey = (secret) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** A signed cookie value: the data and their HMAC. */
export async function sign(secret, data) {
  const body = `v1.${encodeJson(data)}`;
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body)));
  return `${body}.${b64url(mac)}`;
}
/** The data of a signed value; the signature does not match or the value is broken — undefined. */
export async function unsign(secret, value) {
  const m = /^(v1\.[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(value || ""));
  if (!secret || !m) return undefined;
  try {
    const mac = unb64url(m[2]);
    // Canonical encoding only: the low bits of the last base64url character are padding; without the check a signature would have several forms.
    if (b64url(mac) !== m[2]) return undefined;
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), mac, enc.encode(m[1]));
    return ok ? decodeJson(m[1].slice(3)) : undefined;
  } catch {
    return undefined;
  }
}

/** Allowed addresses: ADMIN_GOOGLE_EMAILS separated by commas or spaces, exact, lower case; «*@domain» masks do not work. */
export function allowedEmails(env) {
  return String(env.ADMIN_GOOGLE_EMAILS || "")
    .split(/[\s,;]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^[^@\s*]+@[^@\s*]+$/.test(x));
}

/** Google sign-in is configured: a client, a session key and at least one address in the list. */
export const googleReady = (env) =>
  !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ADMIN_SESSION_KEY && allowedEmails(env).length);

export function cookieValue(request, name) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}
/** A cookie with the __Host- prefix: https only, this host only, path /, not available to scripts. */
export const setCookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

/** Who signed in through Google: { sub, email, exp } or undefined (no cookie, forged, expired, address removed from the list). */
export async function readSession(env, request, now = Date.now()) {
  const data = await unsign(env.ADMIN_SESSION_KEY, cookieValue(request, SESSION_COOKIE));
  if (!data || typeof data.exp !== "number" || typeof data.email !== "string") return undefined;
  const sec = Math.floor(now / 1000);
  if (data.exp <= sec || data.exp > sec + SESSION_SECONDS) return undefined;
  return allowedEmails(env).includes(data.email.toLowerCase()) ? data : undefined;
}
