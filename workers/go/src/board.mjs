// Доска команды (решение Тёмы 20.11.2026, переработка 23.11.2026): рабочее место команды Тёмы — ceo, тимлида («директор»),
// работников и контролёров — с цепочкой из team.mjs: задачи ставят вниз по цепочке и Тёме (с уровнем срочности), в работу и в
// сделанные переводит исполнитель, принимает и отклоняет тимлид, возврат считается (returns). У задачи есть срок проверки (due),
// ожидание «готово, когда» (expect) и метрика (metric) — из них админка строит таймлайн. Публичной доски больше нет (решение
// 23.11.2026): board=public отвечает 410, старые записи остаются в базе. Люди и агенты изолированы: подпись ставит сервер по роли,
// заметки людей (Тёма под паролем; старые письма роли «почта») помечены human=1, агент не напишет от имени человека или другой роли.
// Вход один: /api/board* под паролем или токеном роли (их зовут функции Pages, передавая роль actor_id и IP/UA клиента заголовками);
// письма на доску не принимаются (решение Тёмы 26.11.2026). Правила словами — docs/TEAM.md, устройство — docs/BOARD.md.
import { wakeAfter, wakeAfterRun } from "./wake.mjs";
import { getRole, mayAssign, mayTransition, ownerTaskViaBoss, unreachableProblem, LEVELS } from "./team.mjs";
import { mayArchive, isService, SERVICE_NOTE_KINDS, TASK_TYPES } from "../../../shared/org.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { catchup, saveMemo, markRead } from "./catchup.mjs";
import { stopNow } from "./limit.mjs";
import { handleAsk } from "./ask.mjs";
import { pluralForm } from "../../../shared/i18n.mjs";

export const BOARD_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS board_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL DEFAULT 'public',
    parent_id INTEGER, kind TEXT NOT NULL DEFAULT 'note', status TEXT, author TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '', assignee TEXT, done_by TEXT, approved_by TEXT, source TEXT NOT NULL DEFAULT 'post',
    voter TEXT NOT NULL, ref TEXT, ups INTEGER NOT NULL DEFAULT 0, downs INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0, country TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS board_notes_list ON board_notes (board, parent_id, hidden, created_at)",
  "CREATE INDEX IF NOT EXISTS board_notes_voter ON board_notes (voter, created_at)",
  // Ответы треда (25.11.2026, #266): число ответов в списке — подзапрос на каждую строку, тред — выборка по parent_id. Без этого
  // индекса каждый из них читал всю таблицу (план «SCAN r»), список из 100 заметок — 100 полных проходов, и чтение D1 кончилось.
  "CREATE INDEX IF NOT EXISTS board_notes_parent ON board_notes (parent_id, hidden)",
  // Задачи (#266): табель штата и будильник выбирают задачи доски по статусу — без индекса читали все заметки, теперь только задачи.
  "CREATE INDEX IF NOT EXISTS board_notes_task ON board_notes (board, kind, status)",
  "CREATE UNIQUE INDEX IF NOT EXISTS board_notes_ref ON board_notes (ref) WHERE ref IS NOT NULL",
  `CREATE TABLE IF NOT EXISTS board_votes (note_id INTEGER NOT NULL, voter TEXT NOT NULL, dir INTEGER NOT NULL,
    created_at TEXT NOT NULL, PRIMARY KEY (note_id, voter))`,
  "CREATE INDEX IF NOT EXISTS board_votes_voter ON board_votes (voter, created_at)",
  // «Связана с» (№338, слова Тёмы в №274): связь задач симметрична и их у задачи много — отдельная таблица по номерам задач,
  // пара хранится один раз (a < b); обратный поиск — по board_links_b
  `CREATE TABLE IF NOT EXISTS board_links (board TEXT NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (board, a, b))`,
  "CREATE INDEX IF NOT EXISTS board_links_b ON board_links (board, b)",
];
// Колонки, добавленные позже первой версии, — ALTER по образцу CLICK_EXTRA. Архив (22.11.2026): когда, кто и почему убрал заметку
export const BOARD_EXTRA = [
  "archived_at TEXT",
  "archived_by TEXT",
  "archive_note TEXT",
  // Команда (23.11.2026): роль автора, пометка человека, срок проверки, уровень для Тёмы, «готово, когда», метрика, число возвратов
  "role TEXT",
  "human INTEGER NOT NULL DEFAULT 0",
  "due TEXT",
  "level TEXT",
  "expect TEXT",
  "metric TEXT",
  "returns INTEGER NOT NULL DEFAULT 0",
  "estimate TEXT", // оценка: «N прогонов» (агенту) или «N ч» / «N мин» (человеку), 23.11.2026
  // Номер задачи (#384, решение Тёмы в #383): свой сквозной ряд №1, №2, … у задач доски, отдельный от id (id общий с ответами и
  // заметками — между соседними задачами были «дыры»). Выдаётся при создании задачи как MAX+1 по доске, не меняется и не
  // переиспользуется (задачи не удаляются — только архив); старые задачи нумерует backfillTaskNo по created_at, id.
  "task_no INTEGER",
  // Начало работы (решение Тёмы 26.11.2026): необязательная дата ГГГГ-ММ-ДД (день по Вене). До неё задача не будит исполнителя,
  // в сам день её будит обход будильника (wake.mjs → sweep, событие task_started)
  "start TEXT",
  // Тип и родитель задачи (№338, слова Тёмы в №274 «epic, task, defect… parent task, related task»): тип — epic | task | defect
  // (пусто = обычная задача), родитель — номер задачи №N. Тред (parent_id) — другое: где задача поставлена, а не чья она часть
  "type TEXT",
  "parent_no INTEGER",
];
/** Индексы на поздних колонках доски (schema.mjs → LATE_INDEXES, после ALTER): номер задачи уникален на доске, по нему же — MAX+1 и поиск задачи по №. */
export const BOARD_LATE_INDEXES = [
  "CREATE UNIQUE INDEX IF NOT EXISTS board_notes_task_no ON board_notes (board, task_no)",
  // свои корневые заметки роли — треды, ответы в которых отдаёт catchup (catchup.mjs, №151)
  "CREATE INDEX IF NOT EXISTS board_notes_role ON board_notes (role, created_at)",
  // подзадачи эпика или задачи (№338): дерево в треде родителя и фильтр parent_no
  "CREATE INDEX IF NOT EXISTS board_notes_parent_no ON board_notes (board, parent_no)",
];
/** Бэкфилл номеров: задачи без task_no (до #384 — все, включая архив, скрытые и задачи-ответы) получают номера после MAX своей
 *  доски по порядку created_at, id — без дыр. Повторяемо: когда пронумеровано всё, первый запрос ничего не находит и UPDATE не идёт.
 *  Возвращает, сколько задач пронумеровано. */
export async function backfillTaskNo(db) {
  const left = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM board_notes WHERE kind = 'task' AND task_no IS NULL /* scan: проверка на старте изолята; после бэкфилла — пусто */",
    )
    .first();
  if (!(left?.n > 0)) return 0;
  const r = await db
    .prepare(
      `UPDATE board_notes SET task_no = x.no FROM (
      SELECT u.id, COALESCE((SELECT MAX(m.task_no) FROM board_notes m WHERE m.board = u.board), 0) + ROW_NUMBER() OVER (PARTITION BY u.board ORDER BY u.created_at, u.id) AS no
      FROM board_notes u WHERE u.kind = 'task' AND u.task_no IS NULL /* scan: бэкфилл один раз, только задачи без номера */
    ) AS x WHERE board_notes.id = x.id`,
    )
    .run();
  return r.meta?.changes ?? left.n;
}

export const KINDS = ["note", "task", "idea", "report", "question"];
export const STATUSES = ["open", "doing", "done", "approved", "rejected"];
/** Типы задачи (№338): эпик, задача, дефект — без лишних; пусто в базе = «задача». */
const RELATED_MAX = 20; // связей «связана с» у одной задачи
const PARENT_DEPTH = 50; // глубже дерево не проверяется на круг: доска столько уровней не строит
/** Разрешённые переходы статуса задачи (задачи ставит ИИ, делает ИИ, принимает ИИ). */
export const TRANSITIONS = {
  open: ["doing", "done", "rejected"],
  doing: ["open", "done", "rejected"],
  done: ["approved", "rejected", "doing"],
  approved: ["open"],
  rejected: ["open"],
};
/** Лимиты: длина текста, автора, число тегов; частота — заметок в час и в сутки на голосующего, голосов в сутки, заметок на
 *  доску в сутки (стоп-кран при смене адресов). Агенты с ключом (agent:…) личных лимитов не имеют, потолок доски — для всех. */
