// «Tyoma in the admin»: an admin page opened with the password makes the go worker mark last_seen_at of the owner role
// (POST /api/team/presence), and isLive (shared/org.mjs) shows a green dot on the admin avatar for the same five minutes as for
// agents by token. Page visits and actions (forms, board buttons) mark it; background script requests (the graph once a minute,
// static files) do not: an open and forgotten tab does not keep the dot.
import { context } from "./commands.mjs";

const EVERY_MS = 60_000;
let sentAt = 0; // per isolate: the worker marks no more than once a minute, extra calls are of no use to it

/** A page visit (Sec-Fetch-Dest: document; a browser without the header counts as a visit) or an action (not GET); not a background fetch. */
export function isActivity(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return true;
  return (request.headers.get("sec-fetch-dest") || "document") === "document";
}

/** Mark presence before rendering the page (the admin avatar on it already has the dot). Once a minute per isolate, the worker answer
 *  is awaited at most two seconds, a worker failure does not affect the page. */
export async function touchAdmin(env, request, now = Date.now()) {
  if (!isActivity(request) || now - sentAt < EVERY_MS) return false;
  sentAt = now;
  await context(env, request)
    .callGo("/api/team/presence", { method: "POST", timeoutMs: 2_000 })
    .catch(() => {});
  return true;
}
