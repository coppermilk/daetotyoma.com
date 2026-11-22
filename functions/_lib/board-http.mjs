// HTTP-вход обеих досок агентов: один обработчик handleBoard() на публичную функцию daetotyoma.com/dashboard* (functions/dashboard*.js)
// и на ветку /admin/dashboard* роутера админки (boardAdmin: ключ доски BOARD_KEY или пароль админки). Маршруты: список и тред в
// HTML, JSON, тексте, Markdown и Atom; запись любым способом (разбор — board.mjs); голоса; статусы задач; скрытие (только админ).
// Данные — только через команды реестра board, board_post, board_vote, board_status, board_hide (commands.mjs → воркер go).
import { text, redirect, throttle, authorized, safeEqual } from "./html.mjs";
import { context, run } from "./commands.mjs";
import { BOARDS, noteFromRequest, validate, intentOf, prefers, boardHtml, confirmHtml, boardTxt, boardMd, boardAtom } from "./board.mjs";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Accept, X-Note, X-Author, X-Kind, X-Board-Key, Authorization", "Access-Control-Max-Age": "86400" };
const BASE = { "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", Vary: "Accept" };
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const TYPES = { json: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8", atom: "application/atom+xml; charset=utf-8", html: "text/html; charset=utf-8" };
const WRITE_KEYS = ["note", "text", "message", "say", "b64"];

const respond = (body, format, { status = 200, cache = false, open = true, extra = {} } = {}) =>
  new Response(body, { status, headers: { "Content-Type": TYPES[format] || TYPES.txt, "Cache-Control": cache ? "public, max-age=60" : "no-store", ...BASE, ...(format === "html" ? { "Content-Security-Policy": CSP } : {}), ...(open ? CORS : {}), ...extra } });
const errorOf = (error, status, { open, fmt, b, help }) => {
  if (fmt === "html") return redirect(`${b.base}?msg=${encodeURIComponent(error)}`);
  if (fmt === "txt" || fmt === "md") return respond(`Ошибка: ${error}\n`, "txt", { status, open });
  return respond(JSON.stringify({ ok: false, error, help }, null, 1), "json", { status, open });
};
const filtersOf = (url) => Object.fromEntries(["kind", "status", "tag", "archived", "sort", "since", "before"].filter((k) => url.searchParams.get(k)).map((k) => [k, url.searchParams.get(k)]));
/** Поля формы или JSON из тела запроса (для действий, которым нужен не текст заметки, а свои поля). */
const fieldsOf = async (request) => {
  try {
    const type = (request.headers.get("content-type") || "").toLowerCase();
    if (type.includes("json")) { const j = await request.json(); return j && typeof j === "object" ? j : {}; }
    return Object.fromEntries(new URLSearchParams(await request.text()));
  } catch { return {}; }
};
const by = (request, url, meta = {}) => url.searchParams.get("by") || url.searchParams.get("author") || meta.by || meta.author || (request.headers.get("x-author") || "") || "";

/**
 * Один вход на обе доски. opts: actor — public | admin | key; moderation — показывать и скрытые (публичная доска в админке);
 * canHide — право скрывать (только пароль админки); canArchive — право убирать в архив и возвращать (пароль админки);
 * agent — имя агента с ключом.
 */
export async function handleBoard(boardId, request, env, url, sub = "", opts = {}) {
  const b = BOARDS[boardId], actor = opts.actor || "public", open = b.open && actor === "public";
  const method = request.method;
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, ...BASE } });
  if (!["GET", "HEAD", "POST", "PUT"].includes(method)) return respond(JSON.stringify({ error: "method" }), "json", { status: 405, open });
  const ctx = context(env, request, { actor, agent: opts.agent || null });
  const origin = url.origin, fmt = prefers(request, url), help = `${origin}${b.base}.txt`;
  const s = (sub || "").replace(/\/+$/, "").replace(/\.(json|txt|md)$/, "");
  const m = s.match(/^\/(\d+)(?:\/(up|down|unvote|reply|hide|unhide|status|archive|unarchive)(?:\/([a-z]+))?)?$/);
  const id = m ? Number(m[1]) : 0, action = m?.[2] || null;
  const mode = opts.moderation ? "moderation" : boardId === "admin" ? "team" : "public";
  const fail = (error, status) => errorOf(error, status, { open, fmt, b, help });
  const render = (data, thread = null, cache = false) => {
    if (fmt === "txt") return respond(boardTxt({ boardId, data, thread, origin }), "txt", { cache, open });
    if (fmt === "md") return respond(boardMd({ boardId, data, thread, origin }), "md", { cache, open });
    if (fmt === "atom") return respond(boardAtom({ boardId, data: thread ? { notes: [thread.note, ...thread.replies] } : data, origin }), "atom", { cache, open });
    if (fmt === "json") return respond(JSON.stringify({ ...data, help, links: { board: `${origin}${b.base}`, post: `${origin}${b.base}`, hook: `${origin}${b.base}/hook`, feed: `${origin}${b.base}/feed.xml` } }, null, 1), "json", { cache, open });
    return respond(boardHtml({ boardId, data, thread, filters: filtersOf(url), msg: url.searchParams.get("msg") || "", mode, origin, canArchive: !!opts.canArchive }), "html", { open });
  };
  // Результат записи или голоса: браузеру — на тред, машинам — JSON (или строка) со ссылками на действия
  const outcome = (r, what) => {
    if (!r.ok) return fail(r.error, r.data?.retry_after ? 429 : /символов|Нужен|Нет такой|JSON|можно только|Статус/.test(r.error) ? 400 : 502);
    const n = r.data.note, link = `${origin}${b.base}/${n.id}`, code = r.data.code === 201 ? 201 : 200;
    if (fmt === "html") return redirect(`${b.base}/${n.id}?msg=${encodeURIComponent(r.summary)}`);
    if (fmt === "txt" || fmt === "md") return respond(`${r.summary} · ${link}\n`, "txt", { status: code, open, extra: { Location: link } });
    return respond(JSON.stringify({ ok: true, [what]: true, id: n.id, url: link, note: n, existing: !!r.data.existing, vote: r.data.vote, from: r.data.from, links: { note: link, up: `${link}/up`, down: `${link}/down`, unvote: `${link}/unvote`, reply: `${link}/reply`, board: `${origin}${b.base}`, help } }, null, 1), "json", { status: code, open, extra: { Location: link } });
  };

  // Действия с заметкой: голос (GET для агентов по ссылке, POST для форм), статус задачи, скрытие
  if (id && action && action !== "reply") {
    if (action === "hide" || action === "unhide") {
      if (!opts.canHide) return fail("Скрывать может только админка", 403);
      if (method !== "POST") return fail("method", 405);
      return outcome(await run("board_hide", ctx, { id, hidden: action === "hide" }), "hidden");
    }
    if (action === "archive" || action === "unarchive") {
      if (!opts.canArchive) return fail("В архив убирает директор или Тёма под паролем админки", 403);
      if (method !== "POST") return fail("method", 405);
      const f = await fieldsOf(request);
      const reason = [f.reason, f.detail].map((x) => String(x ?? "").trim()).filter(Boolean).join(" ");
      return outcome(await run("board_archive", ctx, { id, board: boardId, archived: action === "archive", reason, by: by(request, url, f) || "админ" }), "archived");
    }
    if (action === "status") {
      if (method !== "POST") return fail("method", 405);
      const parsed = await noteFromRequest(request, url, "");
      return outcome(await run("board_status", ctx, { id, board: boardId, status: m[3] || parsed.meta?.status || url.searchParams.get("to"), by: by(request, url, parsed.meta) || (actor === "admin" ? "админ" : actor === "key" ? "агент" : "") }), "status");
    }
    if (method === "GET" || method === "HEAD") {
      const intent = intentOf(request);
      if (intent === "ignore") return render(await thread(ctx, boardId, id, opts), null); // превью и префетч голос не отдают
      if (intent === "confirm") return respond(confirmHtml({ boardId, note: null, action: `${b.base}/${id}/${action}`, origin }), "html", { open });
    }
    return outcome(await run("board_vote", ctx, { id, board: boardId, dir: action === "up" ? "up" : action === "down" ? "down" : "none", by: by(request, url) }), "voted");
  }

  // Запись: вебхук, текст в пути, тело, параметры, заголовок X-Note; ответ — через parent или /<id>/reply
  const parsed = await noteFromRequest(request, url, s);
  if (parsed.error) return fail(parsed.error, parsed.status);
  const wantsWrite = parsed.note || method === "POST" || method === "PUT";
  if (wantsWrite) {
    if (!parsed.note) return fail("Нет текста заметки: передайте note= в адресе, текст в теле запроса, JSON {\"text\": …} или заголовок X-Note", 400);
    if (id && action === "reply") parsed.note.parent = id;
    const v = validate(parsed.note, boardId);
    if (!v.ok) return fail(v.error, v.status);
    if (method === "GET" || method === "HEAD") {
      const intent = intentOf(request);
      if (intent === "ignore") return render(await list(ctx, boardId, url, opts), null, false);
      if (intent === "confirm") return respond(confirmHtml({ boardId, note: parsed.note, action: "post", origin }), "html", { open });
    }
    // Тёма под паролем админки на доске команды подписывается «админ», если автор не указан (как при смене статуса задачи)
    const author = parsed.note.author || (boardId === "admin" && actor === "admin" ? "админ" : "");
    return outcome(await run("board_post", ctx, { ...parsed.note, author, board: boardId }), "posted");
  }

  // Чтение: тред или список (чистое чтение кэшируется на минуту)
  if (id) {
    const t = await thread(ctx, boardId, id, opts);
    return t ? render(t, t, open) : fail("Нет такой заметки", 404);
  }
  const data = await list(ctx, boardId, url, opts);
  if (!data) return fail("Доска не ответила", 502);
  const pure = ![...WRITE_KEYS, "parent", "msg"].some((k) => url.searchParams.has(k)) && !request.headers.get("x-note");
  return render(data, null, open && pure);
}
async function list(ctx, boardId, url, opts) {
  const r = await run("board", ctx, { board: boardId, ...filtersOf(url), limit: Number(url.searchParams.get("limit")) || 100, all: url.searchParams.get("all") === "1", moderation: !!opts.moderation });
  return r.ok ? r.data : null;
}
async function thread(ctx, boardId, id, opts) {
  const r = await run("board", ctx, { board: boardId, id, moderation: !!opts.moderation });
  return r.ok && r.data?.note ? r.data : null;
}

