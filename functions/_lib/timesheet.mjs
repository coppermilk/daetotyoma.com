// «Команда» → «Расход», блок «Активность» (бывш. «Табель» → «Время»): табель команды. Сутки по часам слева направо (Вена), роли — строками, имя справа; квадрат — час, цвет — сколько
// роль в этот час сделала на доске за период (заметки и голоса), как клетки вклада на GitHub: чем ярче, тем больше. Запуски будильника —
// в подсказке квадрата. Снизу — сколько ролей работало в каждый час, сверху — кто на связи сейчас, покрытие суток и пик.
// Только факт из базы (воркер go, src/timesheet.mjs → команда team_time); плана смен на сайте нет: расписание роли — cron её
// рутины и строка в брифе роли (решение Тёмы 28.11.2026). Страница без скриптов: всё рисует сервер, подсказки — атрибутом title.
import { PERIOD_NAMES } from "./periods.mjs";
import { viewHref, href, roleHref } from "./nav.mjs";
import { esc } from "./html.mjs";
import { chip, look } from "./tchip.mjs";

export const TIME_DAYS = [1, 7, 30];
/** Периоды страницы «Активность»: табель по часам — сегодня, 7 и 30 дней; вызовы MCP по ролям — те же и ещё 90. */
export const ACTIVITY_DAYS = [1, 7, 30, 90];
const DAYS_LABEL = PERIOD_NAMES;
const KIND_LABEL = {
  owner: "Тёма",
  ceo: "ceo",
  lead: "руководитель",
  worker: "исполнитель",
  controller: "проверка",
  service: "сервис",
};
const pad2 = (n) => String(n).padStart(2, "0");
const hh = (h) => `${pad2(((h % 24) + 24) % 24)}:00`;
const plural = (k, one, few, many) => {
  const m10 = k % 10,
    m100 = k % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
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
  if (m < 60) return `${Math.max(1, m)} мин назад`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} ч назад` : `${Math.round(h / 24)} дн. назад`;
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
        ? "на связи"
        : r.kind === "owner"
          ? "по доске"
          : r.last_seen_at
            ? `вход ${ago(r.last_seen_at, now)}`
            : r.has_token
              ? "входов по ключу не было"
              : "без ключа";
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
    `за ${DAYS_LABEL[m.days]}: работали ${m.working} из ${m.rows.length} в табеле (Тёма и нанятые роли-агенты), ${m.total} ${plural(m.total, "действие", "действия", "действий")} на доске`,
  ];
  parts.push(
    `покрытие ${m.covered} из ${m.hours} ч${m.gaps.length ? ` (никого: ${m.gaps.map(span).join(", ")})` : ""}`,
  );
  if (m.peak != null)
    parts.push(`пик ${span([m.peak, m.peak + 1])} — ${m.peak_n} ${plural(m.peak_n, "роль", "роли", "ролей")}`);
  parts.push(m.live.length ? `на связи: ${m.live.map((r) => r.name).join(", ")}` : "сейчас никто не на связи");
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
    : `<nav class="ts-days" aria-label="Период">${ACTIVITY_DAYS.map((d) => `<a href="${viewHref("time", { days: d })}"${d === period ? ' class="cur" aria-current="true"' : ""}>${DAYS_LABEL[d]}</a>`).join("")}</nav>`;
  const chips = (list) => list.map((r) => chip(r.look, r.name)).join("");
  const nowH = m.now_hour;
  const cards = `<div class="ts-sum">
