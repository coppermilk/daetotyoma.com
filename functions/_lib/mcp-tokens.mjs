// Who knocks on MCP. One way in is a role token from the team (workers/go/src/team.mjs): issued on hiring in the admin (Team → hire),
// stored in D1 as a hash, revoked on firing; the board signature is the role name, rights go by role kind (lead accepts work, ceo
// gives tasks to a lead, etc.); a role pause locks writes. There is no fallback secret. One agent cannot sign as another: name and
// rights come from the server, author / by from the request do not count.
// The second way in is OAuth: clients like claude.ai get a dto_… token on the sign-in screen with the admin password
// (functions/_lib/oauth.mjs); behind the token is the owner (all commands, including scope admin) or a role (its rights). Who is
// behind a token — POST /api/oauth/whois of the go worker (workers/go/src/oauth.mjs).

import { epochHeaders } from "../../shared/oauth.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** The owner is Tyoma under the admin password: a role without a token, may do everything. */
export const OWNER = { id: "admin", name: "админ", kind: "owner", state: "active", right: "write" };
/** A role's right on token or OAuth sign-in: a pause locks writes. The rights matrix shows the same (access.mjs). */
export const rightOf = (role) => (role?.state === "paused" ? "read" : "write");

/** The go worker did not answer about the token (down, timeout, 5xx, platform 429): not "unknown token", so neither cached nor counted as brute force.
 *  Only a 200 with the role or its own "unknown" answer (404) say something about the token. */
export const UNAVAILABLE = Object.freeze({ unavailable: true, right: null });
const answered = (r) => !!r && (r.ok || r.status === 404);

const cache = new Map(); // key → { until, who }; a role lives in the isolate for a minute, so the worker is not called on every message
const TTL = 60_000;

/**
 * Who is behind a token: { id, name, kind, state, right } or null — the role by token through POST /api/team/whois. callGo(path, init)
 * — a go worker call under the admin password (context().callGo). A fired role — null (token revoked); pause — right "read" (no writing).
 */
/** The token from the Authorization header: «Bearer <token>», tolerant to trailing spaces and an accidental second «Bearer» (this
 *  happens when an environment secret was set together with the word). null — no header or not Bearer (e.g. Basic — the admin password). */
export function bearerOf(header) {
  const m = String(header || "")
    .trim()
    .match(/^Bearer\s+(?:Bearer\s+)?(\S+)\s*$/i);
  return m ? m[1] : null;
}
/** Why sign-in failed — for the 401 text. Nothing extra for a stranger: roles are not named. An agent's cloud session replaces
 *  Authorization with an environment secret, so this text is the only way the agent learns the environment holds the wrong value. */
export const REFUSALS = {
  // each reason is read when it is asked for: the language of the request
  get not_bearer() {
    return t("mcp.notBearerHtml");
  },
  get unknown_token() {
    return t("mcp.unknownToken");
  },
  get oauth_unknown() {
    return t("mcp.oauthUnknown");
  },
  get oauth_expired() {
    return t("mcp.oauthExpired");
  },
};
export const refusalOf = (header, who = null) => {
  const token = bearerOf(header);
  if (!token) return REFUSALS.not_bearer;
  if (isOAuthToken(token))
    return who?.expired && who.reason === "expired" ? REFUSALS.oauth_expired : REFUSALS.oauth_unknown;
  return REFUSALS.unknown_token;
};

/** An OAuth token (issued on the sign-in screen), not a role token. */
export const isOAuthToken = (token) => /^dto_/.test(String(token || ""));

/**
 * resource — the MCP address the request came to (an OAuth token is bound to it). Answer: a role { id, name, kind, state, right,
 * admin? }, null (not our token) or { expired: true, right: null } — our OAuth token, but expired or its connection revoked: such a
 * refusal is not counted as brute force (the client refreshes the token or asks to sign in again), otherwise shared claude.ai
 * addresses would lock the connector for an hour.
 */
export async function resolveRole(env, callGo, header, { resource = null } = {}) {
  const token = bearerOf(header);
  if (!token) return null;
  const key = token;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return hit.who;
  if (isOAuthToken(token)) {
    const r = await callGo("/api/oauth/whois", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await epochHeaders(env?.DASHBOARD_PASSWORD)) },
      body: JSON.stringify({ token, resource }),
    });
    if (r?.status === 401 && r.data?.error) return { expired: true, right: null, reason: r.data.error };
    if (!answered(r)) return UNAVAILABLE;
    const who = r?.ok ? oauthWho(r.data) : null;
    // cache for a minute, but not longer than the token lives: an expired token does not pass through the cache
    if (r?.ok || r?.status === 404)
      cache.set(key, { until: Math.min(Date.now() + TTL, r.data?.grant?.expires_at || Infinity), who });
    return who;
  }
  const asked = await askRole(callGo, { token });
  if (asked === UNAVAILABLE) return UNAVAILABLE;
  const role = asked;
  const who = role ? { ...role, right: rightOf(role) } : null;
  cache.set(key, { until: Date.now() + TTL, who });
  return who;
}
/** The /api/oauth/whois answer → who: the owner (all commands, admin flag) or a role by the same rules as a role token. */
function oauthWho(data) {
  const via = data?.grant ? { id: data.grant.id, client: data.grant.client_name } : null;
  if (data?.owner) return { ...OWNER, right: "write", admin: true, oauth: via };
  const role = data?.role;
  if (!role) return null;
  return {
    id: role.id,
    name: role.name,
    kind: role.kind,
    state: role.state,
    pause_note: role.pause_note ?? null,
    skills: skillNames(role.skills),
    grants: grantList(role.grants),
    right: rightOf(role),
    oauth: via,
  };
}
async function askRole(callGo, body) {
  const r = await callGo("/api/team/whois", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!answered(r)) return UNAVAILABLE;
  const role = r?.ok && r.data?.role ? r.data.role : null;
  return role
    ? {
        id: role.id,
        name: role.name,
        kind: role.kind,
        state: role.state,
        pause_note: role.pause_note ?? null,
        skills: skillNames(role.skills),
        grants: grantList(role.grants),
      }
    : null;
}
/** A role's permissions from the whois answer: live grants { action, scope, expires }; the role cache holds them up to a minute, the point of execution in go reads the database itself. */
const grantList = (list) =>
  Array.isArray(list)
    ? list
        .filter((g) => g && typeof g.action === "string" && typeof g.scope === "string")
        .map((g) => ({ action: g.action, scope: g.scope, expires_at: g.expires || null }))
    : [];
/** A role's skills from its card (command team_skills): which role skills from skills/ it sees. The owner sees all without a list. */
const skillNames = (list) => (Array.isArray(list) ? list.filter((s) => typeof s === "string") : []);
/** Drop the role cache (after hiring, pausing, firing in the same isolate). */
export const forgetRoles = () => cache.clear();

/** The canReview flag of the MCP context: lead and owner (archiving is a separate management rule, shared/org.mjs → mayArchive). A lead's own tasks are accepted by ceo or the boss who posted them (the worker checks). */
export const canReview = (who) => !!who && (who.kind === "lead" || who.kind === "owner");
