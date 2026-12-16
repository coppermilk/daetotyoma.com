// MCP server for AI marketers — the same tools as the admin, from the same registry: MCP and the admin both call one command registry,
// no two parallel implementations. Tools are COMMANDS from functions/_lib/commands.mjs, resources — RESOURCES (documents from the
// build /admin/docs.json), prompts — PROMPTS, skills — SKILLS. The protocol of both eras (2026-07-28 and 2025-11-25 and earlier) is the
// official SDK, functions/_lib/mcp-server.mjs; this file is the front door: Origin, sign-in, brute force and clear refusals the SDK
// does not know.
// Access — Authorization: Bearer, two ways in (functions/_lib/mcp-tokens.mjs): a role token dt_… (a role from the team,
// workers/go/src/team.mjs; hiring — the admin's Team section, the token is issued once and revoked on firing) and an OAuth token
// dto_… (claude.ai and other clients sign in through /oauth/authorize with the admin password — on behalf of Tyoma the owner or a
// role; functions/_lib/oauth.mjs). The read right sees and calls only read commands, write — writes too; a paused role only reads;
// scope admin commands (hiring, role card, deleting links) are only for the owner through OAuth, unavailable to agents. The board
// signature is the role name (for the owner — «админ»), a parameter cannot replace it. A 401 answer names the sign-in metadata
// (resource_metadata, RFC 9728): from it the client finds the authorization server itself. Token brute force — the same per-IP counter
// as the admin password (10 wrong → 429 for an hour). Details — docs/MCP.md.
import { text, throttle, call, goUrl } from "./_lib/html.mjs";
import { context, command } from "./_lib/commands.mjs";
import { resolveRole, canReview, refusalOf } from "./_lib/mcp-tokens.mjs";
import { loadAccess } from "./_lib/access.mjs";
import { endpoints } from "../shared/oauth.mjs";
import { badOrigin, refusal, serve } from "./_lib/mcp-server.mjs";
import { t } from "../shared/phrases/admin.mjs";

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
};
const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const respond = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...HEADERS },
  });

/** The SDK response with the site's headers: CORS, no cache and no indexing; JSON gets a charset like every site response (Cyrillic). */
function withHeaders(res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(HEADERS)) headers.set(k, v);
  if (headers.get("content-type") === "application/json")
    headers.set("content-type", "application/json; charset=utf-8");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function onRequest({ request, env, waitUntil }) {
  // Origin of a browser client (MCP spec: check it, a foreign one — 403): sign-in is by Bearer only, without cookies anyway; the rule
  // cuts off «null» and non-https pages without bothering server clients (no Origin), Inspector on localhost and claude.ai
  if (badOrigin(request.headers.get("origin")))
    return respond(rpcError(null, -32600, t("mcp.badOrigin", { origin: request.headers.get("origin") })), 403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  if (request.method !== "POST")
    return text(t("mcp.postOnly"), 405, {
      Allow: "POST, OPTIONS",
    });
  const go = goUrl(env);
  const auth = request.headers.get("authorization");
  const meta = endpoints(new URL(request.url).origin);
  const found = await resolveRole(env, (path, init) => call(env, `${go}${path}`, init), auth, {
    resource: meta.resource,
  });
  // Tyoma's rights edits (the rights matrix) apply to a role, not the owner: visible() and refusal() decide by them what the role may call
  const who =
    found && found.right != null && found.kind !== "owner" ? { ...found, access: await loadAccess(env) } : found;
  const right = who?.right ?? null;
  // 401 names the sign-in metadata (RFC 9728): a client without a token or with a revoked OAuth token finds /oauth/authorize itself
  const challenge = `Bearer realm="daetotyoma-mcp", resource_metadata="${meta.resourceMetadata}", scope="mcp"${auth ? ', error="invalid_token"' : ""}`;
  const blocked = await throttle(
    env,
    request,
    () => right != null,
    () =>
      who?.unavailable
        ? text(t("mcp.workerDown"), 503, { "Retry-After": "30" })
        : text(t("mcp.refused", { reason: refusalOf(auth, who) }), 401, {
            "WWW-Authenticate": challenge,
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "WWW-Authenticate",
          }),
    () => !!auth && !who?.expired && !who?.unavailable,
  ); // an expired or revoked OAuth token, and a go worker that did not answer, are not brute force
  if (blocked) return blocked;
  let body;
  try {
    body = await request.json();
  } catch {
    return respond(rpcError(null, -32700, t("mcp.parseError")), 400);
  }
  // Board signature and rights go by role (author / by from the request do not count); a paused role reads but does not write
  const ctx = context(env, request, {
    actor: "mcp",
    agent: who.name,
    agentVerified: !!who.id,
    canReview: canReview(who),
    role: who.id ? who : null,
  });
  ctx.paused = who.state === "paused" ? who.pause_note || "" : null;
  // background work after the response (the MCP call counter): Pages has waitUntil, tests do not — the promise just runs on its own
  ctx.defer = (p) => (waitUntil ? waitUntil(p) : p);
  // The command exists but this role may not use it: the SDK would answer «no such tool» — we say why (pause, owner only, right)
  if (body && !Array.isArray(body) && body.method === "tools/call" && body.id != null) {
    const no = refusal(command(String(body.params?.name || "")), who, ctx);
    if (no) return respond(rpcError(body.id, -32602, no));
  }
  return withHeaders(await serve(request, body, who, ctx));
}