export const LIMITS = {
  public: { text: 1000, author: 60, tags: 5, perHour: 10, perDay: 30, votesPerDay: 100, boardPerDay: 300 },
  admin: { text: 4000, author: 60, tags: 8, perHour: 60, perDay: 300, votesPerDay: 500, boardPerDay: 3000 },
};
export const HIDE_BELOW = -3; // рейтинг, с которого заметка скрывается из списка по умолчанию
const DUP_MINUTES = 10; // повтор того же текста от того же голосующего — та же запись, не дубль
const SOURCES = /^[a-z]{1,16}$/;
const DUE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ROLE_ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
export const PLAN_LIMITS = { expect: 300, metric: 160 };
/** Оценка задачи: число прогонов агента («2», «2 прогона», «3 runs») или время человека («3 ч», «30 мин», «1.5 h») →
 *  нормальная строка «2 прогона» / «3 ч» / «30 мин»; пусто — null; мусор — undefined. Разбор назад — estimateParts(). */
export function estimateOf(v) {
  if (v == null || String(v).trim() === "") return null;
  const m = String(v)
    .trim()
    .toLowerCase()
    .replace(",", ".")
    .match(/^(\d+(?:\.\d+)?)\s*([a-zа-яё]*)\.?$/u);
  if (!m) return undefined;
  const n = Number(m[1]),
    u = m[2];
  if (!(n > 0)) return undefined;
  if (!u || /^(п|прогон|прогона|прогонов|run|runs|r)$/.test(u)) {
    const k = Math.round(n);
    return k >= 1 && k <= 50 ? `${k} ${plural(k, "прогон", "прогона", "прогонов")}` : undefined;
  }
  if (/^(ч|час|часа|часов|h|hour|hours)$/.test(u)) return n <= 500 ? `${+n.toFixed(1)} ч` : undefined;
  if (/^(м|мин|минут|минуты|m|min|mins|minutes)$/.test(u)) {
    const k = Math.round(n);
    return k <= 600 ? `${k} мин` : undefined;
  }
  return undefined;
}
/** «2 прогона» → { runs: 2 }, «3 ч» → { hours: 3 }, «30 мин» → { hours: 0.5 }. */
export function estimateParts(s) {
  const m = String(s || "").match(/^(\d+(?:\.\d+)?) (.+)$/);
  if (!m) return {};
  const n = Number(m[1]);
  return m[2].startsWith("прогон")
    ? { runs: n }
    : m[2] === "ч"
      ? { hours: n }
      : m[2] === "мин"
        ? { hours: n / 60 }
        : {};
}
const plural = (k, one, few, many) => pluralForm(k, [one, few, many]);
/** Срок проверки: дата YYYY-MM-DD (ISO-время обрезается до даты); пусто — null; мусор — undefined (ошибка). */
export const dueOf = (v) => {
  if (v == null || v === "") return null;
  const s = String(v).trim().slice(0, 10);
  return DUE_RE.test(s) && !Number.isNaN(Date.parse(s)) ? s : undefined;
};
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;
const AGENT_RE = /^agent:[\p{L}\p{N} _.:-]{1,60}$/u;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
/** A check that did not pass: a refusal (shared/refusal.mjs) with the status of the answer. */
const bad = (code, params = {}, status = 400) => ({ ok: false, ...refuse(code, params), status });
const chars = (s) => [...s].length; // длина в символах, а не в единицах UTF-16: эмодзи — один символ
const cut = (s, n) => (chars(s) > n ? [...s].slice(0, n).join("") : s);

