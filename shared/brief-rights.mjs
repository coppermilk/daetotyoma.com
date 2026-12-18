// Who edits whose role brief — the one place of the rule. The check (workers/go/src/team.mjs: mayEditBrief), the words of the
// commands and the MCP instructions (shared/phrases/ru/brief-rule.mjs, one sentence per row) and the documents all follow this
// table; tests/brief-rights.test.mjs fails when a text says otherwise. A brief is not a grantable right (team_brief is in
// FORBIDDEN of shared/grants.mjs), so grant_give cannot hand the rule over around the table.
//
// `actor` — who writes; `target` — whose brief; `via` — the command that writes it.
export const BRIEF_RIGHTS = [
  { id: "owner", actor: "owner", target: "any", via: "team_brief" },
  { id: "ceo", actor: "ceo", target: "any, its own included", via: "team_brief" },
  { id: "boss", actor: "boss", target: "direct reports", via: "brief_propose" },
  { id: "role", actor: "active role", target: "its own and a direct report's", via: "brief_propose" },
];

/** A brief exists only for an active-or-planned agent role: not the owner, people, service roles, the fired. */
export const hasBrief = (target, isService) =>
  !!target && target.state !== "fired" && target.kind !== "owner" && target.kind !== "human" && !isService(target);

/** The table as a check: `full` — the actor is the owner or ceo (rows owner, ceo); otherwise rows boss and role. */
export const mayEditBriefBy = ({ actor, target, full, isService }) =>
  hasBrief(target, isService) &&
  (full || (actor?.state === "active" && !!actor.id && (actor.id === target.id || target.reports_to === actor.id)));
