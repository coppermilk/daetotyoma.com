// GitHub Actions agents for the site: the same descriptions the runner reads (.github/agents.json, scripts/agents.mjs; they reach
// the site through shared/agents.gen.mjs, npm run agents:gen), but only what the role card and the team_wake command need: which
// role is an Actions agent, its default model and which models the lead may choose from (models). There is no second list: only
// a PR edits the file, so a lead cannot widen it for itself.
import generated from "./agents.gen.mjs";

/** The Actions agent by the role's board id, or null (the role runs in a Claude Code routine, not in Actions). */
export function agentForRole(roleId, agents = generated) {
  const id = String(roleId || "").toLowerCase();
  const a = (agents || []).find((x) => String(x.role || x.id).toLowerCase() === id);
  return a ? { id: a.id, role: a.role || a.id, model: a.model, models: Array.isArray(a.models) ? a.models : [] } : null;
}

/** Choices for an agent role: [value, label]. The empty value is "default": work on the Anthropic subscription (a Claude Code
 *  routine), no pay per token. The rest are connected models (gateway routes). A current value missing from the list stays visible. */
export function modelOptions(agent, current = "", words = MODEL_WORDS) {
  if (!agent) return [];
  const opts = [["", words.byDefault()], ...agent.models.map((m) => [m, m])];
  if (current && !opts.some(([v]) => v === current)) opts.push([current, words.outside(current)]);
  return opts;
}
/** The words of the choice by default: the ids as they are; the admin's page gives its own (phrases of its catalog). */
const MODEL_WORDS = { byDefault: () => "default", outside: (/** @type {string} */ model) => model };

/** Whether an agent role may get this model: empty (default) or one from `models`. */
export const modelAllowed = (agent, model) => !agent || !model || agent.models.includes(String(model));

/** Running an Actions agent on a wake signal: the `agent` workflow (.github/workflows/agent.yml) in the site repository, branch main.
 *  The GitHub token (go worker secret GITHUB_TOKEN, Actions: write) only allows running this repository's workflows. */
export const AGENT_RUN = { repo: "coppermilk/daetotyoma.com", workflow: "agent.yml", ref: "main" };
export const agentRunUrl = (run = AGENT_RUN) =>
  `https://api.github.com/repos/${run.repo}/actions/workflows/${run.workflow}/dispatches`;
/** Whether a value looks like a GitHub token (classic or fine-grained): empty and short values are rejected. */
export const githubToken = (v) => {
  const t = String(v ?? "").trim();
  return t.length >= 20 ? t : "";
};

/** Where an agent role's run goes. `default` (empty model on the card) — the Anthropic subscription: a Claude Code routine, tokens
 *  are not paid for. A model from the agent's list chosen on the card — a run in Actions on that model through the gateway, paid
 *  per token. Models outside the list behave as `default`. */
export function agentActions(role, agents = generated) {
  const a = agentForRole(role?.id, agents),
    m = String(role?.model ?? "").trim();
  return a && m && a.models.includes(m) ? a : null;
}
