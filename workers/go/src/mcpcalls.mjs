// Счётчик вызовов инструментов MCP (задача №342, слова Тёмы в №269: «всех mcp инструментов, кто вызвал когда»). Сайт после каждого
// tools/call шлёт сюда { tool, actor, ok } (functions/_lib/mcp-server.mjs, без ожидания ответа: запись не тормозит инструмент), здесь —
// сумма по дням: день × инструмент × кто → сколько, сколько с ошибкой, время последнего. Строк не больше, чем инструментов × ролей
// в день, поэтому это сумма по дням, как traffic_daily, и хранится без срока (политика /privacy/: суммы по дням — без срока).
// Данные человека сюда не попадают: actor — id роли команды или вид входа (owner), не IP и не токен.

import { refuse } from "../../../shared/refusal.mjs";

export const MCP_CALLS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS mcp_calls (day TEXT NOT NULL, tool TEXT NOT NULL, actor TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, last_at TEXT NOT NULL, PRIMARY KEY (day, tool, actor))",
];

const NAME_RE = /^[a-z][a-z0-9_-]{1,39}$/;
const MAX_DAYS = 3660;

/** Тело запроса сайта → { tool, actor, ok } или null: имя инструмента и роли — только из букв реестра, не произвольный текст. */
export function parseCall(body) {
  if (!body || typeof body !== "object") return null;
  const tool = String(body.tool ?? ""),
    actor = String(body.actor ?? "");
  if (!NAME_RE.test(tool) || !NAME_RE.test(actor)) return null;
  return { tool, actor, ok: body.ok !== false };
}

/** Прибавить вызов к сумме дня (UTC): новая строка или n + 1 (и errors + 1, если вызов с ошибкой). */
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
 * Вызовы за days дней (сегодня — последний из них): по инструментам — сколько, с ошибкой, когда последний раз и кто (у каждого —
 * сколько и сколько с ошибкой); от частых к редким. Инструментов без вызовов здесь нет: список инструментов знает реестр сайта, он и дополняет нулями.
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

/** POST /api/mcp-calls — записать вызов ({ tool, actor, ok }); GET /api/mcp-calls?days=7 — суммы за период. Оба — под паролем сайта. */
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