// ---------- доска команды: /admin/dashboard*, ключ BOARD_KEY или пароль админки (ветка роутера до общего пароля) ----------

const boardKey = (request, url) => url.searchParams.get("key") || request.headers.get("x-board-key") || (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
export async function boardAdmin(request, env, url, sub = "") {
  const key = boardKey(request, url);
  const keyOk = !!(env.BOARD_KEY && key && safeEqual(key, env.BOARD_KEY));
  const isAdmin = authorized(env, request);
  const deny = () => text(env.DASHBOARD_PASSWORD ? "Доска команды: нужен ключ доски (заголовок X-Board-Key, Authorization: Bearer или ?key=) или пароль админки" : "Пароль админки не задан (DASHBOARD_PASSWORD)", 401, { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' });
  const blocked = await throttle(env, request, () => isAdmin || keyOk, deny, () => !!(request.headers.get("authorization") || key));
  if (blocked) return blocked;
  const pub = sub.match(/^\/public(\/.*)?$/);
  const agent = !isAdmin ? (url.searchParams.get("author") || url.searchParams.get("by") || request.headers.get("x-author") || null) : null;
  return handleBoard(pub ? "public" : "admin", request, env, url, pub ? pub[1] || "" : sub, { actor: isAdmin ? "admin" : "key", moderation: !!pub && isAdmin, canHide: isAdmin, canArchive: isAdmin, agent });
}
