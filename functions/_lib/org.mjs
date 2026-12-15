// Штат как граф (решение Тёмы 23.11.2026: «конструктор в стиле артефакта — граф от админа сверху вниз, можно добавлять элементы,
// открывать работников, менять токены, удалять, перенастраивать подчинение и структуру»; 24.11.2026: «бранчевать по отделам»,
// схема команды с пометкой агент/человек, без спорных слов «контролёр», «директор», «исполнитель» в интерфейсе).
// Вид «Штат» страницы «Команда»: от Тёмы вниз ветвится по отделам (они — данные базы, 24.11.2026: «полностью настраиваемые и
// конструируемые с админки»: «+ Отдел», карточка отдела, пустые отделы тоже видны), внутри отдела — дерево
// подчинения; у роли — состояние (в плане · пауза); чипы отделов и «в плане»
// сверху (фаз в админке нет — решение Тёмы 30.11.2026, №280: «мы уже всех наняли»; поле phase в базе и team_hire остаётся).
// Роль «в плане» приглушена и нанимается кнопкой в карточке (агенту — токен один раз). Разметка серверная и работает без
// скриптов: «роль» — ссылка на её страницу (/admin/team/staff/<id>/, role.mjs), «+» — ссылка ?add=<id>: форма найма встаёт под графом; с /admin/staff.js
// формы найма и отдела открываются окном, перетаскивание, токен и «отменить» идут без перезагрузки. Данные и правила — только команды реестра
// (team, team_hire, team_state, team_update, team_dept); дерево и права — shared/org.mjs, решает воркер go.
import { viewHref, roleHref } from "./nav.mjs";
import { esc, when } from "./html.mjs";
import {
  buildTree,
  bossOptions,
  defaultBoss,
  deptHead,
  hired,
  isLive,
  teamSize,
  LIVE_MS,
  MODES,
} from "../../shared/org.mjs";
import { MODE_NAMES, MODE_SHORT, RIGHTS } from "./labels.mjs";
import { av, look } from "./tchip.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const alive = (r) => r.state !== "fired";
const isHuman = (r) => r.kind === "human" || r.kind === "owner";
const modeOf = (r) => r.mode || (isHuman(r) ? "human" : "agent");
const hasToken = (r) => !isHuman(r) && r.state !== "planned";
/** id роли — заметным чипом: по нему роль находят на доске, в задачах, в тегах «для-…» и в настройке будильника. */
const idChip = (r) => `<span class="og-id" title="${t("org.idTitle")}">${esc(r.id)}</span>`;

const stateText = (r) =>
  r.state === "planned"
    ? t("org.statePlanned")
    : r.state === "paused"
      ? `${t("org.statePausedSince", { at: when(r.paused_at) })}${r.paused_by ? ` (${r.paused_by})` : ""}${r.pause_note ? `: ${r.pause_note}` : ""}`
      : r.state === "fired"
        ? t("org.stateFired")
        : t("org.stateActive");
/** Кто делает: «А», «Ч», «А+Ч» — бейдж на узле и в карточке. */
/** «Кто делает» — бейдж только у не-агентов: в команде все агенты (24.11.2026), «А» на каждом узле было бы шумом. */
const modeBadge = (r) =>
  modeOf(r) === "agent"
    ? ""
    : `<span class="og-st mode m-${esc(modeOf(r))}" title="${esc(MODE_NAMES[modeOf(r)] || "")}">${esc(MODE_SHORT[modeOf(r)] || "")}</span>`;

// ---------- фильтры: отдел, «в плане» ----------

/** Фильтры вида «Штат» из адреса: dept (id отдела или пусто), planned ("0" — скрыть роли в плане). */
export function staffFilters(params, departments = []) {
  const dept = String(params?.get?.("dept") || "");
  return {
    dept: (departments || []).some((d) => d.id === dept) || dept === "none" ? dept : "",
    planned: params?.get?.("planned") !== "0",
  };
}
const staffHref = (base, f, patch = {}) => {
  const v = { ...f, ...patch };
  return viewHref("staff", { dept: v.dept || "", planned: v.planned ? "" : "0" }).replace(/&/g, "&amp;");
};
/** Роль проходит фильтр «в плане»; владелец — всегда. */
const passes = (r, f) => r.kind === "owner" || f.planned || r.state !== "planned";

