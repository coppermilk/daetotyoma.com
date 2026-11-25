// Перебор пароля и токена: после FAIL_LIMIT неверных попыток с одного ключа — отказ 429 на LOCK_SECONDS (счётчик в D1, таблица auth_fail).
// Считаются только запросы с заголовком Authorization: первый ответ 401 браузеру (без заголовка) попыткой не является.
//
// Ключ счётчика (failKey): у людей — IP (cf-connecting-ip). У подзапросов сайта (Pages Functions админки и MCP) IP — общий исходящий
// адрес Cloudflare, его делят чужие воркеры: их неверные пароли запирали наш сайт (#188). Cloudflare ставит подзапросам воркеров
// заголовок CF-Worker с зоной отправителя; если это зона сайта, ключ — `w:<зона>`: наш сайт запирают только его собственные неверные
// пароли. Чужие значения CF-Worker ключ не меняют (остаётся IP), поэтому подставной заголовок не даёт новых счётчиков для перебора.
import { LINK_DOMAIN } from "../../../shared/site.mjs";

export const FAIL_LIMIT = 10, LOCK_SECONDS = 3600;
export const AUTH_FAIL_SCHEMA = "CREATE TABLE IF NOT EXISTS auth_fail (ip TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0)";

/** Ключ счётчика неверных попыток: `w:<зона сайта>` для подзапросов сайта, иначе IP. siteZone — для тестов. */
export function failKey(request, siteZone = LINK_DOMAIN) {
  const worker = (request.headers.get("cf-worker") || "").trim().toLowerCase();
  if (worker && siteZone && worker === siteZone) return `w:${worker}`;
  return request.headers.get("cf-connecting-ip") || "unknown";
}

/** Замок перед проверкой: заперт — { locked }, пароль верен — { ok: true }, неверен — { ok: false } (и счётчик +1). */
export async function gate(env, request, check, { now = Date.now(), siteZone = LINK_DOMAIN } = {}) {
  const key = failKey(request, siteZone);
  const rec = (await env.DB.prepare("SELECT n, until FROM auth_fail WHERE ip = ?").bind(key).first()) || { n: 0, until: 0 };
  if (rec.until > now) return { locked: true };
  if (check(env, request)) return { ok: true };
  if (request.headers.get("authorization")) {
    // одним запросом: счётчик растёт в базе, а не из прочитанного значения — параллельные попытки не проскакивают мимо лимита
    const r = await env.DB.prepare(
      "INSERT INTO auth_fail (ip, n, until, at) VALUES (?1, 1, 0, ?2) ON CONFLICT(ip) DO UPDATE SET "
      + "n = CASE WHEN auth_fail.n + 1 >= ?3 THEN 0 ELSE auth_fail.n + 1 END, until = CASE WHEN auth_fail.n + 1 >= ?3 THEN ?4 ELSE auth_fail.until END, at = ?2 RETURNING until",
    ).bind(key, now, FAIL_LIMIT, now + LOCK_SECONDS * 1000).first();
    if (r?.until > now) return { locked: true };
  }
  return { ok: false };
}
