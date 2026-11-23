// Канбан-доска страницы «Команда» (решение Тёмы 23.11.2026: «кан бан борд с тегом, кто ответственный, задачи двигаются,
// драг энд дроп, бэклог, в процессе, сделанные, кнопка в архив, задачи по приоритету, короткое описание и опционально длинное»).
// Данные — те же задачи доски (команда board, kind=task), никакого второго хранилища: колонка — это статус задачи, исполнитель —
// assignee, архив — архив доски. Чистая функция kanban() раскладывает задачи по колонкам и сортирует; рендер — серверный и работает
// без скриптов (кнопки — обычные формы). Перетаскивание, клавиши и обновление без перезагрузки — внешний файл public/admin/board.js:
// он ходит в те же адреса /admin/dashboard/<id>/status/<куда> с Accept: application/json, правила переходов проверяет воркер go.
import { esc, plural } from "./html.mjs";
import { NEXT, STATUS_NAMES, ARCHIVE_REASONS, refs } from "./board.mjs";
import { LEVELS, LEVEL_NAMES, STUCK_DAYS, dayIn, addDays } from "./team.mjs";

/** Колонки: статус задачи → колонка. «Ревью» — сделана исполнителем и ждёт приёма (done), «Сделано» — принята (approved).
 *  Отклонённая (rejected) возвращается в бэклог с пометкой «возврат»; drop — статус, в который переводит перетаскивание в колонку. */
export const COLUMNS = [
  { id: "backlog", name: "Бэклог", statuses: ["open", "rejected"], drop: "open" },
  { id: "doing", name: "В процессе", statuses: ["doing"], drop: "doing" },
  { id: "review", name: "Ревью", statuses: ["done"], drop: "done" },
  { id: "done", name: "Сделано", statuses: ["approved"], drop: "approved" },
];
export const DONE_DAYS = 14;
export const PRIORITY_NAMES = { 1: "срочно", 2: "на этой неделе", 3: "позже" };
/** Кнопки перехода на карточке: подмножество NEXT (машина переходов воркера), без «исключительных» (из открытой и из работы — в отклонённые). */
export const MOVES = { open: ["doing", "done"], rejected: ["open"], doing: ["open", "done"], done: ["approved", "rejected", "doing"], approved: ["open"] };
const MOVE_LABELS = { doing: "в процесс", done: "на ревью", approved: "принять", rejected: "отклонить", open: "в бэклог" };
const DROPS = COLUMNS.map((c) => c.drop);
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

/** Приоритет 1–3. У задач Тёме он задан уровнем (срочно · на неделе · когда-нибудь); у остальных — сроком проверки: просрочен или
 *  сегодня — 1, до недели — 2, дальше и без срока — 3. Отдельного поля приоритета на доске нет, считается при показе. */
export function priorityOf(n, today) {
  if (LEVELS.includes(n.level)) return { urgent: 1, week: 2, someday: 3 }[n.level];
  if (!n.due) return 3;
  if (n.due <= today) return 1;
  return n.due <= addDays(today, 7) ? 2 : 3;
}

const roleName = (roles, id) => (roles || []).find((r) => r.id === id)?.name || id || "";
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

/**
 * Задачи доски → колонки канбана. Только задачи (kind=task) вне архива. «Сделано» — принятые за последние DONE_DAYS дней (остальные
 * остаются на доске, но не показываются; bulk-архив заберёт и их). who — фильтр по исполнителю ('none' — без исполнителя).
 * Внутри колонки: приоритет, срок (без срока — в конец), номер; в «Сделано» — свежие сверху.
 */