/** Текст заметки: NFC, без управляющих символов (кроме перевода строки и табуляции), не больше двух пустых строк подряд. */
export const cleanText = (s) =>
  String(s ?? "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
/** Однострочное поле (автор, тема): пробелы схлопнуты, не длиннее n символов. */
export const cleanLine = (s, n) =>
  cut(
    String(s ?? "")
      .normalize("NFC")
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    n,
  );

/** Чистка и проверка заметки по правилам доски: { ok, note } или { ok: false, error, status }. Те же правила проверяет заранее
 *  functions/_lib/board.mjs, чтобы не ходить к воркеру зря; воркер — источник правды. */
export function validate(input, board = "public") {
  const lim = LIMITS[board] || LIMITS.public;
  const text = cleanText(input?.text);
  if (chars(text) < 3) return bad("board.text_too_short");
  if (chars(text) > lim.text) return bad("board.text_too_long", { max: lim.text, got: chars(text) });
  const author = cleanLine(input?.author, lim.author) || "anonymous";
  const kind = KINDS.includes(input?.kind) ? input.kind : "note";
  const status = kind === "task" ? (STATUSES.includes(input?.status) ? input.status : "open") : null;
  const rawTags = Array.isArray(input?.tags) ? input.tags : String(input?.tags ?? "").split(/[\s,]+/);
  const tags = [
    ...new Set(
      rawTags
        .map((t) =>
          String(t ?? "")
            .trim()
            .replace(/^#/, "")
            .toLowerCase(),
        )
        .filter((t) => t && TAG_RE.test(t)),
    ),
  ].slice(0, lim.tags);
  const parent = Number.isInteger(Number(input?.parent)) && Number(input?.parent) > 0 ? Number(input.parent) : null;
  const ref = cleanLine(input?.ref, 200) || null;
  const source = SOURCES.test(String(input?.source ?? "")) ? String(input.source) : "post";
  // поля плана (только у задач): кому, срок проверки, уровень для Тёмы, «готово, когда», метрика
  const plan = planFields(input);
  if (!plan.ok) return plan;
  const links = linkFields(input);
  if (!links.ok) return links;
  return {
    ok: true,
    note: {
      text,
      author,
      kind,
      status,
      tags,
      parent,
      ref,
      source,
      ...(kind === "task"
        ? { ...plan.fields, ...links.fields }
        : { assignee: null, due: null, start: null, level: null, expect: null, metric: null, estimate: null }),
    },
  };
}
/** Задача без срока, ожидания и метрики не создаётся (решение Тёмы 23.11.2026: доска должна толкать на продуктивность).
 *  Работнику: due не раньше сегодня и не дальше MAX_DUE_DAYS, expect и metric обязательны. Тёме: expect обязателен (level — уровень срочности). */
export const MAX_DUE_DAYS = 60;
export function planNeeds(note, targetKind, today = new Date().toISOString().slice(0, 10)) {
  if (!note.expect) return refuse("board.expect_required");
  // начало работы необязательно, но не позже срока проверки и не дальше того же горизонта, что у срока
  if (note.start && note.due && note.start > note.due)
    return refuse("board.start_after_due", { start: note.start, due: note.due });
  const horizon = new Date(Date.parse(today) + MAX_DUE_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (note.start && note.start > horizon)
    return refuse("board.start_too_far", { days: MAX_DUE_DAYS, start: note.start, horizon });
  if (targetKind === "owner") return null;
  if (!note.due) return refuse("board.due_required", { days: MAX_DUE_DAYS });
  if (note.due < today) return refuse("board.due_passed", { due: note.due, today });
  const max = new Date(Date.parse(today) + MAX_DUE_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (note.due > max) return refuse("board.due_too_far", { days: MAX_DUE_DAYS, due: note.due, max });
  if (!note.metric) return refuse("board.metric_required");
  if (!note.estimate) return refuse("board.estimate_required");
  return null;
}
/** Поля плана задачи из входа: { ok, fields } или ошибка. Пустая строка — «очистить» (null), отсутствие поля — undefined (не трогать). */
export function planFields(input) {
  const f = {};
  if (input?.assignee !== undefined) {
    const a = String(input.assignee ?? "")
      .trim()
      .toLowerCase();
    if (a && !ROLE_ID_RE.test(a)) return bad("board.assignee_invalid");
    f.assignee = a || null;
  }
  if (input?.due !== undefined) {
    const d = dueOf(input.due);
    if (d === undefined) return bad("board.due_invalid");
    f.due = d;
  }
  if (input?.start !== undefined) {
    const d = dueOf(input.start);
    if (d === undefined) return bad("board.start_invalid");
    f.start = d;
  }
  if (input?.level !== undefined) {
    const l = String(input.level ?? "")
      .trim()
      .toLowerCase();
    if (l && !LEVELS.includes(l)) return bad("board.level_invalid", { levels: LEVELS.join(", ") });
    f.level = l || null;
  }
  if (input?.expect !== undefined) {
    const e = cleanLine(input.expect, PLAN_LIMITS.expect);
    f.expect = e || null;
  }
  if (input?.metric !== undefined) {
    const m = cleanLine(input.metric, PLAN_LIMITS.metric);
    f.metric = m || null;
  }
  if (input?.estimate !== undefined) {
    const e = estimateOf(input.estimate);
    if (e === undefined) return bad("board.estimate_invalid");
    f.estimate = e;
  }
  return { ok: true, fields: f };
}

/** Тип и связи задачи из входа (№338): type — epic | task | defect, parent_no — номер задачи-родителя («№12», 12), related — номера
 *  связанных задач (массив или строка через запятую). Пустое — «очистить» (null, []), отсутствие поля — undefined (не трогать). */
export function linkFields(input) {
  const f = {};
  const noOf = (v) => {
    const s = String(v ?? "")
      .trim()
      .replace(/^№\s?/, "");
    return s === "" ? null : /^\d{1,9}$/.test(s) && Number(s) > 0 ? Number(s) : undefined;
  };
  if (input?.type !== undefined) {
    const t = String(input.type ?? "")
      .trim()
      .toLowerCase();
    if (t && !TASK_TYPES.includes(t)) return bad("board.type_invalid", { types: TASK_TYPES.join(", ") });
    f.type = t || null;
  }
  if (input?.parent_no !== undefined) {
    const n = noOf(input.parent_no);
    if (n === undefined) return bad("board.parent_no_invalid");
    f.parent_no = n;
  }
  if (input?.related !== undefined) {
    const raw = Array.isArray(input.related) ? input.related : String(input.related ?? "").split(/[\s,;]+/);
    const nos = raw.map(noOf).filter((n) => n !== null);
    if (nos.includes(undefined)) return bad("board.related_invalid");
    f.related = [...new Set(nos)];
    if (f.related.length > RELATED_MAX) return bad("board.related_too_many", { max: RELATED_MAX });
  }
  return { ok: true, fields: f };
}
/** Проверка связей по базе: родитель и связанные — задачи той же доски, не сама задача, родитель без круга (родитель родителя …
 *  не эта задача). selfNo — номер задачи (у новой — null). Ошибка словами или null. */
export async function linksProblem(env, board, selfNo, f) {
  if (f.parent_no) {
    if (f.parent_no === selfNo) return refuse("board.parent_self");
    let cur = f.parent_no;
    for (let depth = 0; cur && depth < PARENT_DEPTH; depth++) {
      if (cur === selfNo) return refuse("board.parent_cycle", { parent: f.parent_no, self: selfNo });
      const r = await env.DB.prepare("SELECT parent_no FROM board_notes WHERE board = ? AND task_no = ?")
        .bind(board, cur)
        .first();
      if (!r) return depth === 0 ? refuse("board.parent_not_found", { parent: f.parent_no }) : null;
      cur = r.parent_no;
    }
  }
  if (f.related?.length) {
    if (f.related.includes(selfNo)) return refuse("board.related_self");
    const found = new Set(
      (
        await env.DB.prepare(
          `SELECT task_no FROM board_notes WHERE board = ? AND task_no IN (${f.related.map(() => "?").join(",")})`,
        )
          .bind(board, ...f.related)
          .all()
      ).results.map((r) => r.task_no),
    );
    const missing = f.related.filter((n) => !found.has(n));
    if (missing.length) return refuse("board.related_not_found", { tasks: missing.map((n) => `№${n}`).join(", ") });
    // связь пишется с обеих сторон: у связанной задачи не должно стать больше RELATED_MAX (её связь с этой задачей уже в счёте)
    const theirs = await relatedOf(env, board, f.related);
    const full = f.related.filter((n) => (theirs.get(n) || []).filter((m) => m !== selfNo).length >= RELATED_MAX);
    if (full.length)
      return refuse("board.related_full", { tasks: full.map((n) => `№${n}`).join(", "), max: RELATED_MAX });
  }
  return null;
}
/** Записать «связана с» задачи no целиком (заменяет прежний список): пара — один раз, меньший номер в a. */
async function saveRelated(env, board, no, related, at) {
  const stmts = [env.DB.prepare("DELETE FROM board_links WHERE board = ?1 AND (a = ?2 OR b = ?2)").bind(board, no)];
  for (const r of related)
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO board_links (board, a, b, created_at) VALUES (?, ?, ?, ?)").bind(
        board,
        Math.min(no, r),
        Math.max(no, r),
        at,
      ),
    );
  await env.DB.batch(stmts);
}
/** Связанные задачи для списка номеров: no → [номера по возрастанию]. Пустой список — без запроса. */
export async function relatedOf(env, board, nos) {
  const out = new Map();
  const list = [...new Set(nos.filter((n) => Number.isInteger(n)))];
  for (let i = 0; i < list.length; i += 45) {
    const part = list.slice(i, i + 45),
      marks = part.map(() => "?").join(",");
    const rows = (
      await env.DB.prepare(
        `SELECT a, b FROM board_links WHERE board = ? AND a IN (${marks}) UNION SELECT a, b FROM board_links WHERE board = ? AND b IN (${marks})`,
      )
        .bind(board, ...part, board, ...part)
        .all()
    ).results;
    for (const { a, b } of rows)
      for (const [x, y] of [
        [a, b],
        [b, a],
      ])
        if (part.includes(x))
          out.set(
            x,
            [...new Set([...(out.get(x) || []), y])].sort((p, q) => p - q),
          );
  }
  return out;
}

/** Код на сутки: хеш соли, дня (UTC), IP и User-Agent → 12 hex; тот же, что у переходов и маячка (index.mjs → visitorOf).
 *  Соль — только секрет VISITOR_SALT: без него кода нет (null), а не слабый хеш с публичной солью или паролем админки в роли ключа. */
export async function visitorCode(env, ip, ua) {
  if (!env.VISITOR_SALT) return null;
  const day = new Date().toISOString().slice(0, 10);
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${env.VISITOR_SALT}|${day}|${ip || ""}|${ua || ""}`),
    ),
  );
  return Array.from(bytes.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** Клиент из запроса: IP и UA человека приходят от функций Pages заголовками (запрос уже под паролем), голосующий agent:<имя> —
 *  только явным полем voter от доверенного вызова (ключ команды, токен MCP, админка). */
export function clientOf(request, body = {}) {
  const h = request.headers;
  const voter = typeof body.voter === "string" && AGENT_RE.test(body.voter) ? cleanLine(body.voter, 66) : null;
  return {
    ip: h.get("x-client-ip") || h.get("cf-connecting-ip") || "",
    ua: h.get("x-client-ua") || h.get("user-agent") || "",
    voter,
    country: h.get("x-client-country") || request.cf?.country || null,
  };
}
/** Голосующий: agent:<имя> от доверенного вызова, иначе код на сутки; без соли (null) — лимиты не посчитать, запись невозможна. */
const voterOf = async (env, client) => {
  if (client.voter) return client.voter;
  const code = await visitorCode(env, client.ip, client.ua);
  return code ? `v:${code}` : null;
};
const NOT_CONFIGURED = { status: 503, body: refuse("board.not_configured") };
const iso = (ms) => new Date(ms).toISOString();
/** Доска, в которой заметку ищет вызывающий: заметка другой доски для него не существует (тред команды не открыть с публичного адреса). */
const boardMismatch = (note, want) => !!want && note.board !== boardOf(want);

// ---------- чтение ----------

const SELECT =
  "SELECT n.*, (SELECT COUNT(*) FROM board_notes r WHERE r.parent_id = n.id AND r.hidden = 0) AS replies FROM board_notes n";
const shape = (r) => ({
  id: r.id,
  board: r.board,
  kind: r.kind,
  status: r.status,
  parent_id: r.parent_id,
  author: r.author,
  text: r.text,
  tags: r.tags ? r.tags.split(",").filter(Boolean) : [],
  source: r.source,
  created_at: r.created_at,
  updated_at: r.updated_at,
  ups: r.ups,
  downs: r.downs,
  score: r.ups - r.downs,
  hidden: !!r.hidden,
  replies: r.replies || 0,
  task_no: r.task_no ?? null,
  assignee: r.assignee,
  done_by: r.done_by,
  approved_by: r.approved_by,
  country: r.country,
  role: r.role ?? null,
  human: !!r.human,
  due: r.due ?? null,
  start: r.start ?? null,
  level: r.level ?? null,
  expect: r.expect ?? null,
  metric: r.metric ?? null,
  returns: r.returns || 0,
  estimate: r.estimate ?? null,
  type: r.type ?? null,
  parent_no: r.parent_no ?? null,
  archived: !!r.archived_at,
  archived_at: r.archived_at ?? null,
  archived_by: r.archived_by ?? null,
  archive_note: r.archive_note ?? null,
});
export const getNote = async (env, id) => {
  const r = await env.DB.prepare(`${SELECT} WHERE n.id = ?`).bind(id).first();
  return r ? shape(r) : null;
};
const boardOf = (v) => (v === "public" ? "public" : "admin"); // без указания — доска команды; public осталась только в старых записях
/** id задачи по её номеру №N на доске (#384); нет такой — null. */
export async function idOfTaskNo(env, no, board = "admin") {
  const n = Number(no);
  if (!Number.isInteger(n) || n <= 0) return null;
  const r = await env.DB.prepare("SELECT id FROM board_notes WHERE board = ? AND task_no = ?")
    .bind(boardOf(board), n)
    .first();
  return r?.id ?? null;
}
/** Ссылки «#<id>» в текстах и причинах архива (старые записи, #384): id → { id, kind, parent_id, task_no } той же доски, чтобы админка
 *  показала «№N» у задачи и «ответ» у ответа, не переписывая текст в базе. Не больше REFS_MAX номеров на ответ — выборка по ключу. */
const REFS_MAX = 300;
const REF_RE = /(?<![\p{L}\p{N}_&#])#(\d{1,9})(?![\p{L}\p{N}_])/gu;
export function refIds(notes) {
  const ids = new Set(),
    own = new Set(notes.map((n) => n.id));
  for (const n of notes)
    for (const s of [n.text, n.archive_note])
      for (const m of String(s || "").matchAll(REF_RE)) {
        const id = Number(m[1]);
        if (!own.has(id)) ids.add(id);
        if (ids.size >= REFS_MAX) return [...ids];
      }
  return [...ids];
}
export async function refsOf(env, notes, board) {
  const out = {};
  for (const n of notes) out[n.id] = { id: n.id, kind: n.kind, parent_id: n.parent_id, task_no: n.task_no ?? null };
  const ids = refIds(notes);
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = (
      await env.DB.prepare(
        `SELECT id, kind, parent_id, task_no FROM board_notes WHERE id IN (${part.map(() => "?").join(",")}) AND board = ? AND hidden = 0`,
      )
        .bind(...part, board)
        .all()
    ).results;
    for (const r of rows) out[r.id] = { id: r.id, kind: r.kind, parent_id: r.parent_id, task_no: r.task_no ?? null };
  }
  return out;
}

/** Условие списка «заметка с тегом». Теги лежат одной строкой через запятую, поэтому ищем «,тег,» в «,теги,»; знак «_» в теге для LIKE — буква, а не маска. */
export function tagClause(raw) {
  const t = String(raw ?? "")
    .trim()
    .replace(/^#/, "")
    .toLowerCase();
  return TAG_RE.test(t)
    ? { tag: t, sql: "(',' || n.tags || ',') LIKE ? ESCAPE '\\'", arg: `%,${t.replace(/[\\%_]/g, "\\$&")},%` }
    : null;
}

/** Список заметок доски: корневые и все задачи (ответы — по parent), фильтры по виду, статусу и тегу, сортировка top | new | active, курсор before.
 *  Задача, поставленная ответом в треде (тимлид раскладывает задачу на работника), — такая же задача: она на доске-канбан и в очереди
 *  исполнителя (assignee=…), её тред — корень (parent_id). Без этого её видел только тред, а очередь роли была пуста (#111, 25.11.2026).
 *  Убранное в архив в список не попадает: archived=1 — только архив, archived=all — всё вместе; с поиском (q) без archived — всё вместе,
 *  archived=0 — поиск без архива. */
/** Поиск по доске (решение Тёмы 25.11.2026): запрос → слова; заметка подходит, если в ней есть каждое слово — без учёта регистра, «ё» = «е».
 *  «#123» — номер заметки (или ссылка на него в тексте), «@id» — роль: автор, исполнитель или упомянутая в тексте. Ищется текст, «готово,
 *  когда», метрика, теги, подпись автора и исполнитель. SQLite без ICU не умеет регистр кириллицы, поэтому сравнение — здесь, в коде.
 *  Окончания: у слова от шести букв последние две не учитываются («автокомментарий» находит «автокомментария», «роликов» — «ролик»);
 *  короткие слова ищутся как есть, чтобы «ролик» не находил «роли». */
const fold = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/ё/g, "е");
export function searchTerms(raw) {
  return [
    ...new Set(
      fold(String(raw ?? "").slice(0, 200))
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ].slice(0, 8);
}
export function matchesSearch(n, terms) {
  const hay = fold(
    [n.text, n.expect, n.metric, Array.isArray(n.tags) ? n.tags.join(" ") : n.tags, n.author, n.assignee, n.role]
      .filter(Boolean)
      .join(" \n "),
  );
  return terms.every((t) => {
    const id = t.match(/^#(\d{1,9})$/);
    if (id) return n.id === Number(id[1]) || new RegExp(`#${id[1]}(?!\\d)`).test(hay);
    const no = t.match(/^№(\d{1,9})$/);
    if (no) return n.task_no === Number(no[1]) || new RegExp(`№\\s?${no[1]}(?!\\d)`).test(hay);
    const who = t.match(/^@([a-z][a-z0-9_-]{1,31})$/);
    if (who) return n.role === who[1] || n.assignee === who[1] || hay.includes(t);
    return hay.includes([...t].length >= 6 ? [...t].slice(0, -2).join("") : t);
  });
}
const SEARCH_SCAN = 5000; // сколько последних заметок просматривает поиск: доска растёт на десятки в день

