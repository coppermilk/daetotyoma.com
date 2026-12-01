// Штат как граф (решение Тёмы 23.11.2026: «конструктор в стиле артефакта — граф от админа сверху вниз, можно добавлять элементы,
// открывать работников, менять токены, удалять, перенастраивать подчинение и структуру»; 24.11.2026: «бранчевать по отделам»,
// схема команды с пометкой агент/человек, без спорных слов «контролёр», «директор», «исполнитель» в интерфейсе).
// Вид «Штат» страницы «Команда»: от Тёмы вниз ветвится по отделам (они — данные базы, 24.11.2026: «полностью настраиваемые и
// конструируемые с админки»: «+ Отдел», карточка отдела, пустые отделы тоже видны), внутри отдела — дерево
// подчинения; у роли — состояние (в плане · пауза); чипы отделов и «в плане»
// сверху (фаз в админке нет — решение Тёмы 30.11.2026, №280: «мы уже всех наняли»; поле phase в базе и team_hire остаётся).
// Роль «в плане» приглушена и нанимается кнопкой в карточке (агенту — токен один раз). Разметка серверная и работает без
// скриптов: «роль» и «+» — ссылки (?view=staff&role=<id> и &add=<id>), карточка и форма встают под графом; с /admin/staff.js те же
// формы открываются окном, перетаскивание, токен и «отменить» идут без перезагрузки. Данные и правила — только команды реестра
// (team, team_hire, team_state, team_update, team_dept); дерево и права — shared/org.mjs, решает воркер go.
import { esc, when } from "./html.mjs";
import { wakeBlock } from "./wake.mjs";
import { EVENT_NAMES } from "../../shared/wake.mjs";
import { buildTree, bossOptions, defaultBoss, deptHead, hired, isLive, LIVE_MS, MODES, MODE_NAMES, MODE_SHORT, RIGHTS } from "../../shared/org.mjs";
import { roleNumbers } from "./team.mjs";
import { av, look } from "./tchip.mjs";

const alive = (r) => r.state !== "fired";
const isHuman = (r) => r.kind === "human" || r.kind === "owner";
const modeOf = (r) => r.mode || (isHuman(r) ? "human" : "agent");
const hasToken = (r) => !isHuman(r) && r.state !== "planned";
/** id роли — заметным чипом: по нему роль находят на доске, в задачах, в тегах «для-…» и в настройке будильника. */
const idChip = (r) => `<span class="og-id" title="id роли: по нему её находят на доске, в задачах и в тегах «для-…»">${esc(r.id)}</span>`;
const plural = (k, one, few, many) => { const m10 = k % 10, m100 = k % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many; };

const stateText = (r) => r.state === "planned" ? "в плане — ещё не нанята" : r.state === "paused" ? `пауза с ${when(r.paused_at)}${r.paused_by ? ` (${r.paused_by})` : ""}${r.pause_note ? `: ${r.pause_note}` : ""}`
  : r.state === "fired" ? "расстались" : "работает";
/** Кто делает: «А», «Ч», «А+Ч» — бейдж на узле и в карточке. */
/** «Кто делает» — бейдж только у не-агентов: в команде все агенты (24.11.2026), «А» на каждом узле было бы шумом. */
const modeBadge = (r) => (modeOf(r) === "agent" ? "" : `<span class="og-st mode m-${esc(modeOf(r))}" title="${esc(MODE_NAMES[modeOf(r)] || "")}">${esc(MODE_SHORT[modeOf(r)] || "")}</span>`);

// ---------- фильтры: отдел, «в плане» ----------

/** Фильтры вида «Штат» из адреса: dept (id отдела или пусто), planned ("0" — скрыть роли в плане). */
export function staffFilters(params, departments = []) {
  const dept = String(params?.get?.("dept") || "");
  return { dept: (departments || []).some((d) => d.id === dept) || dept === "none" ? dept : "", planned: params?.get?.("planned") !== "0" };
}
const staffHref = (base, f, patch = {}) => {
  const q = new URLSearchParams({ view: "staff" });
  const v = { ...f, ...patch };
  if (v.dept) q.set("dept", v.dept);
  if (!v.planned) q.set("planned", "0");
  return `${base}?${q.toString().replace(/&/g, "&amp;")}`;
};
/** Роль проходит фильтр «в плане»; владелец — всегда. */
const passes = (r, f) => r.kind === "owner" || f.planned || r.state !== "planned";

function filterBar(roles, base, f, departments = []) {
  const live = roles.filter(alive);
  const count = (id) => live.filter((r) => r.kind !== "owner" && (id === "none" ? !r.dept : r.dept === id)).length;
  const chip = (label, patch, cur, n) => `<a class="kb-f${cur ? " cur" : ""}" href="${staffHref(base, f, patch)}"${cur ? ' aria-current="true"' : ""}>${esc(label)}${n != null ? ` <span class="n">${n}</span>` : ""}</a>`;
  const depts = [chip("Все отделы", { dept: "" }, !f.dept, live.length - 1), ...(departments || []).map((d) => chip(d.name, { dept: d.id }, f.dept === d.id, count(d.id))), ...(count("none") ? [chip("Без отдела", { dept: "none" }, f.dept === "none", count("none"))] : [])];
  const plan = chip(f.planned ? "скрыть «в плане»" : "показать «в плане»", { planned: !f.planned }, !f.planned);
  return `<div class="kb-bar og-bar"><div class="kb-people" role="group" aria-label="Отделы">${depts.join("")}</div><div class="kb-people" role="group" aria-label="Роли в плане">${plan}</div></div>`;
}

