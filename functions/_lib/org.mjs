// Staff as a graph, the «Staff» view of the Team page: from Tyoma down it branches by department (departments are database data,
// fully configurable from the admin: «+ Department», a department card, empty departments are visible too), inside a department — the
// reporting tree; a role has a state (planned · paused); department and «planned» chips on top (the admin has no phases; the phase
// field in the database and team_hire remain). No kind labels such as controller/director/assignee in the interface.
// A planned role is dimmed and hired by a button in its card (an agent gets a token once). The markup is server-side and works without
// scripts: a role is a link to its page (/admin/team/staff/<id>/, role.mjs), «+» is a link ?add=<id>: the hire form appears under the
// graph; with /admin/staff.js the hire and department forms open as a window, drag and drop, token and «undo» work without reload.
// Data and rules only through registry commands (team, team_hire, team_state, team_update, team_dept); the tree and rights are
// shared/org.mjs, the go worker decides.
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
/** A role id as a noticeable chip: the role is found by it on the board, in tasks, in «для-…» tags and in the wake setup. */
const idChip = (r) => `<span class="og-id" title="${t("org.idTitle")}">${esc(r.id)}</span>`;

const stateText = (r) =>
  r.state === "planned"
    ? t("org.statePlanned")
    : r.state === "paused"
      ? `${t("org.statePausedSince", { at: when(r.paused_at) })}${r.paused_by ? ` (${r.paused_by})` : ""}${r.pause_note ? `: ${r.pause_note}` : ""}`
      : r.state === "fired"
        ? t("org.stateFired")
        : t("org.stateActive");
/** Who does the work: «А», «Ч», «А+Ч» — a badge on the node and in the card. */
/** The «who does the work» badge only for non-agents: everyone on the team is an agent, «А» on every node would be noise. */
const modeBadge = (r) =>
  modeOf(r) === "agent"
    ? ""
    : `<span class="og-st mode m-${esc(modeOf(r))}" title="${esc(MODE_NAMES[modeOf(r)] || "")}">${esc(MODE_SHORT[modeOf(r)] || "")}</span>`;

// ---------- filters: department, planned ----------

/** Filters of the staff view from the address: dept (department id or empty), planned ("0" — hide planned roles). */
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
/** A role passes the planned filter; the owner always does. */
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

// ---------- graph ----------

function nodeHtml(r, { base, parent }) {
  const flags = [
    modeBadge(r),
    r.state === "planned" ? `<span class="og-st plan">${t("org.planned")}</span>` : "",
    r.state === "paused" ? `<span class="og-st bad">${t("org.paused")}</span>` : "",
    hasToken(r) && !r.has_token ? `<span class="og-st bad">${t("org.noKey")}</span>` : "",
    // ranking place: a number from the board over 30 days, details in the role card
    r.rating
      ? `<span class="og-st og-rank${r.rating.place === 1 ? " top" : ""}" title="${t("org.rankTitle", { place: r.rating.place, of: r.rating.of, score: r.rating.score })}">${t("org.rank", { place: r.rating.place, of: r.rating.of })}</span>`
      : "",
    // «queue N» — a link to the board filtered by this assignee (?who=, like the agent load chips)
    (r.stats?.queue || 0) > 0
      ? `<a class="og-st og-queue" href="${viewHref("board", { who: r.id })}" draggable="false" title="${t("org.queueTitle")}">${t("org.queue", { count: r.stats.queue })}</a>`
      : "",
  ].join("");
  const root = r.kind === "owner";
  const sub = "";
  // node border — the department colour (--dc, the same as the avatar); «online» — a green dot on the avatar (one on all screens): the role signed in to the site by token in the last 5 minutes (shared/org.mjs, isLive)
  const l = look(r),
    live = l.live;
  const time = live ? esc(when(r.last_seen_at, { hour: "2-digit", minute: "2-digit" })) : "";
  const seen = live ? ` · ${r.kind === "owner" ? t("org.liveAdmin", { time }) : t("org.liveKey", { time })}` : "";
  return `<div class="og-node k-${esc(r.kind)} st-${esc(r.state)}${live ? " live" : ""}" id="r-${esc(r.id)}" data-id="${esc(r.id)}" data-boss="${esc(parent || "")}" data-kind="${esc(r.kind)}" data-dept="${esc(r.dept || "")}" style="--dc:${esc(l.color)}"${root ? "" : ' draggable="true"'}>
<a class="og-open" href="${roleHref(r.id)}" draggable="false" title="${t("org.openCard", { name: esc(r.name) })}${seen}">${av(l, "md")}<span class="og-name">${esc(r.name)}</span>${live ? `<span class="sr-only"> ${t("team.liveSr")}</span>` : ""}</a>
${sub ? `<span class="og-who">${sub}</span>` : ""}<span class="og-sub">${idChip(r)}${flags}</span>
${r.kind === "human" ? "" : `<a class="og-add" href="${viewHref("staff")}?add=${encodeURIComponent(r.id)}#og-panel" draggable="false" title="${t("org.addUnder")}" aria-label="${t("org.addUnderAria", { name: esc(r.name) })}">+</a>`}</div>`;
}