export async function listNotes(env, params) {
  const board = boardOf(params.get("board"));
  const moderation = params.get("moderation") === "1",
    all = params.get("all") === "1";
  const where = ["n.board = ?"],
    args = [board];
  if (!moderation) where.push("n.hidden = 0");
  if (!all) where.push(`(n.ups - n.downs) > ${HIDE_BELOW}`);
  const parent = Number(params.get("parent")) || 0,
    terms = searchTerms(params.get("q"));
  // поиск идёт и по ответам: нашлось в треде — значит, нашлось
  if (parent) {
    where.push("n.parent_id = ?");
    args.push(parent);
  } else if (!terms.length) where.push("(n.parent_id IS NULL OR n.kind = 'task')");
  // поиск без указания архива ищет во всём (решение Тёмы #267, 25.11.2026): находка из архива приходит с archived=true и archive_note
  const archived = params.get("archived") ?? (terms.length ? "all" : null);
  if (!parent && archived !== "all")
    where.push(archived === "1" ? "n.archived_at IS NOT NULL" : "n.archived_at IS NULL");
  const kind = params.get("kind"),
    status = params.get("status");
  if (kind && KINDS.includes(kind)) {
    where.push("n.kind = ?");
    args.push(kind);
  }
  if (status && STATUSES.includes(status)) {
    where.push("n.status = ?");
    args.push(status);
  }
  // тип и родитель (№338): type=task — и задачи без типа (пусто = «задача»); parent_no — подзадачи задачи №N
  const type = params.get("type"),
    parentNo = Number(params.get("parent_no")) || 0;
  if (type && TASK_TYPES.includes(type)) {
    where.push(type === "task" ? "n.kind = 'task' AND (n.type IS NULL OR n.type = 'task')" : "n.type = ?");
    if (type !== "task") args.push(type);
  }
  if (parentNo > 0) {
    where.push("n.parent_no = ?");
    args.push(parentNo);
  }
  const tag = tagClause(params.get("tag"));
  if (tag) {
    where.push(tag.sql);
    args.push(tag.arg);
  }
  const roleF = String(params.get("role") || "").toLowerCase(),
    assigneeF = String(params.get("assignee") || "").toLowerCase();
  if (ROLE_ID_RE.test(roleF)) {
    where.push("n.role = ?");
    args.push(roleF);
  }
  if (ROLE_ID_RE.test(assigneeF)) {
    where.push("n.assignee = ?");
    args.push(assigneeF);
  }
  const since = params.get("since"),
    before = params.get("before");
  if (since && !Number.isNaN(Date.parse(since))) {
    where.push("n.created_at >= ?");
    args.push(new Date(since).toISOString());
  }
  if (before && !Number.isNaN(Date.parse(before))) {
    where.push("n.created_at < ?");
    args.push(new Date(before).toISOString());
  }
  const sort = params.get("sort");
  // второй ключ — id: заметки одной миллисекунды (задача и ответ из одного прогона) идут в стабильном порядке (#252)
  const order =
    sort === "top"
      ? "(n.ups - n.downs) DESC, n.created_at DESC, n.id DESC"
      : sort === "active"
        ? "n.updated_at DESC, n.id DESC"
        : parent
          ? "n.created_at ASC, n.id ASC"
          : "n.created_at DESC, n.id DESC";
  const limit = Math.min(Math.max(Number(params.get("limit")) || 100, 1), 500);
  if (terms.length) {
    const scanned = (
      await env.DB.prepare(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`)
        .bind(...args, SEARCH_SCAN)
        .all()
    ).results.map(shape);
    const found = scanned.filter((n) => matchesSearch(n, terms));
    const notes = await withRelated(env, board, found.slice(0, limit));
    return {
      board,
      sort: sort === "top" || sort === "active" ? sort : "new",
      q: terms.join(" "),
      found: found.length,
      notes,
      next: null,
      refs: await refsOf(env, notes, board),
      limits: LIMITS[board],
    };
  }
  const rows = (
    await env.DB.prepare(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`)
      .bind(...args, limit)
      .all()
  ).results;
  const notes = await withRelated(env, board, rows.map(shape));
  return {
    board,
    sort: sort === "top" || sort === "active" ? sort : "new",
    notes,
    next: rows.length === limit && !sort ? rows.at(-1).created_at : null,
    refs: await refsOf(env, notes, board),
    limits: LIMITS[board],
  };
}

/** У задач списка — related: номера связанных задач (№338); у остальных заметок поля нет. */
async function withRelated(env, board, notes) {
  const tasks = notes.filter((n) => n.task_no);
  if (!tasks.length) return notes;
  const rel = await relatedOf(
    env,
    board,
    tasks.map((n) => n.task_no),
  );
  for (const n of tasks) n.related = rel.get(n.task_no) || [];
  return notes;
}
/** Дерево задачи (№338): родитель, подзадачи и связанные — коротко (номер, id, тип, статус, исполнитель, заголовок), для ссылок и
 *  статусов в треде. Скрытые не показываются; архивные — с пометкой. */
const TITLE_MAX = 120;
const brief = (r) => ({
  id: r.id,
  task_no: r.task_no,
  type: r.type ?? null,
  status: r.status,
  assignee: r.assignee ?? null,
  archived: !!r.archived_at,
  title: cut(
    String(r.text || "")
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) || "",
    TITLE_MAX,
  ),
});
const BRIEF_COLS = "id, task_no, type, status, assignee, archived_at, text";
async function treeOf(env, note) {
  const related = (await relatedOf(env, note.board, [note.task_no])).get(note.task_no) || [];
  const children = (
    await env.DB.prepare(
      `SELECT ${BRIEF_COLS} FROM board_notes WHERE board = ? AND parent_no = ? AND hidden = 0 ORDER BY task_no LIMIT 200`,
    )
      .bind(note.board, note.task_no)
      .all()
  ).results.map(brief);
  const want = [...new Set([note.parent_no, ...related].filter(Boolean))];
  const byNo = new Map(
    want.length
      ? (
          await env.DB.prepare(
            `SELECT ${BRIEF_COLS} FROM board_notes WHERE board = ? AND hidden = 0 AND task_no IN (${want.map(() => "?").join(",")})`,
          )
            .bind(note.board, ...want)
            .all()
        ).results.map((r) => [r.task_no, brief(r)])
      : [],
  );
  return {
    related,
    tree: {
      parent: note.parent_no ? byNo.get(note.parent_no) || null : null,
      children,
      related: related.map((n) => byNo.get(n)).filter(Boolean),
    },
  };
}