// ---------- граф ----------

function nodeHtml(r, { base, parent }) {
  const flags = [
    modeBadge(r),
    r.state === "planned" ? '<span class="og-st plan">в плане</span>' : "",
    r.state === "paused" ? '<span class="og-st bad">пауза</span>' : "",
    hasToken(r) && !r.has_token ? '<span class="og-st bad">без токена</span>' : "",
    // место в рейтинге (№346): число с доски за 30 дней, подробности — в карточке роли
    r.rating ? `<span class="og-st og-rank${r.rating.place === 1 ? " top" : ""}" title="рейтинг за 30 дней: ${r.rating.place}-е место из ${r.rating.of}, балл ${r.rating.score}">место ${r.rating.place} из ${r.rating.of}</span>` : "",
    // «очередь N» — ссылка на доску с фильтром по этому исполнителю (?who=, как у чипов «Загрузка агентов»)
    (r.stats?.queue || 0) > 0 ? `<a class="og-st og-queue" href="${base}?who=${encodeURIComponent(r.id)}" draggable="false" title="задач в очереди — открыть на доске только его задачи">очередь ${r.stats.queue}</a>` : "",
  ].join("");
  const root = r.kind === "owner";
  const sub = "";
  // «На связи» — зелёная точка на аватарке (одна на всех экранах): роль входила на сайт по токену за последние 5 минут (shared/org.mjs, isLive)
  const l = look(r), live = l.live;
  const seen = live ? ` · на связи: ${r.kind === "owner" ? "в админке с" : "вход по токену в"} ${esc(when(r.last_seen_at, { hour: "2-digit", minute: "2-digit" }))}` : "";
  return `<div class="og-node k-${esc(r.kind)} st-${esc(r.state)}${live ? " live" : ""}" id="r-${esc(r.id)}" data-id="${esc(r.id)}" data-boss="${esc(parent || "")}" data-kind="${esc(r.kind)}" data-dept="${esc(r.dept || "")}"${root ? "" : ' draggable="true"'}>
<a class="og-open" href="${base}?view=staff&amp;role=${encodeURIComponent(r.id)}#og-panel" draggable="false" title="Открыть карточку: ${esc(r.name)}${seen}">${av(l, "md")}<span class="og-name">${esc(r.name)}</span>${live ? '<span class="sr-only"> (на связи)</span>' : ""}</a>
${sub ? `<span class="og-who">${sub}</span>` : ""}<span class="og-sub">${idChip(r)}${flags}</span>
${r.kind === "human" ? "" : `<a class="og-add" href="${base}?view=staff&amp;add=${encodeURIComponent(r.id)}#og-panel" draggable="false" title="Добавить роль под этой" aria-label="Добавить роль под: ${esc(r.name)}">+</a>`}</div>`;
}

/** Дерево от Тёмы вниз: под Тёмой ceo (.og-hub), под ним ветви — отделы: подчинённые собраны по отделам в блоки .og-dept (заголовок, нанято / в плане),
 *  внутри — обычное дерево подчинения. Группировка только здесь: buildTree и его правила не меняются. Фильтры режут роли до дерева;
 *  подчинённые скрытых ролей тогда поднимаются к корню (их отдел всё равно свой). */
function graphHtml(roles, base, f = { dept: "", planned: true }, departments = []) {
  const shown = roles.filter((r) => passes(r, f) && (!f.dept || r.kind === "owner" || (f.dept === "none" ? !r.dept : r.dept === f.dept)));
  const tree = buildTree(shown);
  if (!tree.root) return '<p class="kb-empty">В штате никого нет.</p>';
  const branch = (r) => {
    const kids = tree.kids.get(r.id) || [];
    return `<li>${nodeHtml(r, { base, parent: tree.parent.get(r.id) })}${kids.length ? `<ul>${kids.map(branch).join("")}</ul>` : ""}</li>`;
  };
  const top = tree.kids.get(tree.root.id) || [];
  const known = departments || [];
  // отделы — все из базы, и пустые тоже (их только что завели — их видно, в них можно добавить роль); «Без отдела» — только если есть кто
  const groupsOf = (items, withEmpty) => [...known.map((d) => ({ ...d, items: items.filter((r) => r.dept === d.id) })), { id: "none", name: "Без отдела", note: "", items: items.filter((r) => !r.dept || !known.some((d) => d.id === r.dept)) }].filter((g) => g.items.length || (withEmpty && g.id !== "none" && (!f.dept || f.dept === g.id)));
  const all = shown.filter(alive);
  const deptBlock = (g) => {
    const mine = all.filter((r) => r.kind !== "owner" && (g.id === "none" ? !r.dept : r.dept === g.id));
    const planned = mine.filter((r) => r.state === "planned").length, done = mine.length - planned;
    const open = !f.dept || f.dept === g.id;
    const tools = g.id === "none" ? "" : `<span class="og-dtools"><a class="og-dlink og-dplus" href="${base}?view=staff&amp;add=${esc(addUnder(roles, g.id))}&amp;in=${esc(g.id)}#og-panel" title="Добавить роль в отдел «${esc(g.name)}»">+ роль</a><a class="og-dlink og-dedit" href="${base}?view=staff&amp;deptcard=${esc(g.id)}#og-panel" title="Отдел «${esc(g.name)}»: название, пояснение, порядок, убрать">править</a></span>`;
    return `<li class="og-dept" data-dept="${esc(g.id)}"><details class="og-dbox"${open ? " open" : ""}><summary class="og-dh"><b>${esc(g.name)}</b>${g.note ? ` <small>${esc(g.note)}</small>` : ""} <span class="og-dn">${done ? `нанято ${done}` : ""}${done && planned ? " · " : ""}${planned ? `в плане ${planned}` : ""}${mine.length ? "" : "пусто"}</span>${tools}</summary>${g.items.length ? `<ul>${g.items.map(branch).join("")}</ul>` : ""}</details></li>`;
  };
  const depts = (items) => { const groups = groupsOf(items, true); return groups.length ? `<ul class="og-depts">${groups.map(deptBlock).join("")}</ul>` : ""; };
  // правило 24.11.2026: Тёме подчиняется только ceo — отделы ветвятся под ним; что ещё висит на Тёме (почта, роли до переноса) — по отделам рядом
  const hub = top.find((r) => r.kind === "ceo");
  const hubLi = hub ? `<li class="og-hub">${nodeHtml(hub, { base, parent: tree.root.id })}${depts(tree.kids.get(hub.id) || [])}</li>` : "";
  const rest = groupsOf(top.filter((r) => r !== hub), !hub); // без ceo отделы ветвятся прямо от Тёмы
  return `<div class="og-scroll"><ul class="og-tree" aria-label="Штат: отделы и кто кому подчиняется"><li>${nodeHtml(tree.root, { base, parent: null })}${hubLi || rest.length ? `<ul class="og-depts">${hubLi}${rest.map(deptBlock).join("")}</ul>` : ""}</li></ul></div>`;
}

