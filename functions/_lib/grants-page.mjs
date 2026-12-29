// The «Rights» tab of the role card: granted permissions, the «grant» form, «revoke» with a reason and the log.
// The only place permissions are written: the page under Tyoma's password sends POST /api/grants to the go worker with actor_id admin.
// There is deliberately no registry command for granting (AGENTS.md, rule 11): a role must not be able to grant rights to itself.
// Rules — shared/grants.mjs.
import { esc, when, call, goUrl, workerProblem, GO_NAME } from "./html.mjs";
import { st, alertBox, empty } from "./components.mjs";
import { fld, select } from "./org.mjs";
import { ACTIONS, SCOPES, holdsAll } from "../../shared/grants.mjs";
import { ACTION_TITLES } from "./labels.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const SCOPE_WORDS = { own: "grants.scopeOwn", dept: "grants.scopeDept", all: "grants.scopeAll" };
/** A scope in words (the language of the request); one the page does not know is shown as it came. */
const scopeWord = (s) => (Object.hasOwn(SCOPE_WORDS, s) ? t(SCOPE_WORDS[s]) : s);
const gmt = (iso) => (iso ? when(iso) : "—");

/** The current grants and the role's log from the go worker: { grants, log } or { error }. Expired ones stay in the list with a mark until removed. */
export async function loadGrants(env, roleId) {
  const [now, log] = await Promise.all([
    call(env, `${goUrl(env)}/api/grants?role=${encodeURIComponent(roleId)}`),
    call(env, `${goUrl(env)}/api/grants?log=1&limit=300`),
  ]);
  if (!now.ok) return { error: workerProblem(now, GO_NAME) };
  return {
    grants: now.data?.grants || [],
    log: log.ok ? (log.data?.log || []).filter((l) => l.role_id === roleId) : null,
  };
}