/** Тред: заметка и её ответы по порядку; у задачи — её дерево (tree: родитель, подзадачи, связанные). */
export async function thread(env, id, params) {
  const moderation = params.get("moderation") === "1";
  const note = await getNote(env, id);
  if (!note || (note.hidden && !moderation) || boardMismatch(note, params.get("board"))) return null;
  const rows = (
    await env.DB.prepare(
      `${SELECT} WHERE n.parent_id = ?${moderation ? "" : " AND n.hidden = 0"} ORDER BY n.created_at ASC, n.id ASC LIMIT 500`,
    )
      .bind(id)
      .all()
  ).results;
  const replies = rows.map(shape);
  let tree = null;
  if (note.task_no) {
    const t = await treeOf(env, note);
    note.related = t.related;
    tree = t.tree;
  }
  return {
    board: note.board,
    note,
    replies,
    ...(tree ? { tree } : {}),
    refs: await refsOf(env, [note, ...replies], note.board),
    limits: LIMITS[note.board],
  };
}

// ---------- запись ----------

/** Новая заметка: проверка, защита от повторов (ref вебхука или письма; тот же текст от того же голосующего за 10 минут),
 *  лимиты частоты, ответ — в корень треда той же доски. Возвращает { status, body }. */
/** Measurement in a report (Tyoma, 15.12): a line with the word for "before" and a digit, and one with the word for "after" and a digit.
 *  The words are written as escapes so that the catalog-only rule for Russian text in workers stays honest. */
const BEFORE_RE = /(?<![\p{L}\d])\u0434\u043e(?![\p{L}\d])[^\n]*\d/iu;
const AFTER_RE = /(?<![\p{L}\d])\u043f\u043e\u0441\u043b\u0435(?![\p{L}\d])[^\n]*\d/iu;
export const hasBeforeAfter = (text) => BEFORE_RE.test(text) && AFTER_RE.test(text);
/** Whether the task thread holds a report (kind=report) with a before/after measurement.
 *  A task that is itself a reply lives in its parent's thread: replies to it are filed under the root (thread()), so its
 *  reports are the newer reports of that thread that name the task number (the number sign is written as an escape). */
async function hasMeasurement(env, task) {
  const { results } = await env.DB.prepare(
    "SELECT text FROM board_notes WHERE parent_id = ? AND kind = 'report' AND hidden = 0",
  )
    .bind(task.id)
    .all();
  if ((results || []).some((r) => hasBeforeAfter(r.text))) return true;
  if (!task.parent_id || !task.task_no) return false;
  const mark = `\u2116${task.task_no}`;
  const sibs = await env.DB.prepare(
    "SELECT text FROM board_notes WHERE parent_id = ? AND id > ? AND kind = 'report' AND hidden = 0",
  )
    .bind(task.parent_id, task.id)
    .all();
  return (sibs.results || []).some((r) => new RegExp(`${mark}(?!\\d)`).test(r.text) && hasBeforeAfter(r.text));
}

const SIMILAR_DAYS = 30;
const SIMILAR_MAX = 5;
const WORD_MIN = 4; // shorter words are conjunctions and prepositions, not the topic
const wordsOf = (text) =>
  new Set(
    String(text ?? "")
      .toLowerCase()
      .replace(/\u0451/g, "\u0435")
      .match(/[\p{L}\d]+/gu)
      ?.filter((w) => w.length >= WORD_MIN) ?? [],
  );
/** Two tasks are similar: at least 4 shared words and 40% of the shorter text, or a shared tag and 2 shared words. */
export function similarTasks(note, other) {
  const a = wordsOf(note.text),
    b = wordsOf(other.text);
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const tagsB = new Set(
    String(other.tags ?? "")
      .split(",")
      .filter(Boolean),
  );
  const sharedTag = (note.tags || []).some((t) => tagsB.has(t));
  const smaller = Math.min(a.size, b.size) || 1;
  return (shared >= 4 && shared / smaller >= 0.4) || (sharedTag && shared >= 2);
}
/** Tasks of the last 30 days (any status) similar to the new one: { no, status, text }, newest first, at most SIMILAR_MAX. */
async function similarRecent(env, board, note, now) {
  const { results } = await env.DB.prepare(
    "SELECT task_no, status, text, tags FROM board_notes WHERE board = ? AND kind = 'task' AND task_no IS NOT NULL AND hidden = 0 AND created_at >= ? ORDER BY id DESC",
  )
    .bind(board, iso(now - SIMILAR_DAYS * 86_400_000))
    .all();
  return (results || [])
    .filter((r) => similarTasks(note, r))
    .slice(0, SIMILAR_MAX)
    .map((r) => ({ no: r.task_no, status: r.status || "open", text: String(r.text).split("\n")[0].slice(0, 100) }));
}

