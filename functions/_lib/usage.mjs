// Блок «Вызовы MCP» в «Командах» и счётчики «Для разработчика» в «Состоянии» (бывш. «Табель» → «Вызовы»; задача №342, слова Тёмы в №269 п.6: «Счетчик статистики ВСЕГО, СТРАНИЦ кнопок, фидов, всех mcp
// инсрументов, кто вызвал когда, автоматический поиск мертвых функций»). Три списка одной командой usage реестра:
// вызовы каждого инструмента MCP за период (счётчик воркера go, workers/go/src/mcpcalls.mjs; инструменты без вызовов — нулями из
// реестра), страницы и кнопки без нажатий за 30 дней (маячок, команда behavior: «знакомые» — те, что видели или нажимали хоть раз
// за всё время, плюс страницы меню) и функции без вызовов (scripts/deadcode.mjs при сборке — только кандидаты, удалять задачей).
import { href } from "./nav.mjs";
import { esc, when } from "./html.mjs";
import { chip, look, guestLook } from "./tchip.mjs";

import { PAGES as NAV_PAGES, SECTIONS as NAV_SECTIONS, SUBPAGES, SUBPAGE_NAMES } from "./nav.mjs";
/** Периоды счётчика вызовов MCP в команде usage: «сегодня» нужен «Активности» (её переключатель: сегодня, 7, 30, 90 дней). */
export const CALL_DAYS = [1, 7, 30, 90];
/** Окно «без нажатий» для страниц и кнопок и с чем сравниваем: всё время маячка (события хранятся 48 месяцев). */
export const SITE_DAYS = 30;
export const EVER_DAYS = 3660;

const pageKey = (host, href) => `${host}${href}`.replace(/\/$/, "") || host;

/** Счётчик воркера + список инструментов реестра → все инструменты (без вызовов — нулями), частые сверху; unused — имена без вызовов. */
export function mcpUsage(stats, names) {
  const seen = new Map((stats?.tools || []).map((t) => [t.tool, t]));
  const tools = [...new Set([...names, ...seen.keys()])]
    .map((tool) => {
      const t = seen.get(tool);
      return {
        tool,
        n: t?.n || 0,
        errors: t?.errors || 0,
        last_at: t?.last_at || null,
        actors: t?.actors || [],
        known: names.includes(tool),
      };
    })
    .sort((a, b) => b.n - a.n || a.tool.localeCompare(b.tool));
  return {
    days: stats?.days ?? null,
    since: stats?.since ?? null,
    total: stats?.total || 0,
    tools,
    called: tools.filter((t) => t.n).length,
    unused: tools.filter((t) => !t.n).map((t) => t.tool),
  };
}

/**
 * Каждая команда реестра — одной строкой «MCP · админка · JSON»: mcp — ответ mcpUsage (счётчик воркера go), surfaces — { имя: { form, api,
 * page, machine, errors } } из admin-usage.mjs (null — хранилища нет), list — [{ name, scope }] реестра. Админка = форма + страница (её
 * отрисовка), api — JSON /admin/api/, machine — NAS, IFTTT и открытые фиды. never — команды без вызовов ни с одной поверхности:
 * кандидаты на удаление задачей после 30 дней сбора (решать по ним раньше нельзя: счёт по поверхностям копится с 08.12.2026).
 */
