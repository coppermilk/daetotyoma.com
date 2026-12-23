// A role's connection to the wake — the «Launch and access» tab of the role page (/admin/team/staff/<id>/, role.mjs) and the registry
// command wake. For a role: a link straight to its scheduled task in Claude Code, the environment name, the Cloudflare secret name
// and four connection signs (launch address · launch token · last real run · the role's site sign-in by its token) with one
// «what to do next» phrase and the connection steps. There are no tokens here at all: no input, no storage, not in the command answer
// (rule 9: secrets only in Cloudflare). Task addresses — shared/wake.mjs, tokens and the run log — the go worker (GET /api/wake),
// roles — the team command. Pure functions without network (wakeRows, nextStep, steps) are for tests; the command in commands.mjs
// makes the worker requests.
import { esc, ARROW } from "./html.mjs";
import { agentActions } from "../../shared/agent-registry.mjs";
import { routineFor, routinePage, envName, TOKENS_VAR, FIRE_TOKEN_PREFIX } from "../../shared/wake.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const isAgent = (r) => r.kind !== "human" && r.kind !== "owner" && r.mode !== "human";
const isHired = (r) => r.state === "active";

/** One «what to do next» phrase by the role's state and signs. */
export function nextStep(row) {
  const { state, lamps: l } = row;
  if (state === "planned") return t("wake.planned");
  if (state === "paused") return t("wake.paused");
  if (!row.has_token) return t("wake.noKey");
  if (row.via === "actions") {
    // an Actions agent: woken by running the `agent` workflow with the go worker's GitHub token, it has no routine or address
    if (l.token === "unknown") return t("wake.actionsUnknown");
    if (l.token === "none") return t("wake.actionsNoToken");
    if (l.fire === "bad") return t("wake.actionsRefused", { http: row.fire?.http ?? "—" });
    if (l.fire === "none") return t("wake.actionsTest");
    return l.mcp === "none" ? t("wake.actionsNoLogin") : t("wake.actionsReady");
  }
  // the routine's name and the line of the tokens file are written as they are typed: site:<id>, "key": "value"
  if (l.address === "none") return t("wake.noAddress", { task: "site:<id>" });
  if (l.token === "unknown") return t("wake.tokensUnknown");
  if (l.token === "broken") return t("wake.fileBroken", { secret: row.token_secret, error: row.file_error });
  if (l.token === "none")
    return t("wake.noFireToken", {
      secret: row.token_secret,
      line: `"${row.token_key}": "${t("wake.tokenValue")}"`,
    });
  if (l.token === "odd")
    return t("wake.oddToken", { prefix: FIRE_TOKEN_PREFIX, key: `"${row.token_key}"`, secret: row.token_secret });
  if (l.fire === "bad")
    return t("wake.refused", { http: row.fire?.http ?? "—", key: `"${row.token_key}"`, secret: row.token_secret });
  if (l.fire === "none") return t("wake.test");
  if (l.mcp === "none") return t("wake.noLogin");
  return t("wake.ready");
}

/** Rows of the page and of the wake command. roles — from the team command; wake — the worker's GET /api/wake answer (null — no answer). */
export function wakeRows({ roles = [], wake = null }) {
  const tokens = wake?.tokens || null; // the worker did not answer or is old, without the tokens field — token and launch signs are «unknown»
  const last = wake?.last_fire || {};
  const fileError = wake?.file?.error || null; // the tokens file did not parse: every role's token is «error», not «none»
  return roles
    .filter((r) => r.state !== "fired" && isAgent(r))
    .map((r) => {
      const rf = routineFor(r),
        trig = rf.trig,
        tk = tokens?.[r.id] || null,
        lf = last[r.id] || null; // address: from the card (database), otherwise the starting one
      const agent = !!agentActions(r); // an agent role with a chosen model: instead of a routine — the `agent` workflow and a GitHub token (the go worker's GITHUB_TOKEN); `default` — routine, subscription
      const lamps = {
        address: agent || trig ? "ok" : "none",
        token: !tokens
          ? "unknown"
          : agent
            ? tk?.via === "actions"
              ? "ok"
              : "none"
            : fileError
              ? "broken"
              : !tk
                ? "none"
                : tk.shape === "ok"
                  ? "ok"
                  : "odd",
        fire: !tokens ? "unknown" : !lf ? "none" : lf.state === "sent" ? "ok" : "bad",
        mcp: r.last_seen_at ? "ok" : "none",
      };
      const row = {
        id: r.id,
        name: r.name,
        dept: r.dept || null,
        dept_name: r.dept_name || null,
        state: r.state,
        hired: isHired(r),
        has_token: !!r.has_token,
        via: agent ? "actions" : "routine",
        routine: agent ? null : trig,
        routine_source: rf.source,
        routine_card: r.routine || null,
        routine_url: !agent && trig ? routinePage(trig) : null,
        env: envName(r.id),
        token_secret: agent ? "GITHUB_TOKEN" : TOKENS_VAR,
        token_key: agent ? null : r.id,
        file_error: fileError,
        token: tk ? { shape: tk.shape } : null,
        fire: lf,
        seen_at: r.last_seen_at || null,
        lamps,
        wake_cron: r.wake_cron || null,
        model: r.model || null,
        model_waits: !!r.model_waits,
      };
      row.ready = row.hired && row.has_token && Object.values(lamps).every((v) => v === "ok");
      row.next = nextStep(row);
      return row;
    });
}

// ---------- connection steps ----------

/** Five steps of connecting a role to the wake — for the «Technical details» of the role page (role.mjs). */
export function steps(row) {
  if (row.via === "actions")
    return `<ol>
<li>${t("wake.stepActionsKeyHtml")}</li>
<li>${t("wake.stepActionsGithubHtml")}</li>
<li>${t("wake.stepActionsCheckHtml")}</li>
</ol>`;
  const link = row.routine_url
    ? `<a href="${esc(row.routine_url)}" target="_blank" rel="noopener noreferrer">${t("wake.routineLink", { id: esc(row.id) })} ${ARROW}</a>`
    : t("wake.routineOfRole");
  return `<ol>
<li>${t("wake.stepKeyHtml")}</li>
<li>${t("wake.stepEnvHtml", { env: esc(row.env) })}</li>
<li>${t("wake.stepRoutineHtml", { link })}</li>
<li>${t("wake.stepFileHtml", { secret: esc(row.token_secret), key: esc(row.token_key) })}</li>
<li>${t("wake.stepCheckHtml")}</li>
</ol>`;
}
