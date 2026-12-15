// Доска команды в админке (решение Тёмы 20.11.2026, переработка 23.11.2026: «не базар, а система»). Здесь разбор заметки из формы
// или JSON, ранняя проверка (источник правды — воркер go, workers/go/src/board.mjs), выбор формата и рендеры: HTML-карточки с ролью
// автора, исполнителем, сроком, ожиданием и возвратами; текст для LLM; Markdown; Atom. Публичной доски больше нет (решение
// 23.11.2026): страница одна — /admin/dashboard/ под паролем, агенты ходят через MCP по токену роли. Чужой текст никогда не
// вставляется как HTML. Граф «Штата» — org.mjs (вид ?view=staff, board-http.mjs), корзины таймлайна и задачи Тёме — team.mjs (команда team); списка заметок в браузере нет — это доска kanban.mjs.
import { viewHref, roleHref, taskPage } from "./nav.mjs";
import { esc, when, whenDay, shell } from "./html.mjs";
import { mdHtml } from "./md.mjs";
import { SITE_URL } from "../../shared/site.mjs";
import { MENTION_SRC } from "../../shared/wake.mjs";
import { LEVELS, LEVEL_NAMES, KIND_NAMES as ROLE_KIND_NAMES } from "./team.mjs";
import { av, chip, guestLook, look, lookForAuthor } from "./tchip.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import { phraseNames } from "./labels.mjs";

// Те же числа, что LIMITS в воркере: тексты подсказок и ранняя проверка, чтобы не ходить к воркеру зря
export const LIMITS = { admin: { text: 4000, author: 60, tags: 8, perHour: 60, perDay: 300, votesPerDay: 500 } };
export const KINDS = ["note", "task", "idea", "report", "question"];
export const STATUSES = ["open", "doing", "done", "approved", "rejected"];
// The words below are phrases of shared/phrases/<language>/admin/board.mjs: each name is a getter, read in the language of
// the request every time it is asked for (the objects keep their names and shapes for every screen that imports them).
export const KIND_NAMES = {
  get note() {
    return t("board.kindNote");
  },
  get task() {
    return t("board.kindTask");
  },
  get idea() {
    return t("board.kindIdea");
  },
  get report() {
    return t("board.kindReport");
  },
  get question() {
    return t("board.kindQuestion");
  },
};
/** Типы задачи (№338; проверяет воркер go): пусто — «задача», на карточке чип только у эпика и дефекта. */
export const TYPE_NAMES = {
  get epic() {
    return t("board.typeEpic");
  },
  get task() {
    return t("board.typeTask");
  },
  get defect() {
    return t("board.typeDefect");
  },
};
/** Один словарь статусов и действий задачи — для «Сегодня», доски, страницы задачи и итогов команд (план упрощения, шаг 6:
 *  раньше «открыта» в треде стояла в колонке «Бэклог», а одно действие звалось «на ревью →», «Готово — на проверку» и «Сделано»).
 *  Статус называется по колонке доски, действие — куда задача уходит. */
export const STATUS_NAMES = {
  get open() {
    return t("board.statusOpen");
  },
  get doing() {
    return t("board.statusDoing");
  },
  get done() {
    return t("board.statusDone");
  },
  get approved() {
    return t("board.statusApproved");
  },
  get rejected() {
    return t("board.statusRejected");
  },
};
export const STEP_LABELS = {
  get open() {
    return t("board.stepOpen");
  },
  get doing() {
    return t("board.stepDoing");
  },
  get done() {
    return t("board.stepDone");
  },
  get approved() {
    return t("board.stepApproved");
  },
  get rejected() {
    return t("board.stepRejected");
  },
};
export const NEXT = {
  open: ["doing", "done", "rejected"],
  doing: ["open", "done", "rejected"],
  done: ["approved", "rejected", "doing"],
  approved: ["open"],
  rejected: ["open"],
};
export const BOARDS = {
  admin: {
    id: "admin",
    get title() {
      return t("board.title");
    },
    base: "/admin/dashboard",
    limits: LIMITS.admin,
    open: false,
  },
};
export const MAX_BODY = 64 * 1024;
const SITE = SITE_URL;

// ---------- разбор заметки из запроса ----------

