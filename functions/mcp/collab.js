// The public MCP entry for brands' agents (task 883): POST /mcp/collab, no token. One tool — collab_request — from the same
// registry as everything else (scope "public", functions/_lib/commands/collab.mjs); the SDK server is the same, only the caller is
// PUBLIC (functions/_lib/access.mjs): no documents, prompts, skills or team tools. It is a separate path on purpose: /mcp answers
// 401 without a token, and clients (claude.ai among them) start OAuth from that 401 — an open /mcp would break the owner's sign-in.
// The limits per address, per contact and per day are inside the command. Details — docs/MCP.md, "Collaboration request".
// GET answers with the how-to (functions/_lib/collab-howto.mjs): an agent that was given only the address opens it first.
import { text } from "../_lib/html.mjs";
import { context } from "../_lib/commands.mjs";
import { PUBLIC } from "../_lib/access.mjs";
import { badOrigin, serve } from "../_lib/mcp-server.mjs";
import { howTo } from "../_lib/collab-howto.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
};
/** Only the handshake, the tool list and the one tool: whatever else the protocol has (resources, prompts, skills, tasks) belongs to the team. */
const METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "ping",
  "server/discover",
  "tools/list",
  "tools/call",
]);
const TOOL = "collab_request";
const BODY_MAX = 16_000;

const respond = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...HEADERS },
  });
const rpcError = (id, code, message) =>
  respond({ jsonrpc: "2.0", id, error: { code, message } }, code === -32700 ? 400 : 200);

export async function onRequest({ request, env, waitUntil }) {
  if (badOrigin(request.headers.get("origin")))
    return respond(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: t("mcp.badOrigin", { origin: request.headers.get("origin") }) },
      },
      403,
    );
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  // a client that asks for the stream gets the protocol's answer (no stream here); anyone else who opens the address reads how to post
  if (request.method === "GET" && !/text\/event-stream/i.test(request.headers.get("accept") || ""))
    return text(howTo(), 200, HEADERS);
  if (request.method !== "POST") return text(t("mcp.postOnly"), 405, { Allow: "GET, POST, OPTIONS" });
  const raw = await request.text();
  if (raw.length > BODY_MAX) return rpcError(null, -32600, t("mcp.publicTooLong"));
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return rpcError(null, -32700, t("mcp.parseError"));
  }
  if (!body || Array.isArray(body) || typeof body !== "object" || !METHODS.has(body.method))
    return rpcError(body?.id ?? null, -32601, t("mcp.publicMethod"));
  if (body.method === "tools/call" && body.params?.name !== TOOL)
    return rpcError(body.id ?? null, -32602, t("mcp.noTool", { name: String(body.params?.name ?? "") }));
  // the caller is nobody: no role, no board signature, nothing from the request body names who it is
  const ctx = context(env, request, {
    actor: "mcp",
    agent: PUBLIC.name,
    agentVerified: false,
    canReview: false,
    role: null,
  });
  ctx.paused = null;
  ctx.defer = (p) => (waitUntil ? waitUntil(p) : p);
  const res = await serve(request, body, PUBLIC, ctx);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(HEADERS)) headers.set(k, v);
  if (headers.get("content-type") === "application/json")
    headers.set("content-type", "application/json; charset=utf-8");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
