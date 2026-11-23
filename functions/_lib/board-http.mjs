// HTTP-вход доски команды: ветка /admin/dashboard* роутера админки, только под паролем (Тёма; агенты ходят через MCP по токену роли).
// Маршруты: список и тред в HTML, JSON, тексте, Markdown и Atom; запись формой или JSON; ответ /<id>/reply; голоса /<id>/up|down|unvote;
// статусы /<id>/status/<to>; план /<id>/plan; архив /<id>/archive|unarchive; команда — /hire, /team/<id>/<pause|resume|fire|confirm|rotate>.
// Все данные — только через команды реестра (commands.mjs → воркер go). Формы принимаются только со своего адреса (foreignForm).
import { text, redirect, foreignForm } from "./html.mjs";
import { context, run } from "./commands.mjs";
import { BOARDS, noteFromRequest, validate, prefers, boardHtml, boardTxt, boardMd, boardAtom } from "./board.mjs";
import { teamSections, tokenHtml, dayIn } from "./team.mjs";
import { forgetRoles } from "./mcp-tokens.mjs";
import { shell } from "./html.mjs";

const BASE = { "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", Vary: "Accept" };
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const TYPES = { json: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8", atom: "application/atom+xml; charset=utf-8", html: "text/html; charset=utf-8" };
const FILTERS = ["kind", "status", "tag", "archived", "sort", "since", "before", "assignee", "role", "level"];

const respond = (body, format, { status = 200, extra = {} } = {}) =>
  new Response(body, { status, headers: { "Content-Type": TYPES[format] || TYPES.txt, "Cache-Control": "no-store", ...BASE, ...(format === "html" ? { "Content-Security-Policy": CSP } : {}), ...extra } });
const filtersOf = (url) => Object.fromEntries(FILTERS.filter((k) => url.searchParams.get(k)).map((k) => [k, url.searchParams.get(k)]));
/** Поля формы или JSON из тела запроса (для действий со своими полями). */
const fieldsOf = async (request) => {
  try {
    const type = (request.headers.get("content-type") || "").toLowerCase();
    if (type.includes("json")) { const j = await request.json(); return j && typeof j === "object" ? j : {}; }
    return Object.fromEntries(new URLSearchParams(await request.text()));
  } catch { return {}; }
};

/** Доска команды для Тёмы под паролем админки (роутер уже проверил пароль). sub — хвост после /admin/dashboard. */
export async function boardAdmin(request, env, url, sub = "") {
  const b = BOARDS.admin, method = request.method;
  if (!["GET", "HEAD", "POST", "PUT"].includes(method)) return respond(JSON.stringify({ error: "method" }), "json", { status: 405 });
  const ctx = context(env, request, { actor: "admin" });
  const origin = url.origin, fmt = prefers(request, url);
  const s = (sub || "").replace(/\/+$/, "").replace(/\.(json|txt|md)$/, "");
  const m = s.match(/^\/(\d+)(?:\/(up|down|unvote|reply|status|plan|archive|unarchive)(?:\/([a-z]+))?)?$/);
  const id = m ? Number(m[1]) : 0, action = m?.[2] || null;
  const fail = (error, status) => (fmt === "html" ? redirect(`${b.base}${id ? `/${id}` : ""}?msg=${encodeURIComponent(error)}`) : respond(JSON.stringify({ ok: false, error }, null, 1), "json", { status }));
  const team = async () => { const r = await run("team", ctx); return r.ok ? r.data : null; };
  const render = async (data, thread = null) => {
    if (fmt === "txt") return respond(boardTxt({ data, thread, origin }), "txt");
    if (fmt === "md") return respond(boardMd({ data, thread, origin }), "md");
    if (fmt === "atom") return respond(boardAtom({ data: thread ? { notes: [thread.note, ...thread.replies] } : data, origin }), "atom");
    if (fmt === "json") return respond(JSON.stringify({ ...data, links: { board: `${origin}${b.base}`, feed: `${origin}${b.base}/feed.xml`, mcp: `${origin}/mcp` } }, null, 1), "json");
    const t = await team();
    const roles = t?.roles || [], today = t?.timeline?.today || dayIn(Date.now());
    const extra = thread ? "" : teamSections({ t, base: b.base, canManage: true });
    return respond(boardHtml({ data, thread, filters: filtersOf(url), msg: url.searchParams.get("msg") || "", origin, canArchive: true, roles, today, extra }), "html");
  };
  const outcome = (r, what) => {
    // Статус ответа: лимит — 429, не ответил сам воркер — 502 (Cloudflare подменяет тело 502 своим «error code: 502», поэтому туда
    // попадает только настоящая недоступность воркера), пауза роли — 423, всё остальное (правила доски и цепочки) — 400 с текстом
    if (!r.ok) return fail(r.error, r.data?.retry_after ? 429 : /паузе/.test(r.error) ? 423 : /daetotyoma-go|не ответил/.test(r.error) && !r.data?.error ? 502 : 400);
    const n = r.data.note, link = `${origin}${b.base}/${n.id}`;
    if (fmt === "html") return redirect(`${b.base}/${n.id}?msg=${encodeURIComponent(r.summary)}`);
    return respond(JSON.stringify({ ok: true, [what]: true, id: n.id, url: link, note: n, existing: !!r.data.existing, vote: r.data.vote, from: r.data.from }, null, 1), "json", { status: r.data.code === 201 ? 201 : 200, extra: { Location: link } });
  };
  if (method === "POST" || method === "PUT") {
    const foreign = foreignForm(request, url);
    if (foreign) return text(`Форма не принята: ${foreign}`, 403);
  }

  // Команда: найм и состояние ролей (только Тёма под паролем)
  if (s === "/hire" && method === "POST") {
    const f = await fieldsOf(request);
    const r = await run("team_hire", ctx, { id: f.id, name: f.name, kind: f.kind, reports_to: f.reports_to, zone: f.zone, metric: f.metric, schedule: f.schedule, trial_runs: Number(f.trial_runs ?? 3) });
    forgetRoles();
    if (!r.ok) return fail(r.error, 400);
    if (fmt !== "html") return respond(JSON.stringify({ ok: true, ...r.data }, null, 1), "json", { status: 201 });
    return respond(shell({ title: `Роль ${r.data.role.name}: токен`, body: tokenHtml({ role: r.data.role, token: r.data.token, base: b.base, origin }), current: "/admin/dashboard/" }), "html", { status: 201 });
  }
  const tm = s.match(/^\/team\/([a-z][a-z0-9_-]{1,31})\/(pause|resume|fire|confirm|rotate|update)$/);
  if (tm && method === "POST") {
    const f = await fieldsOf(request);
    const r = tm[2] === "update" ? await run("team_update", ctx, { id: tm[1], ...f }) : await run("team_state", ctx, { id: tm[1], action: tm[2], note: f.note });
    forgetRoles();
    if (!r.ok) return fail(r.error, 400);
    if (r.data.token) {
      if (fmt !== "html") return respond(JSON.stringify({ ok: true, ...r.data }, null, 1), "json");
      return respond(shell({ title: `Роль ${r.data.role.name}: новый токен`, body: tokenHtml({ role: r.data.role, token: r.data.token, base: b.base, origin }), current: "/admin/dashboard/" }), "html");
    }
    return fmt === "html" ? redirect(`${b.base}?msg=${encodeURIComponent(r.summary)}#staff`) : respond(JSON.stringify({ ok: true, ...r.data }, null, 1), "json");
  }

  // Действия с заметкой: голос, статус, план, архив
  if (id && action && action !== "reply") {
    if (method !== "POST") return fail("method", 405);
    if (action === "archive" || action === "unarchive") {
      const f = await fieldsOf(request);
      const reason = [f.reason, f.detail].map((x) => String(x ?? "").trim()).filter(Boolean).join(" ");
      return outcome(await run("board_archive", ctx, { id, archived: action === "archive", reason }), "archived");
    }
    if (action === "status") {
      const f = await fieldsOf(request);
      return outcome(await run("board_status", ctx, { id, status: m[3] || f.status || url.searchParams.get("to") }), "status");
    }
    if (action === "plan") {
      const f = await fieldsOf(request);
      const input = { id };
      for (const k of ["assignee", "due", "level", "expect", "metric", "estimate"]) if (f[k] !== undefined) input[k] = String(f[k]);
      return outcome(await run("board_plan", ctx, input), "planned");
    }
    return outcome(await run("board_vote", ctx, { id, dir: action === "up" ? "up" : action === "down" ? "down" : "none" }), "voted");
  }

  // Запись: форма или JSON; ответ — через parent или /<id>/reply
  const parsed = await noteFromRequest(request, url);
  if (parsed.error) return fail(parsed.error, parsed.status);
  if (parsed.note || method === "POST" || method === "PUT") {
    if (!parsed.note) return fail("Нет текста заметки: поле text в форме или JSON {\"text\": …}", 400);
    if (id && action === "reply") parsed.note.parent = id;
    const v = validate(parsed.note, "admin");
    if (!v.ok) return fail(v.error, v.status);
    return outcome(await run("board_post", ctx, { ...v.note, tags: v.note.tags.join(",") }), "posted");
  }

  // Чтение: тред или список
  if (id) {
    const r = await run("board", ctx, { id });
    return r.ok && r.data?.note ? render(r.data, r.data) : fail("Нет такой заметки", 404);
  }
  const r = await run("board", ctx, { ...filtersOf(url), limit: Number(url.searchParams.get("limit")) || 100, all: url.searchParams.get("all") === "1" });
  if (!r.ok) return fail(r.error, 502);
  return render(r.data, null);
}
