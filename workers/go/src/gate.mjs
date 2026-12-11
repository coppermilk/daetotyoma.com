// Перебор пароля и токена: после FAIL_LIMIT неверных попыток с одного ключа — отказ 429 на LOCK_SECONDS (счётчик в D1, таблица auth_fail).
// Считаются только запросы с заголовком Authorization: первый ответ 401 браузеру (без заголовка) попыткой не является.
//
// Ключ счётчика (failKey): у людей — IP (cf-connecting-ip). У подзапросов сайта (Pages Functions админки и MCP) IP — общий исходящий
// адрес Cloudflare, его делят чужие воркеры: их неверные пароли запирали наш сайт (#188). Cloudflare ставит подзапросам воркеров
// заголовок CF-Worker с зоной отправителя; если это зона сайта, ключ — `w:<зона>`: наш сайт запирают только его собственные неверные
// пароли. Чужие значения CF-Worker ключ не меняют (остаётся IP), поэтому подставной заголовок не даёт новых счётчиков для перебора.
// CF-Worker верим, только если cf-connecting-ip — адрес Cloudflare (его ставит край Cloudflare, клиент снаружи не подделает): иначе
// десять curl с «CF-Worker: <зона сайта>» с любого адреса запирали бы админку и MCP для всех ролей (Безопасник, #213).
import { LINK_DOMAIN } from "../../../shared/site.mjs";
import { FAIL_LIMIT, LOCK_SECONDS } from "../../../shared/auth.mjs";

// The limits are shared with the Pages functions and the worker social (shared/auth.mjs); the counter itself stays in D1.
export { FAIL_LIMIT, LOCK_SECONDS };
export const AUTH_FAIL_SCHEMA =
  "CREATE TABLE IF NOT EXISTS auth_fail (ip TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0)";

// Диапазоны Cloudflare — https://www.cloudflare.com/ips/ (ips-v4, ips-v6), список сверен 25.11.2026. С 2a06:98c0::/29 ходят
// подзапросы воркеров. Остаток риска: подзапрос из любого чужого воркера может прислать «CF-Worker» с зоной сайта — тот же круг, что до
// этой правки (свой воркер на адресе Cloudflare); полностью закрывает service binding Pages → go (защищённое, решает Тёма).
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

/** Адрес в число (BigInt) и его ширина в битах; null — не адрес. */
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

/** Входит ли адрес в диапазоны Cloudflare. */
export function isCloudflareIp(ip) {
  const b = ipBits(ip);
  if (!b) return false;
  return RANGES.some((r) => r.w === b.w && b.v >> r.shift === r.v >> r.shift);
}

/** Ключ счётчика неверных попыток: `w:<зона сайта>` для подзапросов сайта, иначе IP. siteZone — для тестов. */
export function failKey(request, siteZone = LINK_DOMAIN) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const worker = (request.headers.get("cf-worker") || "").trim().toLowerCase();
  if (worker && siteZone && worker === siteZone && isCloudflareIp(ip)) return `w:${worker}`;
  return ip;
}

/** Замок перед проверкой: заперт — { locked }, пароль верен — { ok: true }, неверен — { ok: false } (и счётчик +1). */
export async function gate(env, request, check, { now = Date.now(), siteZone = LINK_DOMAIN } = {}) {
  const key = failKey(request, siteZone);
  const rec = (await env.DB.prepare("SELECT n, until FROM auth_fail WHERE ip = ?").bind(key).first()) || {
    n: 0,
    until: 0,
  };
  if (rec.until > now) return { locked: true };
  if (check(env, request)) return { ok: true };
  if (request.headers.get("authorization")) {
    // одним запросом: счётчик растёт в базе, а не из прочитанного значения — параллельные попытки не проскакивают мимо лимита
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
