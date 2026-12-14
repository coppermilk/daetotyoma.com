// «Триггеры» — блок страницы «Штат» (/admin/team/staff/#triggers) и команда реестра triggers: какие события будят роли (таблица из
// shared/event-rules.mjs, не руками) и последние строки журнала event_log воркера go (GET /api/signals). Только чтение.
import { EVENT_RULES } from "../../shared/event-rules.mjs";
import { esc, when } from "./html.mjs";
import { block } from "./components.mjs";

export const STATES = {
  woken: "разбудили",
  done: "дело сделано",
  escalated: "контроль сработал",
  capped: "потолок правила",
  stale: "слишком старое",
};
const yes = (v) => (v ? "да" : "нет");
const condition = (r) =>
  [
    `есть поля: ${r.when.require.join(", ")}`,
    ...Object.entries(r.when.oneOf || {}).map(([f, list]) => `${f} — ${list.join(" · ")}`),
    ...(r.maxAgeMin ? [`не старше ${r.maxAgeMin} мин`] : []),
  ].join("; ");

/** Правила для страницы и MCP: поля реестра словами, без шаблонов сообщений. */
export const rulesView = (rules = EVENT_RULES) =>
  rules.map((r) => ({
    id: r.id,
    event: r.event,
    condition: condition(r),
    wake: r.wake,
    sla_min: r.slaMin,
    urgent: r.urgent && !r.quiet,
    implemented: r.implemented,
    followup: r.followup
      ? { after_min: r.followup.afterMin, wake: r.followup.wake, note_to: r.followup.note_to }
      : null,
    cap: { hour: r.capHour, day: r.capDay },
  }));

/** Строка журнала для людей: время — миллисекунды → ISO, состояние — как есть и словами. */
export const logView = (rows = []) =>
  rows.map((x) => ({
    rule: x.rule,
    key: x.key,
    state: x.state,
    at: new Date(x.at).toISOString(),
    detail: x.detail || "",
  }));

const rulesTable = (rules) =>
  `<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>Событие</th><th class="m-hide">Условие</th><th>Кого будить</th><th class="num">Срок</th><th>Работает</th></tr>${rules
    .map(
      (r) =>
        `<tr><td><code>${esc(r.event)}</code><br><span class="muted">${esc(r.id)}${r.urgent ? " · срочно" : ""}</span></td><td class="m-hide">${esc(r.condition)}</td><td>${esc(r.wake.join(", "))}${r.followup ? `<br><span class="muted">через ${r.followup.after_min} мин повтор: ${esc(r.followup.wake.join(", "))}</span>` : ""}</td><td class="num">${r.sla_min} мин</td><td>${yes(r.implemented)}</td></tr>`,
    )
    .join("")}</table></div></div>`;

const logTable = (log) =>
  log.length
    ? `<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>Время</th><th>Правило</th><th class="m-hide">Ключ</th><th>Состояние</th><th class="m-hide">Что сделано</th></tr>${log
        .map(
          (x) =>
            `<tr><td>${esc(when(x.at))}</td><td>${esc(x.rule)}</td><td class="m-hide"><code>${esc(x.key)}</code></td><td>${esc(STATES[x.state] || x.state)}</td><td class="m-hide">${esc(x.detail)}</td></tr>`,
        )
        .join("")}</table></div></div>`
    : `<p class="muted">В журнале пока пусто: событий не было.</p>`;

/** Блок «Триггеры» под графом штата. data — ответ команды triggers; error — почему её нет. */
export function triggersBlock({ data, error = "" }) {
  const body = data
    ? `${rulesTable(data.rules)}<h3>Последние ${data.log.length} в журнале</h3>${data.log_error ? `<p class="msg">Журнал не получен: ${esc(data.log_error)}</p>` : logTable(data.log)}`
    : `<p class="msg">Триггеры не получены: ${esc(error)}</p>`;
  return block("triggers", "Триггеры", body, {
    open: false,
    note: data ? `${data.rules.length} ${data.rules.length === 1 ? "правило" : "правил"}` : "",
  }).html;
}
