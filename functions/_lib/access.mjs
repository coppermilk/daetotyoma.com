// «Команда» → «Табель» → «Доступы»: кто из ролей какой инструмент MCP может вызвать (просьба Тёмы 29.11.2026, задача №272).
// Таблица не держит своего списка прав: она спрашивает ту же функцию visible(), которой сервер MCP (mcp-server.mjs) отбирает
// инструменты в tools/list и отказывает в tools/call, у того же реестра COMMANDS, а право роли (rightOf) — то же, что вход по токену
// (mcp-tokens.mjs). Внутри команды есть и правила по виду роли (принять задачу — руководитель, нанять — Тёма и т. д.): их словами
// даёт RIGHTS (shared/org.mjs), таблица показывает их легендой. Страница без скриптов: всё рисует сервер.
import { COMMANDS } from "./commands.mjs";
import { OWNER, rightOf } from "./mcp-tokens.mjs";
import { RIGHTS, hired } from "../../shared/org.mjs";
import { esc } from "./html.mjs";

/** Что видит вызывающий: чтение — все; запись — право write; scope admin — только владелец через OAuth (решение Тёмы 28.11.2026). */
export const visible = (who) => COMMANDS.filter((c) => c.scope === "read" || (who?.right === "write" && c.scope === "write") || (who?.admin === true && who.right === "write" && c.scope === "admin"));

/** Кто за ролью штата для сервера MCP — как его собирает вход (mcp-tokens.mjs): владелец — с флагом admin, роль — с правом rightOf. */
export const whoOfRole = (role) => (role?.kind === "owner" ? { ...OWNER, admin: true } : { id: role.id, name: role.name, kind: role.kind, state: role.state, right: rightOf(role) });

const SCOPES = [["read", "Чтение — все роли"], ["write", "Запись — роли, кроме тех, что на паузе"], ["admin", "Только Тёма (вход через OAuth)"]];
const KIND_ORDER = { owner: 0, ceo: 1, lead: 2, worker: 3, controller: 4, service: 5 };

/**
 * Таблица доступов: колонки — Тёма и нанятые агенты (по отделам из базы, в отделе руководитель первым), строки — инструменты MCP
 * по группам scope. can[i][j] — может ли колонка j вызвать инструмент i, ровно как решит сервер. Людей без токена (mode human)
 * в колонках нет: к MCP им не войти.
 */