export function kanban(tasks, { now = Date.now(), roles = [], who = "" } = {}) {
  const today = dayIn(now), doneSince = new Date(now - DONE_DAYS * 86_400_000).toISOString();
  const cols = COLUMNS.map((c) => ({ ...c, cards: [] }));
  const byStatus = (s) => cols.find((c) => c.statuses.includes(s));
  const people = new Map();
  let unassigned = 0, approvedAll = 0, hiddenDone = 0;
  for (const n of tasks || []) {
    if (n.kind !== "task" || n.archived) continue;
    const status = n.status || "open", col = byStatus(status);
    if (!col) continue;
    const who1 = resolveAssignee(n.assignee, roles);
    if (status === "approved") approvedAll++;
    else if (who1.id) people.set(who1.id, (people.get(who1.id) || 0) + 1);
    else unassigned++;
    if (who === "none" ? who1.id : who && who1.id !== who) continue;
    if (status === "approved" && String(n.updated_at || "") < doneSince) { hiddenDone++; continue; }
    const age = Math.max(0, Math.floor((now - Date.parse(n.updated_at || n.created_at)) / 86_400_000));
    col.cards.push({
      id: n.id, title: titleOf(n.text), details: detailsOf(n.text), status, column: col.id, priority: priorityOf(n, today),
      assignee: who1.id, assignee_name: who1.id ? roleName(roles, who1.id) : "", legacy: who1.legacy, level: LEVELS.includes(n.level) ? n.level : null,
      due: n.due || null, overdue: !!n.due && n.due < today && status !== "approved",
      expect: n.expect || null, metric: n.metric || null, estimate: n.estimate || null, returns: n.returns || 0, replies: n.replies || 0,
      human: !!n.human, author: n.author || "", age_days: age, stuck: status === "doing" && age >= STUCK_DAYS, updated_at: n.updated_at || n.created_at,
      allowed: (NEXT[status] || []).filter((to) => DROPS.includes(to) && !col.statuses.includes(to)),
    });
  }
  const byPlan = (a, b) => a.priority - b.priority || String(a.due || "9999").localeCompare(String(b.due || "9999")) || a.id - b.id;
  for (const c of cols) c.cards.sort(c.id === "done" ? (a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) : byPlan);
  const counts = Object.fromEntries(cols.map((c) => [c.id, c.cards.length]));
  counts.open = counts.backlog + counts.doing + counts.review;
  counts.overdue = cols.flatMap((c) => (c.id === "done" ? [] : c.cards)).filter((x) => x.overdue).length;
  const list = [...people].map(([id, count]) => ({ id, name: roleName(roles, id), count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
  return { today, who, columns: cols, people: list, unassigned, counts, approved_all: approvedAll, hidden_done: hiddenDone };
}

// ---------- рендер ----------

/** Переключатель видов страницы «Команда»: доска · таймлайн и штат · лента · архив. */
export const VIEWS = [["board", "Доска"], ["staff", "Таймлайн и штат"], ["feed", "Лента"], ["archive", "Архив"]];
export const viewsNav = (base, active) => `<nav class="views" aria-label="Виды страницы">${VIEWS.map(([id, name]) => `<a href="${base}${id === "board" ? "" : `?view=${id}`}"${id === active ? ' class="cur" aria-current="page"' : ""}>${name}</a>`).join("")}</nav>`;

const assignable = (roles, current) => (roles || []).filter((r) => (r.state !== "fired" && r.kind !== "human") || r.id === current);
const dueLabel = (c) => (c.due ? (c.overdue ? `<span class="down">срок ${esc(c.due)}</span>` : `срок ${esc(c.due)}`) : "");
const form = (action, inner, cls = "") => `<form method="post" action="${action}" data-kb${cls ? ` class="${cls}"` : ""}>${inner}</form>`;

function cardHtml(c, { base, roles }) {
  const to = `${base}/${c.id}`, back = "?back=board";
  const long = c.details || c.expect || c.metric || c.estimate;
  const plan = [c.expect ? `готово, когда: ${esc(c.expect)}` : "", c.metric ? `метрика: ${esc(c.metric)}` : "", c.estimate ? `оценка: ${esc(c.estimate)}` : ""].filter(Boolean);
  const who = c.assignee
    ? `<span class="who">→ ${esc(c.assignee_name)}</span>`
    : `<span class="who none"${c.legacy ? ` title="в задаче записано: ${esc(c.legacy)}"` : ""}>без исполнителя</span>`;
  // Воркер проверяет итоговый план после правки: у старых задач часто нет «готово, когда», срока, метрики и оценки — недостающее
  // просим здесь же, иначе исполнителя не назначить (работнику нужны все четыре, Тёме — только «готово, когда»)
  const missing = [
    c.expect ? "" : '<label class="grow">Готово, когда (обязательно)<input name="expect" maxlength="300" required placeholder="что увидит тот, кто проверяет"></label>',
    c.due ? "" : '<label>Срок (работнику)<input type="date" name="due"></label>',
    c.metric ? "" : '<label>Метрика (работнику)<input name="metric" maxlength="160" placeholder="метрика · база · цель"></label>',
    c.estimate ? "" : '<label>Оценка (работнику)<input name="estimate" maxlength="20" placeholder="2 прогона · 3 ч"></label>',
  ].join("");
  const reassign = `<details class="kb-who"><summary>${who}</summary>${form(`${to}/plan${back}`, `<label>Кому<select name="assignee" required>${c.assignee ? "" : '<option value="" selected disabled>выбери исполнителя</option>'}${assignable(roles, c.assignee).map((r) => `<option value="${esc(r.id)}"${r.id === c.assignee ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label>${missing}<button type="submit" class="light">${c.assignee ? "сменить" : "назначить"}</button>`, "kb-inline")}</details>`;
  // стрелка — по направлению колонок: вперёд или назад от колонки карточки; у «отклонить» колонки нет, у возврата отклонённой в той же колонке — тоже
  const at = COLUMNS.findIndex((x) => x.id === c.column);
  const arrow = (s) => { const i = COLUMNS.findIndex((x) => x.drop === s); return i < 0 || i === at ? ["", ""] : i < at ? ["← ", ""] : ["", " →"]; };
  const moves = MOVES[c.status].map((s) => { const [l, r] = arrow(s); return form(`${to}/status/${s}${back}`, `<button type="submit" class="kb-mv mv-${s}">${l}${MOVE_LABELS[s]}${r}</button>`); }).join("");
  const arch = `<details class="kb-arch"><summary>в архив</summary>${form(`${to}/archive${back}`, `<label>Причина<select name="reason">${ARCHIVE_REASONS.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label><input name="detail" maxlength="150" placeholder="пояснение, например → #73" aria-label="Пояснение к причине"><button type="submit" class="light">убрать в архив</button>`, "kb-inline")}</details>`;
  return `<li class="kb-card p${c.priority} st-${esc(c.status)}${c.overdue ? " late" : ""}" id="t${c.id}" data-id="${c.id}" data-status="${esc(c.status)}" data-to="${c.allowed.join(" ")}" draggable="true" tabindex="0" aria-label="#${c.id} ${esc(c.title)}">
<div class="kb-top"><span class="pri p${c.priority}" title="приоритет: ${PRIORITY_NAMES[c.priority]}">P${c.priority}</span><a class="kb-id" href="${to}">#${c.id}</a>${c.status === "rejected" ? '<span class="chip red">возврат</span>' : ""}${c.stuck ? `<span class="chip red" title="в работе без движения">застряла ${c.age_days} дн.</span>` : ""}${c.human ? '<span class="chip human">человек</span>' : ""}</div>
<h3 class="kb-title">${esc(c.title)}</h3>
${long ? `<details class="kb-long"><summary>подробнее</summary>${c.details ? `<div class="kb-detail">${refs(esc(c.details), base).replace(/\n/g, "<br>")}</div>` : ""}${plan.length ? `<div class="muted">${plan.join(" · ")}</div>` : ""}</details>` : ""}
<div class="kb-meta">${reassign}${c.due ? ` · ${dueLabel(c)}` : ""}${c.level ? ` · ${esc(LEVEL_NAMES[c.level])}` : ""}${c.returns ? ` · <span class="down">возвратов ${c.returns}</span>` : ""}${c.replies ? ` · <a href="${to}">ответов ${c.replies}</a>` : ""}</div>
<div class="kb-act">${moves}</div>${arch}</li>`;
}

/** Всё, что JS обновляет без перезагрузки (#kb): фильтр по исполнителю, колонки, строка состояния. */
export function kanbanInner({ k, base = "/admin/dashboard", roles = [] }) {
  const c = k.counts, keep = (who) => (who ? `${base}?who=${encodeURIComponent(who)}` : base);
  const bar = `<nav class="kb-bar" aria-label="Исполнитель">
<a href="${keep("")}"${!k.who ? ' class="cur" aria-current="true"' : ""}>все</a>${k.people.map((p) => `<a href="${keep(p.id)}"${k.who === p.id ? ' class="cur" aria-current="true"' : ""}>${esc(p.name)} <b>${p.count}</b></a>`).join("")}${k.unassigned ? `<a href="${keep("none")}" class="warn${k.who === "none" ? " cur" : ""}">без исполнителя <b>${k.unassigned}</b></a>` : ""}</nav>`;
  const cols = k.columns.map((col) => {
    const bulk = col.id === "done" && k.approved_all ? `<div class="kb-bulk">${form(`${base}/archive-done?back=board`, `<button type="submit" class="light">всё принятое в архив (${k.approved_all})</button>`)}${k.hidden_done ? `<span class="muted">ещё ${k.hidden_done} старше ${DONE_DAYS} дней — тоже уйдут</span>` : ""}</div>` : "";
    return `<section class="kb-col" data-col="${col.id}" data-drop="${col.drop}" aria-labelledby="h-${col.id}">
<h2 class="col-h" id="h-${col.id}"><span>${col.name}</span><b>${col.cards.length}</b></h2>${bulk}
<ul class="kb-list">${col.cards.map((x) => cardHtml(x, { base, roles })).join("") || '<li class="kb-empty muted">пусто</li>'}</ul></section>`;
  }).join("");
  const status = `<p class="kb-status muted" role="note">${c.open} ${plural(c.open, "задача", "задачи", "задач")} в работе · бэклог ${c.backlog} · в процессе ${c.doing} · ревью ${c.review} · сделано ${c.done}${c.overdue ? ` · <span class="down">просрочено ${c.overdue}</span>` : ""}${k.unassigned ? ` · <span class="down">без исполнителя ${k.unassigned}</span>` : ""}${k.who ? ` · фильтр: ${esc(k.who === "none" ? "без исполнителя" : roleName(roles, k.who))}` : ""}
<br>Приоритет: P1 срочно (у задач Тёме — уровень «срочно»; у остальных срок сегодня или просрочен) · P2 на этой неделе · P3 позже. Внутри колонки — по приоритету, потом по сроку. Перетаскивать можно мышью; клавиши: ↑ ↓ ← → выбор, Shift + ← → — в соседнюю колонку, Enter — открыть задачу.</p>`;
  return `${bar}<div class="kb-cols">${cols}</div>${status}`;
}

/** Форма новой задачи: коротко (обязательно) и подробно (необязательно); исполнитель обязателен всегда. Поля плана — те же, что у задач доски. */
export function newTaskForm({ base = "/admin/dashboard", roles = [] }) {
  const who = assignable(roles, null);
  return `<details class="card kb-new"><summary>+ Новая задача</summary>
<form method="post" action="${base}?back=board" class="write" data-kb data-reset>
<input type="hidden" name="kind" value="task">
<label>Коротко — заголовок карточки (обязательно)<input name="title" required minlength="3" maxlength="${BOARD_LIMIT}" placeholder="что сделать, одно действие"></label>
<label>Подробно — длинное описание (необязательно): зачем, метрика, как проверить<textarea name="details" rows="4" maxlength="3800" placeholder="ЗАЧЕМ: метрика · база · цель · проверка ДД.ММ"></textarea></label>
<div class="row"><label>Кому (обязательно)<select name="assignee" required><option value="" selected disabled>выбери исполнителя</option>${who.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join("")}</select></label>
<label>Срок проверки<input type="date" name="due"></label>
<label>Уровень (если Тёме)<select name="level"><option value="">—</option>${LEVELS.map((l) => `<option value="${l}">${LEVEL_NAMES[l]}</option>`).join("")}</select></label></div>
<details class="task-fields"><summary>Для работника: готово когда, метрика, оценка (обязательно работникам)</summary>
<label>Готово, когда<input name="expect" maxlength="300" placeholder="в «Версиях» появилась карточка NAS"></label>
<div class="row"><label>Метрика · база · цель<input name="metric" maxlength="160" placeholder="переходы из канала: 19 → 40 к 30.11"></label>
<label>Оценка<input name="estimate" maxlength="20" placeholder="2 прогона · 3 ч"></label></div></details>
<div class="act"><button type="submit">Поставить задачу</button><span class="muted">подпись — по роли; приоритет считается сам: уровень у задач Тёме, срок у остальных</span></div></form></details>`;
}

/** Страница-доска целиком (тело main). */
export function kanbanBody({ k, base = "/admin/dashboard", roles = [], error = "" }) {
  return `<h1>Команда</h1>${viewsNav(base, "board")}${error ? `<p class="msg">${esc(error)}</p>` : ""}${newTaskForm({ base, roles })}
<div id="kb-toast" class="kb-toast" role="status" aria-live="polite"></div>
<div id="kb" data-base="${base}">${kanbanInner({ k, base, roles })}</div>`;
}

/** Архив: задачи, убранные с доски, с причиной и кнопкой «вернуть». */
export function archiveBody({ tasks, base = "/admin/dashboard", roles = [], error = "" }) {
  const rows = (tasks || []).filter((n) => n.kind === "task" && n.archived);
  return `<h1>Команда</h1>${viewsNav(base, "archive")}${error ? `<p class="msg">${esc(error)}</p>` : ""}
<p class="muted">Задачи, убранные с доски. Из архива можно вернуть — задача встанет в тот же статус, в каком ушла. ${rows.length ? `Всего ${rows.length}.` : ""}</p>
${rows.map((n) => `<article class="card kb-arc" id="t${n.id}"><div class="note-head"><a href="${base}/${n.id}">#${n.id}</a> <b>${esc(titleOf(n.text))}</b> <span class="muted">· ${esc(STATUS_NAMES[n.status] || n.status || "")}${n.assignee ? ` · → ${esc(roleName(roles, n.assignee))}` : ""} · в архиве: ${refs(esc(n.archive_note || "без причины"), base)}${n.archived_by ? ` — ${esc(n.archived_by)}` : ""}</span></div>
${form(`${base}/${n.id}/unarchive?back=archive`, '<button type="submit" class="light">вернуть из архива</button>', "act")}</article>`).join("") || '<p class="muted card">В архиве пусто.</p>'}`;
}

export const KANBAN_CSS = `
.views{display:flex;flex-wrap:wrap;gap:4px 18px;margin:12px 0 4px;border-bottom:2px solid var(--ink)}.views a{font-weight:800;text-decoration:none;color:var(--body);padding:8px 0;border-bottom:4px solid transparent;margin-bottom:-2px}.views a.cur{color:var(--red);border-color:var(--red)}.views a:hover{color:var(--red)}
.kb-new summary{font-weight:800}.kb-new .row{display:grid;gap:10px;grid-template-columns:2fr 1fr 1.4fr}.kb-new label{display:grid;gap:4px;font-size:13px;color:var(--muted);margin:8px 0}
.kb-toast{min-height:0}.kb-toast .msg{margin:10px 0}.kb-toast .msg.bad{background:var(--red);color:#fff}
.kb-bar{display:flex;flex-wrap:wrap;gap:6px 8px;margin:12px 0}.kb-bar a{display:inline-flex;align-items:center;gap:6px;border:2px solid var(--ink);padding:5px 10px;font-size:13px;font-weight:800;text-decoration:none;color:var(--ink);min-height:36px}.kb-bar a b{color:var(--red)}.kb-bar a:hover{border-color:var(--red)}.kb-bar a.cur{background:var(--ink);color:#fff}.kb-bar a.cur b{color:#fff}.kb-bar a.warn{border-color:var(--red);color:var(--red)}.kb-bar a.warn.cur{background:var(--red);color:#fff}
.kb-cols{display:grid;gap:12px;grid-template-columns:repeat(4,minmax(0,1fr));align-items:start}
.kb-col{background:#EFE8DC;border:1px solid var(--slot);padding:10px;min-height:140px;min-width:0}.kb-col.over{outline:3px solid var(--red);outline-offset:-3px}.kb-col.nope{opacity:.5}
.col-h{display:flex;justify-content:space-between;align-items:center;margin:0 0 8px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink)}.col-h b{background:var(--ink);color:#fff;padding:1px 8px;font-size:12px}
.kb-list{list-style:none;margin:0;padding:0;min-height:40px}.kb-empty{padding:14px 4px;text-align:center}
.kb-card{background:var(--white);border:1px solid var(--slot);border-left:4px solid var(--ink);padding:10px 12px;margin:0 0 8px;cursor:grab;min-width:0}.kb-card:focus-visible{outline:3px solid var(--red);outline-offset:1px}.kb-card.drag{opacity:.4}
.kb-card.st-doing{border-left-color:#B26A00}.kb-card.st-done{border-left-color:#1F5FA8}.kb-card.st-approved{border-left-color:var(--good)}.kb-card.st-rejected,.kb-card.late{border-left-color:var(--red)}
.kb-top{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;font-size:12px}.kb-id{font-weight:800;text-decoration:none;color:var(--muted)}.kb-id:hover{color:var(--red)}
.pri{font-weight:800;font-size:11px;padding:1px 6px;color:#fff}.pri.p1{background:var(--red)}.pri.p2{background:#B26A00}.pri.p3{background:var(--muted)}.chip.red{color:var(--red);border-color:var(--red)}
.kb-title{margin:6px 0 4px;font-size:15px;line-height:1.35;color:var(--ink);overflow-wrap:anywhere}
.kb-long,.kb-who,.kb-arch{margin:4px 0}.kb-long summary,.kb-arch summary{font-size:13px;color:var(--muted);font-weight:700}.kb-detail{margin:6px 0;font-size:14px;overflow-wrap:anywhere}.kb-long .muted{margin:4px 0;overflow-wrap:anywhere}
.kb-who{display:inline-block}.kb-who summary{display:inline;font-weight:700}.who{color:var(--ink);border-bottom:1px dashed var(--muted)}.who.none{color:var(--red);border-color:var(--red)}
.kb-meta{font-size:13px;color:var(--muted);overflow-wrap:anywhere}.kb-meta .kb-who{display:inline}
.kb-act{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.kb-act form{display:inline}
.kb-mv{padding:6px 10px;font-size:12px;letter-spacing:.04em;min-height:32px}.kb-mv.mv-approved{background:var(--good)}.kb-mv.mv-rejected{background:transparent;color:var(--red);box-shadow:inset 0 0 0 2px var(--red)}.kb-mv.mv-rejected:hover{background:var(--red);color:#fff}.kb-mv.mv-open{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 2px var(--ink)}.kb-mv.mv-open:hover{background:var(--ink);color:#fff}
.kb-inline{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px}.kb-inline label{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--muted)}.kb-inline select,.kb-inline input{padding:4px 6px;font-size:14px;min-height:0;width:auto;flex:1 1 120px}.kb-inline label.grow{flex:1 1 100%}.kb-inline label.grow input{flex:1 1 auto}
.kb-bulk{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;margin:0 0 8px}.kb-status{margin:14px 0 0;line-height:1.6}.kb-arc{margin:10px 0}
@media(max-width:1000px){.kb-cols{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:760px){.kb-new .row{grid-template-columns:1fr}}
@media(max-width:600px){.kb-cols{grid-template-columns:1fr}.kb-card{cursor:auto}.kb-mv{min-height:44px;padding:10px 14px;font-size:13px}.kb-bar a{min-height:44px}.kb-long summary,.kb-arch summary,.kb-who summary{display:inline-flex;align-items:center;min-height:44px}.kb-inline select,.kb-inline input{font-size:16px;min-height:44px}.kb-inline button{min-height:44px}.views a{min-height:44px;display:inline-flex;align-items:center}}
`;
