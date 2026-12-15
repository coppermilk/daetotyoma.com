// Cloudflare AI Gateway spend for the current month: the third line of the run stop next to the Claude plan percentages.
// An agent in GitHub Actions spends through the gateway, and the subscription percentage stop did not see that spend. Once an hour (the go cron) the worker takes
// the sum of the cost estimate from Cloudflare GraphQL Analytics (dataset aiGatewayRequestsAdaptiveGroups, sum { cost }; the window is the calendar
// month in UTC, which is under 32 days) and stores it in `meta` under the key team_gateway. This is an estimate by tokens, not the provider's bill.
// Tyoma enters the ceiling and threshold on the page (limit.mjs); Cloudflare's own Spend limits ceiling cannot be read through the API.
// Secret CF_API_TOKEN (Account Analytics Read) and variable CF_ACCOUNT_ID — the same as for the traffic archive (traffic.mjs, docs/SECRETS.md).
// No setting or no answer — the error is written next to the previous number and the stop does not turn on: a read failure must not stop the team.

import { Refused } from "../../../shared/refusal.mjs";

export const GATEWAY = { key: "team_gateway", capUsd: 20, refreshMs: 50 * 60_000, timeoutMs: 25_000 };

const API = (env) => (env.CF_API_BASE || "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
/** Start of the calendar month in UTC for the moment ms. */
export const monthStart = (ms) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
/** Start of the next month in UTC: when the gateway counter resets. */
export const nextMonthStart = (ms) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
};
export const monthKey = (ms) => new Date(ms).toISOString().slice(0, 7);

// Our own reason is thrown as Refused with a code (shared/refusal.mjs); the words of Cloudflare stay an Error with text.
/** Query to Cloudflare: the sum of the cost estimate for the month, in dollars. Throws an Error with a clear message. */
export async function fetchGatewaySpend(env, now = Date.now()) {
  if (!env?.CF_API_TOKEN || !env?.CF_ACCOUNT_ID) throw new Refused("gateway.not_configured");
  const from = new Date(monthStart(now)).toISOString(),
    to = new Date(now).toISOString();
  const query = `{ viewer { accounts(filter: { accountTag: ${JSON.stringify(String(env.CF_ACCOUNT_ID))} }) { aiGatewayRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: ${JSON.stringify(from)}, datetime_leq: ${JSON.stringify(to)} }) { sum { cost } } } } }`;
  const res = await fetch(`${API(env)}/graphql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(GATEWAY.timeoutMs),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Cloudflare API ${res.status}: ${JSON.stringify(data?.errors || data).slice(0, 160)}`);
  if (data?.errors?.length)
    throw new Error(
      `GraphQL: ${data.errors
        .map((e) => e.message)
        .join("; ")
        .slice(0, 200)}`,
    );
  const groups = data?.data?.viewer?.accounts?.[0]?.aiGatewayRequestsAdaptiveGroups;
  if (!Array.isArray(groups)) throw new Refused("gateway.no_data");
  const usd = groups.reduce((sum, g) => sum + (Number(g?.sum?.cost) || 0), 0);
  return Math.round(usd * 10_000) / 10_000;
}

/** Stored number → { usd, month, fetched_at, checked_at, error } or null. Broken — as empty. */
export function parseSpend(raw) {
  let s = null;
  try {
    s = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    s = null;
  }
  if (!s || typeof s !== "object") return null;
  return {
    usd: Number.isFinite(s.usd) && s.usd >= 0 ? s.usd : null,
    month: typeof s.month === "string" ? s.month : null,
    fetched_at: typeof s.fetched_at === "string" ? s.fetched_at : null,
    checked_at: typeof s.checked_at === "string" ? s.checked_at : null,
    error: typeof s.error === "string" && s.error ? s.error.slice(0, 240) : null,
  };
}
export async function readSpend(env) {
  if (!env?.DB) return null;
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?")
    .bind(GATEWAY.key)
    .first()
    .catch(() => null);
  return parseSpend(row?.v ?? null);
}

/** Hourly cron: refresh the number. A fresh one (≤ refreshMs, same month, no error) is not reread. Returns the stored state. */
export async function refreshGateway(env, now = Date.now(), { fetchFn } = {}) {
  if (!env?.DB) return null;
  const prev = await readSpend(env);
  const fresh =
    prev &&
    !prev.error &&
    prev.month === monthKey(now) &&
    prev.fetched_at &&
    now - Date.parse(prev.fetched_at) < GATEWAY.refreshMs;
  if (fresh) return prev;
  const stamp = new Date(now).toISOString();
  let next;
  try {
    const usd = await (fetchFn ? fetchFn(env, now) : fetchGatewaySpend(env, now));
    next = { usd, month: monthKey(now), fetched_at: stamp, checked_at: stamp, error: null };
  } catch (e) {
    // the previous number (if it is the same month) stays visible; the stop is computed from it as before, the error goes next to it
    const keep = prev && prev.month === monthKey(now) ? prev : null;
    next = {
      usd: keep?.usd ?? null,
      month: keep?.month ?? null,
      fetched_at: keep?.fetched_at ?? null,
      checked_at: stamp,
      // our own reason is stored as its code (the edge puts the phrase in), a third party's message stays text
      error: (e instanceof Refused ? e.code : String(e?.message || e)).slice(0, 240),
    };
  }
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2")
    .bind(GATEWAY.key, JSON.stringify(next))
    .run();
  return next;
}