<div class="card kpi"><span>Сейчас на связи</span><b>${m.live.length}<small title="Тёма и нанятые роли-агенты; люди без ключа в табель не входят"> из ${m.rows.length} в табеле</small></b>${m.live.length ? `<div class="ts-chips">${chips(m.live)}</div>` : "<small>никто не входил по ключу последние 5 минут</small>"}</div>
<div class="card kpi"><span>Покрытие суток</span><b>${m.covered}<small> из ${m.hours} ч</small></b><small class="${m.gaps.length ? "ts-warn" : ""}">${m.covered === 0 ? "за период на доске никого" : m.gaps.length ? `никого: ${m.gaps.map(span).join(", ")}` : "в каждый час кто-то работал"}</small></div>
<div class="card kpi"><span>Пик</span><b>${m.peak != null ? hh(m.peak) : "—"}</b><small>${m.peak != null ? `${m.peak_n} ${plural(m.peak_n, "роль", "роли", "ролей")} · всего ${m.total} ${plural(m.total, "действие", "действия", "действий")}${m.woken ? ` · запусков будильника ${m.woken}` : ""}` : "действий за период нет"}</small></div>
</div>`;
  const head = `<div class="ts-row ts-head" aria-hidden="true">${Array.from({ length: 24 }, (_, h) => `<span class="ts-h t-${tone(h)}${h === nowH ? " now" : ""}">${h % 3 === 0 ? pad2(h) : ""}</span>`).join("")}<span class="ts-who">роль</span></div>`;
  const row = (r) => {
    const active = r.actions.map((n, h) => (n ? h : null)).filter((h) => h != null);
    const label = `${r.name}: ${
      active.length
        ? `работала в ${ranges((h) => r.actions[h] > 0)
            .map(span)
            .join(", ")}`
        : "за период на доске ничего"
    }`;
    const cells = r.levels
      .map((l, h) =>
        m.future(h)
          ? `<i class="ts-c fut" title="${esc(`${span([h, h + 1])}: ещё не наступил`)}"></i>`
          : `<i class="ts-c l${l}${h === nowH ? " now" : ""}" title="${esc(`${r.name} · ${span([h, h + 1])}: ${r.actions[h]} ${plural(r.actions[h], "действие", "действия", "действий")}${r.wakes[h] ? `, будильник ${r.wakes[h]}` : ""}`)}"></i>`,
      )
      .join("");
    return `<div class="ts-row${r.total ? "" : " idle"}"><span class="ts-cells" role="img" aria-label="${esc(label)}">${cells}</span><span class="ts-who">${chip(r.look, r.name)}<em>${r.total} · ${r.active_hours} ч</em><span class="ts-st${r.live ? " on" : ""}">${esc(KIND_LABEL[r.kind] || r.kind)} · ${esc(r.status)}</span></span></div>`;
  };
  const cov = `<div class="ts-row ts-cov" role="img" aria-label="${esc(`Сколько ролей работало в каждый час: ${m.coverage.join(", ")}`)}">${m.coverage.map((n, h) => (m.future(h) ? '<i class="ts-n fut"></i>' : `<i class="ts-n${n ? "" : " zero"}${h === nowH ? " now" : ""}" title="${esc(`${span([h, h + 1])}: ${n} ${plural(n, "роль", "роли", "ролей")}`)}">${n || ""}</i>`)).join("")}<span class="ts-who"><b>сколько работало</b></span></div>`;
  const legend = `<p class="ts-legend"><span>меньше</span>${[0, 1, 2, 3, 4].map((l) => `<i class="ts-c l${l}"></i>`).join("")}<span>больше</span><span class="ts-sep">рамка — текущий час (Вена)</span></p>`;
  const grid = m.rows.length
    ? `<div class="ts-grid">${head}${m.rows.map(row).join("")}${cov}</div>`
    : '<p class="muted">В штате пока никого: роли заводятся в «Штате».</p>';
  return `${error ? `<p class="msg">${esc(error)}</p>` : ""}<div class="ts-top"><p class="lead">Когда роли на самом деле работали — по часам суток по Вене. Квадрат — час, цвет — сколько роль сделала на доске (заметки и голоса) за период; запуски будильника — в подсказке квадрата.</p>${daysNav}</div>
${cards}
<section class="card ts-card" aria-label="Табель по часам">${period > m.days ? `<p class="muted">Табель по часам — за ${DAYS_LABEL[m.days]}: дольше он не копится. Вызовы ниже — за ${DAYS_LABEL[period]}.</p>` : ""}${legend}${grid}</section>
${callsBlock({ calls, roles, period, error: callsError })}`;
}

/**
 * Вызовы MCP по ролям за период (переехали из «Использования», этап 6в плана рефакторинга админки): calls — callsByRole() из
 * команды usage, total — всего вызовов. Роль — чипом, рядом число и её пять самых частых инструментов. undefined — блока нет.
 */
export function callsBlock({ calls, roles = [], period = 1, error = "" }) {
  if (calls === undefined) return "";
  const title = `<h2>Вызовы MCP по ролям · ${DAYS_LABEL[period] || `${period} дн.`}</h2>`;
  if (!calls)
    return `<section class="card" aria-label="Вызовы MCP по ролям">${title}<p class="muted">Счётчик вызовов не получен${error ? `: ${esc(error)}` : ""}. <a href="${viewHref("time", { days: period })}">Повторить</a></p></section>`;
  const total = calls.reduce((s, r) => s + r.n, 0);
  if (!calls.length)
    return `<section class="card" aria-label="Вызовы MCP по ролям">${title}<p class="muted">За период никто из ролей не вызывал инструменты MCP.</p></section>`;
  const name = (id) => roles.find((r) => r.id === id)?.name || id;
  const rows = calls
    .map((r) => {
      const role = roles.find((x) => x.id === r.actor);
      const top = r.tools
        .slice(0, 5)
        .map((t) => `<span class="chip"><code>${esc(t.tool)}</code> ${t.n}</span>`)
        .join("");
      return `<li><span class="ts-cw">${chip(role ? look(role) : { id: "", glyph: "?", color: "#8b949e", top: false, state: "", live: false }, name(r.actor), role ? { tag: "a", attrs: ` href="${roleHref(role.id)}"` } : {})}<b class="mono">${r.n}</b></span><span class="ts-ct">${top}${r.tools.length > 5 ? `<small class="muted">и ещё ${r.tools.length - 5}</small>` : ""}</span></li>`;
    })
    .join("");
  return `<section class="card" aria-label="Вызовы MCP по ролям">${title}<p class="muted">Всего ${total} ${plural(total, "вызов", "вызова", "вызовов")} у ${calls.length} ${plural(calls.length, "роли", "ролей", "ролей")}; день счётчика — по UTC. Какие инструменты не вызывают совсем — в <a href="${href("team.commands")}">«Командах»</a>.</p><ul class="ts-calls">${rows}</ul></section>`;
}