function filterBar(roles, base, f, departments = []) {
  const live = roles.filter(alive);
  const count = (id) => live.filter((r) => r.kind !== "owner" && (id === "none" ? !r.dept : r.dept === id)).length;
  const chip = (label, patch, cur, n) =>
    `<a class="kb-f${cur ? " cur" : ""}" href="${staffHref(base, f, patch)}"${cur ? ' aria-current="true"' : ""}>${esc(label)}${n != null ? ` <span class="n">${n}</span>` : ""}</a>`;
  const depts = [
    chip(t("org.allDepts"), { dept: "" }, !f.dept, live.length - 1),
    ...(departments || []).map((d) => chip(d.name, { dept: d.id }, f.dept === d.id, count(d.id))),
    ...(count("none") ? [chip(t("org.noDept"), { dept: "none" }, f.dept === "none", count("none"))] : []),
  ];
  const plan = chip(f.planned ? t("org.hidePlanned") : t("org.showPlanned"), { planned: !f.planned }, !f.planned);
  return `<div class="kb-bar og-bar"><div class="kb-people" role="group" aria-label="${t("org.deptsAria")}">${depts.join("")}</div><div class="kb-people" role="group" aria-label="${t("org.plannedAria")}">${plan}</div></div>`;
}

// ---------- граф ----------

function nodeHtml(r, { base, parent }) {
  const flags = [
    modeBadge(r),
    r.state === "planned" ? `<span class="og-st plan">${t("org.planned")}</span>` : "",
    r.state === "paused" ? `<span class="og-st bad">${t("org.paused")}</span>` : "",
    hasToken(r) && !r.has_token ? `<span class="og-st bad">${t("org.noKey")}</span>` : "",
    // место в рейтинге (№346): число с доски за 30 дней, подробности — в карточке роли
    r.rating
      ? `<span class="og-st og-rank${r.rating.place === 1 ? " top" : ""}" title="${t("org.rankTitle", { place: r.rating.place, of: r.rating.of, score: r.rating.score })}">${t("org.rank", { place: r.rating.place, of: r.rating.of })}</span>`
      : "",
    // «очередь N» — ссылка на доску с фильтром по этому исполнителю (?who=, как у чипов «Загрузка агентов»)
    (r.stats?.queue || 0) > 0
      ? `<a class="og-st og-queue" href="${viewHref("board", { who: r.id })}" draggable="false" title="${t("org.queueTitle")}">${t("org.queue", { count: r.stats.queue })}</a>`
      : "",
  ].join("");
  const root = r.kind === "owner";
  const sub = "";
  // рамка узла — цвет отдела (--dc, тот же, что у аватарки); «на связи» — зелёная точка на аватарке (одна на всех экранах): роль входила на сайт по токену за последние 5 минут (shared/org.mjs, isLive)
  const l = look(r),
    live = l.live;
  const time = live ? esc(when(r.last_seen_at, { hour: "2-digit", minute: "2-digit" })) : "";
  const seen = live ? ` · ${r.kind === "owner" ? t("org.liveAdmin", { time }) : t("org.liveKey", { time })}` : "";
  return `<div class="og-node k-${esc(r.kind)} st-${esc(r.state)}${live ? " live" : ""}" id="r-${esc(r.id)}" data-id="${esc(r.id)}" data-boss="${esc(parent || "")}" data-kind="${esc(r.kind)}" data-dept="${esc(r.dept || "")}" style="--dc:${esc(l.color)}"${root ? "" : ' draggable="true"'}>
<a class="og-open" href="${roleHref(r.id)}" draggable="false" title="${t("org.openCard", { name: esc(r.name) })}${seen}">${av(l, "md")}<span class="og-name">${esc(r.name)}</span>${live ? `<span class="sr-only"> ${t("team.liveSr")}</span>` : ""}</a>
${sub ? `<span class="og-who">${sub}</span>` : ""}<span class="og-sub">${idChip(r)}${flags}</span>
${r.kind === "human" ? "" : `<a class="og-add" href="${viewHref("staff")}?add=${encodeURIComponent(r.id)}#og-panel" draggable="false" title="${t("org.addUnder")}" aria-label="${t("org.addUnderAria", { name: esc(r.name) })}">+</a>`}</div>`;
}

