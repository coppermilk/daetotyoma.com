// Штат как граф (решение Тёмы 23.11.2026: «конструктор в стиле артефакта — граф от админа сверху вниз, можно добавлять элементы,
// открывать работников, менять токены, удалять, перенастраивать подчинение и структуру»). Вид «Штат» страницы «Команда»: дерево
// ролей от владельца вниз, у каждой роли «+» (нанять подчинённого), карточка роли открывается окном, а подчинение меняется
// перетаскиванием роли на нового начальника. Разметка серверная и работает без скриптов: «роль» и «+» — обычные ссылки
// (?view=staff&role=<id> и &add=<id>), карточка и форма найма встают под графом; с включённым /admin/staff.js те же формы открываются
// окном, а перетаскивание, токен и «отменить» идут без перезагрузки. Данные и правила — только команды реестра (team, team_hire,
// team_state, team_update); граф, куда можно перетащить, считает shared/org.mjs, а решает воркер go (круг, расставшийся начальник).
import { esc, when } from "./html.mjs";
import { buildTree, bossOptions } from "../../shared/org.mjs";
import { KIND_NAMES, roleNumbers } from "./team.mjs";
import { roleColor } from "./kanban.mjs";

const HIRE_KINDS = ["worker", "lead", "ceo", "controller", "human"];
const alive = (r) => r.state !== "fired";
const hasToken = (r) => r.kind !== "human" && r.kind !== "owner";
const initial = (name) => esc([...String(name || "?")][0]?.toUpperCase() || "?");
const dot = (r) => `<span class="kb-dot" style="--c:${roleColor(r.id)}" aria-hidden="true">${initial(r.name)}</span>`;
const plural = (k, one, few, many) => { const m10 = k % 10, m100 = k % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many; };

const stateText = (r) => r.state === "paused" ? `пауза с ${when(r.paused_at)}${r.paused_by ? ` (${r.paused_by})` : ""}${r.pause_note ? `: ${r.pause_note}` : ""}`
  : r.state === "trial" ? `испытание${r.trial_until ? ` до ${when(r.trial_until)}` : ""}` : r.state === "fired" ? "расстались" : "работает";

// ---------- граф ----------

function nodeHtml(r, { base, parent }) {
  const flags = [
    r.state === "paused" ? '<span class="og-st bad">пауза</span>' : "",
    r.state === "trial" ? '<span class="og-st warn">испытание</span>' : "",
    hasToken(r) && !r.has_token ? '<span class="og-st bad">без токена</span>' : "",
    (r.stats?.queue || 0) > 0 ? `<span class="og-st" title="задач в очереди">очередь ${r.stats.queue}</span>` : "",
  ].join("");
  const root = r.kind === "owner";
  return `<div class="og-node k-${esc(r.kind)} st-${esc(r.state)}" style="--c:${roleColor(r.id)}" id="r-${esc(r.id)}" data-id="${esc(r.id)}" data-boss="${esc(parent || "")}" data-kind="${esc(r.kind)}"${root ? "" : ' draggable="true"'}>
<a class="og-open" href="${base}?view=staff&amp;role=${encodeURIComponent(r.id)}#og-panel" draggable="false" title="Открыть карточку: ${esc(r.name)}">${dot(r)}<span class="og-name">${esc(r.name)}</span></a>
<span class="og-sub">${esc(KIND_NAMES[r.kind] || r.kind)}${flags}</span>
${r.kind === "human" ? "" : `<a class="og-add" href="${base}?view=staff&amp;add=${encodeURIComponent(r.id)}#og-panel" draggable="false" title="Нанять подчинённого" aria-label="Нанять подчинённого: ${esc(r.name)}">+</a>`}</div>`;
}

function graphHtml(roles, base) {
  const tree = buildTree(roles);
  if (!tree.root) return '<p class="kb-empty">В штате никого нет.</p>';
  const branch = (r) => {
    const kids = tree.kids.get(r.id) || [];
    return `<li>${nodeHtml(r, { base, parent: tree.parent.get(r.id) })}${kids.length ? `<ul>${kids.map(branch).join("")}</ul>` : ""}</li>`;
  };
  return `<div class="og-scroll"><ul class="og-tree" aria-label="Штат: кто кому подчиняется">${branch(tree.root)}</ul></div>`;
}

