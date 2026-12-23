// The social side of the event registry: a video came out → tell the go worker at once instead of waiting for the hourly
// cycle. go catches the event in POST /api/signals (idempotent by the network+id key), and "no TG post 10 minutes later"
// is checked by POST /api/signals/tick, which the cron calls. The rules are not here (shared/event-rules.mjs,
// docs/EVENTS.md): the worker is only the event source.
// The module is pure: KV, fetch and the address come from outside, so tests/social-events.test.mjs runs it without
// Cloudflare.

import { GO_URL } from "../../../shared/site.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const PENDING_KEY = "fresh:pending"; // unsent events: [{ network, id, title, published_at, queued_at }]
export const LAST_ERROR_KEY = "fresh:events:error"; // the last send error written to the journal (so as not to write the same thing every five minutes)
// Videos, not pins: a "fresh" Pinterest pin is no reason to wake the Telegram post author
export const EVENT_NETWORKS = ["tiktok", "instagram", "youtube"];
// Older is not an event: a network's first sync returns twenty old videos at once, and after a long go outage a
// month-old video must not wake anyone
export const MAX_AGE_MS = 48 * 3600_000;
const TIMEOUT_MS = 8000;
// One repeat after a timeout or a network error: go is busy for a moment during a manual refresh, and a lost tick loses the
// "no post 10 minutes later" check. go takes both calls idempotently (signals by network+id, tick by deadline).
const ATTEMPTS = 2;

/** Sign-in header for go: the service password, as in the worker's other calls to go (Basic); no new secret. */
export function eventsAuth(env) {
  if (env.DASHBOARD_PASSWORD) return `Basic ${btoa(`admin:${env.DASHBOARD_PASSWORD}`)}`;
  return null;
}

const iso = (v) => {
  if (v == null || v === "") return null;
  const t = typeof v === "number" || /^\d+$/.test(String(v)) ? Number(v) * 1000 : Date.parse(v); // TikTok gives create_time in seconds
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** video_fresh events for a network's new ids: title and release time come from the freshly synced feed. */
export function videoEvents(network, feed, ids, now = Date.now()) {
  if (!EVENT_NETWORKS.includes(network)) return [];
  const rows = network === "tiktok" ? feed?.videos : feed?.items;
  const byId = new Map((rows || []).map((r) => [String(r.id), r]));
  const out = [];
  for (const id of ids) {
    const r = byId.get(String(id));
    if (!r) continue; // the feed gave no id (photo, private video) — not a video
    if (network === "instagram" && r.type && r.type !== "REELS") continue; // photos and carousels are not videos
    const published_at = iso(r.create_time ?? r.timestamp ?? r.published_at);
    if (published_at && now - Date.parse(published_at) > MAX_AGE_MS) continue;
    const title = String(r.title || r.video_description || r.caption || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    out.push({ network, id: String(id), ...(title ? { title } : {}), ...(published_at ? { published_at } : {}) });
  }
  return out;
}

/** Request to go. An error is a coded refusal (shared/refusal.mjs), without secrets; throws no exceptions. */
export async function callGo(env, path, body, { fetchImpl = fetch, goUrl = GO_URL } = {}) {
  // Over the service binding (env.GO_API, entrypoint Internal of the worker go) the call needs no password; without the
  // binding it goes to the public address with the password, as before.
  const bound = env.GO_API?.fetch ? env.GO_API : null;
  const auth = bound ? null : eventsAuth(env);
  if (!bound && !auth) return { ok: false, ...refuse("socialevents.no_service_password") };
  const send = () => {
    const init = {
      method: "POST",
      headers: { ...(auth ? { Authorization: auth } : {}), "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(TIMEOUT_MS), // a fresh signal for each attempt
    };
    return bound ? bound.fetch(`${goUrl}${path}`, init) : fetchImpl(`${goUrl}${path}`, init);
  };
  let failure;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const res = await send();
      return res.ok
        ? { ok: true, status: res.status }
        : { ok: false, status: res.status, ...refuse("socialevents.go_answered", { status: res.status }) };
    } catch (err) {
      failure = err; // a thrown error is a timeout or a network failure: worth one more try; an answer of go is final
    }
  }
  return {
    ok: false,
    ...refuse("socialevents.go_unreachable", { message: String(failure.message || failure).slice(0, 120) }),
  };
}

const pendingOf = async (kv) => (await kv.get(PENDING_KEY)) || [];

/** Queue events for sending (a repeat of the same network+id does not grow the queue). */
export async function queueFresh(kv, events, now = Date.now()) {
  if (!events.length) return;
  const pending = await pendingOf(kv);
  const have = new Set(pending.map((e) => `${e.network}:${e.id}`));
  const add = events
    .filter((e) => !have.has(`${e.network}:${e.id}`))
    .map((e) => ({ ...e, queued_at: new Date(now).toISOString() }));
  if (add.length) await kv.put(PENDING_KEY, [...pending, ...add]);
}

/**
 * Send the queue to go: each event is a separate POST /api/signals; removed only after a 2xx answer.
 * `skip` — keys this run has already tried (nothing to retry in the same run). Returns { sent, failed, errors, tried };
 * errors: [{ event: "<network> <id>", error, params }] — the refusal as a code; index.mjs writes the line of the journal.
 */
export async function flushFresh(env, kv, { fetchImpl, goUrl, skip = new Set(), now = Date.now() } = {}) {
  const pending = await pendingOf(kv);
  if (!pending.length) return { sent: 0, failed: 0, errors: [], tried: new Set() };
  const keep = [],
    errors = [],
    tried = new Set();
  let sent = 0;
  for (const e of pending) {
    const key = `${e.network}:${e.id}`;
    // too old — do not send, and drop it from the queue (go has been down long: the video is no longer "fresh")
    if (e.published_at && now - Date.parse(e.published_at) > MAX_AGE_MS) continue;
    if (e.queued_at && now - Date.parse(e.queued_at) > MAX_AGE_MS) continue;
    if (skip.has(key)) {
      keep.push(e);
      continue;
    }
    tried.add(key);
    const { queued_at, ...payload } = e;
    const r = await callGo(env, "/api/signals", { event: "video_fresh", payload }, { fetchImpl, goUrl });
    if (r.ok) sent++;
    else {
      keep.push(e);
      errors.push({ event: `${e.network} ${e.id}`, error: r.error, ...(r.params ? { params: r.params } : {}) });
    }
  }
  if (keep.length !== pending.length) await kv.put(PENDING_KEY, keep);
  return { sent, failed: errors.length, errors, tried };
}

/** go's check: "no TG post 10 minutes later". Called by the cron after freshCheck. */
export const tickEvents = (env, opts) => callGo(env, "/api/signals/tick", {}, opts);

/**
 * A send error goes to the journal once, until its text changes (go not yet deployed: a 404 every five minutes will not
 * fill the journal).
 */
export async function shouldLogError(kv, error) {
  const last = await kv.get(LAST_ERROR_KEY);
  if (!error) {
    if (last) await kv.put(LAST_ERROR_KEY, "");
    return false;
  }
  if (last === error) return false;
  await kv.put(LAST_ERROR_KEY, error);
  return true;
}