function statusLine(roles) {
  const live = roles.filter(alive), staff = live.filter((r) => r.kind !== "owner");
  const planned = staff.filter((r) => r.state === "planned").length, hiredN = staff.length - planned;
  const agents = staff.filter((r) => modeOf(r) !== "human").length, humans = staff.length - agents;
  const paused = live.filter((r) => r.state === "paused").length, noToken = live.filter((r) => hasToken(r) && !r.has_token).length;
  const fired = roles.length - live.length;
  return `<p class="kb-status" role="note">&gt; нанято <b>${hiredN}</b> · в плане <b>${planned}</b> · агентов ${agents}, людей ${humans} · ${paused ? `<span class="bad">${paused} на паузе</span>` : "пауз нет"}${noToken ? ` · <span class="bad">без токена: ${noToken}</span>` : ""} · расстались: <b>${fired}</b></p>`;
}

function firedList(roles) {
  const fired = roles.filter((r) => !alive(r));
  if (!fired.length) return "";
  return `<details class="og-fired"><summary>Расстались · ${fired.length}</summary><ul>${fired.map((r) => `<li><b>${esc(r.name)}</b> <span class="muted">· ${esc(MODE_NAMES[modeOf(r)] || "")}${r.dept ? ` · ${esc(r.dept_name || r.dept)}` : ""} · ${idChip(r)}${r.pause_note ? ` · ${esc(r.pause_note)}` : ""}</span></li>`).join("")}</ul></details>`;
}

/** Под кого встаёт новая роль отдела: его руководитель, иначе ceo, иначе Тёма (то же правило, что defaultBoss). */
const addUnder = (roles, dept) => deptHead(roles, dept)?.id || defaultBoss(roles, { kind: "worker", dept });

/** То, что скрипт подменяет при обновлении (#og): строка состояния, чипы, граф, подсказка, расставшиеся. */
export function orgInner(roles, base = "/admin/dashboard", f = { dept: "", planned: true }, departments = []) {
  return `${statusLine(roles)}${filterBar(roles, base, f, departments)}${graphHtml(roles, base, f, departments)}
<p class="kb-hint">Ветви — отделы, у каждого один руководитель, он под ceo, остальные роли отдела — под ним · все роли — агенты, Ч — человек без токена · приглушённые — в плане, нанимаются из карточки · перетащи роль на другую — станет её подчинённой · зелёная точка в углу — роль на связи (входила по токену за последние 5 минут) · «+» — добавить роль под этой · отдел: «+ роль» и «править» в его шапке, новый — «+ Отдел»</p>${firedList(roles)}`;
}

// ---------- карточка роли и найм ----------

