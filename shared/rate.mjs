// Rate from one address: a per-minute counter in the Cloudflare data center cache (no database, no quotas). Shared by the go
// worker — beacon events (behavior.mjs: over the limit — a silent 204) and short link clicks (index.mjs: over the limit — a row
// with bot=1, the redirect as usual) — and by the site: OAuth client registration and the sign-in screen (functions/oauth/:
// over the limit — 429).
export const RATE_PER_MINUTE = 60;
const rateKey = (prefix, ip, minute) =>
  new Request(`https://${prefix}-rate.invalid/${encodeURIComponent(ip)}/${minute}`);
/** true if more than `limit` requests (this one included) came from this cf-connecting-ip under this prefix this minute. */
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