/** Дерево от Тёмы вниз: под Тёмой ceo (.og-hub), под ним ветви — отделы: подчинённые собраны по отделам в блоки .og-dept (заголовок, нанято / в плане),
 *  внутри — обычное дерево подчинения. Группировка только здесь: buildTree и его правила не меняются. Фильтры режут роли до дерева;
 *  подчинённые скрытых ролей тогда поднимаются к корню (их отдел всё равно свой). */
function graphHtml(roles, base, f = { dept: "", planned: true }, departments = []) {
  const shown = roles.filter(
    (r) => passes(r, f) && (!f.dept || r.kind === "owner" || (f.dept === "none" ? !r.dept : r.dept === f.dept)),
  );
  const tree = buildTree(shown);
  if (!tree.root) return `<p class="kb-empty">${t("org.emptyStaff")}</p>`;
  const branch = (r) => {
    const kids = tree.kids.get(r.id) || [];
    return `<li>${nodeHtml(r, { base, parent: tree.parent.get(r.id) })}${kids.length ? `<ul>${kids.map(branch).join("")}</ul>` : ""}</li>`;
  };
  const top = tree.kids.get(tree.root.id) || [];
  const known = departments || [];
  // отделы — все из базы, и пустые тоже (их только что завели — их видно, в них можно добавить роль); «Без отдела» — только если есть кто
  const groupsOf = (items, withEmpty) =>
    [
      ...known.map((d) => ({ ...d, items: items.filter((r) => r.dept === d.id) })),
      {
        id: "none",
        name: t("org.noDept"),
        note: "",
        items: items.filter((r) => !r.dept || !known.some((d) => d.id === r.dept)),
      },
    ].filter((g) => g.items.length || (withEmpty && g.id !== "none" && (!f.dept || f.dept === g.id)));
  const all = shown.filter(alive);
  const deptBlock = (g) => {
    const mine = all.filter((r) => r.kind !== "owner" && (g.id === "none" ? !r.dept : r.dept === g.id));
    const planned = mine.filter((r) => r.state === "planned").length,
      done = mine.length - planned;
    const open = !f.dept || f.dept === g.id;
    const tools =
      g.id === "none"
        ? ""
        : `<span class="og-dtools" role="group" aria-label="${t("org.deptAria", { name: esc(g.name) })}"><a class="og-dlink og-dplus" href="${viewHref("staff")}?add=${esc(addUnder(roles, g.id))}&amp;in=${esc(g.id)}#og-panel" title="${t("org.addToDept", { name: esc(g.name) })}">${t("org.addRole")}</a><a class="og-dlink og-dedit" href="${viewHref("staff")}?deptcard=${esc(g.id)}#og-panel" title="${t("org.editDeptTitle", { name: esc(g.name) })}">${t("org.editDept")}</a></span>`;
    return `<li class="og-dept" data-dept="${esc(g.id)}"><details class="og-dbox"${open ? " open" : ""}><summary class="og-dh"><b>${esc(g.name)}</b>${g.note ? ` <small>${esc(g.note)}</small>` : ""} <span class="og-dn">${done ? t("org.hired", { count: done }) : ""}${done && planned ? " · " : ""}${planned ? t("org.plannedCount", { count: planned }) : ""}${mine.length ? "" : t("org.empty")}</span></summary>${tools}${g.items.length ? `<ul>${g.items.map(branch).join("")}</ul>` : ""}</details></li>`;
  };
  const depts = (items) => {
    const groups = groupsOf(items, true);
    return groups.length ? `<ul class="og-depts">${groups.map(deptBlock).join("")}</ul>` : "";
  };
  // правило 24.11.2026: Тёме подчиняется только ceo — отделы ветвятся под ним; что ещё висит на Тёме (почта, роли до переноса) — по отделам рядом
  const hub = top.find((r) => r.kind === "ceo");
  const hubLi = hub
    ? `<li class="og-hub">${nodeHtml(hub, { base, parent: tree.root.id })}${depts(tree.kids.get(hub.id) || [])}</li>`
    : "";
  const rest = groupsOf(
    top.filter((r) => r !== hub),
    !hub,
  ); // без ceo отделы ветвятся прямо от Тёмы
  return `<div class="og-scroll"><ul class="og-tree" aria-label="${t("org.treeAria")}"><li>${nodeHtml(tree.root, { base, parent: null })}${hubLi || rest.length ? `<ul class="og-depts">${hubLi}${rest.map(deptBlock).join("")}</ul>` : ""}</li></ul></div>`;
}