const TEXT_KEYS = ["text", "note", "message", "content", "body"];
const META_KEYS = [
  "author",
  "kind",
  "tags",
  "parent",
  "status",
  "ref",
  "by",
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
];
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;
const chars = (s) => [...s].length;
const cut = (s, n) => (chars(s) > n ? [...s].slice(0, n).join("") : s);
export const cleanText = (s) =>
  String(s ?? "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
export const cleanLine = (s, n) =>
  cut(
    String(s ?? "")
      .normalize("NFC")
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    n,
  );

/**
 * Заметка из POST или PUT: JSON, форма (urlencoded или multipart) или просто текст. { note } (note = null — текста нет, это чтение)
 * или { error, status }. Поля плана (assignee, due, start, level, expect, metric, estimate) — из тела или адреса.
 */
export async function noteFromRequest(request, url) {
  const q = url.searchParams,
    h = request.headers,
    method = request.method;
  const meta = {};
  const take = (k, v) => {
    if (v != null && String(v).trim() && meta[k] == null) meta[k] = String(v);
  };
  let text = null,
    source = null,
    bodyObj = null,
    bodyText = null;
  if (method === "POST" || method === "PUT") {
    if (Number(h.get("content-length") || 0) > MAX_BODY)
      return { error: t("board.bodyTooLarge", { kb: MAX_BODY / 1024 }), status: 413 };
    const type = (h.get("content-type") || "").toLowerCase();
    if (type.includes("multipart/form-data")) {
      const fd = await request.formData().catch(() => null);
      bodyObj = fd ? Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === "string")) : {};
      source = "form";
    } else {
      const raw = await request.text().catch(() => "");
      if (raw.length > MAX_BODY) return { error: t("board.bodyTooLarge", { kb: MAX_BODY / 1024 }), status: 413 };
      if (type.includes("json")) {
        try {
          bodyObj = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          return { error: t("board.badJson"), status: 400 };
        }
      } else if (type.includes("application/x-www-form-urlencoded")) {
        bodyObj = Object.fromEntries(new URLSearchParams(raw));
        source = "form";
      } else bodyText = raw;
    }
  }
  if (bodyObj && typeof bodyObj === "object" && !Array.isArray(bodyObj)) {
    for (const k of TEXT_KEYS)
      if (typeof bodyObj[k] === "string" && bodyObj[k].trim()) {
        text = bodyObj[k];
        break;
      }
    // Канбан-форма: «коротко» (title, одна строка — заголовок карточки) и необязательное «подробно» (details); в заметке это один
    // текст: первая строка — заголовок, остальное — длинное описание (так же читает его и таймлайн)
    const title = typeof bodyObj.title === "string" ? cleanLine(bodyObj.title.replace(/\s+/g, " "), 140) : "";
    if (!text && title) {
      const details = cleanText(bodyObj.details);
      text = `${title}${details ? `\n\n${details}` : ""}`;
    }
    if (text) source = source || (method === "PUT" ? "put" : "post");
    for (const k of META_KEYS) take(k, Array.isArray(bodyObj[k]) ? bodyObj[k].join(",") : bodyObj[k]);
  }
  if (!text && bodyText && bodyText.trim()) {
    text = bodyText;
    source = method === "PUT" ? "put" : "post";
  }
  for (const k of META_KEYS) take(k, q.get(k));
  if (text == null) return { note: null, meta };
  const note = {
    text: String(text),
    author: meta.author ?? "",
    kind: meta.kind ?? "",
    tags: meta.tags ?? "",
    parent: meta.parent ?? "",
    status: meta.status ?? "",
    ref: meta.ref ?? "",
    source,
  };
  for (const k of ["assignee", "due", "start", "level", "expect", "metric", "estimate", "type", "parent_no", "related"])
    if (meta[k] != null) note[k] = meta[k];
  return { note, meta };
}

