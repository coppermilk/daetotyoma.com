// HTTP-вход доски команды: ветка /admin/dashboard* роутера админки, только под паролем (Тёма; агенты ходят через MCP по токену роли).
// Маршруты: список и тред в HTML, JSON, тексте, Markdown и Atom; запись формой или JSON; ответ /<id>/reply; голоса /<id>/up|down|unvote;
// статусы /<id>/status/<to>; план /<id>/plan; архив /<id>/archive|unarchive; команда — /hire, /team/<id>/<pause|resume|fire|rotate|activate|update>.
// Страницы команды, которые рисует этот модуль, — виды: доска-канбан (по умолчанию), штат-граф (view staff), матрица прав
// (view access), заявки ролей на инструменты (?view=tools) и архив (?view=archive) — виды доски; ленты в
// браузере нет (решение 23.11.2026), старые адреса с фильтрами и ?view=feed открывают доску. /archive-done — всё принятое в архив.
// Форматы json, txt, md, Atom — по-прежнему список заметок для машин.
// Все данные — только через команды реестра (commands.mjs → воркер go). Формы принимаются только со своего адреса (foreignForm).
import { text, redirect, foreignForm } from "./html.mjs";
import { context, run, cached } from "./commands.mjs";
import {
  BOARDS,
  noteFromRequest,
  validate,
  prefers,
  boardHtml,
  boardTxt,
  boardMd,
  boardAtom,
  isReply,
  noteHref,
  taskNo,
  taskHref,
} from "./board.mjs";
import { tokenHtml, tokenPrompt, dayIn } from "./team.mjs";
import { staffFilters, orgSection } from "./org.mjs";
import { kanban, kanbanBody, archiveBody, headBar, viewSwitch, RULES_PATH, DONE_SHOWN } from "./kanban.mjs";
import { loadGrants, writeGrant } from "./grants-page.mjs";
import { accessModel, accessBody, loadAccess, readAccessLog, saveAccess, undoAccess } from "./access.mjs";
import { toolsBody } from "./tools.mjs";
import { forgetRoles } from "./mcp-tokens.mjs";
import { shell, whenDay } from "./html.mjs";
import { viewHref, href, roleHref } from "./nav.mjs";
import { roleBody, saveRoleTab } from "./role.mjs";
import { staleNote, alertBox } from "./components.mjs";
import { triggersBlock } from "./triggers.mjs";
import { filesBlock, FILES_SHOWN } from "./files-page.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const BASE = {
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  Vary: "Accept",
};
// Скрипты — только внешним файлом с этого же адреса (public/admin/board.js), запросы — только на этот же адрес
const CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
/** Куда вернуться после действия с карточки (?back=): доска или архив; без параметра — тред заметки, как раньше. */
const BACK = { board: viewHref("board"), archive: viewHref("archive"), today: href("today") };
const HOME_BOARD = viewHref("board");
const withMsg = (path, msg) => `${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}`;
const VIEW_IDS = ["board", "staff", "access", "tools", "archive"];
/** Вид страницы: ?view=, по умолчанию доска. Старые адреса ленты: ?archived=1 — архив, остальное (в том числе ?view=feed) — доска. */
const viewOf = (url) =>
  VIEW_IDS.includes(url.searchParams.get("view"))
    ? url.searchParams.get("view")
    : url.searchParams.get("archived") === "1"
      ? "archive"
      : "board";
/** Режим доски: ?scope=me|agents|all. Без него — «Мне» (то, что ждёт Тёму); конкретный исполнитель, отдел и поиск открывают всю доску. */
const scopeOf = (url) => {
  const s = url.searchParams.get("scope");
  if (s === "me" || s === "agents" || s === "all") return s;
  return whoOf(url) || url.searchParams.get("dept") || url.searchParams.get("q") ? "all" : "me";
};
/** Исполнитель для фильтра доски: ?who=, а старое ?assignee= из адресов ленты — то же самое. */
const whoOf = (url) => url.searchParams.get("who") || url.searchParams.get("assignee") || "";
const PAGE_HEAD = `<script src="/admin/mention.js" defer></script><script src="/admin/md.js" defer></script><script src="/admin/board.js" defer></script><script src="/admin/files.js" defer></script>`;
// Штат: свой скрипт (перетаскивание, карточка окном, токен); стили всех страниц — в общем файле (public/admin/assets/admin.css)
const STAFF_HEAD = `<script src="/admin/staff.js" defer></script>`;
const ACCESS_HEAD = `<script src="/admin/access.js" defer></script>`;
const TYPES = {
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  atom: "application/atom+xml; charset=utf-8",
  html: "text/html; charset=utf-8",
};
const FILTERS = ["kind", "status", "tag", "archived", "sort", "since", "before", "assignee", "role", "level", "q"];

const respond = (body, format, { status = 200, extra = {} } = {}) =>
  new Response(body, {
    status,
    headers: {
      "Content-Type": TYPES[format] || TYPES.txt,
      "Cache-Control": "no-store",
      ...BASE,
      ...(format === "html" ? { "Content-Security-Policy": CSP } : {}),
      ...extra,
    },
  });
const filtersOf = (url) =>
  Object.fromEntries(FILTERS.filter((k) => url.searchParams.get(k)).map((k) => [k, url.searchParams.get(k)]));
