// A short cache of read commands for admin pages: Today gathers ten commands, Queue five, and they make up the second of response
// time, not the network. Three things on one store (the Cloudflare Cache API, caches.default):
//  1. a fresh copy — a command answer lives ttl seconds (30–60): reopening the page does not call the workers again;
//  2. the last good copy — if a command did not answer (the board service refused under frequent requests), the page shows the
//     previous answer marked «copy from HH:MM» instead of emptiness; the copy is kept a day (KEEP_S);
//  3. timing — how long each command took and where the answer came from (live · cache · stale), for the Server-Timing header.
// One's own writes are visible at once: after any POST and PUT the router sets the WRITE_COOKIE cookie with the write time, and a
// copy taken before that time is not fresh — «Done» on Today will not show the task again. Agent writes (MCP) arrive within ttl.
// The cache is only a page view: MCP, /admin/api/ and write forms call run() directly and do not see the cache (rule 11 untouched).
// No store (tests, a local run without Cloudflare) — the command just runs.
import { t } from "../../shared/phrases/admin.mjs";

/** How long the last good copy is kept, in seconds. */
export const KEEP_S = 86_400;
/** The «when did I last write something» cookie (milliseconds): older copies are not shown as fresh. */
export const WRITE_COOKIE = "adm_w";
const HOST = "https://admin-cache.invalid/v1/";
const store = () => {
  try {
    return globalThis.caches?.default || null;
  } catch {
    return null;
  }
};
const sorted = (o) =>
  Object.fromEntries(
    Object.entries(o || {})
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
export const cacheKey = (name, input = {}) =>
  `${HOST}${encodeURIComponent(name)}?i=${encodeURIComponent(JSON.stringify(sorted(input)))}`;

/** The time of one's last write from the request cookie; no cookie — 0. */
export function writtenAt(request) {
  const m = String(request?.headers?.get?.("cookie") || "").match(
    new RegExp(`(?:^|;\\s*)${WRITE_COOKIE}=(\\d{10,16})`),
  );
  return m ? Number(m[1]) : 0;
}
/** The Set-Cookie header after a write: lives as long as the longest fresh copy (ten minutes with a margin). */
export const writeCookie = (now = Date.now()) =>
  `${WRITE_COOKIE}=${now}; Path=/admin; Max-Age=600; HttpOnly; Secure; SameSite=Lax`;

async function readCopy(key) {
  const c = store();
  if (!c) return null;
  try {
    const hit = await c.match(new Request(key));
    const j = hit ? await hit.json() : null;
    return j && Number.isFinite(j.at) && j.r ? j : null;
  } catch {
    return null;
  }
}
async function writeCopy(key, copy, keep) {
  const c = store();
  if (!c) return;
  try {
    await c.put(
      new Request(key),
      new Response(JSON.stringify(copy), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${keep}` },
      }),
    );
  } catch {
    /* the cache is a speed-up, not a duty */
  }
}
/**
 * A read command through the cache: run — the registry executor (commands.mjs → run), ttl — how many seconds the copy is fresh,
 * fresh — do not read the copy (the «Refresh now» button). The answer is the same { ok, data, error, summary } plus cache:
 * { from: "live" | "cache" | "stale", at }. The command did not answer but a copy exists — an ok answer with the previous data and
 * cache.from = "stale", cache.error — the reason in words.
 */
export async function cachedRun(
  run,
  name,
  ctx,
  input = {},
  { ttl = 45, keep = KEEP_S, fresh = false, now = Date.now() } = {},
) {
  const key = cacheKey(name, input),
    started = Date.now();
  const note = (from) => {
    ctx?.timings?.push({ name, ms: Date.now() - started, from });
  };
  const copy = await readCopy(key);
  if (!fresh && copy && now - copy.at < ttl * 1000 && copy.at > (ctx?.freshAfter || 0)) {
    note("cache");
    return { ...copy.r, cache: { from: "cache", at: copy.at } };
  }
  const r = await run(name, ctx, input);
  if (r?.ok) {
    note("live");
    await writeCopy(key, { at: now, r: { ok: true, data: r.data, summary: r.summary || "" } }, keep);
    return { ...r, cache: { from: "live", at: now } };
  }
  if (copy && now - copy.at < keep * 1000) {
    note("stale");
    return { ...copy.r, cache: { from: "stale", at: copy.at, error: r?.error || t("usage.noAnswer") } };
  }
  note("fail");
  return r;
}

/** Time a part of the page that is not a command (a build snapshot, KV marks): it goes into Server-Timing too. */
export async function timed(ctx, name, promise) {
  const started = Date.now();
  try {
    return await promise;
  } finally {
    ctx?.timings?.push({ name, ms: Date.now() - started, from: "live" });
  }
}

/** The Server-Timing header value from the context's timings: «board;dur=12;desc="cache", team;dur=230;desc="live", total;dur=260». */
export function serverTiming(ctx, started = 0) {
  const parts = (ctx?.timings || []).map(
    (t) => `${String(t.name).replace(/[^a-z0-9_-]/gi, "_")};dur=${Math.max(0, Math.round(t.ms))};desc="${t.from}"`,
  );
  if (started) parts.push(`total;dur=${Math.max(0, Date.now() - started)}`);
  return parts.join(", ");
}