/** Та же проверка, что в воркере (там — источник правды): { ok, note } или { ok: false, error, status }. */
export function validate(input, boardId = "admin") {
  const lim = LIMITS[boardId] || LIMITS.admin;
  const text = cleanText(input?.text);
  if (chars(text) < 3) return { ok: false, error: t("board.textTooShort"), status: 400 };
  if (chars(text) > lim.text)
    return { ok: false, error: t("board.textTooLong", { max: lim.text, now: chars(text) }), status: 400 };
  const author = cleanLine(input?.author, lim.author);
  const kind = KINDS.includes(input?.kind) ? input.kind : "note";
  const status = kind === "task" ? (STATUSES.includes(input?.status) ? input.status : "open") : null;
  const rawTags = Array.isArray(input?.tags) ? input.tags : String(input?.tags ?? "").split(/[\s,]+/);
  const tags = [
    ...new Set(
      rawTags
        .map((tag) =>
          String(tag ?? "")
            .trim()
            .replace(/^#/, "")
            .toLowerCase(),
        )
        .filter((tag) => tag && TAG_RE.test(tag)),
    ),
  ].slice(0, lim.tags);
  const parent = Number.isInteger(Number(input?.parent)) && Number(input?.parent) > 0 ? Number(input.parent) : null;
  const ref = cleanLine(input?.ref, 200) || null;
  const source = /^[a-z]{1,16}$/.test(String(input?.source ?? "")) ? String(input.source) : "post";
  const note = { text, author, kind, status, tags, parent, ref, source };
  if (kind === "task") {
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
      if (input?.[k] !== undefined && input[k] !== null) note[k] = String(input[k]).trim();
    if (note.due && !/^\d{4}-\d{2}-\d{2}$/.test(note.due)) return { ok: false, error: t("board.badDue"), status: 400 };
    if (note.start && !/^\d{4}-\d{2}-\d{2}$/.test(note.start))
      return { ok: false, error: t("board.badStart"), status: 400 };
    if (note.start && note.due && note.start > note.due)
      return { ok: false, error: t("board.startAfterDue", { start: note.start, due: note.due }), status: 400 };
    if (note.level && !LEVELS.includes(note.level))
      return { ok: false, error: t("board.badLevel", { levels: LEVELS.join(", ") }), status: 400 };
  }
  return { ok: true, note };
}

/** Формат ответа: ?format= главнее Accept; расширение в пути; браузер — HTML, машины — JSON. */
export function prefers(request, url) {
  const f = (url.searchParams.get("format") || "").toLowerCase();
  if (["json", "txt", "md", "atom", "html"].includes(f)) return f;
  const ext = url.pathname.match(/\.(json|txt|md)$/)?.[1];
  if (ext) return ext;
  if (/\/feed\.xml$/.test(url.pathname)) return "atom";
  const a = (request.headers.get("accept") || "").toLowerCase();
  for (const [type, name] of [
    ["text/html", "html"],
    ["application/json", "json"],
    ["text/markdown", "md"],
    ["application/atom+xml", "atom"],
    ["text/plain", "txt"],
  ])
    if (a.includes(type)) return name;
  return "json";
}

// ---------- подсказка ----------

export function helpText(boardId = "admin", origin = SITE) {
  const b = BOARDS[boardId] || BOARDS.admin,
    base = `${origin}${b.base}`,
    l = b.limits;
  // one phrase a line; the syntax of addresses and filters is not a phrase and fills its placeholders
  return [
    t("board.helpHead", { base, origin }),
    t("board.helpTeam"),
    t("board.helpTask"),
    t("board.helpText"),
    t("board.helpStatuses"),
    t("board.helpTools"),
    t("board.helpBrowser"),
    t("board.helpRead", {
      base,
      id: "<id>",
      no: "<N>",
      filters: "?kind=task&status=open&assignee=marketer&tag=seo&sort=top|new|active&limit=50&since=2026-11-20",
    }),
    t("board.helpLimits", { text: l.text, perHour: l.perHour }),
  ].join("\n");
}

// ---------- рендеры ----------

const kindLabel = (n) =>
  `${KIND_NAMES[n.kind] || n.kind}${n.status ? ` · ${STATUS_NAMES[n.status] || n.status}` : ""}${n.archived ? ` · ${t("board.inArchive", { note: n.archive_note || t("board.noReason") })}` : ""}`;
/** Причины, с которыми заметку убирают в архив (к ним можно дописать пояснение: «заменена → #73»): фразы каталога на языке запроса;
 *  выбранная уходит в заметку текстом, как всё, что пишет человек. */
export const ARCHIVE_REASONS = phraseNames(
  ["board.reasonDone", "board.reasonUnneeded", "board.reasonReplaced", "board.reasonDuplicate"],
  /** @type {string[]} */ ([]),
);
/** Адрес заметки (#341, решение Тёмы в #331: номер — у треда и задачи, у ответа — нет). Заметка верхнего уровня и любая задача (в том
 *  числе поставленная ответом в треде) — своя страница /<id> и видимый номер #<id>; ответ, который не задача, — якорь в треде
 *  /<корень>#r<id>. Номера в базе общие и не меняются: старый адрес ответа /<id> отдаёт 302 сюда же (board-http.mjs). */
export const isReply = (n) => Number(n?.parent_id) > 0 && n.kind !== "task";
/** Номер задачи (#384, решение Тёмы в #383): у задач свой сквозной ряд №1, №2, … (task_no), отдельный от id, — его и видно, и
 *  адрес задачи /task/<№>; старый /<id> задачи отдаёт 302 туда же (board-http.mjs). У заметок и ответов номера нет. */
export const taskNo = (n) => (n?.kind === "task" && Number(n.task_no) > 0 ? Number(n.task_no) : 0);
// Страница задачи в админке — под доской (/admin/team/board/task/<№>, шаг 8 плана упрощения админки); записи и форматы для машин
// остались на /admin/dashboard/task/<№>… — их адреса собирают сами формы (base).
export const taskHref = (base, no) => (base === "/admin/dashboard" ? taskPage(no) : `${base}/task/${Number(no)}`);
/** Видимая метка заметки: задача — «№N», ответ — «ответ», заметка верхнего уровня — «#id». */
export const noteLabel = (n) => (taskNo(n) ? `№${taskNo(n)}` : isReply(n) ? t("board.reply") : `#${n.id}`);
/** Адрес треда по id корня: корень-задача — /task/<№>, если её номер известен (known: id → заметка), иначе /<id> (там 302). */
const rootHref = (base, id, known) => {
  const r = known?.get(Number(id));
  return taskNo(r) ? taskHref(base, taskNo(r)) : `${base}/${Number(id)}`;
};
export const noteHref = (base, n, known = null) =>
  isReply(n)
    ? `${rootHref(base, n.parent_id, known)}#r${n.id}`
    : taskNo(n)
      ? taskHref(base, taskNo(n))
      : `${base}/${n.id}`;
/** Справочник номеров страницы: заметки ответа воркера и его refs (id → { id, kind, parent_id, task_no } для «#<id>» в текстах). */
export const knownOf = (refs, notes = []) => {
  const m = new Map(Object.values(refs || {}).map((r) => [Number(r.id), r]));
  for (const n of notes) if (n) m.set(Number(n.id), n);
  return m;
};
const linkOf = (origin, b, n, known = null) => `${origin}${noteHref(b.base, n, known)}`;
const firstLine = (s, n = 80) => cut(String(s).split("\n")[0].trim(), n);
const roleName = (roles, id) => (roles || []).find((r) => r.id === id)?.name || id || "";
/** Роли для подсказки «@» и чипов в окне задачи: id, имя, цвет аватарки, человек ли, состояние (звать можно только действующих). */
export const mentionList = (roles) =>
  (roles || [])
    .filter((r) => r.state !== "fired")
    .map((r) => {
      const { glyph, color, top, live } = look(r);
      return {
        id: r.id,
        name: r.name || r.id,
        glyph,
        color,
        top,
        live,
        human: r.kind === "owner" || r.kind === "human" || r.mode === "human",
        state: r.state || "active",
      };
    });

/** Адреса и номера заметок в уже экранированном тексте (esc) — ссылки, за один проход: «#153» внутри адреса (…/dashboard/#153) не
 *  становится второй ссылкой. Только http:// и https://; прочие схемы (javascript:, data:) остаются текстом. Хвостовая пунктуация
 *  (. , ; : ! ? » и непарная «)») в адрес не входит. Свои страницы админки открываются на месте, чужие — в новой вкладке.
 *  Номера pull request не трогаем: ни «PR #7», ни перечень после него. */
const ADMIN_HOST = new URL(SITE_URL).host;
// третья ветка — упоминание роли «@id» (shared/wake.mjs → MENTION_SRC, по нему же будит воркер): ссылка на карточку роли в «Штате»
// четвёртая — номер задачи «№N» (#384): ссылка на /task/N
const LINK_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(https?:\/\/[^\s<>"]+)|(?<![\p{L}\p{N}_&#])(?<!\b(?:PRs?|pull requests?)\s*(?:#\d+\s*(?:,|;|и|and)\s*)*)#(\d{1,9})(?![\p{L}\p{N}_])|${MENTION_SRC}|(?<![\p{L}\p{N}_])№\s?(\d{1,9})(?![\p{L}\p{N}_])`,
  "giu",
);
const unesc = (s) => s.replace(/&(amp|lt|gt|quot);/g, (m, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"' })[e]);
/** Отрезает от найденного адреса то, что ссылкой не является: экранированные &lt; &gt; &quot; и всё после них, хвостовую пунктуацию. */
function trimUrl(url) {
  const cut = url.search(/&(?:lt|gt|quot);/);
  let u = cut < 0 ? url : url.slice(0, cut);
  for (;;) {
    const last = u.slice(-1);
    if (/[.,;:!?»'*]/.test(last)) u = u.slice(0, -1);
    else if (last === ")" && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) u = u.slice(0, -1);
    else if (/&amp;$/.test(u)) u = u.slice(0, -5);
    else break;
  }
  return u;
}
const isAdmin = (href) => {
  try {
    const u = new URL(unesc(href));
    return u.host === ADMIN_HOST && u.pathname.startsWith("/admin/");
  } catch {
    return false;
  }
};
// known — номера страницы (id → заметка или ссылка из refs воркера): старый текст в базе не переписывается (#384), но «#<id>» задачи
// показывается ссылкой «№N», ответа — ссылкой «ответ» к якорю в треде; неизвестный номер — «#<id>» на /<id>, а там 302
export const linkify = (html, base, known = null, roles = null) =>
  html.replace(LINK_RE, (m, url, id, who, no) => {
    if (id) {
      const n = known?.get(Number(id));
      return n
        ? `<a href="${noteHref(base, n, known)}" title="#${id}">${noteLabel(n)}</a>`
        : `<a href="${base}/${id}">#${id}</a>`;
    }
    if (no) return `<a href="${taskHref(base, no)}">№${no}</a>`;
    if (who) {
      // «@id» известной роли — чип «аватарка + имя» (в тексте заметки остаётся «@id»: по нему будится роль); неизвестный id — ссылкой, как раньше
      const rid = who.toLowerCase(),
        r = roles?.find((x) => x.id === rid),
        href = roleHref(rid);
      if (r)
        return chip(look(r), r.name, {
          tag: "a",
          attrs: ` href="${href}" title="${t("board.mentionTitle", { id: rid })}"`,
        });
      return `<a class="mention" href="${href}" title="${t("board.mentionUnknownTitle", { id: rid })}">@${who}</a>`;
    }
    const href = trimUrl(url);
    if (!/^https?:\/\/[^/?#]/i.test(href)) return m;
    return `<a href="${href}"${isAdmin(href) ? "" : ' target="_blank" rel="noopener noreferrer"'}>${href}</a>${m.slice(href.length)}`;
  });

/** Текст заметки для страницы — отрисованный Markdown (functions/_lib/md.mjs: сначала экранирование, потом разметка; сырой HTML из
 *  заметки остаётся текстом). Листы обычного текста проходят linkify: адреса, «№N», «#N» и «@роль» работают, как раньше; ссылка
 *  [текст](адрес) на чужой сайт открывается в новой вкладке без opener. cls — класс абзаца. */
export const noteHtml = (text, base, known = null, roles = null, cls = "note-text") =>
  mdHtml(text, {
    cls,
    leaf: (s) => linkify(s, base, known, roles),
    ext: (href) => (isAdmin(href) ? "" : ' target="_blank" rel="noopener noreferrer"'),
  });

/** Карточка заметки: роль автора (человек или агент), исполнитель, срок, уровень, «готово, когда», метрика, возвраты; кнопки —
 *  статусы по машине переходов и форма плана в треде (права проверяет воркер). Текст — только экранированный. */
function noteCard(
  n,
  b,
  { thread = false, inThread = false, compact = false, canArchive = false, roles = [], today = "", known = null } = {},
) {
  const base = b.base,
    id = n.id,
    reply = isReply(n),
    href = noteHref(base, n, known);
  const vote = `<form method="post" action="${base}/${id}/up" class="vote"><button type="submit" class="light" aria-label="${t("board.voteUp")}">▲</button></form><b class="score${n.score < 0 ? " neg" : ""}">${n.score > 0 ? "+" : ""}${n.score ?? 0}</b><form method="post" action="${base}/${id}/down" class="vote"><button type="submit" class="light" aria-label="${t("board.voteDown")}">▼</button></form>`;
  // автор и исполнитель — роли из «Штата»: имя автора и аватарка ведут на его карточку, исполнитель — тем же чипом, что везде
  const authorRole = n.role ? (roles || []).find((r) => r.id === n.role) : null,
    toRole = n.assignee ? (roles || []).find((r) => r.id === n.assignee) : null;
  const who = `${authorRole ? `<a class="mention" href="${roleHref(authorRole.id)}" title="${t("board.roleCard")}">@${esc(n.author || authorRole.name)}</a>` : `@${esc(n.author || "—")}`}${n.human ? ` <span class="chip human">${t("board.human")}</span>` : n.role ? ` <span class="chip agent">${t("board.agent")}</span>` : ""}`;
  const due = n.due
    ? today && n.due < today && ["open", "doing"].includes(n.status || "open")
      ? `<span class="down">${t("board.due", { day: esc(whenDay(n.due)) })}</span>`
      : t("board.due", { day: esc(whenDay(n.due)) })
    : "";
  // шапка в две строки: кто, что, когда — и отдельно факты (кому, срок, возвраты, теги, кто сделал и решил, архив)
  const taskLink = (no) => `<a href="${taskHref(base, no)}">№${Number(no)}</a>`;
  // тип задачи — чипом в первой строке вместо слова «задача» (№425); родитель и связи главной задачи страницы — отдельным блоком
  // «Связи» под ней (treeHtml), у остальных карточек — строкой в фактах
  const typeKey = n.kind === "task" ? (Object.hasOwn(TYPE_NAMES, n.type) ? n.type : "task") : "";
  const kindHtml = typeKey
    ? `<span class="chip type-${typeKey}">${esc(TYPE_NAMES[typeKey])}</span>`
    : esc(KIND_NAMES[n.kind] || n.kind);
  const facts = [
    !thread && n.parent_no ? t("board.partOf", { task: taskLink(n.parent_no) }) : "",
    !thread && n.related?.length ? t("board.related", { tasks: n.related.map(taskLink).join(", ") }) : "",
    n.assignee
      ? t("board.to", {
          who: `${toRole ? chip(look(toRole), toRole.name) : esc(roleName(roles, n.assignee))}${n.level ? ` (${esc(LEVEL_NAMES[n.level] || n.level)})` : ""}`,
        })
      : "",
    n.start
      ? today && n.start > today
        ? `<span title="${t("board.startTitle")}">${t("board.start", { day: esc(whenDay(n.start)) })}</span>`
        : t("board.start", { day: esc(whenDay(n.start)) })
      : "",
    due,
    n.returns ? `<span class="down">${t("board.returns", { count: n.returns })}</span>` : "",
    n.tags?.length ? n.tags.map((tag) => `<span class="chip">#${esc(tag)}</span>`).join(" ") : "",
    n.done_by ? t("board.doneBy", { who: esc(n.done_by) }) : "",
    n.approved_by ? t("board.decidedBy", { who: esc(n.approved_by) }) : "",
    n.archived
      ? `<span class="arch">${t("board.inArchive", { note: linkify(esc(n.archive_note || t("board.noReason")), base, known, roles) })}${n.archived_by ? ` — ${esc(n.archived_by)}` : ""}</span>`
      : "",
  ].filter(Boolean);
  const meta = `<span class="muted"><a href="${href}">${esc(noteLabel(n))}</a> · ${kindHtml}${n.status ? ` · <b class="stt stt-${esc(n.status)}">${esc(STATUS_NAMES[n.status] || n.status)}</b>` : ""} · ${n.kind === "task" ? t("board.from", { who }) : who} · ${esc(when(n.created_at))}</span>${facts.length ? `<span class="muted note-facts">${facts.join(" · ")}</span>` : ""}`;
  // «готово, когда» одной строкой: если оно уже написано в тексте задачи (раздел «ГОТОВО, КОГДА»), строка плана его не повторяет
  const expectShown = n.expect && !/готово,\s*когда/i.test(n.text || "");
  const plan =
    n.kind === "task" && (expectShown || n.metric || n.estimate)
      ? `<div class="muted plan">${[expectShown ? t("board.expect", { text: esc(n.expect) }) : "", n.metric ? t("board.metric", { text: esc(n.metric) }) : "", n.estimate ? t("board.estimate", { text: esc(n.estimate) }) : ""].filter(Boolean).join(" · ")}</div>`
      : "";
  const status =
    n.kind === "task" && !n.archived
      ? `<div class="act">${(NEXT[n.status || "open"] || []).map((to) => `<form method="post" action="${base}/${id}/status/${to}"><button type="submit" class="light" title="${t("board.statusTitle", { status: esc(STATUS_NAMES[to]) })}">${esc(STEP_LABELS[to] || STATUS_NAMES[to])}</button></form>`).join("")}</div>`
      : "";
  // план меняется со страницы треда: исполнитель, срок, уровень, «готово, когда», метрика (кто может — решает воркер)
  const planForm =
    thread && n.kind === "task" && !n.archived
      ? `<form method="post" action="${base}/${id}/plan" class="act plan-form"><label>${t("board.planAssignee")}<select name="assignee">${(
          roles || []
        )
          .filter((r) => r.state !== "fired" && r.kind !== "human")
          .map((r) => `<option value="${esc(r.id)}"${r.id === n.assignee ? " selected" : ""}>${esc(r.name)}</option>`)
          .join(
            "",
          )}</select></label><label>${t("board.planStart")}<input type="date" name="start" value="${esc(n.start || "")}"></label><label>${t("board.planDue")}<input type="date" name="due" value="${esc(n.due || "")}"></label><label>${t("board.planLevel")}<select name="level"><option value="">—</option>${LEVELS.map((l) => `<option value="${l}"${l === n.level ? " selected" : ""}>${LEVEL_NAMES[l]}</option>`).join("")}</select></label><label>${t("board.planExpect")}<input name="expect" maxlength="300" value="${esc(n.expect || "")}"></label><label>${t("board.planMetric")}<input name="metric" maxlength="160" value="${esc(n.metric || "")}" placeholder="${t("board.metricPlaceholder")}"></label><label>${t("board.planEstimate")}<input name="estimate" maxlength="20" value="${esc(n.estimate || "")}" placeholder="${t("board.estimatePlaceholder")}"></label><label>${t("board.planType")}<select name="type">${Object.entries(
          TYPE_NAMES,
        )
          .map(
            ([type, name]) =>
              `<option value="${type}"${type === (n.type || "task") ? " selected" : ""}>${name}</option>`,
          )
          .join(
            "",
          )}</select></label><label>${t("board.planParent")}<input name="parent_no" inputmode="numeric" maxlength="9" value="${esc(n.parent_no ?? "")}" placeholder="${t("board.parentPlaceholder")}"></label><label>${t("board.planRelated")}<input name="related" maxlength="200" value="${esc((n.related || []).join(", "))}" placeholder="310, 338"></label><button type="submit" class="light">${t("board.planSave")}</button></form>`
      : "";
  const arch =
    !canArchive || !thread
      ? ""
      : n.archived
        ? `<form method="post" action="${base}/${id}/unarchive" class="act"><button type="submit" class="light">${t("board.unarchive")}</button></form>`
        : `<form method="post" action="${base}/${id}/archive" class="act arch-form"><label>${t("board.archiveTo")} <select name="reason">${ARCHIVE_REASONS.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label><input name="detail" maxlength="150" placeholder="${t("board.detailPlaceholder")}" aria-label="${t("board.detailLabel")}"><button type="submit" class="light">${t("board.archiveSubmit")}</button></form>`;
  // правка плана и архив — под раскрывашкой (раньше шесть полей стояли открытыми между задачей и ответами); «вернуть из архива» — на виду
  const editForms = `${planForm}${n.archived ? "" : arch}`;
  const edit = editForms
    ? `<details class="note-edit"><summary>${arch && !n.archived ? t("board.editArchive") : t("board.edit")}</summary>${editForms}</details>`
    : "";
  const body = `${noteHtml(n.text, base, known, roles) || '<p class="note-text"></p>'}${plan}`;
  // задача, поставленная в этом треде, — свёрнутой строкой: заголовок и факты, текст по нажатию (полностью — на её странице)
  const content = compact
    ? `<div class="note-title">${linkify(esc(lead(n.text, 160)), base, known, roles)}</div><details class="note-more"><summary>${t("board.compactMore")}</summary>${body}</details>`
    : body;
  return `<article class="card note${inThread ? " reply" : ""}${n.kind === "task" && n.status ? ` st-${esc(n.status)}` : ""}${n.archived ? " archived" : ""}${n.human ? " by-human" : ""}" id="${reply ? "r" : "n"}${id}" data-kind="${esc(n.kind)}"><div class="note-head">${avatar(n, roles, thread ? "lg" : "md")}<div class="note-meta">${meta}</div></div>${content}${status}${edit}${n.archived ? arch : ""}<div class="note-foot">${vote}</div></article>`;
}
// Заголовок для строки хода треда и для свёрнутой задачи: первая строка без «ЧТО:», не длиннее len знаков
const lead = (text, len = 110) => {
  const l =
    String(text)
      .split("\n")
      .map((x) => x.replace(/^\s*ЧТО:\s*/i, "").trim())
      .find(Boolean) || "";
  return l.length > len ? `${l.slice(0, len - 1).trimEnd()}…` : l;
};
/** Аватарка автора: роль из «Штата» (цвет отдела), человек без роли — админ, подпись без роли — серая, неизвестная роль — «?». */
/** Аватарка автора в шапке заметки; автор — роль из «Штата» → аватарка ведёт на её карточку (замечание Тёмы 02.12.2026: «кликаю на
 *  аватарку — не переходит на агента»). У автора без роли (письмо, сайт) карточки нет — аватарка без ссылки. */
const avatar = (n, roles, size) => {
  const r = n.role ? (roles || []).find((x) => x.id === n.role) : null,
    pic = av(lookForAuthor(n, roles), size);
  return r
    ? `<a class="av-a" href="${roleHref(r.id)}" title="${t("board.avatarTitle", { name: esc(r.name) })}">${pic}<span class="sr-only">${t("board.avatarSr", { name: esc(r.name) })}</span></a>`
    : pic;
};
// Что делает кнопка перехода — STEP_LABELS: те же слова, что на карточке доски и в окне задачи

/** Виды ответа из браузера: задача без исполнителя и плана не записалась бы — новые задачи ставятся на доске («+ Задача»). */
export const REPLY_KINDS = KINDS.filter((k) => k !== "task");
/** Форма ответа в треде: отчёт с числами, вопрос, решение. Новые задачи ставятся на доске («+ Задача»), а не здесь. */
function writeForm(b, { parent, roles = [] }) {
  const me = (roles || []).find((r) => r.id === "admin");
  return `<form method="post" action="${b.base}/${parent}/reply" class="card write" id="reply">
<div class="composer-head">${me ? av(look(me), "md") : av({ ...guestLook(t("board.admin")), top: true }, "md")}<h2 class="first">${t("board.replyTitle")}</h2></div>
<label>${t("board.replyText")}<textarea name="text" rows="5" maxlength="${b.limits.text}" required data-mentions="${esc(JSON.stringify(mentionList(roles)))}" placeholder="${t("board.replyPlaceholder")}"></textarea></label>
<div class="row"><label>${t("board.replyKind")}<select name="kind">${REPLY_KINDS.map((k) => `<option value="${k}">${KIND_NAMES[k]}</option>`).join("")}</select></label>
<label>${t("board.tags")}<input name="tags" placeholder="${t("board.tagsPlaceholder")}"></label></div>
<div class="act"><button type="submit">${t("board.send")}</button><span class="muted">${t("board.signature", { max: b.limits.text })}</span></div></form>`;
}

/** Тред заметки: сама заметка с формами статуса, плана и архива, ответы и форма ответа. Списка в браузере нет (решение 23.11.2026:
 *  «от ленты мы отказываемся») — это доска-канбан (kanban.mjs); читать список машиной — .json, .txt, .md и Atom. */
export function boardHtml({ thread, msg = "", canArchive = false, roles = [], today = "", files = "" }) {
  const b = BOARDS.admin;
  const current = "team.board";
  const head = `<link rel="alternate" type="application/atom+xml" title="${esc(b.title)}" href="${b.base}/feed.xml"><script src="/admin/mention.js" defer></script>${files ? `<script src="/admin/files.js" defer></script>` : ""}`;
  const n = thread.note;
  // задача, поставленная ответом в треде: её обсуждение — в корне, туда же уходят ответы с этой страницы
  // номера этого треда и тех, на кого ссылаются тексты (refs воркера): «#339» про ответ отсюда ведёт к якорю, про задачу — «№N»
  const known = knownOf(thread.refs, [n, ...thread.replies]);
  const p = Number(n.parent_id) > 0 ? known.get(Number(n.parent_id)) || { id: Number(n.parent_id) } : null;
  const from = p
    ? ` · ${t("board.setInThread", { link: `<a href="${noteHref(b.base, p, known)}">${esc(noteLabel(p))}</a>` })}`
    : "";
  const label = noteLabel(n);
  // Структура треда (#384): под задачей — ответы списком «ответ · роль · время», ответ-задача — отдельной карточкой со своим №
  const tasks = thread.replies.filter((r) => r.kind === "task").length,
    answers = thread.replies.length - tasks;
  const count = [answers ? t("board.answers", { n: answers }) : "", tasks ? t("board.tasks", { n: tasks }) : ""]
    .filter(Boolean)
    .join(" · ");
  // Ход треда (от четырёх сообщений): кто, когда, о чём — строкой на сообщение, ссылка ведёт к нему; читать длинный тред с начала не нужно
  const anchorOf = (r) => `${r.kind === "task" ? "n" : "r"}${r.id}`;
  const day = (iso) => when(iso);
  const outline =
    thread.replies.length >= 4
      ? `<details class="outline" open><summary>${t("board.outline", { n: thread.replies.length })}</summary><ol>${thread.replies.map((r) => `<li><a href="#${anchorOf(r)}"><span class="muted">${esc(day(r.created_at))}</span> <b>${esc(r.author || "—")}</b> · ${esc(r.kind === "task" ? t("board.outlineTask", { label: noteLabel(r) }) : KIND_NAMES[r.kind] || r.kind)}</a> <span class="muted">${esc(lead(r.text, 90))}</span></li>`).join("")}</ol><a class="muted" href="#${anchorOf(thread.replies[thread.replies.length - 1])}">${t("board.toLast")}</a> · <a class="muted" href="#reply">${t("board.replyDown")}</a></details>`
      : "";
  // ответы — по порядку, с разделителем при смене дня («26 ноября»): длинный тред читается как переписка, а не как ровная стопка карточек
  const dayKey = (iso) => when(iso, { day: "2-digit", month: "2-digit", year: "numeric" });
  let prevDay = "";
  const replyList = thread.replies
    .map((r) => {
      const k = dayKey(r.created_at),
        sep = k !== prevDay ? `<div class="day-sep" role="separator"><span>${esc(k)}</span></div>` : "";
      prevDay = k;
      return `${sep}${noteCard(r, b, { inThread: r.kind !== "task", compact: r.kind === "task", roles, today, known })}`;
    })
    .join("");
  const body = `<div class="thread"><h1>${esc(b.title)} · ${esc(label)}</h1><p class="muted"><a href="${viewHref("board")}">${t("board.toBoard")}</a>${from} · <a href="#reply">${t("board.replyDown")}</a></p>
${noteCard(n, b, { thread: true, canArchive, roles, today, known })}
${treeHtml(thread.tree, b.base, n, roles)}
${files}
${thread.replies.length ? `<h2>${count}</h2>${outline}<div class="replies">${replyList}</div>` : ""}
${writeForm(b, { parent: n.id, roles })}</div>`;
  return shell({ title: `${b.title} · ${label}`, body, current, msg, head });
}

/** Связи задачи (№338, №425) — блок под задачей: «часть» (родитель), подзадачи со счётчиком готовых и «связана с»; у каждой строки
 *  номер-ссылка, тип, статус, заголовок и исполнитель по имени. Данные — tree воркера; строки, которых в tree нет (старый ответ),
 *  берутся из полей самой задачи номерами. Нет ни родителя, ни подзадач, ни связей — блока нет. */
function treeHtml(tree, base, n = null, roles = []) {
  const kids = tree?.children || [];
  const parent = tree?.parent || (n?.parent_no ? { task_no: n.parent_no } : null);
  const related = tree?.related?.length ? tree.related : (n?.related || []).map((no) => ({ task_no: no }));
  if (!kids.length && !parent && !related.length) return "";
  const done = kids.filter((k) => k.status === "approved" || k.status === "done").length;
  const row = (k) => {
    const type = Object.hasOwn(TYPE_NAMES, k.type) ? k.type : "task";
    return `<li${k.archived ? ' class="archived"' : ""}><a class="tree-no" href="${taskHref(base, k.task_no)}">№${Number(k.task_no)}</a> <span class="chip type-${type}">${esc(TYPE_NAMES[type])}</span>${k.status ? ` <b class="stt stt-${esc(k.status)}">${esc(STATUS_NAMES[k.status] || k.status)}</b>` : ""}${k.title ? ` <span class="tree-title">${esc(String(k.title).replace(/^\s*ЧТО:\s*/i, ""))}</span>` : ""}${k.assignee ? ` <span class="muted">→ ${esc(roleName(roles, k.assignee))}</span>` : ""}${k.archived ? ` <span class="muted">· ${t("board.archived")}</span>` : ""}</li>`;
  };
  const group = (title, list) =>
    list.length ? `<h3 class="tree-h">${title}</h3><ul class="tree-list">${list.map(row).join("")}</ul>` : "";
  return `<section class="card tree" id="links" aria-label="${t("board.treeAria")}"><h2 class="first">${t("board.treeTitle")}</h2>${group(t("board.treePart"), parent ? [parent] : [])}${group(t("board.treeKids", { total: kids.length, done }), kids)}${group(t("board.treeRelated"), related)}</section>`;
}

/** Текст для LLM: шапка-подсказка и заметки одной колонкой. */
export function boardTxt({ data, thread = null, origin = SITE }) {
  const line = (n, indent = "") => {
    const by = `@${n.author || "—"}${n.human ? ` ${t("board.humanMark")}` : ""}`;
    return `${indent}${taskNo(n) ? `№${taskNo(n)} (#${n.id})` : `#${n.id}`} · ${kindLabel(n)} · ${n.kind === "task" ? t("board.from", { who: by }) : by} · ${n.created_at.slice(0, 16).replace("T", " ")} UTC${n.assignee ? ` · ${t("board.to", { who: `${n.assignee}${n.level ? ` (${LEVEL_NAMES[n.level] || n.level})` : ""}` })}` : ""}${n.start ? ` · ${t("board.start", { day: n.start })}` : ""}${n.due ? ` · ${t("board.due", { day: n.due })}` : ""}${n.returns ? ` · ${t("board.returns", { count: n.returns })}` : ""}${n.estimate ? ` · ${t("board.estimateTxt", { text: n.estimate })}` : ""} · ${t("board.score", { score: `${n.score > 0 ? "+" : ""}${n.score}` })}${n.replies ? ` · ${t("board.repliesCount", { count: n.replies })}` : ""}${n.tags?.length ? ` · ${n.tags.map((tag) => `#${tag}`).join(" ")}` : ""}\n${indent}${n.text.replace(/\n/g, `\n${indent}`)}${n.expect ? `\n${indent}${t("board.expect", { text: n.expect })}` : ""}${n.metric ? `\n${indent}${t("board.metric", { text: n.metric })}` : ""}`;
  };
  const items = thread
    ? [line(thread.note), ...thread.replies.map((r) => line(r, "    "))]
    : (data?.notes || []).map((n) => line(n));
  return `${helpText("admin", origin)}\n\n${items.length ? items.join("\n\n") : t("board.empty")}\n`;
}
/** Markdown: тот же список. */
export function boardMd({ data, thread = null, origin = SITE }) {
  const b = BOARDS.admin;
  const known = knownOf(thread?.refs || data?.refs, thread ? [thread.note, ...thread.replies] : data?.notes);
  const item = (n, indent = "") => {
    const by = `@${n.author || "—"}${n.human ? ` ${t("board.humanMark")}` : ""}`;
    return `${indent}- **[${taskNo(n) ? `№${taskNo(n)}` : isReply(n) ? t("board.reply") : `#${n.id}`}](${linkOf(origin, b, n, known)})** ${kindLabel(n)} · ${n.kind === "task" ? t("board.from", { who: by }) : by}${n.assignee ? ` · ${t("board.to", { who: n.assignee })}` : ""}${n.start ? ` · ${t("board.start", { day: n.start })}` : ""}${n.due ? ` · ${t("board.due", { day: n.due })}` : ""} · ${n.created_at.slice(0, 16).replace("T", " ")} UTC · ${t("board.score", { score: `${n.score > 0 ? "+" : ""}${n.score}` })}${n.replies ? ` · ${t("board.repliesShort", { count: n.replies })}` : ""}\n${indent}  ${n.text.replace(/\n/g, `\n${indent}  `)}`;
  };
  const items = thread
    ? [item(thread.note), ...thread.replies.map((r) => item(r, "  "))]
    : (data?.notes || []).map((n) => item(n));
  return `# ${t("board.boardName", { title: b.title })}\n\n${t("board.mdLead", { board: `${origin}${b.base}`, origin })}\n\n${items.length ? items.join("\n\n") : t("board.empty")}\n`;
}
const xml = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
/** Atom 1.0 — для читалок. */
export function boardAtom({ data, origin = SITE }) {
  const b = BOARDS.admin,
    notes = data?.notes || [],
    known = knownOf(data?.refs, notes);
  const updated = notes[0]?.updated_at || new Date().toISOString();
  const entries = notes
    .map(
      (n) =>
        `<entry><id>tag:daetotyoma.com,2026:board:${n.id}</id><title>${xml(`${taskNo(n) ? `№${taskNo(n)} · ` : ""}${firstLine(n.text)}`)}</title><link href="${xml(linkOf(origin, b, n, known))}"/><updated>${xml(n.updated_at)}</updated><published>${xml(n.created_at)}</published><author><name>${xml(n.author || "—")}</name></author><category term="${xml(n.kind)}"/>${n.status ? `<category term="${xml(n.status)}"/>` : ""}<content type="text">${xml(n.text)}</content></entry>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><id>tag:daetotyoma.com,2026:board:${b.id}</id><title>${xml(t("board.boardName", { title: b.title }))}</title><link href="${xml(origin + b.base)}"/><link rel="self" href="${xml(`${origin}${b.base}/feed.xml`)}"/><updated>${xml(updated)}</updated>\n${entries}\n</feed>\n`;
}
