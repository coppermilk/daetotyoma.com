// Частота с одного адреса: счётчик за минуту в кэше Cloudflare дата-центра (без базы и без квот). Общий для воркера go — события маячка
// (behavior.mjs: выше лимита — молча 204), переходы по коротким ссылкам (index.mjs: выше лимита — строка с bot=1, редирект как был) —
// и сайта: регистрация клиентов OAuth и экран входа (functions/oauth/: выше лимита — 429).
export const RATE_PER_MINUTE = 60;
const rateKey = (prefix, ip, minute) =>
  new Request(`https://${prefix}-rate.invalid/${encodeURIComponent(ip)}/${minute}`);
/** true, если с этого cf-connecting-ip за текущую минуту под этим префиксом пришло больше limit запросов (этот — включительно). */
export async function overRate(request, prefix, limit = RATE_PER_MINUTE, now = Date.now()) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown",
    minute = Math.floor(now / 60_000),
    key = rateKey(prefix, ip, minute);
  const hit = await caches.default.match(key).catch(() => null);
  const n = (hit ? Number(await hit.text().catch(() => 0)) : 0) + 1;
  await caches.default
    .put(key, new Response(String(n), { headers: { "Cache-Control": "public, max-age=120" } }))
    .catch(() => {});
  return n > limit;
}