function statusLine(roles) {
  const live = roles.filter(alive), fired = roles.length - live.length;
  const paused = live.filter((r) => r.state === "paused").length, noToken = live.filter((r) => hasToken(r) && !r.has_token).length;
  return `<p class="kb-status" role="note">&gt; <b>${live.length}</b> в штате · ${paused ? `<span class="bad">${paused} на паузе</span>` : "пауз нет"} · ${noToken ? `<span class="bad">без токена: ${noToken}</span>` : "токены у всех"} · расстались: <b>${fired}</b></p>`;
}

function firedList(roles) {
  const fired = roles.filter((r) => !alive(r));
  if (!fired.length) return "";
  return `<details class="og-fired"><summary>Расстались · ${fired.length}</summary><ul>${fired.map((r) => `<li><b>${esc(r.name)}</b> <span class="muted">· ${esc(KIND_NAMES[r.kind] || r.kind)} · id ${esc(r.id)}${r.pause_note ? ` · ${esc(r.pause_note)}` : ""}</span></li>`).join("")}</ul></details>`;
}

/** То, что скрипт подменяет при обновлении (#og): строка состояния, граф, подсказка, расставшиеся. */
export function orgInner(roles, base = "/admin/dashboard") {
  return `${statusLine(roles)}${graphHtml(roles, base)}
<p class="kb-hint">Перетащи роль на другую — станет её подчинённой · нажми на роль — карточка, токен, пауза · «+» — нанять подчинённого</p>${firedList(roles)}`;
}

// ---------- карточка роли и найм ----------

