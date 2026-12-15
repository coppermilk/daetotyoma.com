// Канбан-доска страницы «Команда» (решение Тёмы 23.11.2026: «кан бан борд с тегом, кто ответственный, задачи двигаются, драг энд дроп,
// бэклог, в процессе, сделанные, кнопка в архив, по приоритету, короткое описание и опционально длинное»; затем: «бери всё из артефакта
// и натяни на админку» — тёмный вид по образцу Kaban и все его приёмы). Данные — те же задачи доски (команда board, kind=task), второго
// хранилища нет: колонка — статус задачи, исполнитель — assignee, приоритет P1–P4 — level, архив — архив доски. Чистая функция kanban()
// раскладывает задачи по колонкам и сортирует; разметка серверная и работает без скриптов (кнопки — обычные формы). Меню приоритета и
// исполнителя, окно правки, «Отменить», перетаскивание, клавиши, обновление без перезагрузки — внешний файл public/admin/board.js: он
// ходит в те же адреса /admin/dashboard/<id>/status/<куда>, /plan, /archive с Accept: application/json; правила проверяет воркер go.
import { href, viewHref, roleHref } from "./nav.mjs";
import { esc } from "./html.mjs";
import {
  NEXT,
  STATUS_NAMES,
  STEP_LABELS,
  ARCHIVE_REASONS,
  KIND_NAMES,
  TYPE_NAMES,
  REPLY_KINDS,
  linkify,
  noteHtml,
  isReply,
  knownOf,
  noteHref,
  noteLabel,
  taskNo,
  taskHref,
  mentionList,
  LIMITS,
} from "./board.mjs";
import { av, chip as tcChip, guestLook, look, lookForAuthor } from "./tchip.mjs";
import { LEVELS, STUCK_DAYS, dayIn } from "./team.mjs";
import { ceoOf } from "../../shared/org.mjs";
import { MODE_NAMES } from "./labels.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** Колонки: статус задачи → колонка. «Ревью» — сделана исполнителем и ждёт приёма (done), «Сделано» — принята (approved).
 *  Отклонённая (rejected) возвращается в бэклог с пометкой «возврат»; drop — статус, в который переводит перетаскивание в колонку.
 *  name and empty are phrases of shared/phrases/<language>/admin/kanban.mjs, read in the language of the request. */
export const COLUMNS = [
  {
    id: "backlog",
    get name() {
      return t("kanban.colBacklog");
    },
    statuses: ["open", "rejected"],
    drop: "open",
    get empty() {
      return t("kanban.emptyBacklog");
    },
  },
  {
    id: "doing",
    get name() {
      return t("kanban.colDoing");
    },
    statuses: ["doing"],
    drop: "doing",
    get empty() {
      return t("kanban.emptyDoing");
    },
  },
  {
    id: "review",
    get name() {
      return t("kanban.colReview");
    },
    statuses: ["done"],
    drop: "done",
    get empty() {
      return t("kanban.emptyReview");
    },
  },
  {
    id: "done",
    get name() {
      return t("kanban.colDone");
    },
    statuses: ["approved"],
    drop: "approved",
    get empty() {
      return t("kanban.emptyDone");
    },
  },
];
/** «Сделано» показывает принятое за последние DONE_DAYS дней; старше — в «Архиве» (план рефакторинга, 6а: было 14 дней и 127 карточек). */
export const DONE_DAYS = 7;
/** Сколько принятых показывает колонка «Сделано», пока не нажали «Показать все». */
/**
 * «Ждёт приёмки Тёмы» — одно определение для «Сегодня» и доски (план упрощения 08.12.2026, шаг 5: было «на приёмке 23» и «на
 * ревью 4»): сданная задача (done) не из архива, исполнитель которой подчиняется прямо владельцу и не человек, — принять или
 * вернуть её может только он.
 */
export function awaitingOwner(tasks = [], roles = []) {
  const direct = new Set(
    roles
      .filter(
        (r) => r.reports_to && roles.some((o) => o.kind === "owner" && o.id === r.reports_to) && r.kind !== "human",
      )
      .map((r) => r.id),
  );
  return (tasks || []).filter((n) => n.kind === "task" && !n.archived && n.status === "done" && direct.has(n.assignee));
}
export const DONE_SHOWN = 5;
/** Сколько карточек колонки показывать сразу; остальное — по «Показать ещё» (вся доска, ?done=all). */
export const COL_SHOWN = 50;
/** Приоритет — это level задачи: P1 срочно · P2 на неделе · P3 обычная · P4 когда-нибудь. Без level — P3; задача Тёме без level — P2,
 *  как в списке «Для Тёмы» (там «на неделе» — группа по умолчанию). */
export const PRIORITY_LEVELS = { 1: "urgent", 2: "week", 3: "normal", 4: "someday" };
export const LEVEL_PRIORITY = { urgent: 1, week: 2, normal: 3, someday: 4 };
export const PRIORITY_NAMES = {
  get 1() {
    return t("kanban.prioUrgent");
  },
  get 2() {
    return t("kanban.prioWeek");
  },
  get 3() {
    return t("kanban.prioNormal");
  },
  get 4() {
    return t("kanban.prioSomeday");
  },
};
export const priorityOf = (n, kind = "") => LEVEL_PRIORITY[n.level] || (kind === "owner" ? 2 : 3);
/** Кнопки перехода на карточке: подмножество NEXT (машина переходов воркера), без «исключительных» (из открытой и из работы — в отклонённые). */
export const MOVES = {
  open: ["doing", "done"],
  rejected: ["open"],
  doing: ["open", "done"],
  done: ["approved", "rejected", "doing"],
  approved: ["open"],
};
// те же слова, что в задаче и на «Сегодня»: the step of STEP_LABELS in lower case, read when asked for
const MOVE_LABELS = Object.defineProperties(
  {},
  Object.fromEntries(
    Object.keys(STEP_LABELS).map((k) => [k, { get: () => STEP_LABELS[k].toLowerCase(), enumerable: true }]),
  ),
);
const BOARD_LIMIT = 140;