/** Поля формы или JSON из тела запроса (для действий со своими полями). */
const fieldsOf = async (request) => {
  try {
    const type = (request.headers.get("content-type") || "").toLowerCase();
    if (type.includes("json")) {
      const j = await request.json();
      return j && typeof j === "object" ? j : {};
    }
    return Object.fromEntries(new URLSearchParams(await request.text()));
  } catch {
    return {};
  }
};

/** Доска команды для Тёмы под паролем админки (роутер уже проверил пароль). sub — хвост после /admin/dashboard. */
export async function boardAdmin(request, env, url, sub = "", { view: fixedView = "", role: roleId = "" } = {}) {
  const b = BOARDS.admin,
    method = request.method;
  if (!["GET", "HEAD", "POST", "PUT"].includes(method))
    return respond(JSON.stringify({ error: "method" }), "json", { status: 405 });
  const ctx = context(env, request, { actor: "admin" });
  const origin = url.origin,
    fmt = prefers(request, url);
  let s = (sub || "").replace(/\/+$/, "").replace(/\.(json|txt|md)$/, "");
  // Задача по номеру (#384): /task/<№> — её тред (страница и форматы), /task/<№>/<действие> — то же, что /<id>/<действие>
  const byNo = s.match(/^\/task\/(\d{1,9})(\/.*)?$/);
  let numbered = null;
  if (byNo) {
    const r = await run("board", ctx, { no: Number(byNo[1]) });
    if (!(r.ok && r.data?.note))
      return fmt === "html"
        ? redirect(withMsg(HOME_BOARD, t("board.noTaskNo")))
        : respond(JSON.stringify({ ok: false, error: t("board.noTaskNo") }, null, 1), "json", { status: 404 });
    if (byNo[2]) s = `/${r.data.note.id}${byNo[2]}`;
    else numbered = r.data;
  }
  const m = s.match(/^\/(\d+)(?:\/(up|down|unvote|reply|status|plan|archive|unarchive|remove)(?:\/([a-z]+))?)?$/);
  const id = m ? Number(m[1]) : 0,
    action = m?.[2] || null;
  const backKey = url.searchParams.get("back"),
    backPath = Object.hasOwn(BACK, backKey) ? BACK[backKey] : null;
  const fail = (error, status) =>
    fmt === "html"
      ? redirect(
          backPath
            ? withMsg(backPath, error)
            : id
              ? `${b.base}/${id}?msg=${encodeURIComponent(error)}`
              : withMsg(HOME_BOARD, error),
        )
      : respond(JSON.stringify({ ok: false, error }, null, 1), "json", { status });
  // Штат и доска — короткой копией (cache.mjs, шаг 2 плана упрощения админки): карточка роли делала до десяти запросов к сервису
  // доски за открытие, и на 15–20-м открытии подряд правило WAF (60 запросов за 10 с с одного адреса) отвечало отказом — страница
  // приходила пустой с кодом 200. Теперь: копия живёт полминуты, отказ отдаёт последнюю удачную копию с пометкой, а без копии —
  // код 503. Своя запись сбрасывает копии (cookie adm_w), ?fresh=1 спрашивает сервис заново.
  const fresh = url.searchParams.get("fresh") === "1",
    stale = [];
  const soft = async (name, input = {}, ttl = 30, label = name) => {
    const r = await cached(name, ctx, input, { ttl, fresh });
    if (r.cache?.from === "stale" && !stale.some((x) => x.name === label))
      stale.push({ name: label, at: r.cache.at, error: r.cache.error });
    return r;
  };
  const team = async () => {
    const r = await soft("team", {}, 30, t("board.copyStaff"));
    return r.ok ? r.data : null;
  };
  const copyNote = () => staleNote(stale, `${url.pathname}${url.pathname.endsWith("/") ? "" : "/"}?fresh=1`);
  /** Блок «Файлы» (files-page.mjs): список через команду file_list, не получился — блок с причиной. */
  const filesOf = async (input = {}) => {
    const r = await run("file_list", ctx, { ...input, limit: FILES_SHOWN + 1 });
    const { roles = [] } = (await team()) || {};
    return filesBlock({
      files: r.ok ? r.data.files : null,
      error: r.ok ? "" : r.error,
      noteId: input.note_id || 0,
      base: b.base,
      roles,
      back: input.note_id ? String(input.note_id) : "",
    }).html;
  };
  const render = async (data, thread = null) => {
    if (fmt === "txt") return respond(boardTxt({ data, thread, origin }), "txt");
    if (fmt === "md") return respond(boardMd({ data, thread, origin }), "md");
    if (fmt === "atom")
      return respond(boardAtom({ data: thread ? { notes: [thread.note, ...thread.replies] } : data, origin }), "atom");
    if (fmt === "json")
      return respond(
        JSON.stringify(
          {
            ...data,
            links: { board: `${origin}${b.base}`, feed: `${origin}${b.base}/feed.xml`, mcp: `${origin}/mcp` },
          },
          null,
          1,
        ),
        "json",
      );
    const staff = await team();
    const roles = staff?.roles || [],
      today = staff?.timeline?.today || dayIn(Date.now());
    const files = thread ? await filesOf({ note_id: thread.note.id }) : "";
    return respond(
      boardHtml({ thread, msg: url.searchParams.get("msg") || "", canArchive: true, roles, today, files }),
      "html",
    );
  };
  /** Доска, таймлайн со штатом и архив: задачи — одной выборкой (kind=task, до 500, с оценёнными вниз тоже), отдельной от ленты. */
  const view = async (which) => {
    if (which === "access") {
      // «Команды» → «Матрица прав»: роли и отделы — из базы (команда team), права — та же проверка, что у сервера MCP (access.mjs)
      // правки Тёмы и их журнал — из хранилища админки, свежим чтением: страница показывает то, что сейчас решит сервер
      const [staff, rules, lg] = await Promise.all([team(), loadAccess(env, { fresh: true }), readAccessLog(env)]);
      const open = String(url.searchParams.get("open") || "")
        .split(",")
        .filter((x) => x === "same" || x === "owner");
      const body = `${headBar(b.base, "access")}${accessBody({ m: accessModel({ roles: staff?.roles, departments: staff?.departments, rules }), open, only: url.searchParams.get("col") || "", log: lg.log, logOk: lg.ok, base: b.base, error: staff ? "" : t("board.accessNoStaff") })}`;
      return respond(
        shell({
          title: t("kanban.viewAccess"),
          body,
          current: "team.commands.access",
          msg: url.searchParams.get("msg") || "",
          head: ACCESS_HEAD,
        }),
        "html",
      );
    }
    if (which === "tools") {
      // «Доска» → «Заявки»: заявки ролей «нужен инструмент» (команда tool_requests, functions/_lib/tools.mjs), имена ролей — из team
      const [r, staff] = await Promise.all([run("tool_requests", ctx), team()]);
      const body = `${headBar(b.base, "tools")}<div class="kb-bar">${viewSwitch({ active: "tools" })}</div>${toolsBody({ m: r.ok ? r.data : null, base: b.base, roles: staff?.roles || [], error: r.ok ? "" : t("board.toolsFailed", { error: r.error }) })}`;
      return respond(
        shell({ title: t("board.toolsTitle"), body, current: "team.board", msg: url.searchParams.get("msg") || "" }),
        "html",
      );
    }
    if (which === "role") {
      // страница роли (/admin/team/staff/<id>/): штат и то, что нужно открытой вкладке, — параллельно; очередь роли — её задачи с доски
      const rid = String(roleId || "").toLowerCase(),
        tab = url.searchParams.get("tab") || "now",
        all = tab === "all";
      const need = (tabs) => all || tabs.includes(tab);
      const [staff, wk, cu, rn, br, oa, bd, sk, tk, rg] = await Promise.all([
        team(),
        need(["launch"]) ? soft("wake", { id: rid }, 30, t("board.copyWake")) : null,
        need(["now", "instructions"]) ? soft("catchup", { role: rid }, 30, t("board.copyCatchup")) : null,
        soft("runs", { role: rid }, 30, t("board.copyRuns")),
        need(["instructions"]) ? soft("role_brief", { id: rid }, 60, t("board.copyBrief")) : null,
        need(["launch"]) || rid === "admin" ? soft("oauth_grants", { principal: rid }, 60, t("board.copyOauth")) : null,
        soft("board", { kind: "task", assignee: rid, limit: 200, all: true }, 30, t("board.copyTasks")),
        need(["instructions"]) ? ctx.assets("/admin/skills.json") : null,
        need(["now"]) ? soft("tokens", { days: 7 }, 60, t("board.copyTokens")) : null,
        need(["rights", "org"]) ? loadGrants(env, rid) : null,
      ]);
      const r = (staff?.roles || []).find((x) => x.id === rid);
      const body = staff
        ? roleBody({
            t: staff,
            roles: staff.roles || [],
            base: b.base,
            id: rid,
            tab,
            wake: wk?.ok ? { row: wk.data.rows?.[0] || null, dry: wk.data.dry } : null,
            work: {
              catchup: cu?.ok ? cu.data : null,
              runs: rn?.ok ? rn.data : null,
              brief: br ? (br.ok ? br.data : null) : undefined,
              errors: [cu, rn].filter((x) => x && !x.ok).map((x) => x.error),
            },
            oauth: oa ? (oa.ok ? oa.data.grants : null) : undefined,
            tasks: bd.ok ? bd.data.notes || [] : null,
            skills: sk?.skills || null,
            usage: tk ? (tk.ok ? tk.data : null) : undefined,
            rights: rg,
          })
        : alertBox(
            "bad",
            t("board.teamFailed"),
            t("board.teamFailedText"),
            `<a class="btn ghost" href="${roleHref(rid, { tab, fresh: 1 })}">${t("board.retry")}</a>`,
          );
      // не получили штат — это отказ сервиса, а не пустая страница: код 503, чтобы его видели и браузер, и проверки
      return respond(
        shell({
          title: r ? r.name : staff ? t("board.noRole") : t("board.teamFailed"),
          body: `${copyNote()}${body}`,
          current: "team.staff",
          msg: url.searchParams.get("msg") || "",
        }),
        "html",
        { status: !staff ? 503 : !r ? 404 : 200 },
      );
    }
    const staff = await team();
    const roles = staff?.roles || [],
      msg = url.searchParams.get("msg") || "";
    let body,
      title = t("kanban.viewBoard"),
      head = PAGE_HEAD,
      failed = false;
    if (which === "staff") {
      // только граф с карточкой/наймом под ним (ссылки ?role=<id> и ?add=<id>; со скриптом те же формы открываются окном); ленты задач под графом нет — задачи на доске
      // только граф и форма найма или отдела под ним (ссылки ?add=<id>, ?deptcard=, ?deptnew=1; со скриптом — окном); карточка роли — своя страница
      body = `${headBar(b.base, "staff")}${orgSection({ t: staff, base: b.base, add: (url.searchParams.get("add") || "").toLowerCase(), into: (url.searchParams.get("in") || "").toLowerCase(), deptcard: (url.searchParams.get("deptcard") || "").toLowerCase(), deptnew: url.searchParams.get("deptnew") === "1", filters: staffFilters(url.searchParams, staff?.departments) })}`;
      const trig = await soft("triggers", {}, 60, t("board.copyTriggers"));
      body += triggersBlock(trig.ok ? { data: trig.data } : { error: trig.error });
      title = t("kanban.viewStaff");
      head = STAFF_HEAD;
    } else {
      // доска: заодно число задач в архиве для вкладки и строки состояния (отдельная выборка; не получилась — числа просто нет)
      // поиск (?q=): задачи на доске — отобранные воркером; рядом — что нашлось в ответах, заметках и архиве
      const q =
        which === "archive"
          ? ""
          : String(url.searchParams.get("q") || "")
              .trim()
              .slice(0, 200);
      // «№390» в поиске доски — сразу тред задачи: у задач свой сквозной ряд номеров, «#N» остаётся номером заметки
      const asNo = q.match(/^№\s*(\d{1,9})$/);
      if (asNo) return redirect(taskHref(b.base, asNo[1]));
      const [r, ar, found, tl] = await Promise.all([
        soft(
          "board",
          which === "archive"
            ? { kind: "task", archived: "1", limit: 200, all: true }
            : { kind: "task", limit: 500, all: true, ...(q ? { q } : {}) },
          20,
          t("board.copyBoard"),
        ),
        which === "archive"
          ? null
          : soft("board", { kind: "task", archived: "1", limit: 200, all: true }, 60, t("board.copyArchive")),
        q ? run("board", ctx, { q, limit: 60, all: true, archived: "all" }) : null,
        soft("tool_requests", {}, 120, t("board.copyTools")), // вкладка «Заявки» скрыта, пока заявок нет (шаг 7)
      ]);
      const tools = tl?.ok ? (tl.data.total ?? null) : null;
      const also = found?.ok ? (found.data.notes || []).filter((n) => n.kind !== "task" || n.archived) : [];
      // Ошибку воркера показываем на самой странице: редирект на себя зациклился бы
      const error = r.ok ? "" : t("board.boardFailed", { error: r.error });
      failed = !r.ok;
      const tasks = r.ok ? r.data.notes || [] : [];
      if (which === "archive") {
        body = archiveBody({
          tasks,
          base: b.base,
          roles,
          error,
          tools,
          refs: r.ok ? r.data.refs : null,
          shown: Number(url.searchParams.get("n")) || undefined,
        });
        title = t("kanban.tabArchive");
      } else
        body =
          kanbanBody({
            k: kanban(tasks, {
              roles,
              who: whoOf(url),
              dept: url.searchParams.get("dept") || "",
              scope: scopeOf(url),
              col: url.searchParams.get("col") || "",
              type: url.searchParams.get("type") || "",
              doneLimit: url.searchParams.get("done") === "all" ? Infinity : DONE_SHOWN,
              departments: staff?.departments,
              archived: ar?.ok ? (ar.data.notes || []).filter((n) => n.kind === "task" && n.archived).length : null,
              q,
              also,
              refs: { ...(found?.ok ? found.data.refs : {}), ...(r.ok ? r.data.refs : {}) },
            }),
            base: b.base,
            roles,
            error,
            tools,
            openNew: url.searchParams.get("new") === "1",
          }) + (await filesOf());
    }
    // доска или штат не получены и копии нет — 503, а не пустая страница с кодом 200
    return respond(
      shell({
        title,
        body: `${copyNote()}${body}`,
        current: which === "staff" ? "team.staff" : "team.board",
        msg,
        head,
      }),
      "html",
      { status: failed || (which === "staff" && !staff) ? 503 : 200 },
    );
  };
  const outcome = (r, what, undoOf = null) => {
    // Статус ответа: лимит — 429, не ответил сам воркер — 502 (Cloudflare подменяет тело 502 своим «error code: 502», поэтому туда
    // попадает только настоящая недоступность воркера), пауза роли — 423, всё остальное (правила доски и цепочки) — 400 с текстом
    if (!r.ok)
      return fail(
        r.error,
        r.data?.retry_after
          ? 429
          : /\.role_(unreachable_)?paused/.test(r.data?.code ?? "") // the worker's refusal by its code: the role is paused
            ? 423
            : /daetotyoma-go|не ответил/.test(r.error) && !r.data?.error
              ? 502
              : 400,
      );
    const n = r.data.note,
      link = `${origin}${noteHref(b.base, n)}`;
    // ответ — назад в тред, к самому ответу (своей страницы у ответа нет, #341); задача, поставленная в треде, — тоже к ней в треде
    const page = n.parent_id
      ? `${b.base}/${n.parent_id}?msg=${encodeURIComponent(r.summary)}#${isReply(n) ? "r" : "n"}${n.id}`
      : `${noteHref(b.base, n)}?msg=${encodeURIComponent(r.summary)}`;
    // со страницы «Сегодня» обратимое действие можно отменить: в адресе возврата — что вернуть (status — прежний статус, start — снять «отложено»)
    const undoWhat = backKey === "today" && undoOf ? undoOf(r) : "",
      undo = undoWhat ? `&undo=${n.id}:${undoWhat}` : "";
    if (fmt === "html") return redirect(backPath ? `${withMsg(backPath, r.summary)}${undo}` : page);
    return respond(
      JSON.stringify(
        {
          ok: true,
          [what]: true,
          id: n.id,
          task_no: n.task_no ?? null,
          url: link,
          note: n,
          existing: !!r.data.existing,
          vote: r.data.vote,
          from: r.data.from,
        },
        null,
        1,
      ),
      "json",
      { status: r.data.code === 201 ? 201 : 200, extra: { Location: link } },
    );
  };
  if (method === "POST" || method === "PUT") {
    const foreign = foreignForm(request, url);
    if (foreign) return text(t("board.formRejected", { reason: foreign }), 403);
  }

  // Команда: найм, карточка и состояние ролей (только Тёма под паролем). Ошибка и успех возвращают в «Штат», а не на доску
  const staffBack = (msg) => redirect(`${viewHref("staff", { msg })}#staff`);
  const teamFail = (error) =>
    fmt === "html" ? staffBack(error) : respond(JSON.stringify({ ok: false, error }, null, 1), "json", { status: 400 });
  const withToken = (data, summary) => ({
    ok: true,
    summary,
    ...data,
    ...(data.token && data.role?.kind !== "service" ? { prompt: tokenPrompt({ origin }) } : {}),
  });
  // Файлы (задача №686): загрузка JSON-ом из files.js, открытие по короткой ссылке и мягкое удаление — команды file_put, file_get, file_delete
  if (s === "/files" && method === "POST") {
    const f = await fieldsOf(request);
    const noteId = f.note_id == null || f.note_id === "" ? undefined : Number(f.note_id);
    const r = await run("file_put", ctx, {
      name: String(f.name ?? ""),
      content_base64: String(f.content_base64 ?? ""),
      ...(f.mime ? { mime: String(f.mime) } : {}),
      ...(noteId !== undefined ? { note_id: noteId } : {}),
    });
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: r.summary } : { ok: false, error: r.error }, null, 1),
      "json",
      {
        status: r.ok ? 201 : 400,
      },
    );
  }
  const fileOpen = s.match(/^\/files\/(f[a-z2-7]{10})\/open$/);
  if (fileOpen && method === "GET") {
    const r = await run("file_get", ctx, { id: fileOpen[1] });
    if (r.ok && r.data.url) return redirect(r.data.url);
    return redirect(`${viewHref("board", { msg: t("files.noLink", { error: r.ok ? "" : r.error }) })}#files`);
  }
  const fileDel = s.match(/^\/files\/(f[a-z2-7]{10})\/delete$/);
  if (fileDel && method === "POST") {
    const f = await fieldsOf(request);
    const r = await run("file_delete", ctx, { id: fileDel[1] });
    const back = /^\d{1,9}$/.test(String(f.back ?? "")) ? `${b.base}/${f.back}` : HOME_BOARD;
    const msg = r.ok ? t("files.deleted", { name: r.data.file.name, date: whenDay(r.data.purge_after) }) : r.error;
    return redirect(`${withMsg(back, msg)}#files`);
  }
  if (s === "/hire" && method === "POST") {
    const f = await fieldsOf(request);
    const r = await run("team_hire", ctx, {
      id: f.id,
      name: f.name,
      kind: f.kind,
      reports_to: f.reports_to,
      dept: f.dept,
      phase: f.phase,
      mode: f.mode,
      leads: f.leads,
      controls: f.controls,
      service: f.service,
      planned: f.planned,
    });
    forgetRoles();
    if (!r.ok) return teamFail(r.error);
    if (fmt !== "html") return respond(JSON.stringify(withToken(r.data, r.summary), null, 1), "json", { status: 201 });
    if (!r.data.token) return staffBack(r.summary);
    return respond(
      shell({
        title: t("board.roleKey", { name: r.data.role.name }),
        body: tokenHtml({ role: r.data.role, token: r.data.token, base: b.base, origin }),
        current: "team.staff",
      }),
      "html",
      { status: 201 },
    );
  }
  // Проверка пуска роли: POST /wake/<id роли>/test — настоящий ручной запуск её рутины (одна сессия), только Тёма. Назад — в карточку этой роли
  const wt = s.match(/^\/wake\/([a-z][a-z0-9_-]{1,31})\/test$/);
  if (wt && method === "POST") {
    const r = await run("wake_test", ctx, { id: wt[1] });
    const note = r.ok ? r.summary : r.error;
    if (fmt === "html") return redirect(roleHref(wt[1], { tab: "launch", msg: note }));
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: r.summary, result: r.data } : { ok: false, error: r.error }, null, 1),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  // Адрес рутины роли: POST /wake/<id>/routine { routine } — id trig_… или ссылка; пусто — вернуть стартовый. Только Тёма (команда team_update).
  // Назад — в карточку этой роли
  const wr = s.match(/^\/wake\/([a-z][a-z0-9_-]{1,31})\/routine$/);
  if (wr && method === "POST") {
    const f = await fieldsOf(request);
    const r = await run("team_update", ctx, { id: wr[1], routine: String(f.routine ?? "") });
    forgetRoles();
    const note = r.ok
      ? r.data.role.routine
        ? t("board.routineSaved", { name: r.data.role.name })
        : t("board.routineDefault", { name: r.data.role.name })
      : r.error;
    if (fmt === "html") return redirect(roleHref(wr[1], { tab: "launch", msg: note }));
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: note, role: r.data.role } : { ok: false, error: r.error }, null, 1),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  // Расписание и модель роли: POST /wake/<id>/plan { cron, model } или { model_ok } — команда team_wake (права — в воркере go). Назад — в карточку роли
  const wp = s.match(/^\/wake\/([a-z][a-z0-9_-]{1,31})\/plan$/);
  if (wp && method === "POST") {
    const f = await fieldsOf(request);
    const r = await run(
      "team_wake",
      ctx,
      f.model_ok
        ? { id: wp[1], model_ok: true }
        : { id: wp[1], cron: String(f.cron ?? ""), model: String(f.model ?? "") },
    );
    forgetRoles();
    const note = r.ok ? r.summary : r.error;
    if (fmt === "html") return redirect(roleHref(wp[1], { tab: "launch", msg: note }));
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: note, role: r.data.role } : { ok: false, error: r.error }, null, 1),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  // «Доступы»: сохранить отмеченное в матрице и откатить строку журнала. Пишет только эта страница, из сессии Тёмы под паролем
  // (форма с чужого сайта отклонена выше): команды реестра для правки прав нет нарочно — роль не должна выдать права себе
  if ((s === "/access/save" || s === "/access/undo") && method === "POST") {
    const form = await request.formData().catch(() => new FormData());
    const staff = await team();
    if (!staff) return redirect(`${href("team.commands.access")}?msg=${encodeURIComponent(t("board.accessNotSaved"))}`);
    const r =
      s === "/access/save"
        ? await saveAccess({ env, form, roles: staff.roles || [], departments: staff.departments || [] })
        : await undoAccess({ env, id: form.get("id"), roles: staff.roles || [] });
    const q = new URLSearchParams();
    if (form.get("col")) q.set("col", String(form.get("col")));
    const shown = String(form.get("shown") || "")
      .split(",")
      .filter((x) => x === "same");
    if (shown.length) q.set("open", shown.join(","));
    q.set("msg", r.text);
    if (fmt !== "html")
      return respond(JSON.stringify({ ok: r.ok, text: r.text }, null, 1), "json", { status: r.ok ? 200 : 400 });
    return redirect(`${href("team.commands.access")}?${q}`);
  }
  // «Права» роли (эпик №496): выдать и снять разрешение — только эта страница под паролем Тёмы, команды реестра для этого нет нарочно
  // (роль не должна выдать права себе). POST /team/<id>/grants/<grant|revoke>; назад — в карточку роли, вкладка «Права»
  const gr = s.match(/^\/team\/([a-z][a-z0-9_-]{1,31})\/grants\/(grant|revoke)$/);
  if (gr && method === "POST") {
    const r = await writeGrant(env, gr[1], gr[2], await fieldsOf(request));
    forgetRoles();
    if (fmt === "html") return redirect(roleHref(gr[1], { tab: "org", msg: r.text }));
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: r.text } : { ok: false, error: r.text }, null, 1),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  // Вкладка карточки роли одной кнопкой: POST /team/<id>/save/<instructions|launch> — меняется только изменённое (role.mjs, saveRoleTab)
  const sv = s.match(/^\/team\/([a-z][a-z0-9_-]{1,31})\/save\/(instructions|launch)$/);
  if (sv && method === "POST") {
    const r = await saveRoleTab({ id: sv[1], tab: sv[2], f: await fieldsOf(request), ctx, run });
    forgetRoles();
    if (fmt === "html") return redirect(roleHref(sv[1], { tab: sv[2], msg: r.text }));
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: r.text } : { ok: false, error: r.text }, null, 1),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  // Бриф роли: POST /team/<id>/brief { text } — текст целиком, пустой снимает (команда team_brief, только Тёма). Назад — в карточку роли
  const bf = s.match(/^\/team\/([a-z][a-z0-9_-]{1,31})\/brief$/);
  if (bf && method === "POST") {
    const f = await fieldsOf(request);
    const r = await run("team_brief", ctx, { id: bf[1], text: String(f.text ?? "") });
    const note = r.ok ? r.summary : r.error;
    if (fmt === "html") return redirect(roleHref(bf[1], { tab: "instructions", msg: note }));
    return respond(
      JSON.stringify(
        r.ok ? { ok: true, summary: note, role: r.data.role, brief: r.data.brief } : { ok: false, error: r.error },
        null,
        1,
      ),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  // Скиллы роли: POST /team/<id>/skills { skill_<имя>: "1", … } — отмеченные галочки целиком заменяют список (команда team_skills).
  // Назад — в карточку этой роли
  const sk = s.match(/^\/team\/([a-z][a-z0-9_-]{1,31})\/skills$/);
  if (sk && method === "POST") {
    const f = await fieldsOf(request);
    const skills = Array.isArray(f.skills)
      ? f.skills
      : Object.keys(f)
          .filter((k) => k.startsWith("skill_") && ["1", "on", "true", true].includes(f[k]))
          .map((k) => k.slice(6));
    const r = await run("team_skills", ctx, { id: sk[1], skills });
    forgetRoles(); // кэш ролей MCP: новые скиллы видны сразу в этом изоляте, в остальных — в течение минуты
    const note = r.ok ? r.summary : r.error;
    if (fmt === "html") return redirect(roleHref(sk[1], { tab: "instructions", msg: note }));
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: note, role: r.data.role } : { ok: false, error: r.error }, null, 1),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  // Отделы: POST /dept (завести), POST /dept/<id>/update, POST /dept/<id>/remove — только Тёма
  const dm = s.match(/^\/dept(?:\/([a-z][a-z0-9_-]{1,31})\/(update|remove))?$/);
  if (dm && method === "POST") {
    const f = await fieldsOf(request);
    const r = await run(
      "team_dept",
      ctx,
      dm[1]
        ? { action: dm[2], id: dm[1], name: f.name, note: f.note, sort: f.sort }
        : { action: "add", id: f.id, name: f.name, note: f.note },
    );
    forgetRoles();
    if (!r.ok) return teamFail(r.error);
    return fmt === "html"
      ? staffBack(r.summary)
      : respond(JSON.stringify({ ok: true, summary: r.summary, ...r.data }, null, 1), "json");
  }
  // Отключить подключение OAuth: POST /team/<id роли>/oauth/<id подключения>/revoke — команда oauth_revoke, только Тёма. Назад — в карточку
  const om = s.match(/^\/team\/([a-z][a-z0-9_-]{1,31})\/oauth\/(g_[A-Za-z0-9_-]{6,20})\/revoke$/);
  if (om && method === "POST") {
    const r = await run("oauth_revoke", ctx, { id: om[2] });
    forgetRoles(); // кэш ролей MCP: отключённый токен перестаёт пускать сразу в этом изоляте, в остальных — в течение минуты
    const note = r.ok ? r.summary : r.error;
    if (fmt === "html") return redirect(roleHref(om[1], { tab: "launch", msg: note }));
    return respond(
      JSON.stringify(r.ok ? { ok: true, summary: r.summary, ...r.data } : { ok: false, error: r.error }, null, 1),
      "json",
      { status: r.ok ? 200 : 400 },
    );
  }
  const tm = s.match(/^\/team\/([a-z][a-z0-9_-]{1,31})\/(pause|resume|fire|remove|rotate|activate|update)$/);
  if (tm && method === "POST") {
    const f = await fieldsOf(request);
    const r =
      tm[2] === "update"
        ? await run("team_update", ctx, { id: tm[1], ...f })
        : await run("team_state", ctx, { id: tm[1], action: tm[2], note: f.note });
    forgetRoles();
    if (!r.ok)
      return fmt === "html"
        ? redirect(roleHref(tm[1], { tab: tm[2] === "update" ? "org" : "", msg: r.error }))
        : teamFail(r.error);
    if (r.data.token) {
      if (fmt !== "html") return respond(JSON.stringify(withToken(r.data, r.summary), null, 1), "json");
      return respond(
        shell({
          title: t("board.roleNewKey", { name: r.data.role.name }),
          body: tokenHtml({ role: r.data.role, token: r.data.token, base: b.base, origin }),
          current: "team.staff",
        }),
        "html",
      );
    }
    if (fmt !== "html") return respond(JSON.stringify({ ok: true, summary: r.summary, ...r.data }, null, 1), "json");
    // карточка роли — своя страница: после правки, паузы и её снятия возвращаемся на неё; после расставания — в штат
    return tm[2] === "fire" || tm[2] === "remove"
      ? staffBack(r.summary)
      : redirect(roleHref(tm[1], { tab: tm[2] === "update" ? "org" : "", msg: r.summary }));
  }

  // Всё принятое — в архив (кнопка колонки «Сделано»): те же правила и причина «сделано», что у архива по одной; за раз до 100
  if (s === "/archive-done" && method === "POST") {
    const list = await run("board", ctx, { kind: "task", status: "approved", limit: 100, all: true });
    if (!list.ok) return fail(list.error, 502);
    const ids = (list.data.notes || []).filter((n) => n.status === "approved" && !n.archived).map((n) => n.id);
    let moved = 0,
      stop = "";
    for (const nid of ids) {
      const a = await run("board_archive", ctx, { id: nid, archived: true, reason: "сделано" });
      if (!a.ok) {
        stop = a.error;
        break;
      }
      moved++;
    }
    const summary = stop
      ? t("board.archivedDoneStopped", { moved, total: ids.length, error: stop })
      : t("board.archivedDone", { moved, total: ids.length });
    if (fmt === "html") return redirect(withMsg(backPath || HOME_BOARD, summary));
    return respond(
      JSON.stringify(
        { ok: !stop, archived: moved, total: ids.length, ids: ids.slice(0, moved), ...(stop ? { error: stop } : {}) },
        null,
        1,
      ),
      "json",
      { status: stop ? 400 : 200 },
    );
  }

  // Действия с заметкой: голос, статус, план, архив
  if (id && action && action !== "reply") {
    if (method !== "POST") return fail("method", 405);
    // удалить из архива насовсем (кнопка в архиве, с подтверждением): только то, что уже в архиве; назад — в архив, треда больше нет
    if (action === "remove") {
      const r = await run("board_archive", ctx, { id, remove: true });
      if (fmt === "html") return redirect(withMsg(BACK.archive, r.ok ? r.summary : r.error));
      return respond(
        JSON.stringify(r.ok ? { ok: true, removed: true, id } : { ok: false, error: r.error }, null, 1),
        "json",
        { status: r.ok ? 200 : 400 },
      );
    }
    if (action === "archive" || action === "unarchive") {
      const f = await fieldsOf(request);
      const reason = [f.reason, f.detail]
        .map((x) => String(x ?? "").trim())
        .filter(Boolean)
        .join(" ");
      return outcome(await run("board_archive", ctx, { id, archived: action === "archive", reason }), "archived");
    }
    if (action === "status") {
      const f = await fieldsOf(request);
      // отмена: вернуть прежний статус; из «сделано» в «открыта» перехода нет — возвращаем «в работу»
      const undoStatus = (r) => {
        const from = r.data?.from,
          to = r.data?.note?.status;
        return ["open", "doing", "done"].includes(from)
          ? `status:${to === "done" && from === "open" ? "doing" : from}`
          : "";
      };
      return outcome(
        await run("board_status", ctx, { id, status: m[3] || f.status || url.searchParams.get("to") }),
        "status",
        (r) => undoStatus(r) || "",
      );
    }
    if (action === "plan") {
      const f = await fieldsOf(request);
      const input = { id };
      for (const k of [
        "assignee",
        "due",
        "start",
        "level",
        "expect",
        "metric",
        "estimate",
        "type",
        "parent_no",
        "related",
      ])
        if (f[k] !== undefined) input[k] = String(f[k]);
      return outcome(await run("board_plan", ctx, input), "planned", input.start ? () => "start" : null);
    }
    return outcome(
      await run("board_vote", ctx, { id, dir: action === "up" ? "up" : action === "down" ? "down" : "none" }),
      "voted",
    );
  }

  // Запись: форма или JSON; ответ — через parent или /<id>/reply
  const parsed = await noteFromRequest(request, url);
  if (parsed.error) return fail(parsed.error, parsed.status);
  if (parsed.note || method === "POST" || method === "PUT") {
    if (!parsed.note) return fail(t("board.noText", { example: '{"text": …}' }), 400);
    if (id && action === "reply") parsed.note.parent = id;
    const v = validate(parsed.note, "admin");
    if (!v.ok) return fail(v.error, v.status);
    return outcome(await run("board_post", ctx, { ...v.note, tags: v.note.tags.join(",") }), "posted");
  }

  // Чтение: тред или список
  if (numbered) return render(numbered, numbered);
  if (id) {
    const r = await run("board", ctx, { id });
    // старый адрес ответа (не задачи) в браузере — 302 к якорю в треде (#341): своей страницы у ответа нет, данные в D1 те же
    if (r.ok && r.data?.note && fmt === "html" && isReply(r.data.note))
      return new Response(null, {
        status: 302,
        headers: { Location: noteHref(b.base, r.data.note), "Cache-Control": "no-store", ...BASE },
      });
    // старый адрес задачи /<id> в браузере — 302 на её номер /task/<№> (#384), с тем же ?msg=; якорь браузер сохранит сам
    if (r.ok && r.data?.note && fmt === "html" && taskNo(r.data.note))
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${taskHref(b.base, taskNo(r.data.note))}${url.search}`,
          "Cache-Control": "no-store",
          ...BASE,
        },
      });
    if (r.ok && r.data?.note) return render(r.data, r.data);
    // нет такой заметки: в браузере — на доску с сообщением (редирект на тот же тред зациклился бы), машине — 404
    return fmt === "html" ? redirect(withMsg(HOME_BOARD, t("board.noNote"))) : fail(t("board.noNote"), 404);
  }
  // вид задаёт адрес страницы (/admin/team/staff/ → staff); у доски ?view=archive|tools — её виды
  if (fmt === "html" && url.searchParams.get("view") === "rules") return redirect(RULES_PATH); // правила — страница сборки
  // старый адрес карточки роли (?role=<id> у «Штата») — на её страницу
  if (fmt === "html" && fixedView === "staff" && /^[a-z][a-z0-9_-]{1,31}$/.test(url.searchParams.get("role") || ""))
    return redirect(roleHref(url.searchParams.get("role"), { msg: url.searchParams.get("msg") || "" }));
  if (fmt === "html")
    return view(
      fixedView && fixedView !== "board"
        ? fixedView
        : ["archive", "tools"].includes(viewOf(url)) || !fixedView
          ? viewOf(url)
          : "board",
    );
  const r = await run("board", ctx, {
    ...filtersOf(url),
    limit: Number(url.searchParams.get("limit")) || 100,
    all: url.searchParams.get("all") === "1",
  });
  if (!r.ok) return fail(r.error, 502);
  return render(r.data, null);
}