function statusLine(roles) {
  // размер команды — одно определение со «Расходом» (shared/org.mjs → teamSize): в команде Тёма и нанятые роли
  const n = teamSize(roles),
    live = roles.filter(alive);
  const paused = live.filter((r) => r.state === "paused").length,
    noToken = live.filter((r) => hasToken(r) && !r.has_token).length;
  return `<p class="kb-status" role="note">&gt; ${t("org.teamHtml", { n: n.hired, team: n.team, hired: n.hired, agents: n.agents, humans: n.humans })} · ${t("org.plannedHtml", { count: n.planned })} · ${paused ? `<span class="bad">${t("org.pausedCount", { count: paused })}</span>` : t("org.noPauses")}${noToken ? ` · <span class="bad">${t("org.noKeyCount", { count: noToken })}</span>` : ""} · ${t("org.firedHtml", { count: n.fired })}</p>`;
}

function firedList(roles) {
  const fired = roles.filter((r) => !alive(r));
  if (!fired.length) return "";
  return `<details class="og-fired"><summary>${t("org.firedList", { count: fired.length })}</summary><ul>${fired.map((r) => `<li><a href="${roleHref(r.id)}"><b>${esc(r.name)}</b></a> <span class="muted">· ${esc(MODE_NAMES[modeOf(r)] || "")}${r.dept ? ` · ${esc(r.dept_name || r.dept)}` : ""} · ${idChip(r)}${r.pause_note ? ` · ${esc(r.pause_note)}` : ""}</span></li>`).join("")}</ul></details>`;
}

/** Под кого встаёт новая роль отдела: его руководитель, иначе ceo, иначе Тёма (то же правило, что defaultBoss). */
const addUnder = (roles, dept) => deptHead(roles, dept)?.id || defaultBoss(roles, { kind: "worker", dept });

/** То, что скрипт подменяет при обновлении (#og): строка состояния, чипы, граф, подсказка, расставшиеся. */
export function orgInner(roles, base = "/admin/dashboard", f = { dept: "", planned: true }, departments = []) {
  return `${statusLine(roles)}${filterBar(roles, base, f, departments)}${graphHtml(roles, base, f, departments)}
<p class="kb-hint">${t("org.hint")}</p>${firedList(roles)}`;
}

// ---------- карточка роли и найм ----------

const fld = (label, inner, note = "") =>
  `<label class="kb-fld"><span>${label}</span>${inner}${note ? `<small>${note}</small>` : ""}</label>`;
