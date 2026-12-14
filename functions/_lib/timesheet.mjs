// «Команда» → «Расход», блок «Активность» (бывш. «Табель» → «Время»): табель команды. Сутки по часам слева направо (Вена), роли — строками, имя справа; квадрат — час, цвет — сколько
// роль в этот час сделала на доске за период (заметки и голоса), как клетки вклада на GitHub: чем ярче, тем больше. Запуски будильника —
// в подсказке квадрата. Снизу — сколько ролей работало в каждый час, сверху — кто на связи сейчас, покрытие суток и пик.
// Только факт из базы (воркер go, src/timesheet.mjs → команда team_time); плана смен на сайте нет: расписание роли — cron её
// рутины и строка в брифе роли (решение Тёмы 28.11.2026). Страница без скриптов: всё рисует сервер, подсказки — атрибутом title.
import { PERIOD_NAMES } from "./periods.mjs";
import { viewHref, href, roleHref } from "./nav.mjs";
import { esc } from "./html.mjs";
import { chip, look } from "./tchip.mjs";
import { t } from "../../shared/phrases/admin.mjs";

export const TIME_DAYS = [1, 7, 30];
/** Периоды страницы «Активность»: табель по часам — сегодня, 7 и 30 дней; вызовы MCP по ролям — те же и ещё 90. */
export const ACTIVITY_DAYS = [1, 7, 30, 90];
const DAYS_LABEL = PERIOD_NAMES;
/** The kind of a role under its name, in the language of the request. */
const kindLabel = (kind) =>
  ({
    owner: t("timesheet.kindOwner"),
    ceo: "ceo",
    lead: t("timesheet.kindLead"),
    worker: t("timesheet.kindWorker"),
    controller: t("timesheet.kindController"),
    service: t("timesheet.kindService"),
  })[kind];
