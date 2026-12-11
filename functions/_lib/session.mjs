// Сессия входа в админку через Google (задача №332): подписанная cookie вместо пароля на каждый запрос.
// Значение — «v1.<данные>.<подпись>»: данные — JSON { sub, email, exp } в base64url, подпись — HMAC-SHA256 секретом ADMIN_SESSION_KEY.
// Подпись сверяет crypto.subtle.verify (сравнение за постоянное время). Сессия живёт не дольше SESSION_SECONDS и гаснет сразу,
// если адрес убрали из ADMIN_GOOGLE_EMAILS: список читается на каждом запросе. Модуль без зависимостей от html.mjs — его зовёт authorized().
import { b64url } from "../../shared/oauth.mjs";

export const SESSION_COOKIE = "__Host-admin";
export const SESSION_SECONDS = 12 * 3600;

const enc = new TextEncoder();
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const encodeJson = (data) => b64url(enc.encode(JSON.stringify(data)));
export const decodeJson = (s) => JSON.parse(new TextDecoder().decode(unb64url(s)));

const hmacKey = (secret) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** Подписанное значение для cookie: данные и их HMAC. */
export async function sign(secret, data) {
  const body = `v1.${encodeJson(data)}`;
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body)));
  return `${body}.${b64url(mac)}`;
}
/** Данные подписанного значения; подпись не сошлась или значение битое — undefined. */
export async function unsign(secret, value) {
  const m = /^(v1\.[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(value || ""));
  if (!secret || !m) return undefined;
  try {
    const mac = unb64url(m[2]);
    // Только каноническая запись: у последнего знака base64url младшие биты — заполнение, без проверки у подписи было бы несколько видов.
    if (b64url(mac) !== m[2]) return undefined;
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), mac, enc.encode(m[1]));
    return ok ? decodeJson(m[1].slice(3)) : undefined;
  } catch {
    return undefined;
  }
}

/** Адреса, которых пускают: ADMIN_GOOGLE_EMAILS через запятую или пробел, точные, в нижнем регистре; маски «*@домен» не действуют. */
export function allowedEmails(env) {
  return String(env.ADMIN_GOOGLE_EMAILS || "")
    .split(/[\s,;]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^[^@\s*]+@[^@\s*]+$/.test(x));
}

/** Вход через Google настроен: клиент, ключ сессии и хоть один адрес в списке. */
export const googleReady = (env) =>
  !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ADMIN_SESSION_KEY && allowedEmails(env).length);

export function cookieValue(request, name) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}
/** Cookie с префиксом __Host-: только https, только этот хост, путь /, недоступна скриптам. */
export const setCookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

/** Кто вошёл через Google: { sub, email, exp } или undefined (нет cookie, подделка, срок вышел, адрес убрали из списка). */
export async function readSession(env, request, now = Date.now()) {
  const data = await unsign(env.ADMIN_SESSION_KEY, cookieValue(request, SESSION_COOKIE));
  if (!data || typeof data.exp !== "number" || typeof data.email !== "string") return undefined;
  const sec = Math.floor(now / 1000);
  if (data.exp <= sec || data.exp > sec + SESSION_SECONDS) return undefined;
  return allowedEmails(env).includes(data.email.toLowerCase()) ? data : undefined;
}