export function commandsUsage(mcp, surfaces, list) {
  const calls = new Map((mcp?.tools || []).map((t) => [t.tool, t]));
  const rows = list
    .map(({ name, scope }) => {
      const m = calls.get(name),
        s = surfaces?.[name] || {};
      const row = {
        name,
        scope,
        mcp: m?.n || 0,
        form: s.form || 0,
        page: s.page || 0,
        api: s.api || 0,
        machine: s.machine || 0,
        errors: (m?.errors || 0) + (s.errors || 0),
      };
      row.admin = row.form + row.page;
      row.total = row.mcp + row.admin + row.api + row.machine;
      return row;
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { surfaces_known: !!surfaces, rows, never: rows.filter((r) => !r.total).map((r) => r.name) };
}

/**
 * Страницы и кнопки без нажатий за SITE_DAYS: recent и ever — ответы behavior за SITE_DAYS и за всё время, menu — пути меню сайта
 * (shared/pages.mjs), host — домен сайта. Страница «мёртвая», если в recent у неё нет просмотров; кнопка — если её (страница, подпись,
 * адрес) нет среди нажатий recent. Кнопки, которых не нажимали ни разу, маячок не знает: их здесь нет.
 */
export function siteUsage(recent, ever, { menu = [], host = "" } = {}) {
  const viewed = new Set((recent?.pages || []).filter((p) => p.views > 0).map((p) => p.page));
  const everViews = new Map((ever?.pages || []).map((p) => [p.page, p.views]));
  const keys = [
    ...new Set([...menu.filter((h) => h.startsWith("/")).map((h) => pageKey(host, h)), ...everViews.keys()]),
  ];
  const pages = keys
    .filter((k) => !viewed.has(k))
    .map((page) => ({ page, views_ever: everViews.get(page) || 0 }))
    .sort((a, b) => b.views_ever - a.views_ever || a.page.localeCompare(b.page));
  const id = (b) => `${b.page}\0${b.target}\0${b.url}`;
  const clicked = new Set((recent?.buttons || []).map(id));
  const buttons = (ever?.buttons || [])
    .filter((b) => !clicked.has(id(b)))
    .map((b) => ({ page: b.page, target: b.target, url: b.url, clicks_ever: b.clicks }));
  return { days: SITE_DAYS, pages, buttons, pages_known: keys.length, buttons_known: (ever?.buttons || []).length };
}

/**
 * Те же вызовы, но по ролям: кто сколько вызывал и чем чаще всего (для «Команда» → «Активность»). mcp — ответ mcpUsage.
 * Возвращает [{ actor, n, tools: [{ tool, n }] }], самые активные сверху; у роли инструменты — по убыванию.
 */
export function callsByRole(mcp) {
  const by = new Map();
  for (const t of mcp?.tools || [])
    for (const a of t.actors || []) {
      if (!a?.n) continue;
      const row = by.get(a.actor) || { actor: a.actor, n: 0, tools: [] };
      row.n += a.n;
      row.tools.push({ tool: t.tool, n: a.n });
      by.set(a.actor, row);
    }
  return [...by.values()]
    .map((r) => ({ ...r, tools: r.tools.sort((x, y) => y.n - x.n || x.tool.localeCompare(y.tool)) }))
    .sort((x, y) => y.n - x.n || String(x.actor).localeCompare(String(y.actor)));
}

// ---------- разметка ----------

const roleName = (roles, id) => roles.find((r) => r.id === id)?.name || id;
/** Кто вызывал: чип роли (аватар, имя) и число — тот же блок, что на доске и в «Активности». */
const who = (roles, a) => {
  const r = roles.find((x) => x.id === a.actor);
  return `<span class="us-a">${chip(r ? look(r) : guestLook(roleName(roles, a.actor)), roleName(roles, a.actor))}<b>${a.n}</b></span>`;
};
const kpi = (n, label, cls = "") => `<div class="card kpi${cls}"><b>${n}</b><span>${label}</span></div>`;

/** Разметка подраздела «Вызовы»: итоги, таблица инструментов MCP, страницы и кнопки без нажатий, кандидаты в мёртвый код. */
/** part: "mcp" — только вызовы инструментов и команд (блок «Команд»), "dev" — что открывают в админке, страницы и кнопки сайта без
 *  нажатий, функции без вызовов (блок «Для разработчика» в «Состоянии»); без part — всё подряд. Своего периода у блока нет: его задаёт страница. */
export function usageBody({ d, roles = [], error = "", part = "" }) {
  const msg = error ? `<p class="msg">${esc(error)}</p>` : "";
  const intro = `<p class="muted tl-intro">Что из сделанного используют: инструменты MCP, страницы и кнопки сайта — без нажатий за 30 дней, функции кода — без вызовов. Это кандидаты, а не приговор: убрать — задачей после проверки. Кто из ролей что вызывал — в <a href="${href("team.spend")}#activity">«Расходе»</a>.</p>`;
  if (!d) return `${msg}${part ? "" : intro}`;
  const { mcp, site, code } = d;
  const head = `<div class="tl-kpis">${kpi(`${mcp.called} из ${mcp.tools.length}`, `инструментов MCP вызывали за ${mcp.days} дн.`)}${kpi(mcp.total, "вызовов всего")}${kpi(site ? site.pages.length + site.buttons.length : "—", `страниц и кнопок без нажатий за ${SITE_DAYS} дн.`, site?.pages.length ? " tl-warn" : "")}${kpi(code ? code.candidates.length : "—", "функций без вызовов")}</div>`;
  const rows = mcp.tools
    .filter((t) => t.n)
    .map(
      (t) =>
        `<tr><td><code>${esc(t.tool)}</code>${t.known ? "" : ' <small class="muted">нет в реестре</small>'}</td><td class="us-n">${t.n}${t.errors ? ` <small class="us-err">ошибок ${t.errors}</small>` : ""}</td><td data-l="последний">${when(t.last_at)}</td><td data-l="кто"><span class="us-who">${t.actors.map((a) => who(roles, a)).join("") || "—"}</span></td></tr>`,
    )
    .join("");
  const mcpTable = `<section class="card" aria-label="Вызовы инструментов MCP"><h2>Инструменты MCP за ${mcp.days} дн.${mcp.since ? ` <small class="muted">с ${esc(mcp.since)}, UTC</small>` : ""}</h2>${rows ? `<div class="tl-wrap"><table class="tl-table us-table"><thead><tr><th scope="col">инструмент</th><th scope="col">вызовов</th><th scope="col">последний</th><th scope="col">кто сколько</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="kb-empty">Вызовов за период нет.</p>'}
${mcp.unused.length ? `<h3>Без вызовов (${mcp.unused.length})</h3><p class="us-zero">${mcp.unused.map((n) => `<code>${esc(n)}</code>`).join(" ")}</p>` : ""}</section>`;
  const siteBlock = site
    ? `<section class="card" aria-label="Страницы и кнопки без нажатий"><h2>Сайт: без нажатий за ${SITE_DAYS} дн.</h2>
<p class="muted">Знакомых страниц ${site.pages_known}, кнопок ${site.buttons_known} — те, что открывали или нажимали хоть раз за всё время, и страницы меню. Кнопку, которую не нажимали ни разу, маячок не знает.</p>
<h3>Страницы без просмотров (${site.pages.length})</h3>${site.pages.length ? `<ul class="us-list">${site.pages.map((p) => `<li><code>${esc(p.page)}</code> <small class="muted">за всё время ${p.views_ever}</small></li>`).join("")}</ul>` : '<p class="kb-empty">Таких нет.</p>'}
<h3>Кнопки без нажатий (${site.buttons.length})</h3>${site.buttons.length ? `<ul class="us-list">${site.buttons.map((b) => `<li><b>${esc(b.target || "без подписи")}</b> <small class="muted">на ${esc(b.page)}${b.url ? ` → ${esc(b.url)}` : ""} · за всё время ${b.clicks_ever}</small></li>`).join("")}</ul>` : '<p class="kb-empty">Таких нет.</p>'}</section>`
    : `<p class="msg">${esc(d.site_error || "Поведение на сайте не получено")}</p>`;
  const codeBlock = code
    ? `<section class="card" aria-label="Функции без вызовов"><h2>Код: функции без вызовов (${code.candidates.length})</h2>
<p class="muted">Поиск при сборке ${when(code.generated_at)}: файлов ${code.files}, экспортов ${code.exports}. Кандидат — экспорт, имени которого нет больше нигде в коде.</p>${code.candidates.length ? `<ul class="us-list">${code.candidates.map((c) => `<li><code>${esc(c.name)}</code> <small class="muted">${esc(c.file)}:${c.line}${c.tests ? ` · только в тестах (${c.tests})` : ""}</small></li>`).join("")}</ul>` : '<p class="kb-empty">Кандидатов нет.</p>'}</section>`
    : `<p class="msg">${esc(d.code_error || "Поиск по коду не получен")}</p>`;
  if (part === "mcp") return `${msg}${head}${commandsBlock(d.commands, mcp.days)}${mcpTable}`;
  if (part === "dev") return `${msg}${adminBlock(d.admin)}${siteBlock}${codeBlock}`;
  return `${msg}${intro}${head}${adminBlock(d.admin)}${commandsBlock(d.commands, mcp.days)}${mcpTable}${siteBlock}${codeBlock}`;
}

/** Команды реестра по поверхностям: сколько раз вызвали по MCP, из админки (форма и страница) и JSON, одна строка на команду. */
export function commandsBlock(c, days) {
  if (!c) return "";
  const cell = (n) => (n ? n : '<span class="muted">0</span>');
  const row = (r) =>
    `<tr><td><a href="${esc(commandHref(r.name))}"><code>${esc(r.name)}</code></a></td><td class="num">${cell(r.mcp)}</td><td class="num">${cell(r.admin)}</td><td class="num">${cell(r.api)}</td><td class="num">${cell(r.machine)}</td>${r.errors ? `<td class="num us-err">${r.errors}</td>` : '<td class="num muted">0</td>'}</tr>`;
  const used = c.rows
    .filter((r) => r.total)
    .map(row)
    .join("");
  return `<section class="card" aria-label="Команды по поверхностям"><h2>Команды: откуда вызывают за ${days} дн.</h2>
<p class="muted">Одна строка на команду реестра: MCP — агенты (счётчик воркера), админка — формы и отрисовка страниц, JSON — <code>/admin/api/</code>, машины — NAS, IFTTT и открытые фиды. ${c.surfaces_known ? "Счёт по поверхностям копится с 08.12.2026: «0» в первые недели ещё не значит, что команда не нужна." : "Хранилище настроек сайта не подключено: считается только MCP."}</p>
${used ? `<div class="tl-wrap"><table class="tl-table us-table"><thead><tr><th scope="col">команда</th><th scope="col">MCP</th><th scope="col">админка</th><th scope="col">JSON</th><th scope="col">машины</th><th scope="col">ошибок</th></tr></thead><tbody>${used}</tbody></table></div>` : '<p class="kb-empty">Вызовов за период нет.</p>'}
${c.never.length ? `<details><summary>Без вызовов ни с одной поверхности (${c.never.length})</summary><p class="us-zero">${c.never.map((n) => `<a href="${esc(commandHref(n))}"><code>${esc(n)}</code></a>`).join(" ")}</p></details>` : ""}</section>`;
}
const commandHref = (name) => `/admin/team/commands/${encodeURIComponent(name)}/`;

/** Журнал использования самой админки (functions/_lib/admin-usage.mjs): страницы, с чего открывали, минут в день. */
export function adminBlock(a) {
  if (a === undefined) return "";
  if (!a)
    return '<section class="card" aria-label="Использование админки"><h2>Админка: что открывают</h2><p class="muted">Журнал не ведётся: хранилище настроек сайта не подключено.</p></section>';
  if (!a.views)
    return `<section class="card" aria-label="Использование админки"><h2>Админка: что открывают</h2><p class="muted">Журнал начал копиться с этого релиза; за ${a.days} дн. переходов пока нет.</p></section>`;
  const name = (id) => PAGE_NAMES[id] || id;
  const rows = a.pages
    .map(
      (p) =>
        `<tr><td>${esc(name(p.page))}</td><td class="num">${p.n}</td><td class="num">${p.d}</td><td class="num">${p.m}</td></tr>`,
    )
    .join("");
  return `<section class="card" aria-label="Использование админки"><h2>Админка: что открывают за ${a.days} дн.</h2>
<p class="muted">Дней с данными: ${a.days_with_data}. Переходов ${a.views}, с телефона ${a.phone_share ?? 0}%. В среднем ${a.minutes_per_day ?? 0} мин в день с активностью (минута считается, если в неё открыли хоть одну страницу).</p>
<div class="tl-wrap"><table class="tl-table us-table"><thead><tr><th scope="col">страница</th><th scope="col">переходов</th><th scope="col">компьютер</th><th scope="col">телефон</th></tr></thead><tbody>${rows}</tbody></table></div></section>${elementsBlock(a.elements, a.days)}`;
}

const ZONE_NAMES = { top: "шапка", sub: "страницы раздела", bar: "нижняя панель", pop: "окно", main: "" };
const KIND_NAMES = { a: "ссылка", b: "кнопка", s: "раскрытие", x: "" };
const pageName = (id) => PAGE_NAMES[id] || id;
/** Куда ведёт цель элемента словами: страница админки по карте разделов, иначе сам маршрут; «ext:хост» — наружу. */
export function targetName(target) {
  const t = String(target || "");
  if (!t) return "";
  if (t.startsWith("ext:")) return `наружу: ${t.slice(4)}`;
  const cut = t.search(/[?#]/),
    path = cut < 0 ? t : t.slice(0, cut),
    tail = cut < 0 ? "" : t.slice(cut);
  const hit = NAV_PAGES.find((p) => p.href.replace(/\/$/, "") === path);
  if (hit) return `${pageName(hit.id)}${tail}`;
  // страница внутри пункта меню: «Команда → Команды → Матрица прав»
  const subId = Object.keys(SUBPAGES).find((id) => SUBPAGES[id].replace(/\/$/, "") === path),
    parent = subId && NAV_PAGES.find((p) => SUBPAGES[subId].startsWith(p.href));
  return parent ? `${pageName(parent.id)} → ${SUBPAGE_NAMES[subId] || subId}${tail}` : t;
}
/** Элемент словами: «кнопка «Принять» → /admin/dashboard/*\/status/approved · шапка». */
export function elementName(e) {
  const to = targetName(e.target);
  return [
    KIND_NAMES[e.kind] || "",
    e.label ? `«${e.label}»` : "",
    to ? `→ ${to}` : "",
    ZONE_NAMES[e.zone] ? `· ${ZONE_NAMES[e.zone]}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
export const ELEMENTS_TOP = 50;
/** Кнопки и ссылки админки (счётчик у каждого элемента, admin-usage.mjs): что нажимают и что показывают, но не нажимают. */
export function elementsBlock(el, days) {
  if (el === undefined) return "";
  const head = '<section class="card" aria-label="Кнопки и ссылки админки"><h2>Админка: кнопки и ссылки';
  if (!el || !el.known)
    return `${head}</h2><p class="muted">Счётчик стоит на каждой кнопке и ссылке админки и копится с этого релиза: за ${days} дн. нажатий и показов пока нет.</p></section>`;
  const row = (e) =>
    `<tr><td>${esc(pageName(e.page))}</td><td>${esc(elementName(e))}</td><td class="num">${e.n}</td><td class="num">${e.d}</td><td class="num">${e.m}</td><td class="num">${e.shown || "—"}</td></tr>`;
  const top = el.elements.slice(0, ELEMENTS_TOP).map(row).join("");
  const byPage = new Map();
  for (const e of el.never) byPage.set(e.page, [...(byPage.get(e.page) || []), e]);
  const never = [...byPage]
    .map(
      ([page, list]) =>
        `<h3>${esc(pageName(page))} (${list.length})</h3><ul class="us-list">${list.map((e) => `<li>${esc(elementName(e))} <small class="muted">показов ${e.shown}</small></li>`).join("")}</ul>`,
    )
    .join("");
  return `${head} за ${days} дн.</h2>
<p class="muted">Счётчик стоит на каждой кнопке, ссылке и раскрытии: элементов ${el.known}, нажимали ${el.clicked}, нажатий ${el.clicks}. Одинаковые элементы списка (ссылки на задачи, скетчи, короткие ссылки) считаются одним маршрутом со звёздочкой. «Показов» — сколько раз элемент был на открытой странице.</p>
${top ? `<div class="tl-wrap"><table class="tl-table us-table"><thead><tr><th scope="col">страница</th><th scope="col">элемент</th><th scope="col">нажатий</th><th scope="col">компьютер</th><th scope="col">телефон</th><th scope="col">показов</th></tr></thead><tbody>${top}</tbody></table></div>${el.elements.length > ELEMENTS_TOP ? `<p class="muted">Показаны первые ${ELEMENTS_TOP} из ${el.elements.length}; все — в JSON команды usage.</p>` : ""}` : '<p class="kb-empty">Нажатий за период нет.</p>'}
<details><summary>Показывали, но не нажимали (${el.never_total ?? el.never.length})</summary>${(el.never_total ?? 0) > el.never.length ? `<p class="muted">Показаны первые ${el.never.length}: самые частые по показам.</p>` : ""}${never || '<p class="kb-empty">Таких нет.</p>'}</details></section>`;
}
const PAGE_NAMES = {
  ...Object.fromEntries(
    NAV_PAGES.map((p) => [
      p.id,
      `${NAV_SECTIONS.find((s) => s.id === p.section).name === p.name ? "" : `${NAV_SECTIONS.find((s) => s.id === p.section).name} → `}${p.name}`,
    ]),
  ),
  task: "Задача (тред)",
  search: "Поиск",
  other: "Прочее",
};
