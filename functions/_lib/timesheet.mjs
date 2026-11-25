// «Команда» → «Время»: табель команды. Сутки по часам слева направо (Вена), роли — строками, имя справа; квадрат — час, цвет — сколько
// роль в этот час сделала на доске за период (заметки и голоса), как клетки вклада на GitHub: чем ярче, тем больше. Запуски будильника —
// в подсказке квадрата. Снизу — сколько ролей работало в каждый час, сверху — кто на связи сейчас, покрытие суток и пик.
// Только факт из базы (воркер go, src/timesheet.mjs → команда team_time); плана смен на сайте нет: расписание роли живёт в промпте
// её задачи (решение Тёмы 24.11.2026). Страница без скриптов: всё рисует сервер, подсказки — атрибутом title.
import { esc } from "./html.mjs";
import { isLive } from "../../shared/org.mjs";
import { roleColor } from "./kanban.mjs";

export const TIME_DAYS = [1, 7, 30];
const DAYS_LABEL = { 1: "сутки", 7: "7 дней", 30: "30 дней" };
const KIND_LABEL = { owner: "Тёма", ceo: "ceo", lead: "руководитель", worker: "работник", controller: "проверка" };
const pad2 = (n) => String(n).padStart(2, "0");
const hh = (h) => `${pad2(((h % 24) + 24) % 24)}:00`;
const plural = (k, one, few, many) => { const m10 = k % 10, m100 = k % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many; };
/** Время суток для полоски под часами: ночь, рассвет, день, вечер. */
const tone = (h) => (h <= 5 || h >= 22 ? "night" : h <= 7 ? "dawn" : h <= 17 ? "day" : "eve");
/** Уровень квадрата 0–4, как на GitHub: доля от самого яркого часа во всём табеле. */
export const levelOf = (n, max) => (!n || !max ? 0 : Math.min(4, Math.max(1, Math.ceil((4 * n) / max))));
/** Подряд идущие часы, где выполнено pred, → [[от, до)], с переходом через полночь. */
export function ranges(pred) {
  const on = Array.from({ length: 24 }, (_, h) => !!pred(h));
  if (on.every(Boolean)) return [[0, 24]];
  const out = [];
  for (let h = 0; h < 24; h++) if (on[h] && !on[(h + 23) % 24]) { let k = 1; while (on[(h + k) % 24]) k++; out.push([h, (h + k) % 24 || 24]); }
  return out;
}
const span = ([a, b]) => `${hh(a)}–${b === 24 ? "24:00" : hh(b)}`;
/** Первый рабочий час роли, считая от утра (05:00): так ночная смена встаёт в конец, а не в начало. */
const firstHour = (actions) => { for (let k = 0; k < 24; k++) { const h = (5 + k) % 24; if (actions[h] > 0) return k; } return 99; };
function ago(iso, now) {
  const m = Math.round((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(m)) return "";
  if (m < 60) return `${Math.max(1, m)} мин назад`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} ч назад` : `${Math.round(h / 24)} дн. назад`;
}

/** Табель для страницы и команды: строки ролей с уровнями квадратов, покрытие по часам, пробелы, пик, кто на связи. */
export function timeModel(data, now = Date.now()) {
  const days = TIME_DAYS.includes(Number(data?.days)) ? Number(data.days) : 7;
  const roles = (data?.roles || []).map((r) => ({ ...r, actions: Array.isArray(r.actions) && r.actions.length === 24 ? r.actions.map((n) => Number(n) || 0) : Array(24).fill(0), wakes: Array.isArray(r.wakes) && r.wakes.length === 24 ? r.wakes.map((n) => Number(n) || 0) : Array(24).fill(0) }));
  const max = Math.max(0, ...roles.flatMap((r) => r.actions));
  const coverage = Array.from({ length: 24 }, (_, h) => roles.filter((r) => r.actions[h] > 0).length);
  const rows = roles.map((r) => {
    const live = isLive(r, now);
    const status = r.kind === "owner" ? "по доске" : live ? "на связи" : r.last_seen_at ? `вход ${ago(r.last_seen_at, now)}` : r.has_token ? "входов по токену не было" : "без токена";
    return { ...r, live, status, levels: r.actions.map((n) => levelOf(n, max)), first: firstHour(r.actions), color: roleColor(r.id) };
  }).sort((a, b) => a.first - b.first || b.total - a.total || String(a.name).localeCompare(String(b.name), "ru"));
  const covered = coverage.filter((n) => n > 0).length;
  const gaps = covered ? ranges((h) => coverage[h] === 0) : [];
  const peakN = Math.max(0, ...coverage), peak = peakN ? coverage.indexOf(peakN) : null;
  const working = rows.filter((r) => r.total > 0);
  return {
    days, now_hour: Number.isInteger(data?.now_hour) ? data.now_hour : null, max, rows, coverage, covered, gaps, peak, peak_n: peakN,
    live: rows.filter((r) => r.live), working: working.length, total: rows.reduce((s, r) => s + (r.total || 0), 0), woken: rows.reduce((s, r) => s + (r.woken || 0), 0),
  };
}

/** Одна строка для команды MCP и подписи: сколько работало, покрытие, пик, кто на связи. */
export function timeSummary(m) {
  const parts = [`за ${DAYS_LABEL[m.days]}: работали ${m.working} из ${m.rows.length} ${plural(m.rows.length, "роли", "ролей", "ролей")}, ${m.total} ${plural(m.total, "действие", "действия", "действий")} на доске`];
  parts.push(`покрытие ${m.covered} из 24 ч${m.gaps.length ? ` (никого: ${m.gaps.map(span).join(", ")})` : ""}`);
  if (m.peak != null) parts.push(`пик ${span([m.peak, m.peak + 1])} — ${m.peak_n} ${plural(m.peak_n, "роль", "роли", "ролей")}`);
  parts.push(m.live.length ? `на связи: ${m.live.map((r) => r.name).join(", ")}` : "сейчас никто не на связи");
  return parts.join("; ");
}

/** Разметка вкладки: сводка, табель, легенда. base — адрес «Команды». */
export function timeBody({ m, base = "/admin/dashboard", error = "" }) {
  const daysNav = `<nav class="ts-days" aria-label="Период">${TIME_DAYS.map((d) => `<a href="${base}?view=time${d === 7 ? "" : `&amp;days=${d}`}"${d === m.days ? ' class="cur" aria-current="true"' : ""}>${DAYS_LABEL[d]}</a>`).join("")}</nav>`;
  const chips = (list) => list.map((r) => `<span class="ts-chip"><i class="ts-dot" style="--c:${r.color}"></i>${esc(r.name)}</span>`).join("");
  const nowH = m.now_hour;
  const cards = `<div class="ts-sum">
<div class="card kpi"><span>Сейчас на связи</span><b>${m.live.length}<small> из ${m.rows.length}</small></b>${m.live.length ? `<div class="ts-chips">${chips(m.live)}</div>` : '<small>никто не входил по токену последние 5 минут</small>'}</div>
<div class="card kpi"><span>Покрытие суток</span><b>${m.covered}<small> из 24 ч</small></b><small class="${m.gaps.length ? "ts-warn" : ""}">${m.covered === 0 ? "за период на доске никого" : m.gaps.length ? `никого: ${m.gaps.map(span).join(", ")}` : "в каждый час кто-то работал"}</small></div>
<div class="card kpi"><span>Пик</span><b>${m.peak != null ? hh(m.peak) : "—"}</b><small>${m.peak != null ? `${m.peak_n} ${plural(m.peak_n, "роль", "роли", "ролей")} · всего ${m.total} ${plural(m.total, "действие", "действия", "действий")}${m.woken ? ` · запусков будильника ${m.woken}` : ""}` : "действий за период нет"}</small></div>
</div>`;
  const head = `<div class="ts-row ts-head" aria-hidden="true">${Array.from({ length: 24 }, (_, h) => `<span class="ts-h t-${tone(h)}${h === nowH ? " now" : ""}">${h % 3 === 0 ? pad2(h) : ""}</span>`).join("")}<span class="ts-who">роль</span></div>`;
  const row = (r) => {
    const active = r.actions.map((n, h) => (n ? h : null)).filter((h) => h != null);
    const label = `${r.name}: ${active.length ? `работала в ${ranges((h) => r.actions[h] > 0).map(span).join(", ")}` : "за период на доске ничего"}`;
    const cells = r.levels.map((l, h) => `<i class="ts-c l${l}${h === nowH ? " now" : ""}" title="${esc(`${r.name} · ${span([h, h + 1])}: ${r.actions[h]} ${plural(r.actions[h], "действие", "действия", "действий")}${r.wakes[h] ? `, будильник ${r.wakes[h]}` : ""}`)}"></i>`).join("");
    return `<div class="ts-row${r.total ? "" : " idle"}" role="img" aria-label="${esc(label)}">${cells}<span class="ts-who"><i class="ts-av${r.live ? " live" : ""}" style="--c:${r.color}">${esc([...String(r.name || "?")][0]?.toUpperCase() || "?")}</i><span class="ts-name"><b>${esc(r.name)}</b><em>${r.total} · ${r.active_hours} ч</em></span><span class="ts-st${r.live ? " on" : ""}">${esc(KIND_LABEL[r.kind] || r.kind)} · ${esc(r.status)}</span></span></div>`;
  };
  const cov = `<div class="ts-row ts-cov" role="img" aria-label="${esc(`Сколько ролей работало в каждый час: ${m.coverage.join(", ")}`)}">${m.coverage.map((n, h) => `<i class="ts-n${n ? "" : " zero"}${h === nowH ? " now" : ""}" title="${esc(`${span([h, h + 1])}: ${n} ${plural(n, "роль", "роли", "ролей")}`)}">${n || ""}</i>`).join("")}<span class="ts-who"><b>сколько работало</b></span></div>`;
  const legend = `<p class="ts-legend"><span>меньше</span>${[0, 1, 2, 3, 4].map((l) => `<i class="ts-c l${l}"></i>`).join("")}<span>больше</span><span class="ts-sep">рамка — текущий час (Вена)</span></p>`;
  const grid = m.rows.length ? `<div class="ts-grid">${head}${m.rows.map(row).join("")}${cov}</div>` : '<p class="muted">В штате пока никого: роли заводятся в «Штате».</p>';
  return `${error ? `<p class="msg">${esc(error)}</p>` : ""}<div class="ts-top"><p class="muted">Табель: когда роли на самом деле работали — по часам суток по Вене. Квадрат — час, цвет — сколько роль сделала на доске (заметки и голоса) за период; запуски будильника — в подсказке. Расписание роли задаётся в промпте её задачи.</p>${daysNav}</div>
${cards}
<section class="card ts-card" aria-label="Табель по часам">${legend}${grid}</section>`;
}

export const TIME_CSS = `
.ts-top{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;justify-content:space-between;margin:6px 0 4px}.ts-top p{margin:0;max-width:78ch}
.ts-days{display:flex;gap:6px}.ts-days a{font-size:12px;font-weight:600;text-decoration:none;color:var(--mute);border:1px solid var(--line2);border-radius:5px;padding:4px 10px;min-height:30px;display:inline-flex;align-items:center}.ts-days a.cur{color:var(--accent);border-color:var(--accent)}.ts-days a:hover{color:var(--text)}
.ts-sum{display:grid;gap:14px;grid-template-columns:repeat(3,minmax(0,1fr))}.ts-sum .card{margin:8px 0 0}.ts-sum small{display:block;margin-top:4px;line-height:1.4}.ts-sum b small{display:inline;font-size:13px}.ts-warn{color:var(--warn)!important}
.ts-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}.ts-chip{display:inline-flex;align-items:center;gap:5px;font-size:12px;border:1px solid var(--line2);border-radius:999px;padding:1px 8px 1px 6px}
.ts-dot{width:7px;height:7px;border-radius:50%;background:var(--c);box-shadow:0 0 6px var(--c)}
.ts-card{--c:12px;--g:3px;overflow:hidden}
.ts-legend{display:flex;flex-wrap:wrap;align-items:center;gap:3px;margin:0 0 12px;font-size:11px;color:var(--mute)}.ts-legend span{margin:0 4px}.ts-legend .ts-sep{margin-left:14px}
.ts-grid{display:grid;gap:4px}
.ts-row{display:grid;grid-template-columns:repeat(24,var(--c)) minmax(0,1fr);column-gap:var(--g);align-items:center}
.ts-head{align-items:end;padding-bottom:2px}.ts-h{font-size:10px;line-height:1;color:var(--mute);height:16px;border-bottom:2px solid;white-space:nowrap;overflow:visible}
.ts-h.t-night{border-color:#2a2f6b}.ts-h.t-dawn{border-color:#8a5a3c}.ts-h.t-day{border-color:#8a7a3c}.ts-h.t-eve{border-color:#5d3f73}.ts-h.now{color:var(--accent)}
.ts-c{display:block;width:var(--c);height:var(--c);border-radius:2px;background:#161b22;outline:1px solid rgba(240,246,252,.05);outline-offset:-1px}
.ts-c.l1{background:#0e4429}.ts-c.l2{background:#006d32}.ts-c.l3{background:#26a641}.ts-c.l4{background:#39d353}
.ts-c.now,.ts-n.now{outline:1px solid var(--accent);outline-offset:0}
.ts-row.idle .ts-who{opacity:.55}
.ts-who{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:8px;align-items:center;padding-left:12px;min-width:0;font-size:12px}
.ts-head .ts-who,.ts-cov .ts-who{display:block;color:var(--mute);font-size:11px}.ts-cov .ts-who b{font-weight:600}
.ts-av{grid-row:span 2;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-style:normal;font-size:11px;font-weight:700;color:var(--c);border:1px solid color-mix(in srgb,var(--c) 55%,transparent);background:color-mix(in srgb,var(--c) 12%,var(--panel))}
.ts-av.live{box-shadow:0 0 0 2px var(--panel),0 0 0 3px var(--ok)}
.ts-name{display:flex;gap:6px;align-items:baseline;min-width:0}.ts-name b{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ts-name em{font-style:normal;font-size:11px;color:var(--mute);white-space:nowrap}
.ts-st{font-size:11px;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ts-st.on{color:var(--ok)}
.ts-cov{border-top:1px solid var(--line);padding-top:6px;margin-top:2px}.ts-n{display:block;width:var(--c);height:var(--c);font-style:normal;font-size:9px;line-height:var(--c);text-align:center;color:var(--ok);font-variant-numeric:tabular-nums}.ts-n.zero{background:rgba(227,179,65,.14);border-radius:2px}
@media(max-width:900px){.ts-sum{grid-template-columns:1fr}}
@media(max-width:600px){.ts-card{--c:11px;--g:2px}.ts-row{grid-template-columns:repeat(24,var(--c))}.ts-who{grid-column:1/-1;order:-1;padding:6px 0 2px}.ts-head .ts-who{display:none}.ts-row+.ts-row{margin-top:2px}.ts-days a{min-height:36px}}
`;