const fld = (label, inner, note = "") => `<label class="kb-fld"><span>${label}</span>${inner}${note ? `<small>${note}</small>` : ""}</label>`;
const select = (name, options, current) => `<select name="${name}">${options.map(([v, label]) => `<option value="${esc(v)}"${v === current ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
const post = (action, inner, { confirm = "", cls = "" } = {}) => `<form method="post" action="${action}" data-og${confirm ? ` data-confirm="${esc(confirm)}"` : ""}${cls ? ` class="${cls}"` : ""}>${inner}</form>`;
const panelWrap = (inner, mode) => `<section id="og-panel" class="og-panel card" data-mode="${mode}">${inner}</section>`;

export function hirePanel({ roles, base, boss = "" }) {
  const opts = bossOptions(roles, null);
  const owner = opts.find((r) => r.kind === "owner")?.id || opts[0]?.id || "";
  const sel = opts.some((r) => r.id === boss) ? boss : owner;
  const head = roles.find((r) => r.id === sel);
  return panelWrap(`<h2 class="og-ph">Новая роль${head ? ` под «${esc(head.name)}»` : ""}</h2>
${post(`${base}/hire`, `<div class="kb-two">${fld("id (латиница, дефис)", '<input name="id" required pattern="[a-z][a-z0-9_\\-]{1,31}" maxlength="32" placeholder="seo" autocapitalize="off" autocomplete="off" spellcheck="false">')}${fld("Подпись на доске", '<input name="name" required minlength="2" maxlength="60" placeholder="сеошник">')}</div>
<div class="kb-two">${fld("Вид", select("kind", HIRE_KINDS.map((k) => [k, KIND_NAMES[k]]), "worker"))}${fld("Подчиняется", select("reports_to", opts.map((r) => [r.id, r.name]), sel))}</div>
${fld("Зона: что меняет сам и чего не трогает", '<textarea name="zone" rows="2" maxlength="300" placeholder="Telegram-канал и сайт; ветки marketing/*"></textarea>')}
<div class="kb-two">${fld("Одна метрика: база → цель", '<input name="metric" maxlength="200" placeholder="переходы из канала: 19 → 40">')}${fld("Расписание", '<input name="schedule" maxlength="120" placeholder="вторник и пятница">')}</div>
${fld("Испытание, прогонов", '<input name="trial_runs" type="number" min="0" max="20" value="3">', "0 — без испытания; у людей без токена испытания нет")}
<p class="kb-err" role="alert"></p>
<div class="kb-mbtns"><a class="kb-btn" href="${base}?view=staff" data-close>Закрыть</a><button class="kb-save" type="submit">Нанять и выдать токен</button></div>
<p class="muted">Токен покажется один раз; дальше — запланированная задача с готовым промптом.</p>`)}`, "hire");
}

export function rolePanel({ t, roles, base, id }) {
  const r = roles.find((x) => x.id === id);
  if (!r) return panelWrap(`<h2 class="og-ph">Нет такой роли</h2><p class="muted">«${esc(id)}» в штате не найдена.</p><div class="kb-mbtns"><a class="kb-btn" href="${base}?view=staff" data-close>Закрыть</a></div>`, "role");
  const tree = buildTree(roles), boss = roles.find((x) => x.id === tree.parent.get(r.id));
  const kids = (tree.kids.get(r.id) || []).length;
  const head = `<h2 class="og-ph">${dot(r)}${esc(r.name)}</h2>
<p class="muted og-pm">${esc(KIND_NAMES[r.kind] || r.kind)} · id ${esc(r.id)} · ${esc(stateText(r))}${boss ? ` · подчиняется: ${esc(boss.name)}` : ""}${kids ? ` · подчинённых: ${kids}` : ""}${r.schedule ? ` · ${esc(r.schedule)}` : ""}</p>`;
  const nums = roleNumbers(r, t?.days ?? 30);
  const close = `<a class="kb-btn" href="${base}?view=staff" data-close>Закрыть</a>`;
  const addBtn = r.kind !== "human" && alive(r) ? `<a class="kb-btn" href="${base}?view=staff&amp;add=${encodeURIComponent(r.id)}#og-panel" data-add>+ подчинённый</a>` : "";
  if (r.kind === "owner") {
    return panelWrap(`${head}${r.zone ? `<p class="og-zone">${esc(r.zone)}</p>` : ""}<p class="muted">Владелец — вершина штата: его не переносят, не ставят на паузу и не увольняют. Токена нет — вход по паролю админки.</p><div class="kb-mbtns">${close}${addBtn}</div>`, "role");
  }
  if (!alive(r)) {
    return panelWrap(`${head}${r.pause_note ? `<p class="og-zone">${esc(r.pause_note)}</p>` : ""}<p class="muted">Роль расстались с командой, токен погашен. Чтобы вернуть человека или агента, наймите роль заново с новым id.</p><div class="kb-mbtns">${close}</div>`, "role");
  }
  const opts = bossOptions(roles, r.id).map((x) => [x.id, x.name]);
  const cur = tree.parent.get(r.id) || "";
  if (cur && !opts.some(([v]) => v === cur)) { const b = roles.find((x) => x.id === cur); if (b) opts.unshift([b.id, `${b.name} (как сейчас)`]); }
  const edit = post(`${base}/team/${esc(r.id)}/update`, `<div class="kb-two">${fld("Подпись на доске", `<input name="name" required minlength="2" maxlength="60" value="${esc(r.name)}">`)}${fld("Вид", select("kind", HIRE_KINDS.map((k) => [k, KIND_NAMES[k]]), r.kind), "вид задаёт права на доске")}</div>
${fld("Подчиняется", select("reports_to", opts, cur), "круга не бывает; подчинённые роли идут вместе с ней")}
${fld("Зона: что меняет сам и чего не трогает", `<textarea name="zone" rows="2" maxlength="300">${esc(r.zone || "")}</textarea>`)}
<div class="kb-two">${fld("Одна метрика: база → цель", `<input name="metric" maxlength="200" value="${esc(r.metric || "")}">`)}${fld("Расписание", `<input name="schedule" maxlength="120" value="${esc(r.schedule || "")}">`)}</div>
<p class="kb-err" role="alert"></p><div class="kb-mbtns"><button class="kb-save" type="submit">Сохранить карточку</button></div>`);
  const token = r.kind === "human"
    ? '<p class="muted">У людей токена нет: письма на board@ попадают на доску сами.</p>'
    : `<p class="muted">${r.has_token ? "Токен выдан; в базе только его хэш, показать его снова нельзя." : "Токена нет — роль не сможет писать на доску."}</p>${post(`${base}/team/${esc(r.id)}/rotate`, `<button type="submit" class="kb-btn">${r.has_token ? "новый токен" : "выдать токен"}</button>`, { confirm: r.has_token ? "Старый токен перестанет работать сразу: новый придётся вставить в запланированную задачу роли." : "" })}`;
  const stateForms = [
    r.state === "paused" ? post(`${base}/team/${esc(r.id)}/resume`, '<button type="submit" class="kb-btn">снять паузу</button>') : r.kind === "human" ? "" : post(`${base}/team/${esc(r.id)}/pause`, '<input name="note" maxlength="300" required placeholder="причина: числа и что должно измениться" aria-label="Причина паузы"><button type="submit" class="kb-btn">пауза</button>', { cls: "og-inline" }),
    r.state === "trial" ? post(`${base}/team/${esc(r.id)}/confirm`, '<button type="submit" class="kb-btn">испытание пройдено</button>') : "",
  ].join("");
  const fire = post(`${base}/team/${esc(r.id)}/fire`, '<input name="note" maxlength="300" placeholder="причина (по желанию)" aria-label="Причина"><button type="submit" class="kb-btn danger">расстаться</button>', { confirm: `Расстаться с «${r.name}»: токен погаснет сразу${kids ? `, подчинённые (${kids}) перейдут к «${boss?.name || "Тёме"}»` : ""}. История задач и подписей останется.`, cls: "og-inline" });
  return panelWrap(`${head}${nums ? `<div class="muted og-nums">${nums.replace(/^<div class="muted">|<\/div>$/g, "")}</div>` : ""}
<h3>Карточка</h3>${edit}
<h3>Токен</h3>${token}
<h3>Состояние</h3><div class="og-states">${stateForms}</div>${fire}
<div class="kb-mbtns">${close}${addBtn}</div>`, "role");
}

/** Секция «Штат» целиком: граф с подсказкой, карточка или форма найма под ним (когда выбрана ссылкой), окно и тост для скрипта. */
export function orgSection({ t, base = "/admin/dashboard", role = "", add = "" }) {
  if (!t) return '<p class="msg">Команда не получена: воркер go ещё не отвечает на /api/team (после деплоя воркера страница заполнится)</p>';
  const roles = t.roles || [];
  const panel = add ? hirePanel({ roles, base, boss: add }) : role ? rolePanel({ t, roles, base, id: role }) : "";
  return `<section id="staff" class="og-wrap"><div id="og" data-cfg="${esc(JSON.stringify({ base }))}">${orgInner(roles, base)}</div>${panel}</section>
<div id="kb-overlay" hidden></div><div id="kb-toast" role="status" aria-live="polite" hidden></div>`;
}

/** Только содержимое карточки/найма — для окна скрипта (страница та же, берётся #og-panel). */
export const orgPanelFor = { hire: hirePanel, role: rolePanel };

export const ORG_CSS = `
.og-wrap{margin:6px 0 14px}.og-scroll{overflow-x:auto;padding:4px 2px 10px}
.og-tree,.og-tree ul{list-style:none;margin:0;padding:0}.og-tree li{position:relative}
@media(min-width:701px){
.og-tree{display:flex;justify-content:center;min-width:max-content;margin:0 auto}
.og-tree ul{display:flex;justify-content:center;padding-top:22px;position:relative}
.og-tree li{display:flex;flex-direction:column;align-items:center;padding:22px 7px 0}
.og-tree>li,.og-tree li:only-child{padding-top:0}
.og-tree li::before,.og-tree li::after{content:"";position:absolute;top:0;right:50%;width:50%;height:22px;border-top:1px solid var(--line2)}
.og-tree li::after{right:auto;left:50%;border-left:1px solid var(--line2)}
.og-tree>li::before,.og-tree>li::after,.og-tree li:only-child::before,.og-tree li:only-child::after{display:none}
.og-tree li:first-child::before,.og-tree li:last-child::after{border-top:0}
.og-tree li:last-child::before{border-right:1px solid var(--line2);border-radius:0 6px 0 0}.og-tree li:first-child::after{border-radius:6px 0 0 0}
.og-tree ul::before{content:"";position:absolute;top:0;left:50%;height:22px;border-left:1px solid var(--line2)}
}
.og-node{position:relative;display:flex;flex-direction:column;gap:3px;width:150px;background:var(--panel);border:1px solid var(--line);border-top:2px solid var(--c);border-radius:6px;padding:6px 28px 6px 9px;cursor:grab;text-align:left}
.og-node:hover{border-color:var(--line2);border-top-color:var(--c)}.og-node.k-owner{cursor:default;background:color-mix(in srgb,var(--c) 10%,var(--panel))}
.og-open{display:flex;align-items:center;gap:6px;color:var(--text);font-weight:700;font-size:13px;text-decoration:none;min-width:0}.og-open:hover{color:var(--text);text-decoration:underline}.og-name{overflow-wrap:anywhere}
.og-sub{display:flex;flex-wrap:wrap;gap:3px 5px;align-items:center;font-size:10px;color:var(--mute)}
.og-st{font-size:10px;border-radius:4px;padding:0 5px;background:var(--panel2);color:var(--mute)}.og-st.bad{background:rgba(255,107,107,.15);color:#ff8d8d}.og-st.warn{background:rgba(227,179,65,.15);color:#e3b341}
.og-add{position:absolute;right:4px;top:4px;width:22px;height:22px;border-radius:5px;border:1px solid var(--line2);color:var(--mute);display:grid;place-items:center;font-size:15px;line-height:1;text-decoration:none}.og-add:hover{border-color:var(--accent);color:var(--accent)}
.og-node.st-paused{border-style:dashed;border-top-style:solid}.og-node.drag{opacity:.35}
.og-tree.moving .og-node.ok{outline:1px dashed var(--accent);outline-offset:2px;background:rgba(217,114,54,.1)}.og-tree.moving .og-node.no:not(.drag){opacity:.45}.og-tree.moving .og-node.ok.over{outline-style:solid;background:rgba(217,114,54,.2)}
.og-fired{margin:10px 0;font-size:12px;color:var(--mute)}.og-fired summary{cursor:pointer;font-weight:600}.og-fired ul{margin:6px 0 0;padding-left:18px}
.og-panel{margin:14px 0}.og-ph{display:flex;align-items:center;gap:8px;margin:0 0 4px;font-size:16px}.og-ph .kb-dot{width:20px;height:20px;font-size:12px}.og-pm{margin:0 0 10px;overflow-wrap:break-word}
.og-panel h3{margin:16px 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--mute)}.og-zone{margin:6px 0;overflow-wrap:break-word}.og-nums{margin:0 0 4px}
.og-states{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}.og-states form,.og-inline{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0}.og-inline input{flex:1 1 180px;width:auto}
.og-panel form+form{margin-top:8px}.kb-btn.danger{color:var(--bad);border-color:var(--bad)}.kb-btn.danger:hover{background:rgba(255,107,107,.12)}a.kb-btn{display:inline-flex;align-items:center;text-decoration:none}
.og-sure{margin:6px 0 0;font-size:12px;color:var(--warn);flex-basis:100%}.og-tok{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-all;background:var(--field);border:1px solid var(--line2);border-radius:6px;padding:10px;font-size:12px;margin:6px 0}
.og-modal-x{position:absolute;right:10px;top:8px;border:0;background:none;color:var(--mute);font-size:20px;line-height:1;padding:4px 8px;cursor:pointer}.og-modal-x:hover{color:var(--text);background:none}
#kb-overlay .kb-modal{position:relative}#kb-overlay .og-panel{margin:0;border:0;padding:0;background:none}
@media(max-width:700px){
.og-scroll{overflow-x:visible}
.og-tree ul{padding:0 0 0 18px;margin-left:12px}.og-tree li{padding:7px 0 0}.og-tree>li{padding-top:0}
.og-tree ul>li::before,.og-tree ul>li::after{content:"";position:absolute;left:-18px}
.og-tree ul>li::before{top:29px;width:16px;border-top:1px solid var(--line2)}
.og-tree ul>li::after{top:0;bottom:0;border-left:1px solid var(--line2)}.og-tree ul>li:last-child::after{bottom:auto;height:30px}
.og-node{width:auto;max-width:100%;cursor:auto;flex-direction:row;flex-wrap:wrap;align-items:center;gap:2px 8px;padding:5px 42px 5px 9px;min-height:40px}.og-open{min-height:28px}.og-add{width:32px;height:32px;right:4px;top:4px;font-size:18px}
}
@media(max-width:600px){.og-panel .kb-fld{margin-bottom:8px}.og-inline input{flex-basis:100%}.og-states form{flex-basis:100%}.og-states .kb-btn,.og-inline .kb-btn{min-height:40px}.og-panel .kb-mbtns{flex-wrap:wrap}}
`;
