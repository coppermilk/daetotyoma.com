// Who may touch which team-document folder on Drive (task 754). Pure rules, no network: the go worker feeds them the roster
// (team_roles) and the live grants rows on every call, so a revocation or a re-parenting takes effect at once.
//
// Folders are «Team documents/<role id>». The default reach comes from the reports_to tree, not from a list in code:
//   ceo and the owner — read everything (the whole Drive), write into any role folder of the team folder;
//   a department lead — read and write their own folder and the folders of everyone below them (dept);
//   anyone else (worker, controller, service) — their own folder only (own).
// A grant (ACTIONS drive_read, drive_search) can only widen reading beyond that, and is given by grant_give — ceo to anyone
// below, a lead only what the lead holds (ladderCheck). Writing is never widened by a grant, and nobody writes outside the team folder.
import { liveGrants, SCOPES, subtreeOf, heldByRule } from "./grants.mjs";

/** Granted actions of the Drive: the read of any file (by the reach) and the search. */
export const DRIVE_READ = "drive_read";
export const DRIVE_SEARCH = "drive_search";

const rank = (scope) => SCOPES.indexOf(scope);
const wider = (a, b) => (rank(a) >= rank(b) ? a : b);

/** The reach a role has without any grant, from its kind (heldByRule in shared/grants.mjs — the same rule the grant ladder reads). */
export const defaultReach = (role) => heldByRule(role, "drive_read") ?? "own";

/** The widest of the default reach and the role's live grants for `action`. A paused role keeps only the default. */
export function reachOf({ role, grants = [], action = DRIVE_READ, now = Date.now() }) {
  const given = role?.state === "paused" ? [] : liveGrants(grants, now).filter((g) => g.action === action);
  return given.reduce((best, g) => wider(best, g.scope), defaultReach(role));
}

/**
 * The role ids whose folders a reach covers: "*" for all, otherwise the caller and, for dept, everyone below along reports_to.
 * @returns {"*"|string[]}
 */
export function foldersOf(reach, role, roles) {
  if (reach === "all") return "*";
  const mine = [String(role.id)];
  return reach === "dept" ? [...mine, ...subtreeOf(roles, role.id)].sort() : mine;
}

/**
 * What the edge needs for one call: { read, search, write } — each "*" or a list of role ids. `read` is for doc_get, doc_list and
 * drive_read, `search` for drive_search, `write` for doc_put (the tree only; a grant never widens it, and ceo writes into role
 * folders only — the worker has no way to write outside the team folder).
 */
export function driveAccess({ role, roles, grants = [], now = Date.now() }) {
  const at = (reach) => foldersOf(reach, role, roles);
  return {
    read: at(reachOf({ role, grants, action: DRIVE_READ, now })),
    search: at(reachOf({ role, grants, action: DRIVE_SEARCH, now })),
    write: at(defaultReach(role)),
  };
}

/** Whether a folder (role id) is inside a reach list ("*" covers all). */
export const covers = (list, folder) => list === "*" || (Array.isArray(list) && list.includes(String(folder)));