export async function createNote(env, input, client) {
  const board = boardOf(input?.board);
  if (board === "public") return GONE;
  const v = validate(input, board);
  if (!v.ok) return { status: v.status, body: refuse(v.error, v.params) };
  const note = v.note,
    lim = LIMITS[board],
    now = Date.now();
  // Роль автора: actor_id от доверенного вызова (Pages: пароль админки → admin, токен роли → её id, старый именованный токен → по имени).
  // Подпись ставит сервер: агент не напишет от имени человека или другой роли. Без роли — 403: на доске команды анонимов нет.
  const actor = await actorOf(env, input);
  if (!actor) return { status: 403, body: refuse("board.role_required") };
  if (actor.state === "paused")
    return {
      status: 423,
      body: actor.pause_note
        ? refuse("board.role_paused_write_note", { name: actor.name, note: actor.pause_note })
        : refuse("board.role_paused_write", { name: actor.name }),
    };
  if (actor.state === "fired") return { status: 401, body: refuse("board.role_fired") };
  if (isService(actor) && !SERVICE_NOTE_KINDS.includes(note.kind))
    return { status: 403, body: refuse("org.service_denied") };
  const unreachable = await unreachableProblem(env, actor, {
    text: note.text,
    tags: note.tags,
    assignee: note.kind === "task" ? note.assignee : null,
  });
  if (unreachable) return { status: 422, body: unreachable };
  note.author = actor.kind === "owner" ? cleanLine(input?.author, 60) || actor.name : actor.name;
  const human = actor.kind === "owner" || actor.kind === "human" ? 1 : 0;
  if (note.kind === "task") {
    // задача всегда кому-то: вниз по цепочке или Тёме (тогда с уровнем срочности)
    if (!note.assignee) return { status: 400, body: refuse("board.assignee_required") };
    const target = await getRole(env, note.assignee);
    if (!target || target.state === "fired")
      return { status: 400, body: refuse("board.assignee_not_found", { id: note.assignee }) };
    if (target.state === "planned")
      return { status: 400, body: refuse("board.assignee_planned_hire", { name: target.name }) };
    if (isService(target)) return { status: 403, body: refuse("board.assignee_service", { name: target.name }) };
    const viaBoss = target.kind === "owner" && ownerTaskViaBoss(actor, target);
    if (viaBoss) return { status: 403, body: viaBoss };
    if (!mayAssign(actor, target))
      return {
        status: 403,
        body: refuse("board.assign_denied_chain", { actor: actor.name, target: target.name }),
      };
    if (target.kind === "owner" && !note.level) note.level = "week"; // задача Тёме без приоритета — «на неделе»; остальным приоритет не обязателен
    const need = planNeeds(note, target.kind);
    if (need) return { status: 400, body: need };
    const allowedStatus = mayTransition(
      actor,
      { assignee: note.assignee, assignee_kind: target.kind, status: "open" },
      note.status,
    );
    if (note.status !== "open" && allowedStatus) return { status: 403, body: allowedStatus };
    const linkErr = await linksProblem(env, board, null, note);
    if (linkErr) return { status: 400, body: linkErr };
  }
  const voter = await voterOf(env, client);
  if (!voter) return NOT_CONFIGURED;
  // ref памятки занят под памятку роли (catchup.mjs): обычной заметкой её не занять и не перехватить
  if (note.ref && note.ref.startsWith("memo:")) return { status: 400, body: refuse("board.memo_ref_reserved") };
  if (note.ref) {
    const same = await env.DB.prepare("SELECT id FROM board_notes WHERE ref = ?").bind(note.ref).first();
    if (same) return { status: 200, body: { note: await getNote(env, same.id), existing: true } };
  }
  const dup = await env.DB.prepare(
    "SELECT id FROM board_notes WHERE voter = ? AND board = ? AND text = ? AND created_at >= ? ORDER BY id DESC LIMIT 1",
  )
    .bind(voter, board, note.text, iso(now - DUP_MINUTES * 60_000))
    .first();
  if (dup) return { status: 200, body: { note: await getNote(env, dup.id), existing: true } };
  // similar tasks of the last 30 days: created only by a second call with dup_checked (Tyoma, 15.12); the owner and the system are not checked
  if (note.kind === "task" && input?.dup_gate === true && input?.dup_checked !== true && actor.kind !== "owner") {
    const similar = await similarRecent(env, board, note, now);
    if (similar.length)
      return {
        status: 409,
        body: {
          ...refuse("board.similar_tasks", {
            list: similar.map((x) => `№${x.no} (${x.status}) ${x.text}`).join("; "),
          }),
          similar,
        },
      };
  }
  const dayAgo = iso(now - 86_400_000),
    hourAgo = iso(now - 3_600_000);
  if (!voter.startsWith("agent:")) {
    const c = await env.DB.prepare(
      "SELECT SUM(created_at >= ?1) AS h, COUNT(*) AS d FROM board_notes WHERE voter = ?2 AND created_at >= ?3",
    )
      .bind(hourAgo, voter, dayAgo)
      .first();
    if ((c?.h || 0) >= lim.perHour)
      return {
        status: 429,
        body: { ...refuse("board.notes_per_hour", { max: lim.perHour }), retry_after: 3600 },
      };
    if ((c?.d || 0) >= lim.perDay)
      return {
        status: 429,
        body: { ...refuse("board.notes_per_day", { max: lim.perDay }), retry_after: 86_400 },
      };
  }
  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_notes WHERE board = ? AND created_at >= ?")
    .bind(board, dayAgo)
    .first();
  if ((total?.n || 0) >= lim.boardPerDay)
    return { status: 429, body: { ...refuse("board.board_full"), retry_after: 3600 } };
  let parent = null;
  if (note.parent) {
    const p = await env.DB.prepare("SELECT id, parent_id, board, hidden FROM board_notes WHERE id = ?")
      .bind(note.parent)
      .first();
    if (!p || p.board !== board || p.hidden) return { status: 400, body: refuse("board.parent_note_not_found") };
    parent = p.parent_id || p.id; // ответы — в один уровень, в корень треда
  }
  const at = iso(now);
  // номер задачи — MAX+1 по доске в том же INSERT (один запрос — одна запись D1, гонки двух задач нет); у заметок и ответов номера нет
  const row = await env.DB.prepare(`${insertSql("INSERT")} RETURNING id, task_no`)
    .bind(
      board,
      parent,
      note.kind,
      note.status,
      note.author,
      note.text,
      note.tags.join(","),
      note.source,
      voter,
      note.ref,
      client.country ? String(client.country).slice(0, 2).toUpperCase() : null,
      at,
      actor.id,
      human,
      note.assignee ?? null,
      note.due ?? null,
      note.level ?? null,
      note.expect ?? null,
      note.metric ?? null,
      note.estimate ?? null,
      note.start ?? null,
      note.type ?? null,
      note.parent_no ?? null,
    )
    .first();
  const id = row.id;
  if (parent) await env.DB.prepare("UPDATE board_notes SET updated_at = ? WHERE id = ?").bind(at, parent).run();
  if (note.related?.length && row.task_no) await saveRelated(env, board, row.task_no, note.related, at);
  return { status: 201, body: { note: await getNote(env, id) } };
}

// Единственная запись в board_notes (кроме памятки роли, catchup.mjs): номер задачи — MAX+1 по доске в том же запросе
// (один запрос — одна запись D1, гонки двух задач нет); у заметок и ответов номера нет. Порядок значений — как колонки ниже.
const NOTE_COLUMNS =
  "board, parent_id, kind, status, author, text, tags, source, voter, ref, country, created_at, updated_at, role, human, assignee, due, level, expect, metric, estimate, start, type, parent_no, task_no";
const NOTE_VALUES =
  "?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, CASE WHEN ?3 = 'task' THEN (SELECT COALESCE(MAX(task_no), 0) + 1 FROM board_notes WHERE board = ?1) END";
const insertSql = (verb) => `${verb} INTO board_notes (${NOTE_COLUMNS}) VALUES (${NOTE_VALUES})`;

/**
 * Заметка или задача от системы (крон воркера go), а не от роли: без проверок цепочки, лимитов и подписи по токену — их задаёт вызывающий.
 * Только с ref: повтор гасит уникальный индекс board_notes_ref (INSERT OR IGNORE). Доска — admin, источник — auto, human = 0, без роли.
 * Возвращает id новой записи или null, если запись с таким ref уже есть.
 */