export function accessModel({ roles = [], departments = [] } = {}) {
  const order = new Map((departments || []).map((d, i) => [d.id, i]));
  const deptName = new Map((departments || []).map((d) => [d.id, d.name]));
  const owner = (roles || []).find((r) => r.kind === "owner") || OWNER;
  const agents = (roles || []).filter((r) => r.kind !== "owner" && r.mode !== "human" && hired(r))
    .sort((a, b) => (order.get(a.dept) ?? 99) - (order.get(b.dept) ?? 99) || (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || String(a.name).localeCompare(String(b.name), "ru"));
  const cols = [{ ...owner, name: "Тёма", dept_name: "" }, ...agents.map((r) => ({ ...r, dept_name: deptName.get(r.dept) || "" }))];
  const sees = cols.map((r) => new Set(visible(whoOfRole(r)).map((c) => c.name)));
  const groups = SCOPES.map(([scope, label]) => ({ scope, label, tools: COMMANDS.filter((c) => c.scope === scope).map((c) => ({ name: c.name, title: c.title, can: sees.map((s) => s.has(c.name)) })) })).filter((g) => g.tools.length);
  return { cols, groups, tools: COMMANDS.length, counts: sees.map((s) => s.size) };
}

/** Отделы колонок подряд: [название, сколько колонок] — для строки заголовка над именами. */
function deptSpans(cols) {
  const out = [];
  for (const c of cols) { const last = out[out.length - 1]; if (last && last[0] === c.dept_name) last[1]++; else out.push([c.dept_name, 1]); }
  return out;
}

/** Разметка подраздела «Доступы». */
export function accessBody({ m, error = "" }) {
  const paused = m.cols.filter((c) => c.state === "paused");
  const intro = `<p class="muted ac-intro">Какие инструменты MCP видит и может вызвать каждая роль — по той же проверке, что делает сервер (реестр команд, право роли по токену). Всего инструментов ${m.tools}; запись запирает пауза роли, команды «только Тёма» доступны лишь владельцу через OAuth. Что роль может сделать внутри инструмента, решает её вид — легенда под таблицей.${paused.length ? ` На паузе сейчас: ${paused.map((c) => esc(c.name)).join(", ")}.` : ""}</p>`;
  const depts = `<tr class="ac-dept"><th></th>${deptSpans(m.cols).map(([name, n]) => `<th colspan="${n}">${esc(name)}</th>`).join("")}</tr>`;
  const names = `<tr class="ac-names"><th scope="col" class="ac-tool">инструмент</th>${m.cols.map((c, j) => `<th scope="col" title="${esc(`${c.name} · ${c.kind}${c.state === "paused" ? " · на паузе" : ""}${c.has_token === false && c.kind !== "owner" ? " · токена нет" : ""} · может ${m.counts[j]} из ${m.tools}`)}"${c.state === "paused" ? ' class="ac-paused"' : ""}><span>${esc(c.name)}</span></th>`).join("")}</tr>`;
  const counts = `<tr class="ac-count"><th scope="row" class="ac-tool">может, из ${m.tools}</th>${m.counts.map((n) => `<td>${n}</td>`).join("")}</tr>`;
  const rows = m.groups.map((g) => `<tr class="ac-group"><th colspan="${m.cols.length + 1}" scope="rowgroup">${esc(g.label)} · ${g.tools.length}</th></tr>${g.tools.map((t) => `<tr><th scope="row" class="ac-tool"><code>${esc(t.name)}</code><small>${esc(t.title || "")}</small></th>${t.can.map((ok, j) => `<td class="${ok ? "ac-y" : "ac-n"}" title="${esc(`${m.cols[j].name} · ${t.name}: ${ok ? "может" : "нет"}`)}">${ok ? "да" : "нет"}</td>`).join("")}</tr>`).join("")}`).join("");
  const legend = `<dl class="ac-legend">${Object.entries(RIGHTS).map(([kind, text]) => `<dt>${esc(kind)}</dt><dd>${esc(text)}</dd>`).join("")}</dl>`;
  return `${error ? `<p class="msg">${esc(error)}</p>` : ""}${intro}
<section class="card ac-card" aria-label="Доступы ролей к инструментам MCP"><div class="scroll wide"><table class="ac-table">${depts}${names}${counts}${rows}</table></div></section>
<section class="card" aria-label="Права по видам ролей"><h2>Права по видам ролей</h2>${legend}</section>`;
}

export const ACCESS_CSS = `
.ac-intro{max-width:86ch;margin:6px 0 4px}
.ac-table{border-collapse:separate;border-spacing:0;font-size:12px}
.ac-table th,.ac-table td{padding:3px 4px;text-align:center;border-bottom:1px solid var(--line)}
.ac-table .ac-tool{position:sticky;left:0;z-index:1;background:var(--panel);text-align:left;min-width:150px;max-width:220px;white-space:normal}
.ac-tool code{display:block;font-size:12px;text-transform:none}.ac-tool small{display:block;color:var(--mute);font-size:11px;font-weight:400}
.ac-dept th{font-size:11px;color:var(--mute);font-weight:600;border-left:1px solid var(--line2)}.ac-dept th:first-child{border-left:0}
.ac-names th{vertical-align:bottom;height:120px}.ac-names th span{writing-mode:vertical-rl;transform:rotate(180deg);white-space:nowrap;font-weight:600}
.ac-names th.ac-tool{vertical-align:bottom;color:var(--mute);font-weight:400}.ac-paused span{color:var(--warn)}
.ac-count td{font-variant-numeric:tabular-nums;color:var(--accent);font-weight:600}
.ac-group th{text-align:left;color:var(--mute);font-weight:600;padding-top:10px}
.ac-y{color:var(--ok)}.ac-n{color:var(--mute);opacity:.55}
.ac-legend{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 14px;margin:0;font-size:13px}.ac-legend dt{font-weight:600}.ac-legend dd{margin:0;color:var(--mute)}
@media(max-width:600px){.ac-table .ac-tool{min-width:120px;max-width:140px}.ac-legend{grid-template-columns:1fr}.ac-legend dd{margin-bottom:6px}}
`;