// counts are written as they come, without separators (as the page did before the catalogs): {count}, the form by n
const actions = (n) => t("timesheet.actions", { n, count: n });
const rolesN = (n) => t("timesheet.roles", { n, count: n });
const pad2 = (n) => String(n).padStart(2, "0");
const hh = (h) => `${pad2(((h % 24) + 24) % 24)}:00`;
/** Время суток для полоски под часами: ночь, рассвет, день, вечер. */
const tone = (h) => (h <= 5 || h >= 22 ? "night" : h <= 7 ? "dawn" : h <= 17 ? "day" : "eve");
/** Уровень квадрата 0–4, как на GitHub: доля от самого яркого часа во всём табеле. */
export const levelOf = (n, max) => (!n || !max ? 0 : Math.min(4, Math.max(1, Math.ceil((4 * n) / max))));
/** Подряд идущие часы, где выполнено pred, → [[от, до)], с переходом через полночь. */
export function ranges(pred) {
  const on = Array.from({ length: 24 }, (_, h) => !!pred(h));
  if (on.every(Boolean)) return [[0, 24]];
  const out = [];
  for (let h = 0; h < 24; h++)
    if (on[h] && !on[(h + 23) % 24]) {
      let k = 1;
      while (on[(h + k) % 24]) k++;
      out.push([h, (h + k) % 24 || 24]);
    }
  return out;
}
const span = ([a, b]) => `${hh(a)}–${b === 24 ? "24:00" : hh(b)}`;
/** Первый рабочий час роли, считая от утра (05:00): так ночная смена встаёт в конец, а не в начало. */
const firstHour = (actions) => {
  for (let k = 0; k < 24; k++) {
    const h = (5 + k) % 24;
    if (actions[h] > 0) return k;
  }
  return 99;
};
function ago(iso, now) {
  const m = Math.round((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(m)) return "";
  if (m < 60) return t("timesheet.minAgo", { min: Math.max(1, m) });
  const h = Math.round(m / 60);
  return h < 48 ? t("timesheet.hoursAgo", { h }) : t("timesheet.daysAgo", { d: Math.round(h / 24) });
}

/** Табель для страницы и команды: строки ролей с уровнями квадратов, покрытие по часам, пробелы, пик, кто на связи. */
export function timeModel(data, now = Date.now()) {
  const days = TIME_DAYS.includes(Number(data?.days)) ? Number(data.days) : 7;
  const roles = (data?.roles || []).map((r) => ({
    ...r,
    actions:
      Array.isArray(r.actions) && r.actions.length === 24 ? r.actions.map((n) => Number(n) || 0) : Array(24).fill(0),
    wakes: Array.isArray(r.wakes) && r.wakes.length === 24 ? r.wakes.map((n) => Number(n) || 0) : Array(24).fill(0),
  }));
  const max = Math.max(0, ...roles.flatMap((r) => r.actions));
  const nowHour = Number.isInteger(data?.now_hour) ? data.now_hour : null;
  // «сегодня»: часы позже текущего (Вена) ещё не наступили — не пробел и не ноль, а пусто
  const hours = days === 1 && nowHour != null ? nowHour + 1 : 24,
    future = (h) => h >= hours;
  const coverage = Array.from({ length: 24 }, (_, h) => roles.filter((r) => r.actions[h] > 0).length);
  const rows = roles
    .map((r) => {
      const l = look(r, now),
        live = l.live;
      const status = live
        ? t("timesheet.live")
        : r.kind === "owner"
          ? t("timesheet.byBoard")
          : r.last_seen_at
            ? t("timesheet.seen", { ago: ago(r.last_seen_at, now) })
            : r.has_token
              ? t("timesheet.noLogins")
              : t("timesheet.noKey");
      return {
        ...r,
        live,
        status,
        levels: r.actions.map((n) => levelOf(n, max)),
        first: firstHour(r.actions),
        look: l,
        color: l.color,
      };
    })
    .sort((a, b) => a.first - b.first || b.total - a.total || String(a.name).localeCompare(String(b.name), "ru"));
  const covered = coverage.filter((n) => n > 0).length;
  const gaps = covered ? ranges((h) => !future(h) && coverage[h] === 0) : [];
  const peakN = Math.max(0, ...coverage),
    peak = peakN ? coverage.indexOf(peakN) : null;
  const working = rows.filter((r) => r.total > 0);
  return {
    days,
    now_hour: nowHour,
    hours,
    future,
    max,
    rows,
    coverage,
    covered,
    gaps,
    peak,
    peak_n: peakN,
    live: rows.filter((r) => r.live),
    working: working.length,
    total: rows.reduce((s, r) => s + (r.total || 0), 0),
    woken: rows.reduce((s, r) => s + (r.woken || 0), 0),
  };
}

/** Одна строка для команды MCP и подписи: сколько работало, покрытие, пик, кто на связи. */
export function timeSummary(m) {
  const parts = [
    t("timesheet.summary", {
      period: DAYS_LABEL[m.days],
      working: m.working,
      rows: m.rows.length,
      actions: actions(m.total),
    }),
  ];
  parts.push(
    m.gaps.length
      ? t("timesheet.coverageGaps", { covered: m.covered, hours: m.hours, gaps: m.gaps.map(span).join(", ") })
      : t("timesheet.coverage", { covered: m.covered, hours: m.hours }),
  );
  if (m.peak != null)
    parts.push(t("timesheet.peakLine", { span: span([m.peak, m.peak + 1]), roles: rolesN(m.peak_n) }));
  parts.push(
    m.live.length
      ? t("timesheet.liveList", { names: m.live.map((r) => r.name).join(", ") })
      : t("timesheet.nobodyLive"),
  );
  return parts.join("; ");
}

/** Разметка вкладки: сводка, табель, легенда. base — адрес «Команды». */
export function timeBody({
  m,
  base = "/admin/dashboard",
  error = "",
  period = m.days,
  calls = undefined,
  roles = [],
  callsError = "",
  nav = true,
}) {
  const daysNav = !nav
    ? ""
    : `<nav class="ts-days" aria-label="${t("timesheet.period")}">${ACTIVITY_DAYS.map((d) => `<a href="${viewHref("time", { days: d })}"${d === period ? ' class="cur" aria-current="true"' : ""}>${DAYS_LABEL[d]}</a>`).join("")}</nav>`;
  const chips = (list) => list.map((r) => chip(r.look, r.name)).join("");
  const nowH = m.now_hour;
  const cards = `<div class="ts-sum">
<div class="card kpi"><span>${t("timesheet.liveNow")}</span><b>${m.live.length}<small title="${t("timesheet.sheetTitle")}"> ${t("timesheet.ofSheet", { rows: m.rows.length })}</small></b>${m.live.length ? `<div class="ts-chips">${chips(m.live)}</div>` : `<small>${t("timesheet.nobodyLoggedIn")}</small>`}</div>
<div class="card kpi"><span>${t("timesheet.coverageTitle")}</span><b>${m.covered}<small> ${t("timesheet.ofHours", { hours: m.hours })}</small></b><small class="${m.gaps.length ? "ts-warn" : ""}">${m.covered === 0 ? t("timesheet.nobodyInPeriod") : m.gaps.length ? t("timesheet.nobody", { gaps: m.gaps.map(span).join(", ") }) : t("timesheet.everyHour")}</small></div>
<div class="card kpi"><span>${t("timesheet.peak")}</span><b>${m.peak != null ? hh(m.peak) : "—"}</b><small>${m.peak != null ? `${rolesN(m.peak_n)} · ${t("timesheet.total", { actions: actions(m.total) })}${m.woken ? ` · ${t("timesheet.woken", { count: m.woken })}` : ""}` : t("timesheet.noActions")}</small></div>
</div>`;
  const head = `<div class="ts-row ts-head" aria-hidden="true">${Array.from({ length: 24 }, (_, h) => `<span class="ts-h t-${tone(h)}${h === nowH ? " now" : ""}">${h % 3 === 0 ? pad2(h) : ""}</span>`).join("")}<span class="ts-who">${t("timesheet.role")}</span></div>`;
  const row = (r) => {
    const active = r.actions.map((n, h) => (n ? h : null)).filter((h) => h != null);
    const label = `${r.name}: ${
      active.length
        ? t("timesheet.workedIn", {
            ranges: ranges((h) => r.actions[h] > 0)
              .map(span)
              .join(", "),
          })
        : t("timesheet.idle")
    }`;
    const cells = r.levels
      .map((l, h) =>
        m.future(h)
          ? `<i class="ts-c fut" title="${esc(t("timesheet.future", { span: span([h, h + 1]) }))}"></i>`
          : `<i class="ts-c l${l}${h === nowH ? " now" : ""}" title="${esc(`${r.name} · ${span([h, h + 1])}: ${actions(r.actions[h])}${r.wakes[h] ? `, ${t("timesheet.alarm", { count: r.wakes[h] })}` : ""}`)}"></i>`,
      )
      .join("");
    return `<div class="ts-row${r.total ? "" : " idle"}"><span class="ts-cells" role="img" aria-label="${esc(label)}">${cells}</span><span class="ts-who">${chip(r.look, r.name)}<em>${r.total} · ${t("timesheet.hoursShort", { h: r.active_hours })}</em><span class="ts-st${r.live ? " on" : ""}">${esc(kindLabel(r.kind) || r.kind)} · ${esc(r.status)}</span></span></div>`;
  };
  const cov = `<div class="ts-row ts-cov" role="img" aria-label="${esc(t("timesheet.coverageAria", { list: m.coverage.join(", ") }))}">${m.coverage.map((n, h) => (m.future(h) ? '<i class="ts-n fut"></i>' : `<i class="ts-n${n ? "" : " zero"}${h === nowH ? " now" : ""}" title="${esc(`${span([h, h + 1])}: ${rolesN(n)}`)}">${n || ""}</i>`)).join("")}<span class="ts-who"><b>${t("timesheet.howMany")}</b></span></div>`;
  const legend = `<p class="ts-legend"><span>${t("timesheet.less")}</span>${[0, 1, 2, 3, 4].map((l) => `<i class="ts-c l${l}"></i>`).join("")}<span>${t("timesheet.more")}</span><span class="ts-sep">${t("timesheet.frame")}</span></p>`;
  const grid = m.rows.length
    ? `<div class="ts-grid">${head}${m.rows.map(row).join("")}${cov}</div>`
    : `<p class="muted">${t("timesheet.emptyStaff")}</p>`;
  return `${error ? `<p class="msg">${esc(error)}</p>` : ""}<div class="ts-top"><p class="lead">${t("timesheet.lead")}</p>${daysNav}</div>
${cards}
<section class="card ts-card" aria-label="${t("timesheet.gridAria")}">${period > m.days ? `<p class="muted">${t("timesheet.gridPeriod", { grid: DAYS_LABEL[m.days], period: DAYS_LABEL[period] })}</p>` : ""}${legend}${grid}</section>
${callsBlock({ calls, roles, period, error: callsError })}`;
}

/**
 * Вызовы MCP по ролям за период (переехали из «Использования», этап 6в плана рефакторинга админки): calls — callsByRole() из
 * команды usage, total — всего вызовов. Роль — чипом, рядом число и её пять самых частых инструментов. undefined — блока нет.
 */
export function callsBlock({ calls, roles = [], period = 1, error = "" }) {
  if (calls === undefined) return "";
  const title = `<h2>${t("timesheet.callsTitle", { period: DAYS_LABEL[period] || t("timesheet.daysShort", { d: period }) })}</h2>`;
  if (!calls)
    return `<section class="card" aria-label="${t("timesheet.callsAria")}">${title}<p class="muted">${error ? t("timesheet.callsFailedWhy", { error: esc(error) }) : t("timesheet.callsFailed")} <a href="${viewHref("time", { days: period })}">${t("timesheet.retry")}</a></p></section>`;
  const total = calls.reduce((s, r) => s + r.n, 0);
  if (!calls.length)
    return `<section class="card" aria-label="${t("timesheet.callsAria")}">${title}<p class="muted">${t("timesheet.callsNone")}</p></section>`;
  const name = (id) => roles.find((r) => r.id === id)?.name || id;
  const rows = calls
    .map((r) => {
      const role = roles.find((x) => x.id === r.actor);
      const top = r.tools
        .slice(0, 5)
        .map((x) => `<span class="chip"><code>${esc(x.tool)}</code> ${x.n}</span>`)
        .join("");
      return `<li><span class="ts-cw">${chip(role ? look(role) : { id: "", glyph: "?", color: "#8b949e", top: false, state: "", live: false }, name(r.actor), role ? { tag: "a", attrs: ` href="${roleHref(role.id)}"` } : {})}<b class="mono">${r.n}</b></span><span class="ts-ct">${top}${r.tools.length > 5 ? `<small class="muted">${t("timesheet.andMore", { count: r.tools.length - 5 })}</small>` : ""}</span></li>`;
    })
    .join("");
  return `<section class="card" aria-label="${t("timesheet.callsAria")}">${title}<p class="muted">${t("timesheet.callsTotal", { calls: t("timesheet.calls", { n: total, count: total }), roles: t("timesheet.ofRoles", { n: calls.length, count: calls.length }), link: `<a href="${href("team.commands")}">${t("timesheet.commandsLink")}</a>` })}</p><ul class="ts-calls">${rows}</ul></section>`;
}