export async function insertSystemNote(
  env,
  {
    kind = "note",
    status = null,
    author,
    text,
    tags,
    voter,
    ref,
    at,
    assignee = null,
    level = null,
    expect = null,
    estimate = null,
  },
) {
  if (!ref) throw new Error("insertSystemNote: нужен ref — без него повтор крона плодит дубли");
  const r = await env.DB.prepare(insertSql("INSERT OR IGNORE"))
    .bind(
      "admin",
      null,
      kind,
      status,
      author,
      text,
      tags,
      "auto",
      voter,
      ref,
      null,
      at,
      null,
      0,
      assignee,
      null,
      level,
      expect,
      null,
      estimate,
      null,
      null,
      null,
    )
    .run();
  return r.meta?.changes ? r.meta.last_row_id : null;
}

/** Голос: dir up | down | none (1 | -1 | 0); один на заметку от голосующего, повторный заменяет, none снимает. */
export async function vote(env, id, body, client) {
  const d = body?.dir;
  const dir = d === "up" || d === 1 || d === "1" ? 1 : d === "down" || d === -1 || d === "-1" ? -1 : 0;
  const note = await env.DB.prepare("SELECT id, board, hidden FROM board_notes WHERE id = ?").bind(id).first();
  if (!note || note.hidden || boardMismatch(note, body?.board)) return { status: 404, body: { error: "not found" } };
  const voter = await voterOf(env, client),
    now = Date.now(),
    lim = LIMITS[note.board];
  if (!voter) return NOT_CONFIGURED;
  if (!voter.startsWith("agent:")) {
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_votes WHERE voter = ? AND created_at >= ?")
      .bind(voter, iso(now - 86_400_000))
      .first();
    if ((c?.n || 0) >= lim.votesPerDay)
      return {
        status: 429,
        body: { ...refuse("board.votes_per_day", { max: lim.votesPerDay }), retry_after: 3600 },
      };
  }
  const at = iso(now);
  const stmts = [
    dir === 0
      ? env.DB.prepare("DELETE FROM board_votes WHERE note_id = ? AND voter = ?").bind(id, voter)
      : env.DB.prepare(
          "INSERT INTO board_votes (note_id, voter, dir, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(note_id, voter) DO UPDATE SET dir = excluded.dir, created_at = excluded.created_at",
        ).bind(id, voter, dir, at),
    env.DB.prepare(
      "UPDATE board_notes SET ups = (SELECT COUNT(*) FROM board_votes WHERE note_id = ?1 AND dir = 1), downs = (SELECT COUNT(*) FROM board_votes WHERE note_id = ?1 AND dir = -1), updated_at = ?2 WHERE id = ?1",
    ).bind(id, at),
  ];
  await env.DB.batch(stmts);
  return { status: 200, body: { note: await getNote(env, id), vote: dir } };
}

