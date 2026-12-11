// MCP-сервер для ИИ-маркетологов — те же инструменты, что админка, из того же реестра (решения Тёмы: «все инструменты должны быть
// доступны как MCP для ИИ-маркетологов», «и MCP, и админка стучатся в один реестр команд, никаких двух параллельных реализаций»).
// Инструменты — COMMANDS из functions/_lib/commands.mjs, ресурсы — RESOURCES (документы из сборки /admin/docs.json), промпты — PROMPTS,
// скиллы — SKILLS. Протокол обеих эпох (2026-07-28 и 2025-11-25 и раньше) — официальный SDK, functions/_lib/mcp-server.mjs (решение
// Тёмы 28.11.2026); этот файл — входная дверь: Origin, вход, перебор и понятные отказы, которых SDK не знает.
// Доступ — Authorization: Bearer, два входа (functions/_lib/mcp-tokens.mjs): токен роли dt_… (роль из команды, workers/go/src/team.mjs;
// найм — раздел «Команда» админки, токен выдаётся один раз, гаснет при увольнении) и токен OAuth dto_… (решение Тёмы 28.11.2026:
// claude.ai и другие клиенты входят через /oauth/authorize паролем админки — от имени Тёмы-владельца или роли; functions/_lib/oauth.mjs).
// Запасной MCP_TOKENS убран 23.11.2026. Право read видит и вызывает только команды чтения, write — ещё и запись; роль на паузе — только
// чтение; команды scope admin (найм, карточка роли, удаление ссылок) — только владельцу через OAuth, агентам недоступны. Подпись на
// доске — имя роли (у владельца — «админ»), её не подменить параметром. Ответ 401 называет метаданные входа (resource_metadata,
// RFC 9728): по ним клиент сам находит сервер авторизации. Перебор токенов — тот же счётчик на IP, что у пароля админки (10 неверных →
// 429 на час). Подробно — docs/MCP.md.
import { text, throttle, call, goUrl } from "./_lib/html.mjs";
import { context, command } from "./_lib/commands.mjs";
import { resolveRole, canReview, refusalOf } from "./_lib/mcp-tokens.mjs";
import { loadAccess } from "./_lib/access.mjs";
import { endpoints } from "../shared/oauth.mjs";
import { badOrigin, refusal, serve } from "./_lib/mcp-server.mjs";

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

/** Ответ SDK с заголовками сайта: CORS, без кэша и индексации; у JSON — charset, как у всех ответов сайта (кириллица). */
function withHeaders(res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(HEADERS)) headers.set(k, v);
  if (headers.get("content-type") === "application/json")
    headers.set("content-type", "application/json; charset=utf-8");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function onRequest({ request, env, waitUntil }) {
  // Origin браузерного клиента (спецификация MCP: проверять, на чужой — 403): вход и так только по Bearer без кук, правило
  // отсекает «null» и не-https страницы, не мешая серверным клиентам (без Origin), Inspector на localhost и claude.ai
  if (badOrigin(request.headers.get("origin")))
    return respond(
      rpcError(null, -32600, `Origin ${request.headers.get("origin")} не принят: нужен https или localhost`),
      403,
    );
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  if (request.method !== "POST")
    return text("MCP: только POST с JSON-RPC 2.0 (Streamable HTTP без сессий). Как подключиться — /developers/", 405, {
      Allow: "POST, OPTIONS",
    });
  const go = goUrl(env);
  const auth = request.headers.get("authorization");
  const meta = endpoints(new URL(request.url).origin);
  const found = await resolveRole(env, (path, init) => call(env, `${go}${path}`, init), auth, {
    resource: meta.resource,
  });
  // правки прав Тёмы («Команда» → «Команды» → «Матрица прав») — к роли, не к владельцу: по ним visible() и refusal() решают, что роль может вызвать
  const who =
    found && found.right != null && found.kind !== "owner" ? { ...found, access: await loadAccess(env) } : found;
  const right = who?.right ?? null;
  // 401 называет метаданные входа (RFC 9728): клиент без токена или с погасшим токеном OAuth сам находит /oauth/authorize
  const challenge = `Bearer realm="daetotyoma-mcp", resource_metadata="${meta.resourceMetadata}", scope="mcp"${auth ? ', error="invalid_token"' : ""}`;
  const blocked = await throttle(
    env,
    request,
    () => right != null,
    () =>
      text(`${refusalOf(auth, who)} (docs/MCP.md, «Доступ»)`, 401, {
        "WWW-Authenticate": challenge,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "WWW-Authenticate",
      }),
    () => !!auth && !who?.expired,
  ); // просроченный или погашенный токен OAuth — не перебор
  if (blocked) return blocked;
  let body;
  try {
    body = await request.json();
  } catch {
    return respond(rpcError(null, -32700, "Parse error: тело должно быть JSON-RPC 2.0"), 400);
  }
  // Подпись на доске и права — по роли (author / by из запроса не действуют); роль на паузе читает, но не пишет
  const ctx = context(env, request, {
    actor: "mcp",
    agent: who.name,
    agentVerified: !!who.id,
    canReview: canReview(who),
    role: who.id ? who : null,
  });
  ctx.paused = who.state === "paused" ? who.pause_note || "" : null;
  // фоновая работа после ответа (счётчик вызовов MCP): у Pages — waitUntil, в тестах его нет — промис просто идёт сам
  ctx.defer = (p) => (waitUntil ? waitUntil(p) : p);
  // Команда есть, но этой роли недоступна: SDK ответил бы «нет инструмента» — говорим почему (пауза, только Тёме, право)
  if (body && !Array.isArray(body) && body.method === "tools/call" && body.id != null) {
    const no = refusal(command(String(body.params?.name || "")), who, ctx);
    if (no) return respond(rpcError(body.id, -32602, no));
  }
  return withHeaders(await serve(request, body, who, ctx));
}
