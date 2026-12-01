// Канбан-доска страницы «Команда» (решение Тёмы 23.11.2026: «кан бан борд с тегом, кто ответственный, задачи двигаются, драг энд дроп,
// бэклог, в процессе, сделанные, кнопка в архив, по приоритету, короткое описание и опционально длинное»; затем: «бери всё из артефакта
// и натяни на админку» — тёмный вид по образцу Kaban и все его приёмы). Данные — те же задачи доски (команда board, kind=task), второго
// хранилища нет: колонка — статус задачи, исполнитель — assignee, приоритет P1–P4 — level, архив — архив доски. Чистая функция kanban()
// раскладывает задачи по колонкам и сортирует; разметка серверная и работает без скриптов (кнопки — обычные формы). Меню приоритета и
// исполнителя, окно правки, «Отменить», перетаскивание, клавиши, обновление без перезагрузки — внешний файл public/admin/board.js: он
// ходит в те же адреса /admin/dashboard/<id>/status/<куда>, /plan, /archive с Accept: application/json; правила проверяет воркер go.
import { esc } from "./html.mjs";
import { NEXT, STATUS_NAMES, ARCHIVE_REASONS, KIND_NAMES, TYPE_NAMES, REPLY_KINDS, linkify, isReply, knownOf, noteHref, noteLabel, taskNo, taskHref, mentionList } from "./board.mjs";
import { av, chip as tcChip, guestLook, look, lookForAuthor } from "./tchip.mjs";
import { LEVELS, STUCK_DAYS, dayIn } from "./team.mjs";
import { MODE_NAMES, ceoOf } from "../../shared/org.mjs";

/** Колонки: статус задачи → колонка. «Ревью» — сделана исполнителем и ждёт приёма (done), «Сделано» — принята (approved).
 *  Отклонённая (rejected) возвращается в бэклог с пометкой «возврат»; drop — статус, в который переводит перетаскивание в колонку. */
export const COLUMNS = [
  { id: "backlog", name: "Бэклог", statuses: ["open", "rejected"], drop: "open", empty: "Пусто. Новые задачи появляются здесь." },
  { id: "doing", name: "В процессе", statuses: ["doing"], drop: "doing", empty: "Ничего не в работе. Перетащи сюда задачу, когда начнёшь." },
  { id: "review", name: "Ревью", statuses: ["done"], drop: "done", empty: "Пусто. Сюда идёт сданное, что ждёт приёмки." },
  { id: "done", name: "Сделано", statuses: ["approved"], drop: "approved", empty: "Перетащи сюда принятое." },
];
export const DONE_DAYS = 14;
/** Сколько принятых показывает колонка «Сделано», пока не нажали «Показать все». */
export const DONE_SHOWN = 5;
/** Приоритет — это level задачи: P1 срочно · P2 на неделе · P3 обычная · P4 когда-нибудь. Без level — P3; задача Тёме без level — P2,
 *  как в списке «Для Тёмы» (там «на неделе» — группа по умолчанию). */
export const PRIORITY_LEVELS = { 1: "urgent", 2: "week", 3: "normal", 4: "someday" };
export const LEVEL_PRIORITY = { urgent: 1, week: 2, normal: 3, someday: 4 };
export const PRIORITY_NAMES = { 1: "срочно", 2: "на неделе", 3: "обычная", 4: "когда-нибудь" };
export const priorityOf = (n, kind = "") => LEVEL_PRIORITY[n.level] || (kind === "owner" ? 2 : 3);
/** Кнопки перехода на карточке: подмножество NEXT (машина переходов воркера), без «исключительных» (из открытой и из работы — в отклонённые). */
export const MOVES = { open: ["doing", "done"], rejected: ["open"], doing: ["open", "done"], done: ["approved", "rejected", "doing"], approved: ["open"] };
const MOVE_LABELS = { doing: "в процесс", done: "на ревью", approved: "принять", rejected: "отклонить", open: "в бэклог" };
const BOARD_LIMIT = 140;

/** Короткое описание — первая строка текста без «ЧТО:». */
export function titleOf(text, n = BOARD_LIMIT) {
  const s = String(text ?? "").split("\n")[0].replace(/^ЧТО:\s*/i, "").trim();
  return [...s].length > n ? `${[...s].slice(0, n).join("")}…` : s;
}
/** Длинное описание — всё после первой строки (ЗАЧЕМ, ГОТОВО, КОГДА и так далее); если заголовок пришлось обрезать — весь текст. */
export function detailsOf(text, n = BOARD_LIMIT) {
  const full = String(text ?? "").trim(), first = full.split("\n")[0].replace(/^ЧТО:\s*/i, "").trim();
  return [...first].length > n ? full : full.split("\n").slice(1).join("\n").trim();
}

/** Заголовок для показа без адресата в начале: «Тимлиду сайта · правка…» → «Правка…», «Тёма, 5 минут: токен» → «5 минут: токен».
 *  Исполнитель и так виден на карточке (тег) и в панели фильтров; текст задачи в базе не меняется, режется только показ. Режем, только
 *  если первое слово начала — имя исполнителя в дательном падеже («Тимлид» → «Тимлиду», «Руководитель» → «Руководителю») или обращение к Тёме,
 *  и после среза остаётся осмысленный остаток. */
export function shortTitle(title, { name = "", owner = false } = {}) {
  const t = String(title ?? "");
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const ok = (rest) => [...rest.trim()].length >= 8;
  if (owner) {
    const m = t.match(/^(?:для\s+)?тём[а-яё]{0,2}\s*[,·:—–-]\s*(\S[\s\S]*)$/i);
    return m && ok(m[1]) ? cap(m[1]) : t;
  }
  const m = t.match(/^([^·:]{2,48}?)\s+·\s+(\S[\s\S]*)$/);
  if (!m || !name) return t;
  const stem = (w) => String(w).toLowerCase().replace(/[ьй]$/, "");
  const head = m[1].trim().split(/\s+/)[0], role = String(name).trim().split(/\s+/)[0];
  return stem(role).length >= 4 && stem(head).startsWith(stem(role)) && ok(m[2]) ? cap(m[2]) : t;
}
/** Оценка в минутах («5 мин» → 5, «1,5 ч» → 90); «2 прогона» и пустое — null: так «~N мин на всё» считается, только если оценены все задачи. */
export function estimateMinutes(est) {
  const m = String(est ?? "").match(/^\s*(\d+(?:[.,]\d+)?)\s*(мин|ч)/i);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return Math.round(/^ч/i.test(m[2]) ? n * 60 : n);
}

// ---------- исполнители: имя, цвет, «человек/агент» ----------
// цвет, буквы и «на связи» роли — в tchip.mjs (одни на доску, тред, штат и время); здесь они кладутся в roleInfo для скрипта доски
const isHuman = (r) => r.kind === "owner" || r.kind === "human";
/** Кто делает — по mode роли (агент · человек · вместе); role — отдел, а не ярлык вида (спорные слова убраны, решение Тёмы 24.11.2026). */
export const roleInfo = (r) => ({ id: r.id, name: r.name, kind: r.mode ? MODE_NAMES[r.mode] || r.mode : isHuman(r) ? "человек" : "агент", role: r.dept_name || "", ...look(r), owner: r.kind === "owner", dept: r.dept || null });
const roleName = (roles, id) => (roles || []).find((r) => r.id === id)?.name || id || "";
/** Исполнители, которым можно назначить задачу: живые роли, кроме людей-почты; текущий остаётся в списке, даже если уволен. */
const assignable = (roles, current) => (roles || []).filter((r) => (r.state !== "fired" && r.state !== "planned" && r.kind !== "human") || r.id === current);
/** Исполнитель новой задачи по умолчанию — ceo (решение Тёмы 26.11.2026: «при создании задания дефолт будет сео»): он раскладывает
 *  задачу дальше. Нет ceo, которому можно поставить (расстались, «в плане»), — выбор пустой, как раньше. Выбор можно сменить. */
export const defaultAssignee = (roles) => { const c = ceoOf(roles); return c && assignable(roles, null).some((r) => r.id === c.id) ? c.id : ""; };

/** Исполнитель задачи как роль. У старых задач (до правила «исполнитель — id роли») он записан словом: «админ», «Admin» — такое
 *  узнаём по id или имени роли без учёта регистра; что не узнали — считается «без исполнителя» (legacy хранит слово, чтобы
 *  показать его на карточке). Пока список ролей не получен (воркер не ответил), значение берём как есть. */
export function resolveAssignee(value, roles = []) {
  const a = String(value ?? "").trim();
  if (!a) return { id: null, legacy: "" };
  if (!roles.length) return { id: a, legacy: "" };
  const low = a.toLowerCase();
  const hit = roles.find((r) => r.id === a) || roles.find((r) => r.id.toLowerCase() === low || String(r.name).toLowerCase() === low);
  return hit ? { id: hit.id, legacy: "" } : { id: null, legacy: a };
}