const select = (name, options, current) =>
  `<select name="${name}">${options.map(([v, label]) => `<option value="${esc(v)}"${String(v) === String(current ?? "") ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
const check = (name, label, on, note = "") =>
  `<label class="kb-chk"><input type="checkbox" name="${name}" value="1"${on ? " checked" : ""}> <span>${label}</span>${note ? `<small>${note}</small>` : ""}</label>`;
const post = (action, inner, { confirm = "", cls = "" } = {}) =>
  `<form method="post" action="${action}" data-og${confirm ? ` data-confirm="${esc(confirm)}"` : ""}${cls ? ` class="${cls}"` : ""}>${inner}</form>`;
const panelWrap = (inner, mode) =>
  `<section id="og-panel" class="og-panel card" data-mode="${mode}">${inner}</section>`;
const deptOptions = (departments = []) => [
  ["", t("org.noDeptOption")],
  ...(departments || []).map((d) => [d.id, d.name]),
];
// built when a form is drawn: the names of the modes are read in the language of the request
const modeOptions = () => MODES.map((m) => [m, `${MODE_NAMES[m]} (${MODE_SHORT[m]})`]);
/** Права словами: кому можно ставить задачи и кто принимает — вместо ярлыков вида. */
const rightsLine = (r) => esc(RIGHTS[r.kind] || "");

/** Общие поля карточки: отдел, кто делает, права галочками. Зона, метрика, расписание и метод — в брифе роли (briefBlock; решение 28.11.2026). */
function roleFields(r = {}, { editing = false, departments = [] } = {}) {
  const mode = modeOf(r.kind ? r : { ...r, kind: "worker" });
  const fixedKind = r.kind === "ceo" || r.kind === "owner";
  return `<div class="kb-two">${fld(t("org.dept"), select("dept", deptOptions(departments), r.dept || ""))}${fld(t("org.mode"), select("mode", modeOptions(), mode), t("org.modeNote"))}</div>
${fixedKind ? `<p class="muted">${t("org.rights", { rights: rightsLine(r) })}</p>` : `<div class="og-rights">${check("leads", t("org.leads"), r.kind === "lead")}${check("controls", t("org.controls"), r.kind === "controller")}${check("service", t("org.service"), r.kind === "service")}</div>`}`;
}

export function hirePanel({ roles, base, boss = "", dept = "", departments = [] }) {
  const near = roles.find((r) => r.id === boss); // «+» нажали на этой роли: новая — в её отдел, под руководителя отдела
  const into = (departments || []).some((d) => d.id === dept) ? dept : near?.dept || null; // «+ роль» в шапке отдела (&in=<id>) — в этот отдел
  const opts = bossOptions(roles, null, { kind: "worker", dept: into }).filter(
    (r) => r.kind === "owner" || r.kind === "ceo" || r.kind === "lead",
  );
  const fallback = defaultBoss(roles, { kind: "worker", dept: into }); // руководитель отдела, ceo, Тёма
  const sel = opts.some((r) => r.id === boss)
    ? boss
    : opts.some((r) => r.id === fallback)
      ? fallback
      : opts[0]?.id || "";
  const head = roles.find((r) => r.id === sel);
  return panelWrap(
    `<h2 class="og-ph">${head ? t("org.newRoleUnder", { name: esc(head.name) }) : t("org.newRole")}</h2>
${post(
  `${base}/hire`,
  `<div class="kb-two">${fld(t("org.idLabel"), '<input name="id" required pattern="[a-z][a-z0-9_\\-]{1,31}" maxlength="32" placeholder="seo" autocapitalize="off" autocomplete="off" spellcheck="false">')}${fld(t("org.roleName"), `<input name="name" required minlength="2" maxlength="60" placeholder="${t("org.roleNamePlaceholder")}">`, t("org.roleNameNote"))}</div>
${fld(
  t("org.reportsTo"),
  select(
    "reports_to",
    opts.map((r) => [r.id, r.name]),
    sel,
  ),
)}
${roleFields({ dept: into || head?.dept || "", kind: "worker", mode: "agent" }, { departments })}
<div class="kb-fld"><span>${t("org.when")}</span>${check("planned", t("org.plannedCheck"), false)}</div>
<p class="kb-err" role="alert"></p>
<div class="kb-mbtns"><a class="kb-btn" href="${viewHref("staff")}" data-close>${t("org.close")}</a><button class="kb-save" type="submit">${t("org.hireSubmit")}</button></div>
<p class="muted">${t("org.hireNote")}</p>`,
)}`,
    "hire",
  );
}

/** Карточка отдела (&deptcard=<id>) или новый отдел (&deptnew=1): название, пояснение, порядок, «+ роль в отдел», убрать пустой.
 *  Отдел — только данные базы (team_dept); id не меняется — по нему роли знают свой отдел. */
export function deptPanel({ roles, base, departments = [], id = "" }) {
  const close = `<a class="kb-btn" href="${viewHref("staff")}" data-close>${t("org.close")}</a>`;
  if (!id) {
    return panelWrap(
      `<h2 class="og-ph">${t("org.newDept")}</h2>
${post(
  `${base}/dept`,
  `<div class="kb-two">${fld(t("org.idLabel"), '<input name="id" required pattern="[a-z][a-z0-9_\\-]{1,31}" maxlength="32" placeholder="sales" autocapitalize="off" autocomplete="off" spellcheck="false">', t("org.deptIdNote"))}${fld(t("org.deptName"), `<input name="name" required minlength="2" maxlength="40" placeholder="${t("org.deptNamePlaceholder")}">`)}</div>
${fld(t("org.deptNote"), `<input name="note" maxlength="120" placeholder="${t("org.deptNotePlaceholder")}">`)}
<p class="kb-err" role="alert"></p><div class="kb-mbtns">${close}<button type="submit" class="kb-save">${t("org.deptCreate")}</button></div>`,
)}
<p class="muted">${t("org.deptThen")}</p>`,
      "dept",
    );
  }
  const d = (departments || []).find((x) => x.id === id);
  if (!d)
    return panelWrap(
      `<h2 class="og-ph">${t("org.noSuchDept")}</h2><p class="muted">${t("org.noSuchDeptLead", { id: esc(id) })}</p><div class="kb-mbtns">${close}</div>`,
      "dept",
    );
  const live = roles.filter((r) => alive(r) && r.dept === d.id),
    head = deptHead(roles, d.id);
  const who = live.length
    ? `${t("org.roles", { n: live.length, count: live.length })} · ${head ? t("org.deptHead", { name: esc(head.name) }) : t("org.noDeptHead")}`
    : t("org.empty");
  const remove = live.length
    ? `<p class="muted">${t("org.removeOnlyEmpty", { names: live.map((r) => esc(r.name)).join(", ") })}</p>`
    : post(
        `${base}/dept/${esc(d.id)}/remove`,
        `<button type="submit" class="kb-btn danger">${t("org.removeDept")}</button>`,
        {
          confirm: t("org.removeConfirm", { name: d.name }),
        },
      );
  return panelWrap(
    `<h2 class="og-ph">${t("org.deptTitle", { name: esc(d.name) })} <span class="og-id">${esc(d.id)}</span></h2><p class="muted og-pm">${who}</p>
${post(
  `${base}/dept/${esc(d.id)}/update`,
  `<div class="kb-two">${fld(t("org.deptName"), `<input name="name" required minlength="2" maxlength="40" value="${esc(d.name)}">`)}${fld(t("org.deptSort"), `<input name="sort" type="number" value="${esc(String(d.sort ?? 0))}">`, t("org.deptSortNote"))}</div>
${fld(t("org.deptNote"), `<input name="note" maxlength="120" value="${esc(d.note || "")}" placeholder="${t("org.deptNotePlaceholder")}">`)}
<p class="kb-err" role="alert"></p><div class="kb-mbtns"><button type="submit" class="kb-save">${t("org.deptSave")}</button></div>`,
)}
<h3>${t("org.deptMembers")}</h3><p class="muted">${live.length ? live.map((r) => esc(r.name)).join(" · ") : t("org.noRoles")}</p>
${remove}
<div class="kb-mbtns">${close}<a class="kb-btn" href="${viewHref("staff")}?add=${esc(addUnder(roles, d.id))}&amp;in=${esc(d.id)}#og-panel" data-add>${t("org.addToDeptButton")}</a></div>`,
    "dept",
  );
}

// ---------- как работает роль (#663): памятка, запуски, неделя, следующий catchup, найм ----------

const vt = (iso) => when(iso);
const bytes = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
const kb = (n) => t("org.kb", { size: (n / 1024).toFixed(1).replace(".", ",") });
/**
 * Подключения OAuth карточки (команда oauth_grants для этой роли; у Тёмы — его владельческие): приложение (имя — со слов приложения),
 * хост возврата, когда подключено и последний вход, «отключить» (oauth_revoke). grants === null — список не получен.
 */
export function oauthBlock({ grants, id, base }) {
  const hint = id === "admin" ? t("org.oauthHintOwner") : t("org.oauthHintRole");
  if (grants == null) return `<h3>${t("org.oauthTitle")}</h3><p class="muted">${t("org.oauthFailed")}</p>`;
  const live = grants.filter((g) => g.live),
    old = grants.filter((g) => !g.live);
  const item = (g) =>
    `<li class="og-oa${g.live ? "" : " off"}"><b>${esc(g.client_name)}</b> · ${esc(g.redirect_host)}<br><span class="muted">${t("org.oauthConnected", { at: esc(when(g.created_at)) })}${g.last_used_at ? ` · ${t("org.oauthUsed", { at: esc(when(g.last_used_at)) })}` : ""}${g.live ? "" : g.revoked_at ? ` · ${t("org.oauthRevoked", { at: esc(when(g.revoked_at)) })}` : ` · ${t("org.oauthExpired")}`}</span>${g.live ? post(`${base}/team/${esc(id)}/oauth/${esc(g.id)}/revoke`, `<button type="submit" class="kb-btn danger">${t("org.oauthRevoke")}</button>`, { confirm: t("org.oauthRevokeConfirm", { app: g.client_name }) }) : ""}</li>`;
  return `<h3>${t("org.oauthTitle")}</h3>${live.length ? `<ul class="og-oal">${live.map(item).join("")}</ul>` : `<p class="muted">${t("org.oauthNone", { hint: esc(hint) })}</p>`}${old.length ? `<details class="og-next"><summary>${t("org.oauthOld", { count: old.length })}</summary><ul class="og-oal">${old.map(item).join("")}</ul></details>` : ""}`;
}

/** Секция «Штат» целиком: чипы и граф с подсказкой, карточка или форма найма под ним (когда выбрана ссылкой), окно и тост для скрипта. */
export function orgSection({
  t: team,
  base = "/admin/dashboard",
  add = "",
  into = "",
  deptcard = "",
  deptnew = false,
  filters = { dept: "", planned: true },
}) {
  if (!team) return `<p class="msg">${t("org.noTeam")}</p>`;
  const roles = team.roles || [];
  const departments = team.departments || [];
  const panel =
    deptnew || deptcard
      ? deptPanel({ roles, base, departments, id: deptnew ? "" : deptcard })
      : add
        ? hirePanel({ roles, base, boss: add, dept: into, departments })
        : "";
  return `<section id="staff" class="og-wrap"><div id="og" data-cfg="${esc(JSON.stringify({ base, query: staffHref("", filters).split("?")[1]?.replace(/&amp;/g, "&") || "" }))}">${orgInner(roles, base, filters, departments)}</div>${panel}</section>
<div id="kb-overlay" hidden></div><div id="kb-toast" role="status" aria-live="polite" hidden></div>`;
}

// Общие кусочки формы роли — для страницы роли (role.mjs)
export { fld, select, check, roleFields, idChip };