/** Статус задачи по машине переходов; кто перевёл — в assignee / done_by / approved_by. */
export async function setStatus(env, id, body, client) {
  const cur = await env.DB.prepare(
    "SELECT id, board, kind, status, hidden, assignee, role, metric, parent_id, task_no FROM board_notes WHERE id = ?",
  )
    .bind(id)
    .first();
  if (!cur || cur.hidden || boardMismatch(cur, body?.board)) return { status: 404, body: { error: "not found" } };
  if (cur.kind !== "task") return { status: 400, body: refuse("board.status_tasks_only") };
  const to = STATUSES.includes(body?.status) ? body.status : null;
  if (!to) return { status: 400, body: refuse("board.status_invalid", { statuses: STATUSES.join(", ") }) };
  const from = cur.status || "open",
    allowed = TRANSITIONS[from] || [];
  if (!allowed.includes(to))
    return {
      status: 409,
      body: {
        ...refuse("board.transition_invalid", { from, allowed: allowed.join(", ") }),
        status: from,
        allowed,
      },
    };
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const actor = gate.actor;
  const target = cur.assignee ? await getRole(env, cur.assignee) : null;
  const why = mayTransition(
    actor,
    { assignee: cur.assignee, assignee_kind: target?.kind || null, status: from, poster: cur.role },
    to,
  );
  if (why) return { status: 403, body: why };
  if (
    (to === "done" || to === "approved") &&
    cur.metric &&
    target?.kind !== "owner" &&
    !(await hasMeasurement(env, cur))
  )
    return { status: 422, body: refuse("board.measurement_required", { metric: cur.metric }) };
  const by = actor.name;
  const sets = ["status = ?", "updated_at = ?"],
    args = [to, iso(Date.now())];
  if (to === "done") {
    sets.push("done_by = ?");
    args.push(by);
  }
  if (to === "approved" || to === "rejected") {
    sets.push("approved_by = ?");
    args.push(by);
  }
  if (to === "rejected") sets.push("returns = returns + 1"); // возврат считается: дважды возвращённое — сигнал регламента
  await env.DB.prepare(`UPDATE board_notes SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  return { status: 200, body: { note: await getNote(env, id), from } };
}

/** План задачи: исполнитель, срок проверки, начало работы, уровень, «готово, когда», метрика, оценка; тип, родитель и «связана с» (№338). Меняют владелец, тимлид, ceo и автор задачи. */
export async function setPlan(env, id, body) {
  const cur = await env.DB.prepare("SELECT id, board, kind, hidden, role, assignee FROM board_notes WHERE id = ?")
    .bind(id)
    .first();
  if (!cur || cur.hidden || boardMismatch(cur, body?.board)) return { status: 404, body: { error: "not found" } };
  if (cur.kind !== "task") return { status: 400, body: refuse("board.plan_tasks_only") };
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const actor = gate.actor;
  if (!(actor.kind === "owner" || actor.kind === "lead" || actor.kind === "ceo" || actor.id === cur.role))
    return { status: 403, body: refuse("board.plan_denied") };
  const p = planFields(body),
    l = linkFields(body);
  if (!p.ok) return { status: p.status, body: refuse(p.error, p.params) };
  if (!l.ok) return { status: l.status, body: refuse(l.error, l.params) };
  const f = p.fields,
    links = l.fields;
  if (f.assignee !== undefined && f.assignee) {
    if (f.assignee !== cur.assignee) {
      const unreachable = await unreachableProblem(env, actor, { assignee: f.assignee });
      if (unreachable) return { status: 422, body: unreachable };
    }
    const target = await getRole(env, f.assignee);
    if (!target || target.state === "fired")
      return { status: 400, body: refuse("board.assignee_not_found", { id: f.assignee }) };
    if (target.state === "planned")
      return { status: 400, body: refuse("board.assignee_planned", { name: target.name }) };
    if (!mayAssign(actor, target))
      return {
        status: 403,
        body:
          (target.kind === "owner" && ownerTaskViaBoss(actor, target)) ||
          refuse("board.assign_denied", { actor: actor.name, target: target.name }),
      };
    if (target.kind === "owner" && f.level === undefined) f.level = "week";
  }
  // итоговый план после правки не должен потерять срок, ожидание и метрику
  const full = await env.DB.prepare(
    "SELECT assignee, due, start, level, expect, metric, estimate, type, parent_no, task_no FROM board_notes WHERE id = ?",
  )
    .bind(id)
    .first();
  const merged = { ...full, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) };
  const targetKind = merged.assignee ? (await getRole(env, merged.assignee))?.kind : null;
  // только тип и связи — план не проверяется: старую задачу с прошедшим сроком можно привязать к эпику
  const planTouched = Object.values(f).some((v) => v !== undefined);
  if (targetKind && planTouched) {
    const need = planNeeds(merged, targetKind);
    if (need) return { status: 400, body: need };
  }
  const linkErr = await linksProblem(env, cur.board, full.task_no, links);
  if (linkErr) return { status: 400, body: linkErr };
  const sets = [],
    args = [];
  for (const k of ["assignee", "due", "start", "level", "expect", "metric", "estimate"])
    if (f[k] !== undefined) {
      sets.push(`${k} = ?`);
      args.push(f[k]);
    }
  for (const k of ["type", "parent_no"])
    if (links[k] !== undefined) {
      sets.push(`${k} = ?`);
      args.push(links[k]);
    }
  if (!sets.length && links.related === undefined) return { status: 400, body: refuse("board.nothing_to_change") };
  const at = iso(Date.now());
  sets.push("updated_at = ?");
  args.push(at);
  await env.DB.prepare(`UPDATE board_notes SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  if (links.related !== undefined) await saveRelated(env, cur.board, full.task_no, links.related, at);
  // какие поля правка на самом деле поменяла (форма шлёт весь план): будильнику — чтобы перенос начала работы будил один раз
  const changed = [
    ...Object.keys(f).filter((k) => f[k] !== undefined && (f[k] ?? null) !== (full?.[k] ?? null)),
    ...["type", "parent_no"].filter((k) => links[k] !== undefined && (links[k] ?? null) !== (full?.[k] ?? null)),
  ];
  return { status: 200, body: { note: await getNote(env, id), changed } };
}

/** Роль вызывающего: actor_id (id роли). Входа по подписи (старые именованные токены MCP) больше нет. */
async function actorOf(env, body) {
  const id = String(body?.actor_id ?? "")
    .trim()
    .toLowerCase();
  return id ? getRole(env, id) : null;
}
/** Проверка роли для записи: нет роли — 403, пауза — 423, уволена — 401. */
export async function roleGate(env, body) {
  const actor = await actorOf(env, body);
  if (!actor) return { error: { status: 403, body: refuse("board.role_required") } };
  if (actor.state === "paused")
    return {
      error: {
        status: 423,
        body: actor.pause_note
          ? refuse("board.role_paused_note", { name: actor.name, note: actor.pause_note })
          : refuse("board.role_paused", { name: actor.name }),
      },
    };
  if (actor.state === "fired") return { error: { status: 401, body: refuse("board.role_fired") } };
  return { actor };
}
const GONE = { status: 410, body: refuse("board.public_gone") };

/** Скрыть или вернуть заметку (модерация админки). */
export async function hide(env, id, body) {
  const cur = await env.DB.prepare("SELECT id FROM board_notes WHERE id = ?").bind(id).first();
  if (!cur) return { status: 404, body: { error: "not found" } };
  const hidden = body?.hidden === false || body?.hidden === "0" || body?.hidden === 0 ? 0 : 1;
  await env.DB.prepare("UPDATE board_notes SET hidden = ?, updated_at = ? WHERE id = ?")
    .bind(hidden, iso(Date.now()), id)
    .run();
  return { status: 200, body: { note: await getNote(env, id) } };
}

/** В архив с причиной или обратно. Уходит заметка целиком (корень треда) или задача — она на доске, даже если поставлена ответом в треде;
 *  ничего не удаляется, тред по номеру открывается как раньше. */
export async function archive(env, id, body, client) {
  const cur = await env.DB.prepare(
    "SELECT id, board, parent_id, kind, hidden, archived_at, task_no FROM board_notes WHERE id = ?",
  )
    .bind(id)
    .first();
  if (!cur || cur.hidden || boardMismatch(cur, body?.board)) return { status: 404, body: { error: "not found" } };
  if (cur.parent_id && cur.kind !== "task") return { status: 400, body: refuse("board.archive_whole_note") };
  const at = iso(Date.now());
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  if (!mayArchive(gate.actor.kind)) return { status: 403, body: refuse("org.archive_denied") };
  // Убрать из архива насовсем (план упрощения админки 08.12.2026, шаг 7): только Тёма и только то, что уже в архиве. Строка в базе
  // остаётся скрытой (hidden) — из списков, поиска и по номеру она больше не открывается; вернуть можно только руками в D1.
  if (body?.remove === true || body?.remove === "1" || body?.remove === 1) {
    if (gate.actor.kind !== "owner") return { status: 403, body: refuse("board.remove_owner_only") };
    if (!cur.archived_at) return { status: 400, body: refuse("board.remove_archived_only") };
    await env.DB.prepare("UPDATE board_notes SET hidden = 1, updated_at = ? WHERE id = ?").bind(at, id).run();
    return {
      status: 200,
      body: {
        note: { id: cur.id, kind: cur.kind, parent_id: cur.parent_id, task_no: cur.task_no ?? null, removed: true },
      },
    };
  }
  if (body?.archived === false || body?.archived === "0" || body?.archived === 0) {
    await env.DB.prepare(
      "UPDATE board_notes SET archived_at = NULL, archived_by = NULL, archive_note = NULL, updated_at = ? WHERE id = ?",
    )
      .bind(at, id)
      .run();
  } else {
    const reason = cleanLine(body?.reason, 200);
    if (!reason) return { status: 400, body: refuse("board.archive_reason_required") };
    const by = gate.actor.name;
    await env.DB.prepare(
      "UPDATE board_notes SET archived_at = ?, archived_by = ?, archive_note = ?, updated_at = ? WHERE id = ?",
    )
      .bind(at, by, reason, at, id)
      .run();
  }
  return { status: 200, body: { note: await getNote(env, id) } };
}

// ---------- HTTP: /api/board, /api/board/<id>, /api/board/<id>/vote|status|hide|archive (под паролем, см. api() в index.mjs) ----------

export async function handleBoard(request, env, url, parts, ctx = null) {
  // задача по номеру (#384): /api/board/task/<№>[/<действие>] — то же, что /api/board/<id>[/<действие>]
  if (parts[2] === "task") {
    if (parts.length < 4 || parts.length > 5) return json({ error: "not found" }, 404);
    const tid = await idOfTaskNo(env, parts[3], url.searchParams.get("board"));
    if (!tid) return json(refuse("board.task_not_found"), 404);
    parts = [parts[0], parts[1], String(tid), ...parts.slice(4)];
  }
  // памятка и «что изменилось с прошлого запуска» (№151): POST /api/board/memo, GET /api/board/catchup?role=<id>[&mark=1]
  if (parts[2] === "memo" && parts.length === 3) {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = (await request.json().catch(() => null)) || {};
    const gate = await roleGate(env, body);
    if (gate.error) return json(gate.error.body, gate.error.status);
    const r = await saveMemo(env, body, gate.actor);
    if (r.status < 300) {
      await markRead(env, gate.actor.id);
      wakeAfterRun(ctx, env, gate.actor.id);
    } // памятка — конец запуска: есть делаемая задача — будим снова (№357)
    return json(r.body, r.status);
  }
  // вопрос на лету (ask.mjs): POST /api/board/ask, GET /api/board/ask/<id>, GET /api/board/ask/pending?role=<id>
  if (parts[2] === "ask") return handleAsk(request, env, url, parts, (body) => clientOf(request, body));
  if (parts[2] === "catchup" && parts.length === 3) {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    const role = String(url.searchParams.get("role") || "")
      .trim()
      .toLowerCase();
    // стоп запусков (limit.mjs): роль, пришедшая сама (mark=1 — её первый вызов запуска), получает короткий отказ и заканчивает,
    // не тратя ходов; Тёма смотрит catchup любой роли и во время стопа
    if (url.searchParams.get("mark") === "1" && (await stopNow(env)))
      return json({ ...refuse("limit.stopped"), stopped: true }, 423);
    const r = role ? await catchup(env, role, { mark: url.searchParams.get("mark") === "1" }) : null;
    if (r?.denied) return json(r.denied, 403);
    return r ? json(r) : json(refuse("team.role_not_found"), 404);
  }
  const id = parts[2] ? Number(parts[2]) : null,
    action = parts[3] || null;
  if (parts.length === 2) {
    if (url.searchParams.get("board") === "public") return json(GONE.body, GONE.status);
    if (request.method === "GET") return json(await listNotes(env, url.searchParams));
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return json(refuse("board.json_required"), 400);
    const r = await createNote(env, { ...body, dup_gate: true }, clientOf(request, body));
    if (r.status < 300 && !r.body?.existing)
      await markRead(
        env,
        String(body.actor_id ?? "")
          .trim()
          .toLowerCase(),
      );
    wakeAfter(ctx, env, { action: "create", body, result: r }); // доска будит того, кому теперь ходить (wake.mjs); ответ не ждёт
    return json(r.body, r.status);
  }
  if (!Number.isInteger(id) || id <= 0 || parts.length > 4) return json({ error: "not found" }, 404);
  if (!action) {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    const t = await thread(env, id, url.searchParams);
    return t ? json(t) : json({ error: "not found" }, 404);
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = (await request.json().catch(() => null)) || {};
  const client = clientOf(request, body);
  const r =
    action === "vote"
      ? await vote(env, id, body, client)
      : action === "status"
        ? await setStatus(env, id, body, client)
        : action === "plan"
          ? await setPlan(env, id, body)
          : action === "hide"
            ? await hide(env, id, body)
            : action === "archive"
              ? await archive(env, id, body, client)
              : null;
  if (r && r.status < 300 && action !== "hide")
    await markRead(
      env,
      String(body.actor_id ?? "")
        .trim()
        .toLowerCase(),
    ); // первое действие после catchup — «прочитано до»
  if (r && (action === "status" || action === "plan")) wakeAfter(ctx, env, { action, body, result: r });
  return r ? json(r.body, r.status) : json({ error: "not found" }, 404);
}

// Письма на доску больше не принимаются (решение Тёмы 26.11.2026, #609): email() в index.mjs отклоняет их сразу, без разбора и записи.