/** Срок словами: просрочено на N дн. · сегодня · завтра · до ДД.ММ; late — просрочен, soon — в ближайшие три дня. */
/** Следующий день после «сегодня» (YYYY-MM-DD): срок новой задачи по умолчанию. Считаем от даты, а не от +24 часов: в день перевода часов сутки длятся 23 или 25 часов. */
export const tomorrowOf = (day) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
export function dueInfo(due, today, status = "open") {
  if (!due) return null;
  const n = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const [, m, d] = due.split("-");
  const txt = n < 0 ? `просрочено на ${-n} дн.` : n === 0 ? "сегодня" : n === 1 ? "завтра" : `до ${d}.${m}`;
  return { txt, cls: status === "approved" ? "" : n < 0 ? "late" : n <= 3 ? "soon" : "", late: n < 0 && status !== "approved" };
}

/**
 * Задачи доски → колонки канбана. Только задачи (kind=task) вне архива. «Сделано» — принятые за последние DONE_DAYS дней (остальные
 * остаются на доске, но не показываются; массовый архив заберёт и их). who — фильтр по исполнителю ('none' — без исполнителя).
 * Внутри колонки: приоритет, срок (без срока — в конец), номер; в «Сделано» — свежие сверху. Счётчики состояния — по всем задачам
 * без фильтра (как в артефакте), счётчики колонок — по показанным. archived — число задач в архиве (если известно).
 */