/** Короткое описание — первая строка текста без «ЧТО:». */
export function titleOf(text, n = BOARD_LIMIT) {
  const s = String(text ?? "")
    .split("\n")[0]
    .replace(/^ЧТО:\s*/i, "")
    .trim();
  return [...s].length > n ? `${[...s].slice(0, n).join("")}…` : s;
}
/** Длинное описание — всё после первой строки (ЗАЧЕМ, ГОТОВО, КОГДА и так далее); если заголовок пришлось обрезать — весь текст. */
export function detailsOf(text, n = BOARD_LIMIT) {
  const full = String(text ?? "").trim(),
    first = full
      .split("\n")[0]
      .replace(/^ЧТО:\s*/i, "")
      .trim();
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
  const head = m[1].trim().split(/\s+/)[0],
    role = String(name).trim().split(/\s+/)[0];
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
export const roleInfo = (r) => ({
  id: r.id,
  name: r.name,
  kind: r.mode ? MODE_NAMES[r.mode] || r.mode : isHuman(r) ? t("board.human") : t("board.agent"),
  role: r.dept_name || "",
  ...look(r),
  owner: r.kind === "owner",
  dept: r.dept || null,
});
const roleName = (roles, id) => (roles || []).find((r) => r.id === id)?.name || id || "";
/** Исполнители, которым можно назначить задачу: живые роли, кроме людей-почты; текущий остаётся в списке, даже если уволен. */
const assignable = (roles, current) =>
  (roles || []).filter((r) => (r.state !== "fired" && r.state !== "planned" && r.kind !== "human") || r.id === current);
/** Исполнитель новой задачи по умолчанию — ceo (решение Тёмы 26.11.2026: «при создании задания дефолт будет сео»): он раскладывает
 *  задачу дальше. Нет ceo, которому можно поставить (расстались, «в плане»), — выбор пустой, как раньше. Выбор можно сменить. */
export const defaultAssignee = (roles) => {
  const c = ceoOf(roles);
  return c && assignable(roles, null).some((r) => r.id === c.id) ? c.id : "";
};

/** Исполнитель задачи как роль. У старых задач (до правила «исполнитель — id роли») он записан словом: «админ», «Admin» — такое
 *  узнаём по id или имени роли без учёта регистра; что не узнали — считается «без исполнителя» (legacy хранит слово, чтобы
 *  показать его на карточке). Пока список ролей не получен (воркер не ответил), значение берём как есть. */
export function resolveAssignee(value, roles = []) {
  const a = String(value ?? "").trim();
  if (!a) return { id: null, legacy: "" };
  if (!roles.length) return { id: a, legacy: "" };
  const low = a.toLowerCase();
  const hit =
    roles.find((r) => r.id === a) ||
    roles.find((r) => r.id.toLowerCase() === low || String(r.name).toLowerCase() === low);
  return hit ? { id: hit.id, legacy: "" } : { id: null, legacy: a };
}

/** Срок словами: просрочено на N дн. · сегодня · завтра · до ДД.ММ; late — просрочен, soon — в ближайшие три дня. */
/** Следующий день после «сегодня» (YYYY-MM-DD): срок новой задачи по умолчанию. Считаем от даты, а не от +24 часов: в день перевода часов сутки длятся 23 или 25 часов. */
export const tomorrowOf = (day) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
export function dueInfo(due, today, status = "open") {
  if (!due) return null;
  const n = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const [y, m, d] = due.split("-");
  const txt =
    n < 0
      ? t("kanban.overdueBy", { days: -n })
      : n === 0
        ? t("kanban.dueToday")
        : n === 1
          ? t("kanban.dueTomorrow")
          : t("kanban.dueUntil", { date: `${d}.${m}.${y}` });
  return {
    txt,
    cls: status === "approved" ? "" : n < 0 ? "late" : n <= 3 ? "soon" : "",
    late: n < 0 && status !== "approved",
  };
}

/**
 * Задачи доски → колонки канбана. Только задачи (kind=task) вне архива. «Сделано» — принятые за последние DONE_DAYS дней (остальные
 * остаются на доске, но не показываются; массовый архив заберёт и их). who — фильтр по исполнителю ('none' — без исполнителя).
 * Внутри колонки: приоритет, срок (без срока — в конец), номер; в «Сделано» — свежие сверху. Счётчики состояния — по всем задачам
 * без фильтра (как в артефакте), счётчики колонок — по показанным. archived — число задач в архиве (если известно).
 */
export function kanban(
  tasks,
  {
    now = Date.now(),
    roles = [],
    who = "",
    dept = "",
    departments = [],
    archived = null,
    q = "",
    also = [],
    refs = null,
    scope = "",
    doneLimit = DONE_SHOWN,
    col = "",
    type = "",
  } = {},
) {
  const inDept = (id) => {
    if (!dept) return true;
    const r = roles.find((x) => x.id === id);
    return dept === "none" ? !r?.dept : r?.dept === dept;
  };
  const today = dayIn(now),
    doneSince = new Date(now - DONE_DAYS * 86_400_000).toISOString();
  const cols = COLUMNS.map((c) => ({ ...c, cards: [] }));
  const byStatus = (s) => cols.find((c) => c.statuses.includes(s));
  const people = new Map(),
    loadBy = new Map(),
    totals = { backlog: 0, doing: 0, review: 0, done: 0 };
  let unassigned = 0,
    approvedAll = 0,
    hiddenDone = 0,
    urgent = 0;
  const typeOn = Object.hasOwn(TYPE_NAMES, type) ? type : "",
    typeCounts = Object.fromEntries(Object.keys(TYPE_NAMES).map((t) => [t, 0]));
  // Режим доски: «Мне» (задачи людей-владельцев), «Агентам» (всё остальное с исполнителем), «Все». Конкретный исполнитель или отдел
  // (who, dept) главнее режима: это уже «Все» с фильтром. Без списка ролей «Мне» не определить — тогда всё.
  const mode = who || dept || !roles.length ? "all" : scope === "me" || scope === "agents" ? scope : "all";
  const owners = new Set(roles.filter((r) => r.kind === "owner").map((r) => r.id));
  const scopes = { me: 0, agents: 0, all: 0 },
    mine = {
      count: 0,
      urgent: 0,
      overdue: 0,
      minutes: 0,
      unestimated: 0,
      review: 0,
      accept: awaitingOwner(tasks, roles).length,
    };
  // эпик → подзадачи (иерархия задач parent_no; это не тред, в котором задачу поставили): считаются по всей доске, не по фильтру
  const children = new Map();
  for (const n of tasks || [])
    if (n.kind === "task" && !n.archived && Number(n.parent_no) > 0) {
      const k = Number(n.parent_no);
      if (!children.has(k)) children.set(k, []);
      children.get(k).push({
        no: taskNo(n) || null,
        id: n.id,
        title: titleOf(n.text, 70),
        status: n.status || "open",
        done: n.status === "approved" || n.status === "done",
      });
    }
  for (const n of tasks || []) {
    if (n.kind !== "task" || n.archived) continue;
    const status = n.status || "open",
      col = byStatus(status);
    if (!col) continue;
    const who1 = resolveAssignee(n.assignee, roles),
      kind = roles.find((r) => r.id === who1.id)?.kind,
      priority = priorityOf(n, kind);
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
          if (min == null) mine.unestimated++;
          else mine.minutes += min;
        } else if (status === "done") mine.review++;
      } else if (who1.id) scopes.agents++;
    }
    if (mode !== "all" && (mode === "me") !== !!(who1.id && owners.has(who1.id))) continue;
    if (mode === "agents" && !who1.id) continue;
    if (who === "none" ? who1.id : who && who1.id !== who) continue;
    if (dept && !inDept(who1.id)) continue;
    if (status === "approved" && String(n.updated_at || "") < doneSince) {
      hiddenDone++;
      continue;
    }
    // фильтр по типу (№425): счётчики чипов — по задачам, прошедшим остальные фильтры; задача без типа — «задача»
    const tkey = Object.hasOwn(TYPE_NAMES, n.type) ? n.type : "task";
    // счётчик типа — те же открытые задачи, что считает вкладка режима (без принятых): раньше типы считали и принятые — 161 против 71
    if (status !== "approved") typeCounts[tkey]++;
    if (typeOn && tkey !== typeOn) continue;
    const age = Math.max(0, Math.floor((now - Date.parse(n.updated_at || n.created_at)) / 86_400_000)),
      due = dueInfo(n.due, today, status);
    col.cards.push({
      id: n.id,
      no: taskNo(n) || null,
      title: titleOf(n.text),
      details: detailsOf(n.text),
      status,
      column: col.id,
      priority,
      assignee: who1.id,
      assignee_name: who1.id ? roleName(roles, who1.id) : "",
      legacy: who1.legacy,
      level: LEVELS.includes(n.level) ? n.level : null,
      due: n.due || null,
      due_text: due?.txt || "",
      due_cls: due?.cls || "",
      overdue: !!due?.late,
      // начало работы: до этого дня задача не будит исполнителя (решение Тёмы 26.11.2026); на карточке — «с ДД.ММ», пока день не настал
      start: n.start || null,
      waits: !!(n.start && n.start > today && status === "open"),
      expect: n.expect || null,
      metric: n.metric || null,
      estimate: n.estimate || null,
      returns: n.returns || 0,
      replies: n.replies || 0,
      type: n.type || null,
      parent_no: n.parent_no || null, // тип и родитель (№338): эпик и дефект — чипом, «часть №N» — ссылкой
      related: Array.isArray(n.related)
        ? n.related
            .map(Number)
            .filter((x) => x > 0)
            .slice(0, 20)
        : [],
      subtasks: children.has(taskNo(n))
        ? (() => {
            const list = children.get(taskNo(n));
            return { total: list.length, done: list.filter((x) => x.done).length, list };
          })()
        : null,
      tags: Array.isArray(n.tags) ? n.tags.slice(0, 8) : [],
      human: !!n.human,
      author: n.author || "",
      age_days: age,
      // от кого: подпись, которую поставил сервер по роли (чужим именем не написать); поставлена ответом в треде — номер треда
      from: n.author || (n.role ? roleName(roles, n.role) : ""),
      from_role: n.role || null,
      parent: Number(n.parent_id) > 0 ? Number(n.parent_id) : null,
      stuck: status === "doing" && age >= STUCK_DAYS,
      updated_at: n.updated_at || n.created_at,
    });
  }
  // запланированные (начало работы позже сегодня; решение Тёмы 27.11.2026: «чтобы запланированные задачи отличались от обычных») —
  // после готовых к работе, по дню начала; остальные — приоритет, срок, номер
  const byPlan = (a, b) =>
    Number(a.waits) - Number(b.waits) ||
    (a.waits ? String(a.start).localeCompare(String(b.start)) : 0) ||
    a.priority - b.priority ||
    String(a.due || "9999").localeCompare(String(b.due || "9999")) ||
    a.id - b.id;
  for (const c of cols)
    c.cards.sort(c.id === "done" ? (a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) : byPlan);
  // «Сделано» — длинный хвост принятого: показываем последние doneLimit, остальное — по ссылке «показать все» (счётчик колонки — полный)
  for (const c of cols) {
    c.total = c.cards.length;
    c.more = 0;
  }
  const doneCol = cols.find((c) => c.id === "done");
  if (Number.isFinite(doneLimit) && doneCol.cards.length > doneLimit) {
    doneCol.more = doneCol.cards.length - doneLimit;
    doneCol.cards = doneCol.cards.slice(0, doneLimit);
  }
  // остальные колонки — порцией по COL_SHOWN (шаг 3 плана упрощения: доска «Все» весила 468 КБ); счётчик колонки — полный
  const cut = (c) => {
    if (c.id !== "done" && Number.isFinite(doneLimit) && c.cards.length > COL_SHOWN) {
      c.more = c.cards.length - COL_SHOWN;
      c.rest = c.cards.slice(COL_SHOWN);
      c.cards = c.cards.slice(0, COL_SHOWN);
    }
  };
  const counts = Object.fromEntries(cols.map((c) => [c.id, c.total]));
  counts.open = totals.backlog + totals.doing + totals.review;
  counts.overdue = cols.flatMap((c) => (c.id === "done" ? [] : c.cards)).filter((x) => x.overdue).length;
  counts.scheduled = cols.flatMap((c) => c.cards).filter((x) => x.waits).length;
  cols.forEach(cut);
  const list = [...people]
    .map(([id, count]) => ({
      id,
      name: roleName(roles, id),
      count,
      dept: roles.find((r) => r.id === id)?.dept || null,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
  // Загрузка агентов — для строки над доской: сколько задач на ком (бэклог + в процессе; «ревью» ждёт приёмки, это не работа агента).
  // Считается по всей доске, режим и фильтры не влияют; показываем живых агентов (не людей) и выбранную роль.
  const isAgent = (r) => !isHuman(r) && r.state !== "fired" && r.state !== "planned";
  const loadIds = new Set([
    ...roles.filter(isAgent).map((r) => r.id),
    ...[...loadBy.keys()].filter((id) => {
      const r = roles.find((x) => x.id === id);
      return r && !isHuman(r);
    }),
    ...(who && who !== "none" && roles.some((r) => r.id === who) ? [who] : []),
  ]);
  const load = [...loadIds]
    .map((id) => {
      const l = loadBy.get(id) || { backlog: 0, doing: 0, review: 0 };
      return { id, name: roleName(roles, id), ...l, count: l.backlog + l.doing };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
  const deptCounts = (departments || [])
    .map((d) => ({
      id: d.id,
      name: d.name,
      count: list.filter((p) => p.dept === d.id).reduce((s, p) => s + p.count, 0),
    }))
    .filter((d) => d.count);
  // поиск (?q=): задачи уже отобраны воркером; also — что ещё нашлось вне доски: ответы, заметки, отчёты и задачи в архиве
  return {
    today,
    who,
    dept,
    scope: mode,
    type: typeOn,
    types: typeCounts,
    col: COLUMNS.some((c) => c.id === col) ? col : "",
    scopes,
    mine,
    load,
    doneAll: !Number.isFinite(doneLimit),
    depts: deptCounts,
    columns: cols,
    people: list,
    unassigned,
    counts,
    totals,
    urgent,
    archived,
    approved_all: approvedAll,
    hidden_done: hiddenDone,
    q: String(q || "").slice(0, 200),
    also: Array.isArray(also) ? also.slice(0, 50) : [],
    // номера для ссылок в текстах (#384): задачи доски и refs воркера — «#<id>» задачи показывается «№N», ответа — «ответ»
    known: knownOf(refs, [...(tasks || []), ...(Array.isArray(also) ? also : [])]),
  };
}

// ---------- разметка ----------

/** «Правила» (бывш. «Регламент») — статическая страница сборки: зеркало внутренних документов для ролей (docs/TEAM.md, ресурс MCP
 *  team://rules), чтобы Тёма видел то же, что читают агенты (решение 24.11.2026). */
export const RULES_PATH = href("team.docs.start");
/** Заголовки страниц, которые рисует доска команды: «Доска», «Штат» и «Матрица прав» — страницы раздела в шапке админки
 *  (functions/_lib/nav.mjs); архив и заявки — виды доски. */
export const VIEW_TITLES = {
  get board() {
    return t("kanban.viewBoard");
  },
  get archive() {
    return t("kanban.viewArchive");
  },
  get tools() {
    return t("kanban.viewTools");
  },
  get staff() {
    return t("kanban.viewStaff");
  },
  get access() {
    return t("kanban.viewAccess");
  },
};
/**
 * Переключатель вида доски — один на все её виды: «Мне» (ждёт действия Тёмы), «Агентам», «Все» — режимы канбана; «Заявки» и «Архив»
 * — её же виды на том же адресе (?view=). counts — числа режимов (на «Заявках» и в «Архиве» их нет), link(id) — адрес режима с
 * текущими фильтрами доски, extra — разметка в тот же ряд (чип «проверить исполнителя»).
 */
export function viewSwitch({
  active = "board",
  scope = "",
  counts = null,
  archived = null,
  tools = null,
  link = null,
  extra = "",
} = {}) {
  const seg = (id, label, n) => {
    const cur = active === "board" && scope === id;
    return `<a class="kb-f kb-seg${cur ? " on" : ""}" href="${link ? link(id) : viewHref("board", { scope: id })}" data-scope="${id}"${cur ? ' aria-current="true"' : ""}>${label}${n != null ? ` <span class="n">${n}</span>` : ""}</a>`;
  };
  const view = (id, label) =>
    `<a class="kb-seg kb-view${active === id ? " on" : ""}" href="${viewHref(id)}"${active === id ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<div class="kb-scope" role="group" aria-label="${t("kanban.scopeAria")}">${seg("me", t("kanban.segMe"), counts?.me)}${seg("agents", t("kanban.segAgents"), counts?.agents)}${seg("all", t("kanban.segAll"), counts?.all)}${tools === 0 && active !== "tools" ? "" : view("tools", `${t("kanban.tabTools")}${tools ? ` (${tools})` : ""}`)}${view("archive", `${t("kanban.tabArchive")}${archived != null ? ` (${archived})` : ""}`)}${extra}</div>`;
}
/** Шапка страницы: заголовок и в одном ряду «+ Задача» (на доске; без скриптов вместо неё форма ниже) или «+ Роль» и «+ Отдел»
 *  (в штате). Виды доски — в переключателе viewSwitch. */
export const headBar = (base, active, { archived = null } = {}) => {
  const add =
    active === "board"
      ? `<button type="button" class="kb-new-btn" hidden>${t("kanban.newTask")}</button>`
      : active === "staff"
        ? `<a class="kb-new-btn" href="${viewHref("staff", { add: "admin" })}#og-panel">${t("kanban.newRole")}</a><a class="kb-new-btn" href="${viewHref("staff", { deptnew: 1 })}#og-panel">${t("kanban.newDept")}</a>`
        : "";
  return `<div class="kb-head"><h1>${VIEW_TITLES[active] || t("kanban.teamTitle")}</h1><div class="kb-tools">${add}</div></div>`;
};

const form = (action, inner, cls = "") =>
  `<form method="post" action="${action}" data-kb${cls ? ` class="${cls}"` : ""}>${inner}</form>`;

function cardHtml(c, { base, roles, known = null, scope = "" }) {
  // действия — по id (/<id>/status/…), открыть — по номеру задачи /task/<№> (#384)
  const to = `${base}/${c.id}`,
    view = c.no ? taskHref(base, c.no) : to,
    label = c.no ? `№${c.no}` : `#${c.id}`,
    back = "?back=board",
    role = roles.find((r) => r.id === c.assignee);
  const info = role ? roleInfo(role) : null,
    typeKey = Object.hasOwn(TYPE_NAMES, c.type) ? c.type : "task";
  const shownTitle = shortTitle(c.title, { name: info?.name, owner: info?.owner });
  const plan = [
    c.metric ? t("board.metric", { text: esc(c.metric) }) : "",
    c.estimate ? t("board.estimate", { text: esc(c.estimate) }) : "",
  ].filter(Boolean);
  // Воркер проверяет итоговый план после правки: у старых задач часто нет «готово, когда», срока, метрики и оценки — недостающее
  // просим здесь же, иначе исполнителя не назначить (работнику нужны все четыре, Тёме — только «готово, когда»)
  const missing = [
    c.expect
      ? ""
      : `<label class="grow">${t("kanban.expectRequired")}<input name="expect" maxlength="300" required placeholder="${t("kanban.expectPlaceholder")}"></label>`,
    c.due ? "" : `<label>${t("kanban.dueWorker")}<input type="date" name="due"></label>`,
    c.metric
      ? ""
      : `<label>${t("kanban.metricWorker")}<input name="metric" maxlength="160" placeholder="${t("board.metricPlaceholder")}"></label>`,
    c.estimate
      ? ""
      : `<label>${t("kanban.estimateWorker")}<input name="estimate" maxlength="20" placeholder="${t("board.estimatePlaceholder")}"></label>`,
  ].join("");
  const chip = info
    ? tcChip(info, info.name, {
        tag: "summary",
        cls: "kb-chip",
        attrs: ` title="${t("kanban.chipTitle", { name: esc(info.name), kind: `${info.kind}${info.role ? `, ${esc(info.role)}` : ""}` })}"`,
      })
    : `<summary class="tc bad kb-chip" title="${c.legacy ? t("kanban.unassignedLegacyTitle", { value: esc(c.legacy) }) : t("kanban.unassignedTitle")}">${t("kanban.unassigned")}</summary>`;
  // от кого — тот же чип, без выбора: роль из «Штата» (цвет отдела), человек из браузера — админ, подпись без роли (почта) — серая.
  // Роль есть в «Штате» — чип ссылкой на её карточку (решение Тёмы 26.11.2026: «кликаешь на чип — открывается карточка сотрудника»)
  const fromRole = c.from_role && (roles || []).some((r) => r.id === c.from_role) ? c.from_role : "";
  const fromLook = lookForAuthor({ role: c.from_role, human: c.human, author: c.from }, roles);
  const fromChip = c.from
    ? `<span class="kb-from" title="${c.human ? t("kanban.setByHuman", { who: esc(c.from) }) : t("kanban.setBy", { who: esc(c.from) })}"><span class="kb-by">${t("kanban.from")}</span>${fromRole ? tcChip(fromLook, c.from, { tag: "a", cls: "kb-chip", attrs: ` href="${roleHref(fromRole)}" draggable="false" title="${t("board.avatarTitle", { name: esc(c.from) })}"` }) : tcChip(fromLook, c.from, { tag: "span", cls: "kb-chip" })}</span>`
    : "";
  const reassign = `<details class="kb-who">${chip}${form(
    `${to}/plan${back}`,
    `<label>${t("board.planAssignee")}<select name="assignee" required>${c.assignee ? "" : `<option value="" selected disabled>${t("kanban.pickAssignee")}</option>`}${assignable(
      roles,
      c.assignee,
    )
      .map((r) => `<option value="${esc(r.id)}"${r.id === c.assignee ? " selected" : ""}>${esc(r.name)}</option>`)
      .join(
        "",
      )}</select></label>${missing}<button type="submit">${c.assignee ? t("kanban.change") : t("kanban.assign")}</button>`,
    "kb-inline",
  )}</details>`;
  // стрелка — по направлению колонок: вперёд или назад от колонки карточки; у «отклонить» колонки нет, у возврата отклонённой — тоже
  const at = COLUMNS.findIndex((x) => x.id === c.column);
  const arrow = (s) => {
    const i = COLUMNS.findIndex((x) => x.drop === s);
    return i < 0 || i === at ? ["", ""] : i < at ? ["← ", ""] : ["", " →"];
  };
  const moves = MOVES[c.status]
    .map((s) => {
      const [l, r] = arrow(s);
      return form(
        `${to}/status/${s}${back}`,
        `<button type="submit" class="kb-mv mv-${s}">${l}${MOVE_LABELS[s]}${r}</button>`,
      );
    })
    .join("");
  const arch = `<details class="kb-arch"><summary class="linkbtn">${t("kanban.toArchive")}</summary>${form(`${to}/archive${back}`, `<label>${t("kanban.reason")}<select name="reason">${ARCHIVE_REASONS.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label><input name="detail" maxlength="150" placeholder="${t("board.detailPlaceholder")}" aria-label="${t("board.detailLabel")}"><button type="submit" class="light">${t("board.archiveSubmit")}</button>`, "kb-inline")}</details>`;
  const task = {
    id: c.id,
    from: c.from || "",
    title: c.title,
    details: c.details,
    expect: c.expect || "",
    metric: c.metric || "",
    estimate: c.estimate || "",
    due: c.due || "",
    start: c.start || "",
    level: c.level || "",
    priority: c.priority,
    status: c.status,
    column: c.column,
    assignee: c.assignee || "",
    tags: c.tags,
    type: c.type || "",
    parent_no: c.parent_no || "",
    related: c.related || [],
    thread: c.parent || c.id,
    replies: c.replies,
    no: c.no,
    thread_no: c.parent ? taskNo(known?.get(c.parent)) || null : c.no,
  };
  return `<li class="kb-card p${c.priority} st-${esc(c.status)}${c.overdue ? " late" : ""}${c.waits ? " sched" : ""}" id="t${c.id}" data-id="${c.id}" data-status="${esc(c.status)}" data-task="${esc(JSON.stringify(task))}" draggable="true" tabindex="0" aria-label="${label} ${esc(shownTitle)}">
<div class="kb-row"><button type="button" class="kb-prio" title="${t("kanban.prioTitle")}">P${c.priority} · ${PRIORITY_NAMES[c.priority]}</button><span class="kb-id"><span class="kb-badge kb-type type-${typeKey}" title="${t("kanban.typeTitle", { type: esc(TYPE_NAMES[typeKey]) })}">${esc(TYPE_NAMES[typeKey])}</span><a class="kb-num" href="${view}" draggable="false" title="${c.human ? t("kanban.openThreadHuman") : t("kanban.openThread")}">${label}</a></span></div>
<h3 class="kb-title"${shownTitle !== c.title ? ` title="${esc(c.title)}"` : ""}>${esc(shownTitle)}</h3>
${c.expect || c.details || plan.length ? `<details class="kb-long"><summary>${t("kanban.more")}</summary>${c.expect ? `<p class="kb-goal">${t("board.expect", { text: esc(c.expect) })}</p>` : ""}${c.details ? `<div class="kb-detail">${noteHtml(c.details, base, known, roles, "md-p")}</div>` : ""}${plan.length ? `<div class="muted">${plan.join(" · ")}</div>` : ""}</details>` : ""}
<div class="kb-meta">${c.parent_no ? `<a class="kb-badge" href="${taskHref(base, c.parent_no)}" title="${t("kanban.partOfTitle", { no: Number(c.parent_no) })}">${t("kanban.partOf", { no: Number(c.parent_no) })}</a>` : ""}${c.related?.length ? `<span class="kb-badge kb-rel">${t("board.related", { tasks: c.related.map((x) => `<a href="${taskHref(base, x)}" draggable="false">№${Number(x)}</a>`).join(", ") })}</span>` : ""}${c.subtasks ? `<details class="kb-sub"><summary class="kb-badge" title="${t("kanban.subtasksTitle")}">${t("kanban.subtasks", { done: c.subtasks.done, total: c.subtasks.total })}</summary><ul>${c.subtasks.list.map((x) => `<li class="${x.done ? "done" : ""}"><a href="${x.no ? taskHref(base, x.no) : `${base}/${x.id}`}" draggable="false">${x.no ? `№${x.no}` : `#${x.id}`}</a> ${esc(x.title)} <span class="muted">· ${esc(STATUS_NAMES[x.status] || x.status)}</span></li>`).join("")}</ul></details>` : ""}${fromChip}${scope === "me" || !c.from ? "" : '<span class="kb-to" aria-hidden="true">→</span>'}${scope === "me" ? "" : reassign}${
    c.parent
      ? (() => {
          const p = known?.get(c.parent) || { id: c.parent },
            pl = noteLabel(p);
          return `<a class="kb-badge" href="${noteHref(base, p, known)}" title="${t("kanban.setInThreadTitle", { label: esc(pl) })}">${t("kanban.byThread", { label: esc(pl) })}</a>`;
        })()
      : ""
  }${c.waits ? `<span class="kb-badge kb-start" title="${t("kanban.startTitle", { date: esc(c.start.split("-").reverse().join(".")) })}">${t("kanban.scheduled", { date: esc(c.start.split("-").reverse().join(".")) })}</span>` : ""}${
    c.due_text
      ? `<span class="kb-due ${c.due_cls}" title="${t("kanban.dueTitle", {
          date: esc(
            String(c.due || "")
              .split("-")
              .reverse()
              .join("."),
          ),
        })}">${esc(c.due_text)}</span>`
      : ""
  }${c.status === "rejected" ? `<span class="kb-badge bad">${t("board.statusRejected")}</span>` : ""}${c.returns ? `<span class="kb-badge bad">${t("board.returns", { count: c.returns })}</span>` : ""}${c.stuck ? `<span class="kb-badge bad" title="${t("kanban.stuckTitle")}">${t("kanban.stuck", { days: c.age_days })}</span>` : ""}${c.replies ? `<a class="kb-badge" href="${view}" data-open="thread" title="${t("kanban.openTaskTitle")}">${t("board.repliesCount", { count: c.replies })}</a>` : ""}${arch}<button type="button" class="kb-more-btn" aria-label="${t("kanban.actionsLabel", { label })}" title="${t("kanban.actionsTitle")}">⋯</button>${c.tags.length ? `<div class="kb-tags">${c.tags.map((tag) => `#${esc(tag)}`).join(" ")}</div>` : ""}</div>
<div class="kb-act">${moves}</div></li>`;
}

/** Названия типов для чипов фильтра (множественное число). */
const TYPE_PLURAL = {
  get epic() {
    return t("kanban.typesEpic");
  },
  get task() {
    return t("kanban.typesTask");
  },
  get defect() {
    return t("kanban.typesDefect");
  },
};
const fmtMin = (m) =>
  m < 60
    ? t("kanban.minutes", { m })
    : m % 60
      ? t("kanban.hoursMinutes", { h: Math.floor(m / 60), m: m % 60 })
      : t("kanban.hours", { h: Math.floor(m / 60) });

/** Клавиши доски — строки окна «?» (public/admin/assets/admin.js собирает их из data-keys; обрабатывает клавиши board.js). */
/** A row of the window: [keys, what they do]; a word in either is a phrase, read when the row is asked for. */
const keyRow = (keys, what) =>
  Object.defineProperties([], { 0: { get: keys, enumerable: true }, 1: { get: what, enumerable: true } });
export const BOARD_KEYS = [
  keyRow(
    () => "Enter · e",
    () => t("kanban.keyOpen"),
  ),
  keyRow(
    () => "a",
    () => t("kanban.keyArchive"),
  ),
  keyRow(
    () => "↑ · ↓",
    () => t("kanban.keyNeighbor"),
  ),
  keyRow(
    () => "Shift + ← · →",
    () => t("kanban.keyMove"),
  ),
  keyRow(
    () => t("kanban.keyMouse"),
    () => t("kanban.keyMouseHint"),
  ),
];

/** Всё, что JS обновляет без перезагрузки (#kb): режим «Мне / Агентам / Все», строка состояния, фильтры, колонки. */
export function kanbanInner({ k, base = "/admin/dashboard", roles = [] }) {
  const lookById = (id, name) => {
    const r = roles.find((x) => x.id === id);
    return r ? look(r) : guestLook(name);
  };
  // Адрес доски с нужными фильтрами. Режим (scope) пишем всегда, пока не выбран конкретный исполнитель или отдел: «пустой» адрес — это
  // «Мне» (решает страница), а «Все» должно быть явным. &amp; — потому что адрес идёт в атрибут.
  const link = ({
    who = k.who,
    dept = k.dept,
    find = k.q,
    scope = k.scope,
    all = k.doneAll,
    col = k.col,
    type = k.type,
  } = {}) => {
    const q = new URLSearchParams();
    if (who) q.set("who", who);
    if (dept) q.set("dept", dept);
    if (!who && !dept) q.set("scope", scope === "me" || scope === "agents" ? scope : "all");
    if (find) q.set("q", find);
    if (all) q.set("done", "all");
    if (col) q.set("col", col);
    if (type) q.set("type", type);
    return `${viewHref("board")}?${q.toString().replace(/&/g, "&amp;")}`;
  };
  const filtered = k.scope !== "all" || !!k.who || !!k.dept || !!k.q || !!k.type;
  // поиск по доске: слова, #номер, @роль; без скриптов — обычная форма GET, режим, фильтры исполнителя и отдела остаются
  const found = k.q ? k.columns.reduce((s, c) => s + c.total, 0) : 0;
  const search = `<form class="kb-search" method="get" action="${viewHref("board")}" role="search"><input type="search" name="q" value="${esc(k.q)}" maxlength="200" placeholder="${t("kanban.filterPlaceholder")}" aria-label="${t("kanban.filterLabel")}">${k.who ? `<input type="hidden" name="who" value="${esc(k.who)}">` : ""}${k.dept ? `<input type="hidden" name="dept" value="${esc(k.dept)}">` : ""}${!k.who && !k.dept ? `<input type="hidden" name="scope" value="${esc(k.scope)}">` : ""}${k.type ? `<input type="hidden" name="type" value="${esc(k.type)}">` : ""}<button type="submit" class="kb-btn">${t("kanban.apply")}</button>${k.q ? `<a class="kb-f" href="${link({ find: "" })}">✕ ${t("kanban.reset")}</a>` : ""}</form>${k.q ? `<p class="kb-found" role="status">${k.also.length ? t("kanban.foundAlsoHtml", { q: esc(k.q), n: found, also: k.also.length }) : t("kanban.found", { q: esc(k.q), n: found })}</p>` : ""}`;
  // Полоса состояния — одна строка вместо пяти: неоновая плашка «ждут тебя» (главное), счётчики колонок — они же фильтры (нажатие
  // оставляет одну колонку, повторное возвращает все), срочные, просроченные и запланированные; подсказки клавиш — под «?»
  // (окно клавиш admin.js берёт строки из data-keys).
  const mine = k.mine,
    inMe = k.scope === "me" && !k.who && !k.dept;
  const mineText = mine.count
    ? `${t("kanban.waitingHtml", { n: mine.count })}${mine.minutes ? ` · ≈ ${fmtMin(mine.minutes)}` : ""}`
    : t("kanban.nothingToDo");
  const plaque = inMe
    ? `<p class="kb-me${mine.count ? "" : " none"}" role="status">${mineText}</p>`
    : `<a class="kb-f kb-me${mine.count ? "" : " none"}" href="${link({ who: "", dept: "", scope: "me", col: "" })}" title="${t("kanban.meTitle")}">${mineText}</a>`;
  const mineFacts = inMe
    ? `${mine.minutes && mine.unestimated ? `<span class="muted">${t("kanban.unestimated", { count: mine.unestimated })}</span>` : ""}${mine.urgent ? `<span>${t("kanban.urgentHtml", { count: mine.urgent })}</span>` : ""}${mine.overdue ? `<span class="bad">${t("kanban.overdue", { count: mine.overdue })}</span>` : ""}${mine.accept ? `<a class="kb-f" href="${href("today")}#waiting">${t("kanban.accept", { count: mine.accept })}</a>` : ""}`
    : "";
  const colCount = (col) => {
    const cur = k.col === col.id;
    return `<a class="kb-f kb-n${cur ? " cur" : ""}" href="${link({ col: cur ? "" : col.id })}" title="${cur ? t("kanban.allColumns") : t("kanban.oneColumn", { name: esc(col.name) })}"${cur ? ' aria-current="true"' : ""}><b>${col.total}</b> ${esc(col.name.toLowerCase())}</a>`;
  };
  const boardFacts = inMe
    ? ""
    : `<span>${t("kanban.urgentHtml", { count: k.urgent })}</span>${k.counts.overdue ? `<span class="bad">${t("kanban.overdue", { count: k.counts.overdue })}</span>` : ""}`;
  const status = `<div class="kb-status" role="group" aria-label="${t("kanban.statusAria")}" data-keys="${esc(JSON.stringify(BOARD_KEYS))}">${plaque}${k.columns.map(colCount).join("")}${mineFacts}${boardFacts}${k.counts.scheduled ? `<span class="kb-sched-n">${t("kanban.scheduledCount", { count: k.counts.scheduled })}</span>` : ""}<button type="button" class="kb-keys" data-keys-open aria-label="${t("kanban.keys")}" title="${t("kanban.keys")}">?</button></div>`;
  // Режим доски — главный выбор: что показать. «Мне» — то, что ждёт Тёму; «Агентам» — работа команды; «Все» — вся доска.
  // повторное нажатие на роль или отдел снимает фильтр (возврат в «Все»)
  const chip = (id, label, n, role, extra = "") => {
    const cur = k.who === id;
    return `<a class="kb-f${cur ? " cur" : ""}${extra}" href="${link({ who: cur ? "" : id, scope: "all" })}" data-who="${esc(id)}"${role ? ` style="--dc:${esc(lookById(role, label).color)}"` : ""}${cur ? ' aria-current="true"' : ""}>${role ? av(lookById(role, label), "xs") : ""}${esc(label)} <span class="n">${n}</span></a>`;
  };
  const deptChip = (d) => {
    const cur = k.dept === d.id;
    return `<a class="kb-f kb-dept${cur ? " cur" : ""}" href="${link({ dept: cur ? "" : d.id, scope: "all" })}"${cur ? ' aria-current="true"' : ""}>${esc(d.name)} <span class="n">${d.count}</span></a>`;
  };
  const deptRow = k.depts?.length
    ? `<div class="kb-people kb-depts" role="group" aria-label="${t("kanban.deptAria")}">${k.depts.map(deptChip).join("")}</div>`
    : "";
  // Загрузка агентов — строка над доской: у кого сколько задач (бэклог + в процессе), полоска — доля от самого загруженного; нажатие — только его задачи
  const maxLoad = Math.max(1, ...(k.load || []).map((p) => p.count));
  const loadChip = (p) => {
    const cur = k.who === p.id,
      tip = cur
        ? t("kanban.loadTipCur", { name: p.name, backlog: p.backlog, doing: p.doing, review: p.review })
        : t("kanban.loadTip", { name: p.name, backlog: p.backlog, doing: p.doing, review: p.review });
    return `<a class="kb-f kb-ld${cur ? " cur" : ""}" href="${link({ who: cur ? "" : p.id, scope: "all" })}" data-who="${esc(p.id)}" style="--p:${Math.round((p.count / maxLoad) * 100)}%;--dc:${esc(lookById(p.id, p.name).color)}" title="${esc(tip)}"${cur ? ' aria-current="true"' : ""}>${av(lookById(p.id, p.name), "xs")}${esc(p.name)} <span class="n">${p.count}</span></a>`;
  };
  const busy = (k.load || []).filter((p) => p.count || p.id === k.who),
    free = (k.load || []).filter((p) => !p.count && p.id !== k.who);
  const loadRow =
    busy.length || free.length
      ? `<div class="kb-load" role="group" aria-label="${t("kanban.loadAria")}"><span class="kb-load-h" title="${t("kanban.loadTitle")}">${t("kanban.load")}</span>${busy.map(loadChip).join("")}${
          free.length
            ? `<span class="kb-idle" title="${t("kanban.idleTitle")}">${(() => {
                const names = free
                  .slice(0, 6)
                  .map((p) => esc(p.name))
                  .join(", ");
                return free.length > 6
                  ? t("kanban.idleMore", { names, count: free.length - 6 })
                  : t("kanban.idle", { names });
              })()}</span>`
            : ""
        }</div>`
      : "";
  // роли и отделы — под раскрывашкой: когда нужен конкретный человек. Пока фильтр включён, она открыта и показывает, что выбрано
  // (сборка раскрывашки — ниже, после строки типов: загрузка, тип и отдел живут в одной)
  // Тип задачи — чипы на виду (№425): эпики · задачи · дефекты; повторное нажатие снимает фильтр
  const typeChip = (type) => {
    const cur = k.type === type;
    return `<a class="kb-f kb-type type-${type}${cur ? " cur" : ""}" href="${link({ type: cur ? "" : type })}" title="${cur ? t("kanban.allTypes") : t("kanban.onlyType", { types: esc(TYPE_PLURAL[type]) })}"${cur ? ' aria-current="true"' : ""}>${esc(TYPE_PLURAL[type])} <span class="n">${k.types?.[type] ?? 0}</span></a>`;
  };
  const typeRow = `<div class="kb-people kb-types" role="group" aria-label="${t("kanban.typeAria")}"><span class="kb-load-h">${t("board.planType")}</span>${Object.keys(TYPE_NAMES).map(typeChip).join("")}</div>`;
  const warn = k.unassigned ? chip("none", `⚠ ${t("kanban.checkAssignee")}`, k.unassigned, "", " warn") : "";
  // один переключатель вида: Мне · Агентам · Все · Заявки · Архив (раньше — чипы, плашка и вкладка «Архив»); «Мне» считает то, что ждёт действия
  // Шапка доски — два ряда (шаг 4 плана упрощения: было пять рядов фильтров, «Загрузка» обрезалась): переключатель вида с поиском
  // и строка состояния; загрузка агентов, тип и отдел — под одной раскрывашкой, открытой, пока фильтр включён
  const anyFilter = !!(k.who || k.dept || k.type);
  const filters = `<details class="kb-filters"${anyFilter ? " open" : ""}><summary>${anyFilter ? t("kanban.filtersOn") : t("kanban.filters")}</summary>${loadRow}${typeRow}${deptRow}</details>`;
  const bar = `<div class="kb-bar">${viewSwitch({ active: "board", scope: k.who || k.dept ? "" : k.scope, counts: { me: k.scopes.me, agents: k.scopes.agents, all: k.scopes.all }, archived: k.archived, tools: k.tools, link: (id) => link({ who: "", dept: "", scope: id }), extra: warn })}${search}</div>${filters}`;
  const cols = k.columns
    .filter((col) => !k.col || col.id === k.col)
    .map((col) => {
      // «всё в архив» забирает принятые со всей доски, поэтому показываем его только на полной доске: число в кнопке совпадает с тем, что видно
      const bulk =
        col.id === "done" && k.approved_all && !filtered
          ? form(
              `${base}/archive-done?back=board`,
              `<button type="submit" class="linkbtn">${t("kanban.archiveAll", { count: k.approved_all })}</button>`,
              "kb-bulk",
            )
          : "";
      const empty = k.q
        ? t("kanban.nothingFound")
        : k.type
          ? t("kanban.noType", { types: TYPE_PLURAL[k.type] })
          : k.who
            ? t("kanban.noWho")
            : k.scope === "me" && col.id === "backlog"
              ? t("kanban.nothingToDo")
              : col.empty;
      const more = col.more
        ? `<li class="kb-more-li"><a class="kb-f kb-showmore" href="${link({ all: true })}">${t("kanban.showMore", { count: col.more })}</a></li>`
        : k.doneAll && col.id === "done" && col.total > DONE_SHOWN
          ? `<li class="kb-more-li"><a class="kb-f kb-showmore" href="${link({ all: false })}">${t("kanban.collapse", { count: DONE_SHOWN })}</a></li>`
          : "";
      return `<section class="kb-col" data-col="${col.id}" data-drop="${col.drop}" aria-labelledby="h-${col.id}">
<div class="kb-col-h"><h2 id="h-${col.id}">${col.name}<span class="kb-count">${col.total}</span></h2>${bulk}</div>
<ul class="kb-list">${col.cards.map((x) => cardHtml(x, { base, roles, known: k.known, scope: k.scope })).join("") || `<li class="kb-empty">${empty}</li>`}${more}</ul></section>`;
    })
    .join("");
  // что нашлось вне колонок: ответ ведёт в свой тред, прямо к ответу
  const also =
    k.q && k.also.length
      ? `<section class="kb-also" id="kb-also" aria-label="${t("kanban.alsoAria")}"><h2>${t("kanban.alsoTitle")}</h2><ul>${k.also.map((n) => `<li><a class="kb-num" href="${noteHref(base, n, k.known)}">${esc(noteLabel(n))}</a><span class="muted">${esc(KIND_NAMES[n.kind] || n.kind)}${n.archived ? ` · <span class="arch">${t("board.inArchive", { note: esc(n.archive_note || t("board.noReason")) })}</span>` : ""}${n.parent_id ? ` · ${t("kanban.inThread", { label: esc(noteLabel(k.known?.get(Number(n.parent_id)) || { id: n.parent_id })) })}` : ""} · ${esc(n.author || "—")} · ${esc(String(n.created_at || "").slice(0, 10))}</span><b>${esc(titleOf(n.text))}</b></li>`).join("")}</ul></section>`
      : "";
  return `${status}${bar}<div class="kb-cols${k.col ? " kb-cols-one" : k.scope === "me" ? " kb-cols-me" : ""}">${cols}</div>${also}`;
}

/** Данные для скрипта: исполнители с цветом, машина переходов воркера, колонки, приоритеты, причины архива. Без людей-почты. */
export function boardConfig({ roles = [], base = "/admin/dashboard", tomorrow = "" }) {
  return {
    base,
    tomorrow,
    assignee: defaultAssignee(roles),
    roles: assignable(roles, null).map(roleInfo),
    next: NEXT,
    moves: MOVES,
    moveLabels: MOVE_LABELS,
    stepLabels: STEP_LABELS,
    reasons: ARCHIVE_REASONS,
    cols: COLUMNS.map((c) => ({ id: c.id, name: c.name, drop: c.drop, statuses: c.statuses })),
    prio: Object.fromEntries(
      Object.entries(PRIORITY_NAMES).map(([n, label]) => [
        n,
        { label, level: PRIORITY_LEVELS[n], color: PRIORITY_COLORS[n] },
      ]),
    ),
    statusNames: STATUS_NAMES,
    kindNames: KIND_NAMES,
    replyKinds: REPLY_KINDS,
    mentions: mentionList(roles),
    // правила плана для проверки до отправки, типы задачи и виды записи — те же, что принимает команда board_post
    hints: TASK_HINTS,
    types: Object.entries(TYPE_NAMES).map(([value, text]) => ({ value: value === "task" ? "" : value, text })),
    tagLimit: LIMITS.admin.tags,
  };
}
const PRIORITY_COLORS = { 1: "#ff4d4d", 2: "#ffc933", 3: "#9096c4", 4: "#6b72b0" }; // те же --bad, --warn, --mute и --ctl, что в admin.css

/** Правила плана задачи для подсказок формы — те же числа, что проверяет воркер go (workers/go/src/board.mjs: MAX_DUE_DAYS, оценка,
 *  длины полей); источник правды — воркер, здесь — чтобы нарушение было видно словами у поля до отправки (тест держит их равными). */
export const TASK_HINTS = {
  maxDueDays: 60,
  expect: 300,
  metric: 160,
  estimate: 20,
  /** A number and a unit of the language («2 прогона», «3 ч», «30 мин»): the units are a phrase of the catalog, read when asked
   *  for; the worker takes them (estimateOf in workers/go/src/board.mjs). */
  get estimatePattern() {
    return estimatePattern();
  },
};
/** The units of an estimate (kanban.estimateUnits: words split by «|»), each as a literal of the pattern. */
const estimatePattern = () =>
  `\\d{1,2}([.,]\\d)? ?(${t("kanban.estimateUnits")
    .split("|")
    .map((u) => u.replace(/[\\^$.*+?()[\]{}|\/-]/g, "\\$&"))
    .join("|")})`;
/** Исполнители по отделам для выпадающего списка: [[отдел, [роли]]]; без отдела — первой группой. */
export function assigneeGroups(roles) {
  const groups = new Map();
  for (const r of assignable(roles, null)) {
    const k = r.dept_name || (isHuman(r) ? t("kanban.people") : t("kanban.noDept"));
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups];
}

/**
 * Форма новой записи без скриптов — те же поля, что принимает команда board_post: что создаём (задача, заметка, идея, вопрос),
 * коротко и подробно, кому (по отделам), начало и срок (не раньше сегодня и не дальше 60 дней), приоритет, «готово, когда», метрика
 * и оценка работнику, блок «Структура» — тип (задача, эпик, дефект), «часть задачи №», «связана с №», теги. Со скриптом вместо неё
 * открывается окно «+ Задача» с теми же полями (public/admin/board.js); адрес ?new=1 открывает форму сразу.
 */
export function newTaskForm({ base = "/admin/dashboard", roles = [], tomorrow = "", today = "", open = false }) {
  const pre = defaultAssignee(roles),
    H = TASK_HINTS;
  const max = today
    ? new Date(Date.parse(`${today}T12:00:00Z`) + H.maxDueDays * 86_400_000).toISOString().slice(0, 10)
    : "";
  const range = today ? ` min="${esc(today)}" max="${esc(max)}"` : "";
  const who = assigneeGroups(roles)
    .map(
      ([dept, list]) =>
        `<optgroup label="${esc(dept)}">${list.map((r) => `<option value="${esc(r.id)}"${r.id === pre ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</optgroup>`,
    )
    .join("");
  return `<details class="card kb-new" id="new"${open ? " open" : ""}><summary>${t("kanban.newTitle")}</summary>
<form method="post" action="${base}?back=board" class="write" data-kb data-reset>
<label>${t("kanban.whatKind")}<select name="kind"><option value="task" selected>${t("kanban.kindTaskOption")}</option><option value="note">${t("board.kindNote")}</option><option value="idea">${t("board.kindIdea")}</option><option value="question">${t("board.kindQuestion")}</option></select></label>
<label>${t("kanban.shortTitle")} <b class="req">*</b><input name="title" required minlength="3" maxlength="${BOARD_LIMIT}" placeholder="${t("kanban.shortPlaceholder")}"></label>
<label>${t("kanban.details")}<textarea name="details" rows="4" maxlength="3800" data-mentions="${esc(JSON.stringify(mentionList(roles)))}" placeholder="${t("kanban.detailsPlaceholder")}"></textarea></label>
<div class="row"><label>${t("board.planAssignee")} <b class="req">*</b><select name="assignee" required>${pre ? "" : `<option value="" selected disabled>${t("kanban.pickWorker")}</option>`}${who}</select></label>
<label>${t("board.planStart")}<input type="date" name="start"${today ? ` value="${esc(today)}"` : ""}${range} title="${t("kanban.startHint")}"></label>
<label>${t("kanban.dueCheck")} <b class="req">*</b><input type="date" name="due"${tomorrow ? ` value="${esc(tomorrow)}"` : ""}${range}><small>${t("kanban.dueRange", { days: H.maxDueDays })}</small></label>
<label>${t("kanban.priority")}<select name="level"><option value="">${t("kanban.byDefault")}</option>${Object.entries(
    PRIORITY_NAMES,
  )
    .map(([n, label]) => `<option value="${PRIORITY_LEVELS[n]}">P${n} · ${label}</option>`)
    .join("")}</select></label></div>
<label>${t("board.planExpect")} <b class="req">*</b><input name="expect" maxlength="${H.expect}" placeholder="${t("kanban.expectPlaceholder")}"><small>${t("kanban.expectHint", { max: H.expect })}</small></label>
<details class="task-fields" open><summary>${t("kanban.workerFields")}</summary>
<div class="row"><label>${t("kanban.metricBaseGoal")}<input name="metric" maxlength="${H.metric}" placeholder="${t("kanban.metricExample")}"><small>${t("kanban.maxChars", { max: H.metric })}</small></label>
<label>${t("board.planEstimate")}<input name="estimate" maxlength="${H.estimate}" pattern="${H.estimatePattern}" placeholder="${t("board.estimatePlaceholder")}" title="${t("kanban.estimateTitle")}"><small>${t("kanban.estimateHint")}</small></label></div></details>
<details class="task-fields"><summary>${t("kanban.structure")}</summary>
<div class="row"><label>${t("board.planType")}<select name="type">${[
    ["", t("board.typeTask")],
    ["epic", t("kanban.typeEpicOption")],
    ["defect", t("board.typeDefect")],
  ]
    .map(([v, label]) => `<option value="${v}">${label}</option>`)
    .join("")}</select></label>
<label>${t("board.planParent")}<input name="parent_no" inputmode="numeric" pattern="\\d{1,9}" placeholder="${t("board.parentPlaceholder")}"><small>${t("kanban.parentHint")}</small></label>
<label>${t("board.planRelated")}<input name="related" pattern="[\\d,\\s]*" placeholder="310, 338"><small>${t("kanban.relatedHint")}</small></label></div>
<label>${t("board.tags")}<input name="tags" maxlength="200" placeholder="${t("kanban.tagsPlaceholder")}"><small>${t("kanban.tagsHint", { count: LIMITS.admin.tags })}</small></label></details>
<div class="act"><button type="submit">${t("kanban.submit")}</button><span class="muted">${t("kanban.signature")}</span></div></form></details>`;
}

/** Страница-доска целиком (тело main). */
export function kanbanBody({ k, base = "/admin/dashboard", roles = [], error = "", openNew = false, tools = null }) {
  k = { ...k, tools }; // сколько заявок на инструменты: при нуле вкладка «Заявки» скрыта
  // срок новой задачи по умолчанию — завтра (по Вене, как «сегодня» доски)
  const tomorrow = k.today ? tomorrowOf(k.today) : "";
  const cfg = esc(JSON.stringify(boardConfig({ roles, base, tomorrow })));
  return `${headBar(base, "board", { archived: k.archived })}${error ? `<p class="msg">${esc(error)}</p>` : ""}${newTaskForm({ base, roles, tomorrow, today: k.today || "", open: openNew })}
<div id="kb" data-base="${base}" data-cfg="${cfg}">${kanbanInner({ k, base, roles })}</div>
<div id="kb-overlay" hidden></div><div id="kb-toast" role="status" aria-live="polite" hidden></div>`;
}

/** Архив: задачи, убранные с доски, с причиной и кнопкой «вернуть». */
export const ARCHIVE_STEP = 50;
export function archiveBody({
  tasks,
  base = "/admin/dashboard",
  roles = [],
  error = "",
  refs = null,
  shown = ARCHIVE_STEP,
  tools = null,
}) {
  const known = knownOf(refs, tasks || []);
  const rows = (tasks || []).filter((n) => n.kind === "task" && n.archived);
  const part = rows.slice(0, Math.max(ARCHIVE_STEP, shown));
  const more =
    rows.length > part.length
      ? `<p class="more"><a class="btn ghost" href="${viewHref("archive", { n: part.length + ARCHIVE_STEP })}">${t("kanban.showMore", { count: Math.min(ARCHIVE_STEP, rows.length - part.length) })}</a> <span class="muted">${t("kanban.shown", { shown: part.length, total: rows.length })}</span></p>`
      : "";
  const colOf = (s) => COLUMNS.find((c) => c.statuses.includes(s))?.name || STATUS_NAMES[s] || "";
  return `${headBar(base, "archive", { archived: rows.length })}<div class="kb-bar">${viewSwitch({ active: "archive", archived: rows.length, tools })}</div>${error ? `<p class="msg">${esc(error)}</p>` : ""}
<p class="muted">${t("kanban.archiveIntro")}</p>
${
  part
    .map((n) => {
      const who = resolveAssignee(n.assignee, roles),
        role = roles.find((r) => r.id === who.id),
        info = role ? roleInfo(role) : null;
      return `<div class="kb-arow" id="t${n.id}"><a class="kb-num" href="${noteHref(base, n, known)}">${esc(noteLabel(n))}</a><div class="t"><b>${esc(titleOf(n.text))}</b><div class="muted">${t("board.inArchive", { note: linkify(esc(n.archive_note || t("board.noReason")), base, known, roles) })}${n.archived_by ? ` — ${esc(n.archived_by)}` : ""}</div></div>
<span class="kb-chipbox">${info ? tcChip(info, info.name, { cls: "kb-chip" }) : `<span class="tc bad kb-chip">${t("kanban.notAssigned")}</span>`}</span><span class="kb-was">${t("kanban.was", { column: esc(colOf(n.status)) })}</span>
${form(`${base}/${n.id}/unarchive?back=archive`, `<button type="submit">${t("kanban.restore")}</button>`)}<details class="confirm"><summary class="linkbtn">${t("kanban.remove")}</summary>${form(`${base}/${n.id}/remove?back=archive`, `<p>${t("kanban.removeConfirm", { label: esc(noteLabel(n)) })}</p><button type="submit" class="danger">${t("kanban.removeYes")}</button>`)}</details></div>`;
    })
    .join("") || `<p class="kb-empty">${t("kanban.archiveEmpty")}</p>`
}${more}`;
}
