// Triggers — a block of the staff page (/admin/team/staff/#triggers) and the registry command triggers: which events wake roles (a
// table from shared/event-rules.mjs, not by hand) and the last lines of the go worker's event_log (GET /api/signals). Read only.
import { EVENT_RULES } from "../../shared/event-rules.mjs";
import { esc, when } from "./html.mjs";
import { block } from "./components.mjs";
import { t } from "../../shared/phrases/admin.mjs";

// the names of the states are phrases of shared/phrases/<language>/admin/triggers.mjs, read when asked for
export const STATES = {
  get woken() {
    return t("triggers.stateWoken");
  },
  get done() {
    return t("triggers.stateDone");
  },
  get escalated() {
    return t("triggers.stateEscalated");
  },
  get capped() {
    return t("triggers.stateCapped");
  },
  get stale() {
    return t("triggers.stateStale");
  },
};
const yes = (v) => (v ? t("triggers.yes") : t("triggers.no"));
const condition = (r) =>
  [
    t("triggers.fields", { fields: r.when.require.join(", ") }),
    ...Object.entries(r.when.oneOf || {}).map(([f, list]) => `${f} — ${list.join(" · ")}`),
    ...(r.maxAgeMin ? [t("triggers.maxAge", { min: r.maxAgeMin })] : []),
  ].join("; ");

/** Rules for the page and MCP: registry fields in words, without message templates. */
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

/** A log line for people: time — milliseconds → ISO, state — as is and in words. */
export const logView = (rows = []) =>
  rows.map((x) => ({
    rule: x.rule,
    key: x.key,
    state: x.state,
    at: new Date(x.at).toISOString(),
    detail: x.detail || "",
  }));

const rulesTable = (rules) =>
  `<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>${t("triggers.event")}</th><th class="m-hide">${t("triggers.condition")}</th><th>${t("triggers.wake")}</th><th class="num">${t("triggers.sla")}</th><th>${t("triggers.works")}</th></tr>${rules
    .map(
      (r) =>
        `<tr><td><code>${esc(r.event)}</code><br><span class="muted">${esc(r.id)}${r.urgent ? ` · ${t("triggers.urgent")}` : ""}</span></td><td class="m-hide">${esc(r.condition)}</td><td>${esc(r.wake.join(", "))}${r.followup ? `<br><span class="muted">${t("triggers.followup", { min: r.followup.after_min, roles: esc(r.followup.wake.join(", ")) })}</span>` : ""}</td><td class="num">${t("triggers.minutes", { min: r.sla_min })}</td><td>${yes(r.implemented)}</td></tr>`,
    )
    .join("")}</table></div></div>`;

const logTable = (log) =>
  log.length
    ? `<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>${t("triggers.time")}</th><th>${t("triggers.rule")}</th><th class="m-hide">${t("triggers.key")}</th><th>${t("triggers.state")}</th><th class="m-hide">${t("triggers.done")}</th></tr>${log
        .map(
          (x) =>
            `<tr><td>${esc(when(x.at))}</td><td>${esc(x.rule)}</td><td class="m-hide"><code>${esc(x.key)}</code></td><td>${esc(STATES[x.state] || x.state)}</td><td class="m-hide">${esc(x.detail)}</td></tr>`,
        )
        .join("")}</table></div></div>`
    : `<p class="muted">${t("triggers.logEmpty")}</p>`;

/** The «Triggers» block under the staff graph. data — the triggers command answer; error — why there is none. */
export function triggersBlock({ data, error = "" }) {
  const body = data
    ? `${rulesTable(data.rules)}<h3>${t("triggers.last", { count: data.log.length })}</h3>${data.log_error ? `<p class="msg">${t("triggers.logFailed", { error: esc(data.log_error) })}</p>` : logTable(data.log)}`
    : `<p class="msg">${t("triggers.failed", { error: esc(error) })}</p>`;
  // the old count said «правило» for one and «правил» for any other number: two phrases keep it as it was
  const rules = data?.rules.length;
  return block("triggers", t("triggers.title"), body, {
    open: false,
    note: data
      ? rules === 1
        ? t("triggers.rulesOne", { count: rules })
        : t("triggers.rulesMany", { count: rules })
      : "",
  }).html;
}