export function kanban(tasks, { now = Date.now(), roles = [], who = "", dept = "", departments = [], archived = null, q = "", also = [], refs = null, scope = "", doneLimit = DONE_SHOWN } = {}) {
  const inDept = (id) => { if (!dept) return true; const r = roles.find((x) => x.id === id); return dept === "none" ? !r?.dept : r?.dept === dept; };
  const today = dayIn(now), doneSince = new Date(now - DONE_DAYS * 86_400_000).toISOString();
  const cols = COLUMNS.map((c) => ({ ...c, cards: [] }));
  const byStatus = (s) => cols.find((c) => c.statuses.includes(s));
  const people = new Map(), loadBy = new Map(), totals = { backlog: 0, doing: 0, review: 0, done: 0 };
  let unassigned = 0, approvedAll = 0, hiddenDone = 0, urgent = 0;
  // Режим доски: «Мне» (задачи людей-владельцев), «Агентам» (всё остальное с исполнителем), «Все». Конкретный исполнитель или отдел
  // (who, dept) главнее режима: это уже «Все» с фильтром. Без списка ролей «Мне» не определить — тогда всё.
  const mode = who || dept || !roles.length ? "all" : scope === "me" || scope === "agents" ? scope : "all";
  const owners = new Set(roles.filter((r) => r.kind === "owner").map((r) => r.id));
  const scopes = { me: 0, agents: 0, all: 0 }, mine = { count: 0, urgent: 0, overdue: 0, minutes: 0, unestimated: 0 };
  for (const n of tasks || []) {
    if (n.kind !== "task" || n.archived) continue;
    const status = n.status || "open", col = byStatus(status);
    if (!col) continue;
    const who1 = resolveAssignee(n.assignee, roles), kind = roles.find((r) => r.id === who1.id)?.kind, priority = priorityOf(n, kind);
    totals[col.id]++;
    if (status === "approved") approvedAll++;
    else {
      if (who1.id) {
        people.set(who1.id, (people.get(who1.id) || 0) + 1);
        const l = loadBy.get(who1.id) || { backlog: 0, doing: 0, review: 0 };
        l[col.id]++;
        loadBy.set(who1.id, l);
      } else unassigned++;
      if (priority === 1) urgent++;
      scopes.all++;
      if (who1.id && owners.has(who1.id)) {
        scopes.me++;
        // «что ждёт меня» — только то, что ещё надо сделать самому (не сданное на проверку)
        if (status === "open" || status === "doing" || status === "rejected") {
          mine.count++;
          if (priority === 1) mine.urgent++;
          if (n.due && dueInfo(n.due, today, status)?.late) mine.overdue++;
          const min = estimateMinutes(n.estimate);
          if (min == null) mine.unestimated++; else mine.minutes += min;
        }
      } else if (who1.id) scopes.agents++;
    }
    if (mode !== "all" && (mode === "me") !== !!(who1.id && owners.has(who1.id))) continue;
    if (mode === "agents" && !who1.id) continue;
    if (who === "none" ? who1.id : who && who1.id !== who) continue;
    if (dept && !inDept(who1.id)) continue;
    if (status === "approved" && String(n.updated_at || "") < doneSince) { hiddenDone++; continue; }
    const age = Math.max(0, Math.floor((now - Date.parse(n.updated_at || n.created_at)) / 86_400_000)), due = dueInfo(n.due, today, status);
    col.cards.push({
      id: n.id, no: taskNo(n) || null, title: titleOf(n.text), details: detailsOf(n.text), status, column: col.id, priority,
      assignee: who1.id, assignee_name: who1.id ? roleName(roles, who1.id) : "", legacy: who1.legacy, level: LEVELS.includes(n.level) ? n.level : null,
      due: n.due || null, due_text: due?.txt || "", due_cls: due?.cls || "", overdue: !!due?.late,
      // начало работы: до этого дня задача не будит исполнителя (решение Тёмы 26.11.2026); на карточке — «с ДД.ММ», пока день не настал
      start: n.start || null, waits: !!(n.start && n.start > today && status === "open"),
      expect: n.expect || null, metric: n.metric || null, estimate: n.estimate || null, returns: n.returns || 0, replies: n.replies || 0,
      type: n.type || null, parent_no: n.parent_no || null, // тип и родитель (№338): эпик и дефект — чипом, «часть №N» — ссылкой
      tags: Array.isArray(n.tags) ? n.tags.slice(0, 8) : [], human: !!n.human, author: n.author || "", age_days: age,
      // от кого: подпись, которую поставил сервер по роли (чужим именем не написать); поставлена ответом в треде — номер треда
      from: n.author || (n.role ? roleName(roles, n.role) : ""), from_role: n.role || null, parent: Number(n.parent_id) > 0 ? Number(n.parent_id) : null,
      stuck: status === "doing" && age >= STUCK_DAYS, updated_at: n.updated_at || n.created_at,
    });
  }
  // запланированные (начало работы позже сегодня; решение Тёмы 27.11.2026: «чтобы запланированные задачи отличались от обычных») —
  // после готовых к работе, по дню начала; остальные — приоритет, срок, номер
  const byPlan = (a, b) => Number(a.waits) - Number(b.waits) || (a.waits ? String(a.start).localeCompare(String(b.start)) : 0) || a.priority - b.priority || String(a.due || "9999").localeCompare(String(b.due || "9999")) || a.id - b.id;
  for (const c of cols) c.cards.sort(c.id === "done" ? (a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) : byPlan);
  // «Сделано» — длинный хвост принятого: показываем последние doneLimit, остальное — по ссылке «показать все» (счётчик колонки — полный)
  for (const c of cols) { c.total = c.cards.length; c.more = 0; }
  const doneCol = cols.find((c) => c.id === "done");
  if (Number.isFinite(doneLimit) && doneCol.cards.length > doneLimit) { doneCol.more = doneCol.cards.length - doneLimit; doneCol.cards = doneCol.cards.slice(0, doneLimit); }
  const counts = Object.fromEntries(cols.map((c) => [c.id, c.total]));
  counts.open = totals.backlog + totals.doing + totals.review;
  counts.overdue = cols.flatMap((c) => (c.id === "done" ? [] : c.cards)).filter((x) => x.overdue).length;
  counts.scheduled = cols.flatMap((c) => c.cards).filter((x) => x.waits).length;
  const list = [...people].map(([id, count]) => ({ id, name: roleName(roles, id), count, dept: roles.find((r) => r.id === id)?.dept || null })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
  // Загрузка агентов — для строки над доской: сколько задач на ком (бэклог + в процессе; «ревью» ждёт приёмки, это не работа агента).
  // Считается по всей доске, режим и фильтры не влияют; показываем живых агентов (не людей) и выбранную роль.
  const isAgent = (r) => !isHuman(r) && r.state !== "fired" && r.state !== "planned";
  const loadIds = new Set([...roles.filter(isAgent).map((r) => r.id), ...[...loadBy.keys()].filter((id) => { const r = roles.find((x) => x.id === id); return r && !isHuman(r); }), ...(who && who !== "none" && roles.some((r) => r.id === who) ? [who] : [])]);
  const load = [...loadIds].map((id) => { const l = loadBy.get(id) || { backlog: 0, doing: 0, review: 0 }; return { id, name: roleName(roles, id), ...l, count: l.backlog + l.doing }; })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
  const deptCounts = (departments || []).map((d) => ({ id: d.id, name: d.name, count: list.filter((p) => p.dept === d.id).reduce((s, p) => s + p.count, 0) })).filter((d) => d.count);
  // поиск (?q=): задачи уже отобраны воркером; also — что ещё нашлось вне доски: ответы, заметки, отчёты и задачи в архиве
  return { today, who, dept, scope: mode, scopes, mine, load, doneAll: !Number.isFinite(doneLimit), depts: deptCounts, columns: cols, people: list, unassigned, counts, totals, urgent, archived, approved_all: approvedAll, hidden_done: hiddenDone, q: String(q || "").slice(0, 200), also: Array.isArray(also) ? also.slice(0, 50) : [],
    // номера для ссылок в текстах (#384): задачи доски и refs воркера — «#<id>» задачи показывается «№N», ответа — «ответ»
    known: knownOf(refs, [...(tasks || []), ...(Array.isArray(also) ? also : [])]) };
}

// ---------- разметка ----------

/** Вкладки страницы «Команда»: доска · штат · регламент. Архив — кнопка в шапке рядом с «+ Задача» (на одном уровне, как в образце). Ленты нет (решение 23.11.2026).
 *  Подключение роли к будильнику — не вкладка, а блок её карточки в «Штате» (wake.mjs). «Регламент» — статическая страница сборки RULES_PATH:
 *  зеркало внутренних документов для ролей (docs/TEAM.md, ресурс MCP team://rules), чтобы Тёма видел то же, что читают агенты (решение 24.11.2026). */
export const RULES_PATH = "/admin/rules/";
export const VIEWS = [["board", "Доска"], ["staff", "Штат"], ["time", "Табель"], ["rules", "Регламент", RULES_PATH]];
/** «Табель» — подразделы: «Время» (?view=time) и «Доступы» (?view=access) — просьба Тёмы 29.11.2026, №272; «Инструменты»
 *  (?view=tools) — заявки ролей «нужен инструмент», №344; «Вызовы» (?view=usage) — что используют: MCP, страницы, кнопки, код, №342. */
export const TABEL = [["time", "Время"], ["access", "Доступы"], ["tools", "Инструменты"], ["usage", "Вызовы"]];
const tabOf = (active) => (TABEL.some(([id]) => id === active) ? "time" : active);
export const viewsNav = (base, active) => `<nav class="views" aria-label="Виды страницы">${VIEWS.map(([id, name, href]) => `<a href="${href || `${base}${id === "board" ? "" : `?view=${id}`}`}"${id === tabOf(active) ? ' class="cur" aria-current="page"' : ""}>${name}</a>`).join("")}</nav>`;
/** Подразделы «Табеля» под вкладками. */
export const tabelNav = (base, active) => `<nav class="views tabel" aria-label="Подразделы табеля">${TABEL.map(([id, name]) => `<a href="${base}?view=${id}"${id === active ? ' class="cur" aria-current="page"' : ""}>${name}</a>`).join("")}</nav>`;
/** Шапка: заголовок и в одном ряду «+ Задача» (на доске; без скриптов вместо неё форма ниже) или «+ Роль» и «+ Отдел» (в штате) и «Архив (N)». */
export const headBar = (base, active, { archived = null } = {}) => {
  const add = active === "board" ? '<button type="button" class="kb-new-btn" hidden>+ Задача</button>' : active === "staff" ? `<a class="kb-new-btn" href="${base}?view=staff&amp;add=admin#og-panel">+ Роль</a><a class="kb-new-btn" href="${base}?view=staff&amp;deptnew=1#og-panel">+ Отдел</a>` : "";
  // «Архив» — архив задач доски: на «Штате», «Табеле» и «Регламенте» он ни к чему, кнопки там нет
  const arch = active !== "board" && active !== "archive" ? "" : `<a class="kb-arch-btn${active === "archive" ? " cur" : ""}" href="${base}?view=archive"${active === "archive" ? ' aria-current="page"' : ""}>Архив${archived != null ? ` (${archived})` : ""}</a>`;
  return `<div class="kb-head"><h1>Команда</h1><div class="kb-tools">${add}${arch}</div></div>${viewsNav(base, active)}${tabOf(active) === "time" ? tabelNav(base, active) : ""}`;
};

const form = (action, inner, cls = "") => `<form method="post" action="${action}" data-kb${cls ? ` class="${cls}"` : ""}>${inner}</form>`;

function cardHtml(c, { base, roles, known = null, scope = "" }) {
  // действия — по id (/<id>/status/…), открыть — по номеру задачи /task/<№> (#384)
  const to = `${base}/${c.id}`, view = c.no ? taskHref(base, c.no) : to, label = c.no ? `№${c.no}` : `#${c.id}`, back = "?back=board", role = roles.find((r) => r.id === c.assignee);
  const info = role ? roleInfo(role) : null;
  const shownTitle = shortTitle(c.title, { name: info?.name, owner: info?.owner });
  const plan = [c.metric ? `метрика: ${esc(c.metric)}` : "", c.estimate ? `оценка: ${esc(c.estimate)}` : ""].filter(Boolean);
  // Воркер проверяет итоговый план после правки: у старых задач часто нет «готово, когда», срока, метрики и оценки — недостающее
  // просим здесь же, иначе исполнителя не назначить (работнику нужны все четыре, Тёме — только «готово, когда»)
  const missing = [
    c.expect ? "" : '<label class="grow">Готово, когда (обязательно)<input name="expect" maxlength="300" required placeholder="что увидит тот, кто проверяет"></label>',
    c.due ? "" : '<label>Срок (работнику)<input type="date" name="due"></label>',
    c.metric ? "" : '<label>Метрика (работнику)<input name="metric" maxlength="160" placeholder="метрика · база · цель"></label>',
    c.estimate ? "" : '<label>Оценка (работнику)<input name="estimate" maxlength="20" placeholder="2 прогона · 3 ч"></label>',
  ].join("");
  const chip = info
    ? tcChip(info, info.name, { tag: "summary", cls: "kb-chip", attrs: ` title="Кому: ${esc(info.name)} (${info.kind}${info.role ? `, ${esc(info.role)}` : ""}). Нажми, чтобы сменить."` })
    : `<summary class="tc bad kb-chip" title="${c.legacy ? `В задаче записано: ${esc(c.legacy)}. ` : ""}Задача пока никому не поставлена — выбери, кому">кому?</summary>`;
  // от кого — тот же чип, без выбора: роль из «Штата» (цвет отдела), человек из браузера — админ, подпись без роли (почта) — серая.
  // Роль есть в «Штате» — чип ссылкой на её карточку (решение Тёмы 26.11.2026: «кликаешь на чип — открывается карточка сотрудника»)
  const fromRole = c.from_role && (roles || []).some((r) => r.id === c.from_role) ? c.from_role : "";
  const fromLook = lookForAuthor({ role: c.from_role, human: c.human, author: c.from }, roles);
  const fromChip = c.from
    ? `<span class="kb-from" title="Поставил${c.human ? " человек" : ""}: ${esc(c.from)}"><span class="kb-by">от</span>${fromRole ? tcChip(fromLook, c.from, { tag: "a", cls: "kb-chip", attrs: ` href="${base}?view=staff&amp;role=${esc(encodeURIComponent(fromRole))}#og-panel" draggable="false" title="${esc(c.from)} · карточка роли в «Штате»"` }) : tcChip(fromLook, c.from, { cls: "kb-chip" })}</span>`
    : "";
  const reassign = `<details class="kb-who">${chip}${form(`${to}/plan${back}`, `<label>Кому<select name="assignee" required>${c.assignee ? "" : '<option value="" selected disabled>выбери, кому</option>'}${assignable(roles, c.assignee).map((r) => `<option value="${esc(r.id)}"${r.id === c.assignee ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label>${missing}<button type="submit">${c.assignee ? "сменить" : "назначить"}</button>`, "kb-inline")}</details>`;
  // стрелка — по направлению колонок: вперёд или назад от колонки карточки; у «отклонить» колонки нет, у возврата отклонённой — тоже
  const at = COLUMNS.findIndex((x) => x.id === c.column);
  const arrow = (s) => { const i = COLUMNS.findIndex((x) => x.drop === s); return i < 0 || i === at ? ["", ""] : i < at ? ["← ", ""] : ["", " →"]; };
  const moves = MOVES[c.status].map((s) => { const [l, r] = arrow(s); return form(`${to}/status/${s}${back}`, `<button type="submit" class="kb-mv mv-${s}">${l}${MOVE_LABELS[s]}${r}</button>`); }).join("");
  const arch = `<details class="kb-arch"><summary class="linkbtn">в архив</summary>${form(`${to}/archive${back}`, `<label>Причина<select name="reason">${ARCHIVE_REASONS.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label><input name="detail" maxlength="150" placeholder="пояснение, например → #73" aria-label="Пояснение к причине"><button type="submit" class="light">убрать в архив</button>`, "kb-inline")}</details>`;
  const task = { id: c.id, from: c.from || "", title: c.title, details: c.details, expect: c.expect || "", metric: c.metric || "", estimate: c.estimate || "", due: c.due || "", start: c.start || "", level: c.level || "", priority: c.priority, status: c.status, column: c.column, assignee: c.assignee || "", tags: c.tags, thread: c.parent || c.id, replies: c.replies, no: c.no, thread_no: c.parent ? taskNo(known?.get(c.parent)) || null : c.no };
  return `<li class="kb-card p${c.priority} st-${esc(c.status)}${c.overdue ? " late" : ""}${c.waits ? " sched" : ""}" id="t${c.id}" data-id="${c.id}" data-status="${esc(c.status)}" data-task="${esc(JSON.stringify(task))}" draggable="true" tabindex="0" aria-label="${label} ${esc(shownTitle)}">
<div class="kb-row"><button type="button" class="kb-prio" title="Сменить приоритет">P${c.priority} · ${PRIORITY_NAMES[c.priority]}</button><a class="kb-num" href="${view}" draggable="false" title="Открыть тред и план${c.human ? " · записал человек" : ""}">${label}</a></div>
<h3 class="kb-title"${shownTitle !== c.title ? ` title="${esc(c.title)}"` : ""}>${esc(shownTitle)}</h3>
${c.expect ? `<p class="kb-goal">готово, когда: ${esc(c.expect)}</p>` : ""}${c.details || plan.length ? `<details class="kb-long"><summary>подробнее</summary>${c.details ? `<div class="kb-detail">${linkify(esc(c.details), base, known, roles).replace(/\n/g, "<br>")}</div>` : ""}${plan.length ? `<div class="muted">${plan.join(" · ")}</div>` : ""}</details>` : ""}
<div class="kb-meta">${c.type && c.type !== "task" ? `<span class="kb-badge type-${esc(c.type)}">${esc(TYPE_NAMES[c.type] || c.type)}</span>` : ""}${c.parent_no ? `<a class="kb-badge" href="${taskHref(base, c.parent_no)}" title="Часть задачи №${Number(c.parent_no)}">часть №${Number(c.parent_no)}</a>` : ""}${fromChip}${scope === "me" || !c.from ? "" : '<span class="kb-to" aria-hidden="true">→</span>'}${scope === "me" ? "" : reassign}${c.parent ? (() => { const p = known?.get(c.parent) || { id: c.parent }, pl = noteLabel(p); return `<a class="kb-badge" href="${noteHref(base, p, known)}" title="Поставлена в треде ${esc(pl)}">по ${esc(pl)}</a>`; })() : ""}${c.waits ? `<span class="kb-badge kb-start" title="Начало работы ${esc(c.start.slice(8, 10))}.${esc(c.start.slice(5, 7))}: исполнитель получит сигнал взяться за задачу в этот день, не раньше">запланирована · ${esc(c.start.slice(8, 10))}.${esc(c.start.slice(5, 7))}</span>` : ""}${c.due_text ? `<span class="kb-due ${c.due_cls}" title="срок проверки ${esc(c.due)}">${esc(c.due_text)}</span>` : ""}${c.status === "rejected" ? '<span class="kb-badge bad">возврат</span>' : ""}${c.returns ? `<span class="kb-badge bad">возвратов ${c.returns}</span>` : ""}${c.stuck ? `<span class="kb-badge bad" title="в работе без движения">застряла ${c.age_days} дн.</span>` : ""}${c.replies ? `<a class="kb-badge" href="${view}" data-open="thread" title="Открыть задачу и тред">ответов ${c.replies}</a>` : ""}${arch}<button type="button" class="kb-more-btn" aria-label="Действия с задачей ${label}" title="Править, приоритет, исполнитель, архив">⋯</button>${c.tags.length ? `<div class="kb-tags">${c.tags.map((t) => `#${esc(t)}`).join(" ")}</div>` : ""}</div>
<div class="kb-act">${moves}</div></li>`;
}

/** Склонение по числу: 1 задача · 2–4 задачи · 5+ задач. */
const pl = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
const fmtMin = (m) => (m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ""}`);

/** Всё, что JS обновляет без перезагрузки (#kb): режим «Мне / Агентам / Все», строка состояния, фильтры, колонки. */
export function kanbanInner({ k, base = "/admin/dashboard", roles = [] }) {
  const lookById = (id, name) => { const r = roles.find((x) => x.id === id); return r ? look(r) : guestLook(name); };
  const t = k.totals;
  // Адрес доски с нужными фильтрами. Режим (scope) пишем всегда, пока не выбран конкретный исполнитель или отдел: «пустой» адрес — это
  // «Мне» (решает страница), а «Все» должно быть явным. &amp; — потому что адрес идёт в атрибут.
  const link = ({ who = k.who, dept = k.dept, find = k.q, scope = k.scope, all = k.doneAll } = {}) => {
    const q = new URLSearchParams();
    if (who) q.set("who", who);
    if (dept) q.set("dept", dept);
    if (!who && !dept) q.set("scope", scope === "me" || scope === "agents" ? scope : "all");
    if (find) q.set("q", find);
    if (all) q.set("done", "all");
    return `${base}?${q.toString().replace(/&/g, "&amp;")}`;
  };
  const filtered = k.scope !== "all" || !!k.who || !!k.dept || !!k.q;
  // поиск по доске: слова, #номер, @роль; без скриптов — обычная форма GET, режим, фильтры исполнителя и отдела остаются
  const found = k.q ? k.columns.reduce((s, c) => s + c.total, 0) : 0;
  const search = `<form class="kb-search" method="get" action="${base}" role="search"><input type="search" name="q" value="${esc(k.q)}" maxlength="200" placeholder="поиск: слова, #номер, @роль" aria-label="Поиск по доске: слова, номер заметки, роль">${k.who ? `<input type="hidden" name="who" value="${esc(k.who)}">` : ""}${k.dept ? `<input type="hidden" name="dept" value="${esc(k.dept)}">` : ""}${!k.who && !k.dept ? `<input type="hidden" name="scope" value="${esc(k.scope)}">` : ""}<button type="submit" class="kb-btn">найти</button>${k.q ? `<a class="kb-f" href="${link({ find: "" })}">✕ сбросить</a>` : ""}</form>${k.q ? `<p class="kb-found" role="status">по «${esc(k.q)}»: на доске ${found} ${found % 10 === 1 && found % 100 !== 11 ? "задача" : [2, 3, 4].includes(found % 10) && ![12, 13, 14].includes(found % 100) ? "задачи" : "задач"}${k.also.length ? `, ещё ${k.also.length} — <a href="#kb-also">в ответах, заметках и архиве</a>` : ""}</p>` : ""}`;
  const shown = k.columns.reduce((s, c) => s + c.total, 0);
  const status = `<p class="kb-status" role="note">&gt; <b>${t.backlog}</b> бэклог · <b>${t.doing}</b> в процессе · <b>${t.review}</b> ревью · <b>${t.done}</b> сделано${k.archived != null ? ` · <b>${k.archived}</b> в архиве` : ""} · срочных: <span class="pr">${k.urgent}</span>${k.counts.overdue ? ` · <span class="bad">просрочено ${k.counts.overdue}</span>` : ""}${k.counts.scheduled ? ` · <span class="kb-sched-n">запланировано ${k.counts.scheduled}</span>` : ""}${filtered ? ` · <span class="muted">в колонках: ${shown} (доска — «Все»)</span>` : ""}</p>`;
  // Режим доски — главный выбор: что показать. «Мне» — то, что ждёт Тёму; «Агентам» — работа команды; «Все» — вся доска.
  const seg = (id, label, n) => { const cur = k.scope === id && !k.who && !k.dept; return `<a class="kb-f kb-seg${cur ? " on" : ""}" href="${link({ who: "", dept: "", scope: id })}" data-scope="${id}"${cur ? ' aria-current="true"' : ""}>${label} <span class="n">${n}</span></a>`; };
  // повторное нажатие на роль или отдел снимает фильтр (возврат в «Все»)
  const chip = (id, label, n, role, extra = "") => {
    const cur = k.who === id;
    return `<a class="kb-f${cur ? " cur" : ""}${extra}" href="${link({ who: cur ? "" : id, scope: "all" })}" data-who="${esc(id)}"${cur ? ' aria-current="true"' : ""}>${role ? av(lookById(role, label), "xs") : ""}${esc(label)} <span class="n">${n}</span></a>`;
  };
  const deptChip = (d) => { const cur = k.dept === d.id; return `<a class="kb-f kb-dept${cur ? " cur" : ""}" href="${link({ dept: cur ? "" : d.id, scope: "all" })}"${cur ? ' aria-current="true"' : ""}>${esc(d.name)} <span class="n">${d.count}</span></a>`; };
  const deptRow = k.depts?.length ? `<div class="kb-people kb-depts" role="group" aria-label="Фильтр по отделу">${k.depts.map(deptChip).join("")}</div>` : "";
  // Загрузка агентов — строка над доской: у кого сколько задач (бэклог + в процессе), полоска — доля от самого загруженного; нажатие — только его задачи
  const maxLoad = Math.max(1, ...(k.load || []).map((p) => p.count));
  const loadChip = (p) => {
    const cur = k.who === p.id, tip = `${p.name}: в бэклоге ${p.backlog} · в процессе ${p.doing} · на ревью ${p.review}. ${cur ? "Нажми ещё раз — показать всех." : "Нажми — показать только его задачи."}`;
    return `<a class="kb-f kb-ld${cur ? " cur" : ""}" href="${link({ who: cur ? "" : p.id, scope: "all" })}" data-who="${esc(p.id)}" style="--p:${Math.round((p.count / maxLoad) * 100)}%" title="${esc(tip)}"${cur ? ' aria-current="true"' : ""}>${av(lookById(p.id, p.name), "xs")}${esc(p.name)} <span class="n">${p.count}</span></a>`;
  };
  const busy = (k.load || []).filter((p) => p.count || p.id === k.who), free = (k.load || []).filter((p) => !p.count && p.id !== k.who);
  const loadRow = busy.length || free.length
    ? `<div class="kb-load" role="group" aria-label="Загрузка агентов: сколько задач на каждом, бэклог плюс в процессе"><span class="kb-load-h">Загрузка агентов <span class="muted">бэклог + в процессе</span></span>${busy.map(loadChip).join("")}${free.length ? `<span class="kb-idle" title="Нет задач в бэклоге и в процессе">свободны: ${free.slice(0, 6).map((p) => esc(p.name)).join(", ")}${free.length > 6 ? ` и ещё ${free.length - 6}` : ""}</span>` : ""}</div>`
    : "";
  // роли и отделы — под раскрывашкой: когда нужен конкретный человек. Пока фильтр включён, она открыта и показывает, что выбрано
  const filters = deptRow ? `<details class="kb-filters"${k.dept ? " open" : ""}><summary>Фильтр по отделу</summary>${deptRow}</details>` : "";
  const warn = k.unassigned ? chip("none", "⚠ проверить исполнителя", k.unassigned, "", " warn") : "";
  const mine = k.mine, mineLine = k.scope === "me"
    ? `<p class="kb-me" role="status">${mine.count ? `<b>${mine.count}</b> ${pl(mine.count, "задача ждёт", "задачи ждут", "задач ждут")} тебя${mine.minutes ? ` · оценка ≈ ${fmtMin(mine.minutes)}${mine.unestimated ? ` (у ${mine.unestimated} оценки нет)` : ""}` : ""}${mine.urgent ? ` · срочных: <span class="pr">${mine.urgent}</span>` : ""}${mine.overdue ? ` · <span class="bad">просрочено ${mine.overdue}</span>` : ""}` : "Тебе сейчас ничего не нужно делать ✓"}</p>` : "";
  const bar = `<div class="kb-bar"><div class="kb-scope" role="group" aria-label="Что показать">${seg("me", "Мне", k.scopes.me)}${seg("agents", "Агентам", k.scopes.agents)}${seg("all", "Все", k.scopes.all)}${warn}</div>${search}</div>${loadRow}${filters}${mineLine}
<p class="kb-hint">Тащи карточку в другую колонку · ⋯ на карточке — действия · клавиши: Enter — открыть, a — в архив, Shift+←/→ — в соседнюю колонку</p>`;
  const cols = k.columns.map((col) => {
    // «всё в архив» забирает принятые со всей доски, поэтому показываем его только на полной доске: число в кнопке совпадает с тем, что видно
    const bulk = col.id === "done" && k.approved_all && !filtered ? form(`${base}/archive-done?back=board`, `<button type="submit" class="linkbtn">всё в архив (${k.approved_all})</button>`, "kb-bulk") : "";
    const empty = k.q ? "Ничего не нашлось." : k.who ? "Нет задач с этим исполнителем." : k.scope === "me" && col.id === "backlog" ? "Тебе сейчас ничего не нужно делать ✓" : col.empty;
    const more = col.more ? `<li class="kb-more-li"><a class="kb-f kb-showmore" href="${link({ all: true })}">Показать ещё ${col.more}</a></li>` : k.doneAll && col.id === "done" && col.total > DONE_SHOWN ? `<li class="kb-more-li"><a class="kb-f kb-showmore" href="${link({ all: false })}">Свернуть до ${DONE_SHOWN}</a></li>` : "";
    return `<section class="kb-col" data-col="${col.id}" data-drop="${col.drop}" aria-labelledby="h-${col.id}">
<div class="kb-col-h"><h2 id="h-${col.id}">${col.name}<span class="kb-count">${col.total}</span></h2>${bulk}</div>
<ul class="kb-list">${col.cards.map((x) => cardHtml(x, { base, roles, known: k.known, scope: k.scope })).join("") || `<li class="kb-empty">${empty}</li>`}${more}</ul></section>`;
  }).join("");
  // что нашлось вне колонок: ответ ведёт в свой тред, прямо к ответу
  const also = k.q && k.also.length ? `<section class="kb-also" id="kb-also" aria-label="Ещё нашлось"><h2>Ещё нашлось: ответы, заметки и архив</h2><ul>${k.also.map((n) => `<li><a class="kb-num" href="${noteHref(base, n, k.known)}">${esc(noteLabel(n))}</a><span class="muted">${esc(KIND_NAMES[n.kind] || n.kind)}${n.archived ? ` · <span class="arch">в архиве: ${esc(n.archive_note || "без причины")}</span>` : ""}${n.parent_id ? ` · в треде ${esc(noteLabel(k.known?.get(Number(n.parent_id)) || { id: n.parent_id }))}` : ""} · ${esc(n.author || "—")} · ${esc(String(n.created_at || "").slice(0, 10))}</span><b>${esc(titleOf(n.text))}</b></li>`).join("")}</ul></section>` : "";
  return `${status}${bar}<div class="kb-cols${k.scope === "me" ? " kb-cols-me" : ""}">${cols}</div>${also}`;
}

/** Данные для скрипта: исполнители с цветом, машина переходов воркера, колонки, приоритеты, причины архива. Без людей-почты. */
export function boardConfig({ roles = [], base = "/admin/dashboard", tomorrow = "" }) {
  return {
    base, tomorrow, assignee: defaultAssignee(roles), roles: assignable(roles, null).map(roleInfo), next: NEXT, moves: MOVES, moveLabels: MOVE_LABELS, reasons: ARCHIVE_REASONS,
    cols: COLUMNS.map((c) => ({ id: c.id, name: c.name, drop: c.drop, statuses: c.statuses })),
    prio: Object.fromEntries(Object.entries(PRIORITY_NAMES).map(([n, label]) => [n, { label, level: PRIORITY_LEVELS[n], color: PRIORITY_COLORS[n] }])),
    statusNames: STATUS_NAMES, kindNames: KIND_NAMES, replyKinds: REPLY_KINDS, mentions: mentionList(roles),
  };
}
const PRIORITY_COLORS = { 1: "#ff6b6b", 2: "#e3b341", 3: "#8b949e", 4: "#7d8590" };

/** Форма новой задачи без скриптов: коротко (обязательно) и подробно (необязательно); исполнитель обязателен всегда. С включённым
 *  скриптом вместо неё открывается окно «+ Задача». */
export function newTaskForm({ base = "/admin/dashboard", roles = [], tomorrow = "", today = "" }) {
  const who = assignable(roles, null), pre = defaultAssignee(roles);
  return `<details class="card kb-new"><summary>+ Новая задача</summary>
<form method="post" action="${base}?back=board" class="write" data-kb data-reset>
<input type="hidden" name="kind" value="task">
<label>Коротко — заголовок карточки (обязательно)<input name="title" required minlength="3" maxlength="${BOARD_LIMIT}" placeholder="что сделать, одно действие"></label>
<label>Подробно — длинное описание (необязательно): зачем, метрика, как проверить<textarea name="details" rows="4" maxlength="3800" data-mentions="${esc(JSON.stringify(mentionList(roles)))}" placeholder="ЗАЧЕМ: метрика · база · цель · проверка ДД.ММ"></textarea></label>
<div class="row"><label>Кому (обязательно)<select name="assignee" required>${pre ? "" : '<option value="" selected disabled>выбери исполнителя</option>'}${who.map((r) => `<option value="${esc(r.id)}"${r.id === pre ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label>
<label>Начало работы<input type="date" name="start"${today ? ` value="${esc(today)}"` : ""} title="Исполнитель получит сигнал взяться за задачу в этот день: сегодня — сразу, позже — утром того дня."></label>
<label>Срок проверки<input type="date" name="due"${tomorrow ? ` value="${esc(tomorrow)}"` : ""}></label>
<label>Приоритет<select name="level"><option value="">по умолчанию</option>${Object.entries(PRIORITY_NAMES).map(([n, label]) => `<option value="${PRIORITY_LEVELS[n]}">P${n} · ${label}</option>`).join("")}</select></label></div>
<details class="task-fields"><summary>Для работника: готово когда, метрика, оценка (обязательно работникам)</summary>
<label>Готово, когда<input name="expect" maxlength="300" placeholder="в «Версиях» появилась карточка NAS"></label>
<div class="row"><label>Метрика · база · цель<input name="metric" maxlength="160" placeholder="переходы из канала: 19 → 40 к 30.11"></label>
<label>Оценка<input name="estimate" maxlength="20" placeholder="2 прогона · 3 ч"></label></div></details>
<div class="act"><button type="submit">Поставить задачу</button><span class="muted">подпись — по роли</span></div></form></details>`;
}

/** Страница-доска целиком (тело main). */
export function kanbanBody({ k, base = "/admin/dashboard", roles = [], error = "" }) {
  // срок новой задачи по умолчанию — завтра (по Вене, как «сегодня» доски)
  const tomorrow = k.today ? tomorrowOf(k.today) : "";
  const cfg = esc(JSON.stringify(boardConfig({ roles, base, tomorrow })));
  return `${headBar(base, "board", { archived: k.archived })}${error ? `<p class="msg">${esc(error)}</p>` : ""}${newTaskForm({ base, roles, tomorrow, today: k.today || "" })}
<div id="kb" data-base="${base}" data-cfg="${cfg}">${kanbanInner({ k, base, roles })}</div>
<div id="kb-overlay" hidden></div><div id="kb-toast" role="status" aria-live="polite" hidden></div>`;
}

/** Архив: задачи, убранные с доски, с причиной и кнопкой «вернуть». */
export function archiveBody({ tasks, base = "/admin/dashboard", roles = [], error = "", refs = null }) {
  const known = knownOf(refs, tasks || []);
  const rows = (tasks || []).filter((n) => n.kind === "task" && n.archived);
  const colOf = (s) => COLUMNS.find((c) => c.statuses.includes(s))?.name || STATUS_NAMES[s] || "";
  return `${headBar(base, "archive", { archived: rows.length })}${error ? `<p class="msg">${esc(error)}</p>` : ""}
<p class="muted">Задачи, убранные с доски. Из архива можно вернуть — задача встанет в тот же статус, в каком ушла.</p>
${rows.map((n) => {
    const who = resolveAssignee(n.assignee, roles), role = roles.find((r) => r.id === who.id), info = role ? roleInfo(role) : null;
    return `<div class="kb-arow" id="t${n.id}"><a class="kb-num" href="${noteHref(base, n, known)}">${esc(noteLabel(n))}</a><div class="t"><b>${esc(titleOf(n.text))}</b><div class="muted">в архиве: ${linkify(esc(n.archive_note || "без причины"), base, known, roles)}${n.archived_by ? ` — ${esc(n.archived_by)}` : ""}</div></div>
<span class="kb-chipbox">${info ? tcChip(info, info.name, { cls: "kb-chip" }) : '<span class="tc bad kb-chip">не назначен</span>'}</span><span class="kb-was">была: ${esc(colOf(n.status))}</span>
${form(`${base}/${n.id}/unarchive?back=archive`, '<button type="submit">вернуть</button>')}</div>`;
  }).join("") || '<p class="kb-empty">В архиве пусто.</p>'}`;
}

export const KANBAN_CSS = `
.kb-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}.kb-head h1{margin:0}.kb-tools{display:flex;gap:8px;align-items:center}
.kb-new-btn,.kb-arch-btn{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:6px 14px;border-radius:6px;font-size:13px;font-weight:700;text-decoration:none;white-space:nowrap}.kb-arch-btn{border:1px solid var(--line2);background:var(--panel);color:var(--text)}.kb-arch-btn:hover{background:var(--panel2);border-color:#566074;color:var(--text)}.kb-arch-btn.cur{border-color:var(--accent);color:var(--accent)}a.kb-new-btn{background:var(--accent);color:#0b0d12;border:1px solid var(--accent)}a.kb-new-btn:hover{background:var(--accent2);color:#0b0d12}
.views{display:flex;flex-wrap:wrap;gap:0 16px;margin:8px 0 8px;border-bottom:1px solid var(--line)}.views a{font-weight:600;font-size:13px;text-decoration:none;color:var(--mute);padding:6px 0;border-bottom:2px solid transparent;margin-bottom:-1px}.views a.cur{color:var(--accent);border-color:var(--accent)}.views a:hover{color:var(--text)}
.views.tabel{margin-top:0;border-bottom:0;gap:0 14px}.views.tabel a{font-size:12px;font-weight:500}
.kb-new summary{font-weight:700}.kb-new .row{display:grid;gap:10px;grid-template-columns:2fr 1fr 1.4fr}.kb-new label{display:grid;gap:4px;font-size:12px;color:var(--mute);margin:8px 0}.js .kb-new{display:none}
.kb-status{margin:4px 0 10px;color:var(--mute);font-size:12px}.kb-status b{color:var(--ok);font-weight:700}.kb-status .pr{color:var(--accent);font-weight:700}.kb-status .bad{color:var(--bad)}
.kb-search{display:flex;flex-wrap:wrap;gap:6px;align-items:center;flex:1 1 280px;justify-content:flex-end}.kb-search input{flex:1 1 200px;max-width:380px;min-height:32px;padding:4px 10px}.kb-search .kb-btn{min-height:32px}.kb-found{flex-basis:100%;margin:-2px 0 0;font-size:12px;color:var(--mute)}
.kb-also{margin-top:18px}.kb-also h2{font-size:14px;margin:0 0 8px}.kb-also ul{list-style:none;margin:0;padding:0;display:grid;gap:6px}.kb-also li{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;align-items:baseline;border:1px solid var(--line);border-radius:6px;padding:8px 10px;background:var(--panel)}.kb-also li b{grid-column:2;font-size:13px;font-weight:600;overflow-wrap:anywhere}.kb-also .muted{font-size:11px}
a.mention{font-weight:600;text-decoration:none;color:var(--info)}a.mention:hover{text-decoration:underline}
.kb-bar{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;justify-content:space-between;margin-bottom:10px}.kb-scope{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.kb-seg{min-height:34px;padding:4px 14px!important;font-size:13px}.kb-seg.on{background:var(--accent);border-color:var(--accent);color:#0b0d12}.kb-seg.on .n,.kb-seg.on:hover{color:#0b0d12}.kb-seg.on:hover{border-color:var(--accent2)}
.kb-load{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 10px}.kb-load-h{font-size:12px;font-weight:700;color:var(--text);margin-right:2px}.kb-load-h .muted{font-weight:400}.kb-ld{position:relative;overflow:hidden}.kb-ld::after{content:"";position:absolute;left:0;bottom:0;height:2px;width:var(--p,0%);background:var(--accent)}.kb-idle{font-size:12px;color:var(--mute)}
.kb-filters{margin:0 0 10px}.kb-filters>summary{font-size:12px;font-weight:600;color:var(--mute)}.kb-filters .kb-people{margin-top:8px}
.kb-me{margin:0 0 10px;font-size:14px;color:var(--text)}.kb-me b{color:var(--accent);font-size:16px}.kb-me .pr{color:var(--accent);font-weight:700}.kb-me .bad{color:var(--bad)}.kb-people{display:flex;flex-wrap:wrap;gap:6px}.kb-hint{margin:0 0 10px;font-size:12px;color:var(--mute)}
.kb-f{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:var(--panel);border-radius:6px;padding:2px 9px 2px 3px;font-weight:600;font-size:12px;color:var(--text);text-decoration:none;min-height:26px}.kb-f:first-child{padding-left:9px}.kb-f .n{color:var(--mute)}.kb-f:hover{border-color:#566074;color:var(--text)}.kb-f.cur{border-color:var(--accent);background:rgba(217,114,54,.14)}.kb-f.cur .n{color:var(--text)}.kb-f.warn{color:var(--warn);padding-left:9px}
.kb-cols{display:grid;gap:14px;grid-template-columns:repeat(4,minmax(0,1fr));align-items:start}.kb-cols-me{grid-template-columns:minmax(0,2fr) repeat(3,minmax(0,1fr))}
.kb-col{background:var(--col);border:1px solid var(--line);border-radius:8px;padding:10px;min-width:0}.kb-col.over{border-color:var(--accent)}.kb-col.over .kb-list{outline:1px dashed var(--accent);outline-offset:2px;background:rgba(217,114,54,.06)}
.kb-col-h{display:flex;justify-content:space-between;align-items:center;padding:4px 6px 10px}.kb-col-h h2{margin:0;font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--mute)}
.kb-count{display:inline-block;min-width:22px;text-align:center;margin-left:8px;padding:0 6px;border-radius:4px;background:var(--panel2);color:var(--text);font-size:12px;letter-spacing:0}
.kb-list{list-style:none;margin:0;padding:2px;display:flex;flex-direction:column;gap:8px;min-height:140px;border-radius:6px}.kb-empty{margin:18px 8px;color:var(--mute);font-size:13px;text-align:center}
.linkbtn{border:0;background:none;padding:2px 4px;color:var(--mute);font-size:12px;font-weight:600;text-decoration:underline;cursor:pointer;list-style:none}.linkbtn:hover{color:var(--text);background:none}
.kb-card{background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--pc);border-radius:6px;padding:8px 11px 7px;cursor:grab;min-width:0}.kb-card:hover{border-color:var(--line2);border-left-color:var(--pc)}.kb-card.drag{opacity:.35}.kb-card:focus-visible{outline:none;box-shadow:0 0 0 1px var(--accent);border-color:var(--accent)}.kb-card.st-approved .kb-title{color:var(--mute)}
.p1{--pc:#ff6b6b}.p2{--pc:#e3b341}.p3{--pc:#8b949e}.p4{--pc:#5d6672}
.kb-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:3px}
.kb-prio{border:0;background:none;padding:0;color:var(--pc);font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:.06em;cursor:pointer}.kb-prio:hover{background:none;color:var(--pc);text-decoration:underline}.p4 .kb-prio{color:#7d8590}
.kb-num{color:var(--mute);font-size:12px;text-decoration:none}a.kb-num:hover{color:var(--accent);text-decoration:underline}
.kb-title{margin:0 0 4px;font-size:14px;font-weight:600;line-height:1.4;cursor:pointer;overflow-wrap:anywhere;color:var(--text);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;line-clamp:4;overflow:hidden}
.kb-goal{margin:0 0 6px;color:var(--mute);font-size:12px;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;line-clamp:3;overflow:hidden}
.kb-long{margin:0 0 4px}.kb-long summary{font-size:12px;color:var(--mute);font-weight:600}.kb-detail{margin:6px 0;font-size:12px;overflow-wrap:anywhere;color:var(--text)}.kb-long .muted{margin:4px 0;overflow-wrap:anywhere}
.kb-meta{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-top:6px}
.kb-who{display:inline-block}.kb-who>summary{list-style:none}.kb-who>summary::-webkit-details-marker,.kb-arch>summary::-webkit-details-marker{display:none}
.kb-chip{cursor:pointer}span.kb-chip{cursor:default}
.kb-from{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--mute);max-width:100%}.kb-from .kb-chip{min-width:0;overflow-wrap:anywhere}.kb-to{color:var(--mute);font-size:11px}
.kb-due{font-size:11px;border-radius:4px;padding:0 6px;background:var(--panel2);color:var(--mute)}.kb-due.soon{background:rgba(227,179,65,.15);color:#e3b341}.kb-due.late{background:rgba(255,107,107,.15);color:#ff8d8d}
.kb-badge{font-size:11px;border-radius:4px;padding:1px 6px;background:var(--panel2);color:var(--mute);text-decoration:none}
.kb-badge.type-epic{color:var(--accent)}.kb-badge.type-defect{color:var(--bad)}
.kb-card.sched{border-style:dashed;border-left-style:dashed;background:transparent}.kb-card.sched .kb-title{color:var(--mute)}.kb-badge.kb-start{color:var(--info);background:none;border:1px dashed var(--info)}.kb-sched-n{color:var(--info)}.kb-st.kb-sched{color:var(--info);background:none;border:1px dashed var(--info)}.kb-badge.bad{background:rgba(255,107,107,.15);color:#ff8d8d}.kb-badge.human{background:rgba(63,185,80,.12);color:var(--ok)}
.kb-arch{margin-left:auto}.kb-arch>summary{display:inline-block}.js .kb-arch{display:none}
.kb-more-btn{display:none;margin-left:auto;min-height:26px;min-width:30px;padding:0 8px;border:1px solid var(--line);background:none;color:var(--mute);border-radius:5px;font-size:16px;line-height:1;cursor:pointer}.js .kb-more-btn{display:inline-flex;align-items:center;justify-content:center}.kb-more-btn:hover{color:var(--text);border-color:var(--line2);background:var(--panel2)}
.kb-more-li{list-style:none}.kb-showmore{display:flex;justify-content:center;width:100%;min-height:32px;padding:4px 10px!important}.kb-tags{width:100%;font-size:11px;color:var(--mute)}
.kb-who[open],.kb-arch[open]{flex-basis:100%;margin-left:0}
.kb-inline{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px}.kb-inline label{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--mute)}.kb-inline select,.kb-inline input{padding:4px 6px;font-size:13px;min-height:0;width:auto;flex:1 1 120px}.kb-inline label.grow{flex:1 1 100%}.kb-inline label.grow input{flex:1 1 auto}
.kb-act{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.kb-act form{display:inline}.js .kb-act{display:none}
.kb-mv{padding:6px 10px;font-size:12px;min-height:32px}.kb-mv.mv-approved{background:var(--ok);border-color:var(--ok);color:#08140b}.kb-mv.mv-rejected,.kb-mv.mv-open{background:transparent;color:var(--text);border-color:var(--line2)}.kb-mv.mv-rejected{color:var(--bad);border-color:var(--bad)}.kb-mv.mv-open:hover,.kb-mv.mv-rejected:hover{background:var(--panel2)}
.kb-bulk{display:inline}.kb-arow{display:grid;grid-template-columns:56px 1fr auto auto auto;gap:12px;align-items:center;background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:9px 12px;margin-bottom:8px}.kb-arow .t{overflow-wrap:anywhere}.kb-was{font-size:12px;color:var(--mute)}
#kb-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;justify-content:flex-end;z-index:20}
.kb-modal{background:var(--panel);border-left:1px solid var(--line2);width:min(620px,100%);height:100%;display:flex;flex-direction:column;overflow:hidden;margin:0}
.kb-mh{flex:none;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 20px 12px;border-bottom:1px solid var(--line)}.kb-mh h2{margin:0;font-size:16px}.kb-mh .sub{margin:3px 0 0;font-size:12px;color:var(--mute);overflow-wrap:anywhere}
.kb-x{flex:none;border:1px solid var(--line2);background:none;color:var(--text);border-radius:6px;min-width:36px;min-height:36px;padding:0;font-size:20px;line-height:1;cursor:pointer}.kb-x:hover{background:var(--panel2)}
.kb-mb{flex:1 1 auto;min-height:0;overflow:auto;padding:16px 20px;-webkit-overflow-scrolling:touch}.kb-mf{flex:none;padding:12px 20px;border-top:1px solid var(--line);background:var(--panel)}.kb-mf .kb-err{margin:0 0 6px}.kb-mf .kb-err:empty{display:none}
.kb-ttl{margin:0 0 10px;font-size:15px;font-weight:600;line-height:1.45;overflow-wrap:anywhere}.kb-facts{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 14px;font-size:12px;color:var(--mute)}.kb-st{border-radius:4px;padding:1px 8px;background:var(--panel2);color:var(--text)}.kb-st.mute{color:var(--mute)}
.kb-expect{border-left:3px solid var(--ok);background:var(--col);padding:8px 12px;border-radius:0 6px 6px 0;margin:0 0 14px;font-size:13px;overflow-wrap:anywhere}.kb-expect b{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--mute);margin-bottom:2px}
.kb-now{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}.kb-now .kb-save{min-height:38px}.kb-now .kb-btn{min-height:38px}
.kb-sec{margin:0 0 14px}.kb-sec>h3{margin:0 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--mute)}.kb-clamp{max-height:15em;overflow:hidden;-webkit-mask-image:linear-gradient(#000 70%,transparent);mask-image:linear-gradient(#000 70%,transparent)}.kb-sec .ro{padding:8px 10px;border:1px dashed var(--line2);border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}
.kb-plan{border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:0 0 14px;background:var(--col)}.kb-plan[open]{padding-bottom:12px}.kb-plan>summary{font-size:13px}.kb-plan .kb-fld{margin-top:10px}
.kb-fld{display:block;margin-bottom:12px}.kb-fld>span{display:block;font-size:12px;font-weight:600;color:var(--mute);margin-bottom:4px}.kb-fld small{display:block;color:var(--warn);font-size:12px;margin-top:3px}.kb-fld small.kb-hint-n{color:var(--mute)}.kb-fld .ro{padding:8px 10px;border:1px dashed var(--line2);border-radius:6px;color:var(--text);overflow-wrap:anywhere;white-space:pre-wrap}
.kb-two{display:grid;grid-template-columns:1fr 1fr;gap:12px}.kb-err{color:#ff8d8d;font-size:13px;font-weight:600;min-height:18px;margin:0 0 8px}
.kb-thread{border-top:1px solid var(--line);margin:14px 0 0;padding-top:12px}.kb-thread h3{margin:0 0 8px;font-size:13px;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.kb-thread h3 a{font-weight:400;font-size:12px;color:var(--mute)}
.kb-replies{list-style:none;margin:0 0 10px;padding:0}.kb-replies li{border-left:2px solid var(--line2);padding:4px 0 4px 10px;margin-bottom:8px}.kb-replies li.me{border-color:var(--accent)}.kb-replies .who{font-size:11px;color:var(--mute)}.kb-replies .txt{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;margin-top:2px}.kb-replies .txt.clamp{max-height:9.5em;overflow:hidden;-webkit-mask-image:linear-gradient(#000 65%,transparent);mask-image:linear-gradient(#000 65%,transparent)}.kb-replies .txt a:not(.mn-chip),.ro a:not(.mn-chip),.kb-expect a:not(.mn-chip){padding:5px 1px}.kb-replies .txt .scroll{white-space:normal;margin:6px 0}.kb-replies table{font-size:12px}.kb-thread .kb-showall{margin:0 0 10px}
.kb-replies .who .note-av.sm{display:inline-grid;vertical-align:middle;margin-right:6px}.kb-reply{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end}.kb-reply textarea{grid-column:1/-1;width:100%;box-sizing:border-box}.kb-reply select{min-height:36px}
.kb-mbtns{display:flex;gap:8px;align-items:center;justify-content:flex-end;margin-top:6px}.kb-mbtns .linkbtn{margin-right:auto;font-size:13px}
.kb-btn{border:1px solid var(--line2);background:var(--panel);color:var(--text);padding:7px 14px;border-radius:6px;font-weight:600}.kb-btn:hover{background:var(--panel2);border-color:#566074}
.kb-menu{position:fixed;z-index:30;background:var(--panel);border:1px solid var(--line2);border-radius:8px;padding:4px;min-width:200px;box-shadow:0 8px 24px rgba(0,0,0,.5)}
.kb-mi{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:0;background:none;color:var(--text);padding:7px 10px;border-radius:5px;font-size:13px;font-weight:500;cursor:pointer}.kb-mi:hover,.kb-mi:focus-visible{background:var(--panel2);outline:none}.kb-mi.on{font-weight:700}.kb-mi .sw{width:10px;height:10px;border-radius:3px;background:var(--c);flex:none}
#kb-toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:var(--text);color:#0b0d12;padding:10px 16px;border-radius:8px;font-size:13px;font-weight:600;z-index:40;box-shadow:0 6px 20px rgba(0,0,0,.5);max-width:calc(100vw - 24px)}#kb-toast.bad{background:#ff6b6b}#kb-toast .linkbtn{color:#0b0d12;font-weight:700;font-size:13px;margin-left:12px}
/* чипы в окне задачи: настоящие радиокнопки под видом чипов, выбранный — залит цветом (цвет роли или приоритета, иначе акцент) */
.kb-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.kb-chips[hidden]{display:none}.kb-chips-g{flex:0 0 100%;margin:6px 0 -2px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--mute)}.kb-chips-g:first-child{margin-top:0}
.kb-chiprow{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.kb-fld .kb-pick{position:relative;display:inline-flex;margin:0;max-width:100%;cursor:pointer}.kb-fld .kb-pick input,.kb-reply .kb-pick input{position:absolute;inset:0;width:100%;height:100%;min-height:0;margin:0;padding:0;border:0;opacity:0;cursor:pointer;-webkit-appearance:none;appearance:none}
.kb-pc{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 11px;border:1px solid var(--line2);border-radius:6px;background:var(--panel);color:var(--text);font-size:13px;font-weight:600;line-height:1.25;overflow-wrap:anywhere;transition:background .12s,border-color .12s}.kb-pc .av{margin-left:-5px}
.kb-pick:hover .kb-pc{border-color:#566074;background:var(--panel2)}
.kb-pick input:checked+.kb-pc{background:var(--c,var(--accent));border-color:var(--c,var(--accent));color:#0b0d12;font-weight:700}.kb-pick input:checked+.kb-pc .av{background:#0b0d12;border-color:#0b0d12}
.kb-pick input:focus-visible+.kb-pc{outline:2px solid var(--text);outline-offset:2px}
.kb-fld .kb-date{width:auto;flex:0 0 auto;min-height:32px;padding:3px 8px;font-size:13px}.kb-fld .kb-chiprow>input:not(.kb-date){flex:1 1 140px;width:auto;min-height:32px;padding:3px 8px;font-size:13px}
.kb-tagbox{display:flex;flex-wrap:wrap;gap:6px;align-items:center;min-height:38px;padding:4px 6px;border:1px solid var(--line2);border-radius:6px;background:var(--field);cursor:text}.kb-tagbox:focus-within{border-color:var(--accent);outline:1px solid var(--accent)}
.kb-fld .kb-taginp{flex:1 1 100px;width:auto;min-height:26px;padding:2px 4px;border:0;background:none;outline:none;font-size:13px}.kb-fld .kb-taginp:focus{outline:none;border:0}
.kb-tg{display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:0 4px 0 9px;border-radius:6px;background:var(--panel2);border:1px solid var(--line2);color:var(--text);font-size:12px;font-weight:600}.kb-tg.ro-tg{padding-right:9px}.kb-tg button{min-width:24px;min-height:24px;padding:0;border:0;border-radius:5px;background:none;color:var(--mute);font-size:15px;line-height:1;cursor:pointer}.kb-tg button:hover{color:#ff8d8d;background:none}
.kb-sug{margin-top:6px}.kb-sg{min-height:26px;padding:0 9px;border:1px dashed var(--line2);border-radius:6px;background:none;color:var(--mute);font-size:12px;font-weight:600;cursor:pointer}.kb-sg:hover{color:var(--text);border-color:var(--accent);background:none}
.kb-reply .kb-kinds{align-self:center}.kb-reply .kb-pick{position:relative;display:inline-flex;margin:0}.kb-reply .kb-pc{min-height:30px;padding:0 10px;font-size:12px}
.kb-lock{overflow:hidden}
@media(max-width:1000px){.kb-cols,.kb-cols-me{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:760px){.kb-new .row{grid-template-columns:1fr}.kb-arow{grid-template-columns:1fr auto}.kb-arow .kb-was,.kb-arow .kb-chipbox{display:none}}
@media(max-width:600px){.kb-cols,.kb-cols-me{grid-template-columns:1fr}.kb-status{display:none}.kb-card{cursor:auto}.kb-two{grid-template-columns:1fr}.js .kb-act{display:flex}.kb-mv{min-height:36px;padding:7px 12px;font-size:12px}.kb-f{min-height:30px}.kb-long summary,.kb-arch>summary,.kb-who>summary{display:inline-flex;align-items:center;min-height:24px}.kb-who>summary{min-height:22px}.kb-inline select,.kb-inline input,.kb-inline button{min-height:40px;font-size:16px}.views a{padding:8px 0}.kb-prio{padding:6px 0}.kb-mi{min-height:40px}.kb-mh,.kb-mb,.kb-mf{padding-left:16px;padding-right:16px}.kb-seg{min-height:38px}.kb-hint{display:none}.kb-btn,.kb-save{min-height:40px}.kb-new-btn,.kb-arch-btn{min-height:38px}.kb-fld input,.kb-fld select,.kb-fld textarea,.kb-reply textarea,.kb-reply select{font-size:16px}.kb-reply select,.kb-reply button{min-height:42px}.kb-search input,.kb-search .kb-btn{min-height:40px;font-size:16px}.kb-fld input,.kb-fld select{min-height:42px}.kb-pc{min-height:38px;font-size:14px}.kb-fld .kb-date,.kb-fld .kb-chiprow>input:not(.kb-date){min-height:38px;font-size:16px}.kb-tagbox{min-height:42px}.kb-fld .kb-taginp{font-size:16px;min-height:30px}.kb-sg{min-height:32px}.kb-tg{min-height:28px}.kb-reply .kb-pc{min-height:34px}}
@media(pointer:coarse){.js .kb-act{display:flex}}
`;
