// MCP tool call counter: all MCP tools, who called them and when. After every
// tools/call the site sends { tool, actor, ok } here (functions/_lib/mcp-server.mjs, without waiting for the answer: the write does not slow the tool), here it is
// a daily sum: day × tool × who → how many, how many with an error, time of the last one. There are no more rows than tools × roles
// per day, so this is a daily sum, like traffic_daily, and it is kept without a limit (/privacy/ policy: daily sums are kept without a limit).
// No personal data gets here: actor is a team role id or a sign-in kind (owner), not an IP or a token.

import { refuse } from "../../../shared/refusal.mjs";

export const MCP_CALLS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS mcp_calls (day TEXT NOT NULL, tool TEXT NOT NULL, actor TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, last_at TEXT NOT NULL, PRIMARY KEY (day, tool, actor))",
];

const NAME_RE = /^[a-z][a-z0-9_-]{1,39}$/;
const MAX_DAYS = 3660;

/** The site's request body → { tool, actor, ok } or null: tool and role names only from registry characters, not arbitrary text. */
export function parseCall(body) {
  if (!body || typeof body !== "object") return null;
  const tool = String(body.tool ?? ""),
    actor = String(body.actor ?? "");
  if (!NAME_RE.test(tool) || !NAME_RE.test(actor)) return null;
  return { tool, actor, ok: body.ok !== false };
}

/** Add a call to the day's sum (UTC): a new row or n + 1 (and errors + 1 if the call failed). */
export async function recordCall(env, { tool, actor, ok }, now = new Date()) {
  const at = now.toISOString();
  const err = ok ? 0 : 1;
  await env.DB.prepare(
    "INSERT INTO mcp_calls (day, tool, actor, n, errors, last_at) VALUES (?1, ?2, ?3, 1, ?4, ?5) " +
      "ON CONFLICT (day, tool, actor) DO UPDATE SET n = n + 1, errors = errors + ?4, last_at = ?5",
  )
    .bind(at.slice(0, 10), tool, actor, err, at)
    .run();
}

/**
 * Calls for days days (today is the last of them): per tool — how many, with an error, when last and by whom (for each —
 * how many and how many with an error); from frequent to rare. Tools without calls are not here: the site registry knows the tool list and fills in zeros.
 */
export async function callStats(env, days, now = new Date()) {
  const span = Math.min(Math.max(Math.trunc(Number(days)) || 7, 1), MAX_DAYS);
  const since = new Date(now.getTime() - (span - 1) * 86_400_000).toISOString().slice(0, 10);
  const { results = [] } = await env.DB.prepare(
    "SELECT tool, actor, SUM(n) AS n, SUM(errors) AS errors, MAX(last_at) AS last_at FROM mcp_calls WHERE day >= ?1 GROUP BY tool, actor",
  )
    .bind(since)
    .all();
  const tools = new Map();
  for (const r of results) {
    const t = tools.get(r.tool) || { tool: r.tool, n: 0, errors: 0, last_at: null, actors: [] };
    t.n += r.n;
    t.errors += r.errors;
    if (!t.last_at || r.last_at > t.last_at) t.last_at = r.last_at;
    t.actors.push({ actor: r.actor, n: r.n, errors: r.errors, last_at: r.last_at });
    tools.set(r.tool, t);
  }
  const list = [...tools.values()].map((t) => ({
    ...t,
    actors: t.actors.sort((a, b) => b.n - a.n || a.actor.localeCompare(b.actor)),
  }));
  list.sort((a, b) => b.n - a.n || a.tool.localeCompare(b.tool));
  return { days: span, since, total: list.reduce((s, t) => s + t.n, 0), tools: list };
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

/** POST /api/mcp-calls — record a call ({ tool, actor, ok }); GET /api/mcp-calls?days=7 — sums for the period. Both under the site password. */
export async function handleMcpCalls(request, env, url) {
  if (request.method === "POST") {
    const call = parseCall(await request.json().catch(() => null));
    if (!call) return json(refuse("mcpcalls.body_required"), 400);
    await recordCall(env, call);
    return json({ ok: true }, 201);
  }
  if (request.method === "GET") return json(await callStats(env, url.searchParams.get("days")));
  return json({ error: "method not allowed" }, 405);
}