/** The tree from Tyoma down: ceo under Tyoma (.og-hub), under it branches by department: subordinates are grouped by department in
 *  .og-dept blocks (title, hired / planned), inside — the ordinary reporting tree. Grouping only here: buildTree and its rules do not
 *  change. Filters cut roles before the tree; subordinates of hidden roles then rise to the root (their department stays theirs). */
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
  // departments — all from the database, empty ones too (just created — they are visible and a role can be added); «No department» — only if someone is there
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
  // rule: only ceo reports to Tyoma — departments branch under it; whatever else hangs on Tyoma (mail, roles not yet moved) goes by department next to it
  const hub = top.find((r) => r.kind === "ceo");
  const hubLi = hub
    ? `<li class="og-hub">${nodeHtml(hub, { base, parent: tree.root.id })}${depts(tree.kids.get(hub.id) || [])}</li>`
    : "";
  const rest = groupsOf(
    top.filter((r) => r !== hub),
    !hub,
  ); // without ceo departments branch right from Tyoma
  return `<div class="og-scroll"><ul class="og-tree" aria-label="${t("org.treeAria")}"><li>${nodeHtml(tree.root, { base, parent: null })}${hubLi || rest.length ? `<ul class="og-depts">${hubLi}${rest.map(deptBlock).join("")}</ul>` : ""}</li></ul></div>`;
}

function statusLine(roles) {
  // team size — one definition with «Usage» (shared/org.mjs → teamSize): the team is Tyoma and the hired roles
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

/** Under whom a new department role goes: its lead, otherwise ceo, otherwise Tyoma (the same rule as defaultBoss). */
const addUnder = (roles, dept) => deptHead(roles, dept)?.id || defaultBoss(roles, { kind: "worker", dept });

/** What the script replaces on refresh (#og): the state line, chips, graph, hint, fired roles. */
export function orgInner(roles, base = "/admin/dashboard", f = { dept: "", planned: true }, departments = []) {
  return `${statusLine(roles)}${filterBar(roles, base, f, departments)}${graphHtml(roles, base, f, departments)}
<p class="kb-hint">${t("org.hint")}</p>${firedList(roles)}`;
}

// ---------- role card and hiring ----------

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
/** Rights in words: whom tasks may be given to and who accepts — instead of kind labels. */
const rightsLine = (r) => esc(RIGHTS[r.kind] || "");

/** Shared card fields: department, who does the work, rights as checkboxes. Zone, metric, schedule and method are in the role brief (briefBlock). */
function roleFields(r = {}, { editing = false, departments = [] } = {}) {
  const mode = modeOf(r.kind ? r : { ...r, kind: "worker" });
  const fixedKind = r.kind === "ceo" || r.kind === "owner";
  return `<div class="kb-two">${fld(t("org.dept"), select("dept", deptOptions(departments), r.dept || ""))}${fld(t("org.mode"), select("mode", modeOptions(), mode), t("org.modeNote"))}</div>
${fixedKind ? `<p class="muted">${t("org.rights", { rights: rightsLine(r) })}</p>` : `<div class="og-rights">${check("leads", t("org.leads"), r.kind === "lead")}${check("controls", t("org.controls"), r.kind === "controller")}${check("service", t("org.service"), r.kind === "service")}</div>`}`;
}

export function hirePanel({ roles, base, boss = "", dept = "", departments = [] }) {
  const near = roles.find((r) => r.id === boss); // «+» was pressed on this role: the new one goes to its department, under the department lead
  const into = (departments || []).some((d) => d.id === dept) ? dept : near?.dept || null; // «+ role» in the department header (&in=<id>) — into this department
  const opts = bossOptions(roles, null, { kind: "worker", dept: into }).filter(
    (r) => r.kind === "owner" || r.kind === "ceo" || r.kind === "lead",
  );
  const fallback = defaultBoss(roles, { kind: "worker", dept: into }); // department lead, ceo, Tyoma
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

/** Department card (&deptcard=<id>) or a new department (&deptnew=1): name, description, order, «+ role in department», remove an empty one.
 *  A department is database data only (team_dept); the id does not change — roles know their department by it. */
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

// ---------- how the role works: memo, runs, week, next catchup, hiring ----------

const vt = (iso) => when(iso);
const bytes = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
const kb = (n) => t("org.kb", { size: (n / 1024).toFixed(1).replace(".", ",") });
/**
 * OAuth connections of the card (command oauth_grants for this role; for Tyoma — the owner's): the app (name as the app says it),
 * return host, when connected and the last sign-in, «disconnect» (oauth_revoke). grants === null — the list was not received.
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

/** The whole staff section: chips and the graph with a hint, the card or hire form under it (when chosen by a link), the window and toast for the script. */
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

// Shared pieces of the role form — for the role page (role.mjs)
export { fld, select, check, roleFields, idChip };