/** Write a grant or a revocation: only from the page under the password. Returns { ok, text }. */
export async function writeGrant(env, roleId, op, f) {
  const body = {
    op,
    actor_id: "admin",
    role_id: roleId,
    action: String(f.action ?? ""),
    reason: String(f.reason ?? ""),
  };
  if (op === "grant") {
    body.scope = String(f.scope ?? "");
    const until = String(f.expires_at ?? "").trim();
    if (until) body.expires_at = /^\d{4}-\d{2}-\d{2}$/.test(until) ? `${until}T23:59:59+01:00` : until; // a date without a time — until the end of that day in Vienna
    body.note = String(f.note ?? "");
  }
  const r = await call(env, `${goUrl(env)}/api/grants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.ok)
    return {
      ok: true,
      text:
        op === "grant" ? t("grants.granted", { action: body.action }) : t("grants.revoked", { action: body.action }),
    };
  return { ok: false, text: r.data?.error || workerProblem(r, GO_NAME) };
}

const live = (g, now) => !g.expires_at || Date.parse(g.expires_at) > now;
const term = (g, now) =>
  live(g, now)
    ? g.expires_at
      ? t("grants.until", { date: esc(gmt(g.expires_at)) })
      : t("grants.noTerm")
    : st(t("grants.expired"), "warn");
/** The term cell: a row the chain above blocks says so (the role's boss lacks the action), the rest — the term. */
const stamp = (g, now) => (g.blocked ? `${st(t("grants.blocked"), "warn")}<br>${term(g, now)}` : term(g, now));

function grantRow(g, roleId, base, now) {
  // held by rule (ceo): there is no row behind it — nothing to revoke, nobody gave it
  if (g.rule)
    return `<tr><td><b class="mono">${esc(g.action)}</b><br><span class="muted">${esc(Object.hasOwn(ACTION_TITLES, g.action) ? ACTION_TITLES[g.action] : "")}</span></td><td>${esc(scopeWord(g.scope))}</td><td>${t("grants.noTerm")}</td><td class="m-hide">${t("grants.byRule")}</td><td></td></tr>`;
  const revoke = `<form method="post" action="${esc(base)}/team/${esc(roleId)}/grants/revoke" class="gr-revoke"><input type="hidden" name="action" value="${esc(g.action)}"><input name="reason" required maxlength="300" placeholder="${t("grants.reason")}" aria-label="${t("grants.revokeReason", { action: esc(g.action) })}"><button type="submit" class="danger">${t("grants.revoke")}</button></form>`;
  return `<tr><td><b class="mono">${esc(g.action)}</b><br><span class="muted">${esc(Object.hasOwn(ACTION_TITLES, g.action) ? ACTION_TITLES[g.action] : "")}</span></td><td>${esc(scopeWord(g.scope))}</td><td>${stamp(g, now)}</td><td class="m-hide">${esc(g.granted_by)} · ${esc(gmt(g.granted_at))}${g.note ? `<br><span class="muted">${esc(g.note)}</span>` : ""}</td><td>${revoke}</td></tr>`;
}

function grantForm(roleId, base) {
  const actions = Object.keys(ACTIONS).map((id) => [id, `${id} — ${ACTION_TITLES[id]}`]);
  return `<form method="post" action="${esc(base)}/team/${esc(roleId)}/grants/grant" class="gr-form">
${fld(t("grants.action"), select("action", actions, actions[0][0]))}
${fld(t("grants.scope"), select("scope", [["", t("grants.narrowest")], ...SCOPES.map((s) => [s, scopeWord(s)])], ""), t("grants.scopeHint"))}
${fld(t("grants.untilDate"), '<input type="date" name="expires_at">', t("grants.untilHint"))}
${fld(t("grants.whyHtml"), `<input name="reason" required minlength="3" maxlength="300" placeholder="${t("grants.whyPlaceholder")}">`)}
${fld(t("grants.note"), '<input name="note" maxlength="200">')}
<button type="submit">${t("grants.grant")}</button></form>`;
}

/** Contents of the «Rights» tab. data — the loadGrants result (null — not loaded). A grant is on top of the default rights; forbidden and pause win. */
export function rightsTab({ r, base, data, now = Date.now() }) {
  if (!data) return "";
  if (data.error) return alertBox("bad", t("grants.notLoaded"), esc(data.error));
  const list = data.grants.length
    ? `<div class="scroll"><table class="md"><thead><tr><th>${t("grants.action")}</th><th>${t("grants.scope")}</th><th>${t("grants.term")}</th><th class="m-hide">${t("grants.whoWhen")}</th><th></th></tr></thead><tbody>${data.grants.map((g) => grantRow(g, r.id, base, now)).join("")}</tbody></table></div>`
    : empty(t("grants.nothing"), t("grants.nothingText"));
  const log =
    data.log === null
      ? alertBox("warn", t("grants.logNotLoaded"), t("grants.logNotLoadedText"))
      : data.log.length
        ? `<div class="scroll"><table class="md"><thead><tr><th>${t("grants.when")}</th><th>${t("grants.what")}</th><th>${t("grants.action")}</th><th>${t("grants.reason")}</th></tr></thead><tbody>${data.log.map((l) => `<tr><td>${esc(gmt(l.ts))}</td><td>${l.op === "grant" ? t("grants.opGranted") : t("grants.opRevoked")} · ${esc(scopeWord(l.scope))}</td><td class="mono">${esc(l.action)}</td><td>${esc(l.reason)}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="muted">${t("grants.logEmpty")}</p>`;
  const paused = r.state === "paused" ? alertBox("warn", t("grants.paused"), t("grants.pausedText")) : "";
  // ceo holds every action by rule: there is nothing to grant it, the form would only be refused
  const form = holdsAll(r)
    ? `<p class="muted">${t("grants.holdsAllText")}</p>`
    : `${grantForm(r.id, base)}<p class="muted">${t("grants.grantText")}</p>`;
  return `${paused}<section><h2>${t("grants.grantedNow")}</h2>${list}<p class="muted">${t("grants.grantedNowText")}</p></section>
<section><h2>${t("grants.grant")}</h2>${form}</section>
<section><h2>${t("grants.log")}</h2>${log}</section>`;
}