const fld = (label, inner, note = "") => `<label class="kb-fld"><span>${label}</span>${inner}${note ? `<small>${note}</small>` : ""}</label>`;
const select = (name, options, current) => `<select name="${name}">${options.map(([v, label]) => `<option value="${esc(v)}"${String(v) === String(current ?? "") ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
const check = (name, label, on, note = "") => `<label class="kb-chk"><input type="checkbox" name="${name}" value="1"${on ? " checked" : ""}> <span>${label}</span>${note ? `<small>${note}</small>` : ""}</label>`;
const post = (action, inner, { confirm = "", cls = "" } = {}) => `<form method="post" action="${action}" data-og${confirm ? ` data-confirm="${esc(confirm)}"` : ""}${cls ? ` class="${cls}"` : ""}>${inner}</form>`;
const panelWrap = (inner, mode) => `<section id="og-panel" class="og-panel card" data-mode="${mode}">${inner}</section>`;
const deptOptions = (departments = []) => [["", "— без отдела —"], ...(departments || []).map((d) => [d.id, d.name])];
const modeOptions = MODES.map((m) => [m, `${MODE_NAMES[m]} (${MODE_SHORT[m]})`]);
/** Права словами: кому можно ставить задачи и кто принимает — вместо ярлыков вида. */
const rightsLine = (r) => esc(RIGHTS[r.kind] || "");

/** Общие поля карточки: отдел, кто делает, права галочками. Зона, метрика, расписание и метод — в брифе роли (briefBlock; решение 28.11.2026). */
function roleFields(r = {}, { editing = false, departments = [] } = {}) {
  const mode = modeOf(r.kind ? r : { ...r, kind: "worker" });
  const fixedKind = r.kind === "ceo" || r.kind === "owner";
  return `<div class="kb-two">${fld("Отдел", select("dept", deptOptions(departments), r.dept || ""))}${fld("Кто делает", select("mode", modeOptions, mode), "человек — без токена, задачи ему ставят")}</div>
${fixedKind ? `<p class="muted">Права: ${rightsLine(r)}</p>` : `<div class="og-rights">${check("leads", "руководитель отдела: ставит задачи ролям отдела и принимает их работу (у отдела он один)", r.kind === "lead")}${check("controls", "независимая проверка: задач от ceo и руководителей не берёт, на паузу ставит только Тёма", r.kind === "controller")}${check("service", "служебная учётка без ИИ (бот, скрипт): читает доску, пишет только вопрос, отчёт или заметку; задач, очереди, будильника и брифа нет", r.kind === "service")}</div>`}`;
}

export function hirePanel({ roles, base, boss = "", dept = "", departments = [] }) {
  const near = roles.find((r) => r.id === boss); // «+» нажали на этой роли: новая — в её отдел, под руководителя отдела
  const into = (departments || []).some((d) => d.id === dept) ? dept : near?.dept || null; // «+ роль» в шапке отдела (&in=<id>) — в этот отдел
  const opts = bossOptions(roles, null, { kind: "worker", dept: into }).filter((r) => r.kind === "owner" || r.kind === "ceo" || r.kind === "lead");
  const fallback = defaultBoss(roles, { kind: "worker", dept: into }); // руководитель отдела, ceo, Тёма
  const sel = opts.some((r) => r.id === boss) ? boss : opts.some((r) => r.id === fallback) ? fallback : opts[0]?.id || "";
  const head = roles.find((r) => r.id === sel);
  return panelWrap(`<h2 class="og-ph">Новая роль${head ? ` под «${esc(head.name)}»` : ""}</h2>
${post(`${base}/hire`, `<div class="kb-two">${fld("id (латиница, дефис)", '<input name="id" required pattern="[a-z][a-z0-9_\\-]{1,31}" maxlength="32" placeholder="seo" autocapitalize="off" autocomplete="off" spellcheck="false">')}${fld("Название роли", '<input name="name" required minlength="2" maxlength="60" placeholder="Сеошник">', "так роль подписывается на доске")}</div>
${fld("Подчиняется", select("reports_to", opts.map((r) => [r.id, r.name]), sel))}
${roleFields({ dept: into || head?.dept || "", kind: "worker", mode: "agent" }, { departments })}
<div class="kb-fld"><span>Когда</span>${check("planned", "пока в план: без токена, нанять позже из карточки", false)}</div>
<p class="kb-err" role="alert"></p>
<div class="kb-mbtns"><a class="kb-btn" href="${base}?view=staff" data-close>Закрыть</a><button class="kb-save" type="submit">Добавить роль</button></div>
<p class="muted">Агенту токен покажется один раз; дальше — запланированная задача с готовым промптом. Человеку токен не нужен.</p>`)}`, "hire");
}

/** Карточка отдела (&deptcard=<id>) или новый отдел (&deptnew=1): название, пояснение, порядок, «+ роль в отдел», убрать пустой.
 *  Отдел — только данные базы (team_dept); id не меняется — по нему роли знают свой отдел. */
export function deptPanel({ roles, base, departments = [], id = "" }) {
  const close = `<a class="kb-btn" href="${base}?view=staff" data-close>Закрыть</a>`;
  if (!id) {
    return panelWrap(`<h2 class="og-ph">Новый отдел</h2>
${post(`${base}/dept`, `<div class="kb-two">${fld("id (латиница, дефис)", '<input name="id" required pattern="[a-z][a-z0-9_\\-]{1,31}" maxlength="32" placeholder="sales" autocapitalize="off" autocomplete="off" spellcheck="false">', "не меняется: по нему роли знают свой отдел")}${fld("Название", '<input name="name" required minlength="2" maxlength="40" placeholder="Продажи">')}</div>
${fld("Пояснение", '<input name="note" maxlength="120" placeholder="что делает отдел">')}
<p class="kb-err" role="alert"></p><div class="kb-mbtns">${close}<button type="submit" class="kb-save">Завести отдел</button></div>`)}
<p class="muted">Потом — «+ роль» в шапке отдела: первую роль с правом «руководитель отдела» удобно завести первой, остальные встанут под неё.</p>`, "dept");
  }
  const d = (departments || []).find((x) => x.id === id);
  if (!d) return panelWrap(`<h2 class="og-ph">Нет такого отдела</h2><p class="muted">«${esc(id)}» среди отделов нет.</p><div class="kb-mbtns">${close}</div>`, "dept");
  const live = roles.filter((r) => alive(r) && r.dept === d.id), head = deptHead(roles, d.id);
  const who = live.length ? `${live.length} ${plural(live.length, "роль", "роли", "ролей")}${head ? ` · руководитель: ${esc(head.name)}` : " · руководителя нет"}` : "пусто";
  const remove = live.length
    ? `<p class="muted">Убрать можно только пустой отдел: сначала переведите роли (${live.map((r) => esc(r.name)).join(", ")}) в другой отдел — поле «Отдел» в карточке роли.</p>`
    : post(`${base}/dept/${esc(d.id)}/remove`, '<button type="submit" class="kb-btn danger">убрать отдел</button>', { confirm: `Убрать отдел «${d.name}»? Ролей в нём нет, задачи доски не меняются.` });
  return panelWrap(`<h2 class="og-ph">Отдел «${esc(d.name)}» <span class="og-id">${esc(d.id)}</span></h2><p class="muted og-pm">${who}</p>
${post(`${base}/dept/${esc(d.id)}/update`, `<div class="kb-two">${fld("Название", `<input name="name" required minlength="2" maxlength="40" value="${esc(d.name)}">`)}${fld("Порядок", `<input name="sort" type="number" value="${esc(String(d.sort ?? 0))}">`, "меньше — выше в графе и в чипах")}</div>
${fld("Пояснение", `<input name="note" maxlength="120" value="${esc(d.note || "")}" placeholder="что делает отдел">`)}
<p class="kb-err" role="alert"></p><div class="kb-mbtns"><button type="submit" class="kb-save">Сохранить отдел</button></div>`)}
<h3>Состав</h3><p class="muted">${live.length ? live.map((r) => esc(r.name)).join(" · ") : "ролей нет"}</p>
${remove}
<div class="kb-mbtns">${close}<a class="kb-btn" href="${base}?view=staff&amp;add=${esc(addUnder(roles, d.id))}&amp;in=${esc(d.id)}#og-panel" data-add>+ роль в отдел</a></div>`, "dept");
}

// ---------- как работает роль (#663): памятка, запуски, неделя, следующий catchup, найм ----------

const vt = (iso) => when(iso, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const bytes = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
const kb = (n) => `${(n / 1024).toFixed(1).replace(".", ",")} КБ`;
const fmt1 = (x) => String(x).replace(".", ",");
const evName = (e) => esc(EVENT_NAMES[e.event] || e.event || "—");
const evAddr = (e, base) => (e.no ? ` <a href="${base}/task/${e.no}">№${e.no}</a>` : e.id ? ` <a href="${base}/${e.id}">#${e.id}</a>` : "");

/** Блоки карточки роли о том, как она работает. work — { catchup, runs, errors } из команд catchup и runs (null — не запрашивали). */
export function workBlocks(r, work, { base, roles = [], now = Date.now() } = {}) {
  if (!work) return "";
  const cu = work.catchup, rn = work.runs;
  const lastRun = rn?.last_run_at || null;
  const memo = cu?.memo || null;
  const stale = memo && lastRun && Date.parse(memo.updated_at) < Date.parse(lastRun);
  const memoHtml = !cu ? '<p class="muted">Памятка не получена.</p>'
    : memo ? `<p class="muted og-pm">обновлена ${esc(vt(memo.updated_at))}${stale ? ` · <span class="og-st bad">не обновлена после запуска ${esc(vt(lastRun))}</span>` : ""}</p><div class="og-memo">${esc(memo.text)}</div>`
    : `<p class="muted">Памятки нет${lastRun ? ` · <span class="og-st bad">не обновлена: последний запуск ${esc(vt(lastRun))}</span>` : ""}. Роль пишет её командой memo в конце запуска.</p>`;
  const runsHtml = !rn ? '<p class="muted">Запуски не получены.</p>'
    : rn.runs.length ? `<ul class="og-runs">${rn.runs.map((x) => `<li class="${x.actions ? "" : "empty"}"><span class="og-rt">${esc(vt(x.at))}</span><span class="og-ra">${x.actions ? `${x.actions} ${plural(x.actions, "действие", "действия", "действий")}` : "пустой запуск"}${x.double ? ' · <span class="og-st bad">двойной</span>' : ""}</span><span class="og-re">${x.events.map((e) => `${evName(e)}${evAddr(e, base)}`).join(" · ")}</span></li>`).join("")}</ul>${rn.more ? `<p class="muted">и ещё ${rn.more} за ${rn.days} дн.</p>` : ""}`
    : `<p class="muted">За ${rn.days} дн. будильник роль не запускал.</p>`;
  const w = rn?.week;
  const weekHtml = w ? `<div class="og-kpis"><span><b>${w.runs}</b> запусков</span><span><b>${w.actions}</b> действий</span><span><b>${w.per_run == null ? "—" : fmt1(w.per_run)}</b> на запуск</span><span${w.doubles ? ' class="bad"' : ""}><b>${w.doubles}</b> двойных</span><span${w.empty ? ' class="warn"' : ""}><b>${w.empty}</b> пустых</span></div><p class="muted og-pm">запуск — удачный сигнал будильника, действия — заметки и голоса роли (как в «Табель» → «Время»); двойной — второй запуск раньше чем через ${Math.round((rn.double_ms || 0) / 60000)} мин</p>` : '<p class="muted">Нет данных.</p>';
  const cuHtml = cu ? `<details class="og-next"><summary>ответ catchup: ${kb(bytes(cu))} · очередь ${cu.counts.queue}, на приёмку ${cu.counts.review}, ответов ${cu.counts.replies}, событий ${cu.counts.events} · с ${esc(vt(cu.since))}</summary><pre class="og-json">${esc(JSON.stringify(cu, null, 1))}</pre></details>` : '<p class="muted">Ответ catchup не получен.</p>';
  // найм агентом (№150): кто нанял, обоснование и день проверки МЕТРИКИ — считает воркер (runs.mjs → hire)
  const h = rn?.hire, hirer = h ? roles.find((x) => x.id === h.by) : null;
  const hireHtml = h?.by_agent
    ? `<p>Наняла роль ${esc(hirer?.name || h.by)} ${esc(vt(h.at))}${h.note ? ` · обоснование <a href="${base}/${h.note}">#${h.note}</a>` : ""} · проверка МЕТРИКИ ${esc(when(h.check_at, { day: "2-digit", month: "2-digit", year: "numeric" }))}${Date.parse(h.check_at) < now ? " (срок прошёл)" : ""}</p>`
    : "";
  const err = (work.errors || []).filter(Boolean);
  return `${err.length ? `<p class="msg">${err.map(esc).join(" · ")}</p>` : ""}<h3>Памятка роли</h3>${memoHtml}
<h3>Последние запуски</h3>${runsHtml}
<h3>За ${rn?.days || 7} дней</h3>${weekHtml}
<h3>Что роль увидит в следующем запуске</h3>${cuHtml}${hireHtml ? `<h3>Найм агентом</h3>${hireHtml}` : ""}`;
}

/**
 * Подключения OAuth карточки (команда oauth_grants для этой роли; у Тёмы — его владельческие): приложение (имя — со слов приложения),
 * хост возврата, когда подключено и последний вход, «отключить» (oauth_revoke). grants === null — список не получен.
 */
export function oauthBlock({ grants, id, base }) {
  const hint = id === "admin"
    ? "Приложение подключается к MCP сайта (адрес /mcp) и на экране входа выбирает «я сам»: все команды, включая найм и удаление ссылок. Смена пароля админки гасит все такие подключения."
    : "Приложение подключается к MCP сайта (адрес /mcp) и на экране входа выбирает эту роль: её права и её подпись на доске. «Новый токен» роли подключения не трогает, «расстаться» — гасит.";
  if (grants == null) return `<h3>Подключения OAuth</h3><p class="muted">Список не получен (воркер go не ответил).</p>`;
  const live = grants.filter((g) => g.live), old = grants.filter((g) => !g.live);
  const item = (g) => `<li class="og-oa${g.live ? "" : " off"}"><b>${esc(g.client_name)}</b> · ${esc(g.redirect_host)}<br><span class="muted">подключено ${esc(when(g.created_at))}${g.last_used_at ? ` · вход ${esc(when(g.last_used_at))}` : ""}${g.live ? "" : g.revoked_at ? ` · отключено ${esc(when(g.revoked_at))}` : " · истекло"}</span>${g.live ? post(`${base}/team/${esc(id)}/oauth/${esc(g.id)}/revoke`, '<button type="submit" class="kb-btn danger">отключить</button>', { confirm: `Отключить «${g.client_name}»: приложению придётся войти заново паролем админки.` }) : ""}</li>`;
  return `<h3>Подключения OAuth</h3>${live.length ? `<ul class="og-oal">${live.map(item).join("")}</ul>` : `<p class="muted">Живых подключений нет. ${esc(hint)}</p>`}${old.length ? `<details class="og-next"><summary>отключённые и истёкшие за 30 дней: ${old.length}</summary><ul class="og-oal">${old.map(item).join("")}</ul></details>` : ""}`;
}

/** Скиллы роли (команда team_skills; решение Тёмы 28.11.2026 «точно не в коде»): галочки по скиллам ролей из skills/ репозитория —
 *  какие роль видит и читает в начале запуска; кто и когда назначил последним. Форма уходит на POST /team/<id>/skills. */
function skillsBlock(r, pool, base) {
  const mine = Array.isArray(r.skills) ? r.skills : [];
  const by = r.skills_at ? `<p class="muted">Назначил: ${esc(r.skills_by || "—")}, ${esc(when(r.skills_at))}.</p>` : "";
  if (!pool.length) return `<h3>Скиллы</h3><p class="muted">Скиллов ролей в сборке нет (папка skills/ репозитория).</p>`;
  const boxes = pool.map((name) => check(`skill_${name}`, esc(name), mine.includes(name))).join("");
  return `<h3>Скиллы</h3><p class="muted">Доктрины из папки skills/ репозитория: роль видит только отмеченные и читает их в начале запуска. Назначают Тёма и ceo (руководителям и работникам); текст скилла меняется только PR.</p>${by}
${post(`${base}/team/${esc(r.id)}/skills`, `<div class="og-rights">${boxes}</div><p class="kb-err" role="alert"></p><div class="kb-mbtns"><button class="kb-save" type="submit">Сохранить скиллы</button></div>`)}`;
}

/** Бриф роли (решение Тёмы 28.11.2026: инструкция рутины у всех ролей одна, своё роль берёт из брифа в catchup): зона, метрика,
 *  расписание и особые правила текстом; правит только Тёма (команда team_brief), прежние версии — ниже под «Прежние версии».
 *  brief — { brief, history } из команды role_brief (null — не получено). Форма уходит на POST /team/<id>/brief. */
function briefBlock(r, data, base) {
  const cur = data?.brief || null, hist = data?.history || [];
  const meta = cur?.at ? `<p class="muted">${[...String(cur.text)].length} знаков · ${esc(cur.by || "—")}, ${esc(when(cur.at))}. Роль получает его в catchup каждого запуска.</p>`
    : `<p class="muted">Брифа нет: роль работает только по задачам доски и просит бриф задачей Тёме.</p>`;
  const form = post(`${base}/team/${esc(r.id)}/brief`, `<textarea name="text" rows="14" maxlength="12000" spellcheck="true" aria-label="Бриф роли ${esc(r.name)}" placeholder="ЗОНА — делаешь сам: …&#10;МЕТРИКА: …&#10;РАСПИСАНИЕ: …">${esc(cur?.text || "")}</textarea><p class="kb-err" role="alert"></p><div class="kb-mbtns"><button class="kb-save" type="submit">Сохранить бриф</button></div>`);
  const old = hist.length ? `<details class="og-bh"><summary>Прежние версии (${hist.length})</summary><ol class="og-oal">${hist.map((h) => `<li class="og-oa"><b>${esc(when(h.at))}</b> · ${esc(h.by || "—")} · ${h.chars} знаков<pre class="og-bt">${esc(h.text)}</pre></li>`).join("")}</ol></details>` : "";
  return `<h3>Бриф роли</h3><p class="muted">Зона, метрика, расписание и особые правила — то, чем роль отличается от других; общие правила — в инструкции рутины и регламенте. Правит только Тёма, Стратег предлагает правку задачей.</p>${data === null ? '<p class="msg">Бриф не получен — обновите страницу.</p>' : `${meta}${form}${old}`}`;
}

export function rolePanel({ t, roles, base, id, wake = null, work = null, oauth = undefined }) {
  const departments = t?.departments || [];
  const r = roles.find((x) => x.id === id);
  if (!r) return panelWrap(`<h2 class="og-ph">Нет такой роли</h2><p class="muted">«${esc(id)}» в штате не найдена.</p><div class="kb-mbtns"><a class="kb-btn" href="${base}?view=staff" data-close>Закрыть</a></div>`, "role");
  const tree = buildTree(roles), boss = roles.find((x) => x.id === tree.parent.get(r.id));
  const kids = (tree.kids.get(r.id) || []).length;
  const meta = [MODE_NAMES[modeOf(r)], r.dept ? (departments.find((d) => d.id === r.dept)?.name || r.dept_name || r.dept) : "", stateText(r), boss ? `подчиняется: ${boss.name}` : "", kids ? `подчинённых: ${kids}` : ""].filter(Boolean).map(esc).join(" · ");
  const head = `<h2 class="og-ph">${av(look(r), "lg")}${esc(r.name)}${modeBadge(r)}${idChip(r)}</h2><p class="muted og-pm">${meta}</p>${RIGHTS[r.kind] ? `<p class="muted og-pm">Права: ${rightsLine(r)}</p>` : ""}`;
  const nums = roleNumbers(r, t?.days ?? 30);
  const close = `<a class="kb-btn" href="${base}?view=staff" data-close>Закрыть</a>`;
  const addBtn = r.kind !== "human" && hired(r) ? `<a class="kb-btn" href="${base}?view=staff&amp;add=${encodeURIComponent(r.id)}#og-panel" data-add>+ роль под этой</a>` : "";
  if (r.kind === "owner") {
    return panelWrap(`${head}<p class="muted">Тёма — вершина штата: его не переносят, не ставят на паузу и не увольняют. Токена нет — вход по паролю админки.</p>${oauth === undefined ? "" : oauthBlock({ grants: oauth, id: r.id, base })}<div class="kb-mbtns">${close}${addBtn}</div>`, "role");
  }
  if (!alive(r)) {
    return panelWrap(`${head}${r.pause_note ? `<p class="og-zone">${esc(r.pause_note)}</p>` : ""}<p class="muted">С ролью расстались, токен погашен. Чтобы вернуть человека или агента, добавьте роль заново с новым id.</p><div class="kb-mbtns">${close}</div>`, "role");
  }
  const opts = bossOptions(roles, r.id).map((x) => [x.id, x.name]);
  const cur = tree.parent.get(r.id) || "";
  if (cur && !opts.some(([v]) => v === cur)) { const b = roles.find((x) => x.id === cur); if (b) opts.unshift([b.id, `${b.name} (как сейчас)`]); }
  const edit = post(`${base}/team/${esc(r.id)}/update`, `${fld("Название роли", `<input name="name" required minlength="2" maxlength="60" value="${esc(r.name)}">`)}
${fld("Подчиняется", select("reports_to", opts, cur), "круга не бывает; подчинённые роли идут вместе с ней")}
${roleFields(r, { editing: true, departments })}
<p class="kb-err" role="alert"></p><div class="kb-mbtns"><button class="kb-save" type="submit">Сохранить карточку</button></div>`);
  // в плане: главная кнопка — нанять (сразу «работает»: агенту — токен, человеку — без токена)
  const hireBox = r.state === "planned"
    ? `<h3>Нанять</h3>${post(`${base}/team/${esc(r.id)}/activate`, `${r.kind === "human" ? '<p class="muted">Человек без токена: после найма ей можно ставить задачи, отвечает через Тёму.</p>' : `<p class="muted">Агенту выдаётся токен — один раз, с готовым промптом для запланированной задачи.</p>`}<p class="kb-err" role="alert"></p><button type="submit" class="kb-save">${r.kind === "human" ? "Нанять" : "Нанять и выдать токен"}</button>`, { cls: "og-activate" })}`
    : "";
  const token = r.state === "planned" ? "" : r.kind === "human"
    ? '<h3>Токен</h3><p class="muted">У людей токена нет: задачи им ставят на доске, отвечают через Тёму.</p>'
    : `<h3>Токен</h3><p class="muted">${r.has_token ? "Токен выдан; в базе только его хэш, показать его снова нельзя." : "Токена нет — роль не сможет писать на доску."}</p>${post(`${base}/team/${esc(r.id)}/rotate`, `<button type="submit" class="kb-btn">${r.has_token ? "новый токен" : "выдать токен"}</button>`, { confirm: r.has_token ? "Старый токен перестанет работать сразу: новый придётся вставить в запланированную задачу роли." : "" })}`;
  // подключение к будильнику: ссылка на рутину, лампочки, шаги и проверка пуска — здесь же, в карточке; у людей и ролей «в плане» не нужно.
  // wake — { row, dry } из команды wake для этой роли (null — состояние не получено)
  const wakeHtml = r.state === "planned" || r.kind === "human" || r.kind === "service" ? "" : wakeBlock({ row: wake?.row || null, id: r.id, base, dry: !!wake?.dry, routine: r.routine || null });
  const stateForms = r.state === "planned" ? "" : [
    r.state === "paused" ? post(`${base}/team/${esc(r.id)}/resume`, '<button type="submit" class="kb-btn">снять паузу</button>') : r.kind === "human" ? "" : post(`${base}/team/${esc(r.id)}/pause`, '<input name="note" maxlength="300" required placeholder="причина: числа и что должно измениться" aria-label="Причина паузы"><button type="submit" class="kb-btn">пауза</button>', { cls: "og-inline" }),
  ].join("");
  const fire = post(`${base}/team/${esc(r.id)}/fire`, `<input name="note" maxlength="300" placeholder="причина (по желанию)" aria-label="Причина"><button type="submit" class="kb-btn danger">${r.state === "planned" ? "убрать из плана" : "расстаться"}</button>`, { confirm: r.state === "planned" ? `Убрать «${r.name}» из плана: роль уйдёт в «расстались»${kids ? `, подчинённые (${kids}) перейдут к «${boss?.name || "Тёме"}»` : ""}.` : `Расстаться с «${r.name}»: токен погаснет сразу${kids ? `, подчинённые (${kids}) перейдут к «${boss?.name || "Тёме"}»` : ""}. История задач и подписей останется.`, cls: "og-inline" });
  const workHtml = r.state === "planned" || r.kind === "human" || r.kind === "service" ? "" : workBlocks(r, work, { base, roles });
  return panelWrap(`${head}${nums ? `<div class="muted og-nums">${nums.replace(/^<div class="muted">|<\/div>$/g, "")}</div>` : ""}
${workHtml}${hireBox}<h3>Карточка</h3>${edit}
${r.kind === "human" || r.kind === "service" ? "" : briefBlock(r, work ? work.brief ?? null : null, base)}
${r.kind === "human" || r.kind === "service" ? "" : skillsBlock(r, t?.skill_pool || [], base)}
${token}${wakeHtml}${oauth === undefined || r.state === "planned" || r.kind === "human" || r.kind === "service" ? "" : oauthBlock({ grants: oauth, id: r.id, base })}
${stateForms ? `<h3>Состояние</h3><div class="og-states">${stateForms}</div>` : ""}${fire}
<div class="kb-mbtns">${close}${addBtn}</div>`, "role");
}

/** Секция «Штат» целиком: чипы и граф с подсказкой, карточка или форма найма под ним (когда выбрана ссылкой), окно и тост для скрипта. */
export function orgSection({ t, base = "/admin/dashboard", role = "", add = "", into = "", deptcard = "", deptnew = false, filters = { dept: "", planned: true }, wake = null, work = null, oauth = undefined }) {
  if (!t) return '<p class="msg">Команда не получена: воркер go ещё не отвечает на /api/team (после деплоя воркера страница заполнится)</p>';
  const roles = t.roles || [];
  const departments = t.departments || [];
  const panel = deptnew || deptcard ? deptPanel({ roles, base, departments, id: deptnew ? "" : deptcard })
    : add ? hirePanel({ roles, base, boss: add, dept: into, departments }) : role ? rolePanel({ t, roles, base, id: role, wake, work, oauth }) : "";
  return `<section id="staff" class="og-wrap"><div id="og" data-cfg="${esc(JSON.stringify({ base, query: staffHref("", filters).replace(/^\?/, "").replace(/&amp;/g, "&") }))}">${orgInner(roles, base, filters, departments)}</div>${panel}</section>
<div id="kb-overlay" hidden></div><div id="kb-toast" role="status" aria-live="polite" hidden></div>`;
}

/** Только содержимое карточки/найма — для окна скрипта (страница та же, берётся #og-panel). */
export const orgPanelFor = { hire: hirePanel, role: rolePanel, dept: deptPanel };
