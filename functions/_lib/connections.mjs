// Connections (/admin/settings/connections/): all external apps in one table — connected or not, the last successful sync, when to
// sign in again; broken — in red. A view of the registry command connections (functions/_lib/commands.mjs), the state rule —
// shared/connections.mjs. The task for Tyoma is posted by the go worker's cron, not by this page.
import { esc, plain, when, page } from "./html.mjs";
import { href, navName } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import { loginUrl } from "../../shared/connections.mjs";
import { driveHtml, driveLogin, driveNeed, driveWhy } from "./publish.mjs";
import { NETWORK, PUBLISH_IDS, networkName, capabilities } from "../../shared/networks.mjs";
import { pageHead, jsonLink, st, alertBox, block, mergedBody, staleNote } from "./components.mjs";

/** A state of a network: [tone of its chip, key of its word]. */
const STATE = {
  ok: ["ok", "connections.stateOk"],
  soon: ["warn", "connections.stateSoon"],
  expired: ["bad", "connections.stateExpired"],
  failing: ["bad", "connections.stateFailing"],
  off: ["bad", "connections.stateOff"],
  planned: ["off", "connections.stateOff"],
};
const day = (iso) => when(iso, { day: "2-digit", month: "2-digit", year: "numeric" });
/** What a network can do (capabilities of shared/networks.mjs: keys) — the key of its word. */
const CAN = {
  feed: "connections.canFeed",
  audience: "connections.canAudience",
  publish: "connections.canPublish",
  files: "connections.canFiles",
};
/** The names of networks that hold words of a language (the others are brands, as the list has them): the key of the name. */
const NAMES = { gdrive: "connections.nameGdrive" };
const nameOf = (r) => (Object.hasOwn(NAMES, r.id) ? t(NAMES[r.id]) : r.name);

const withParam = (url, param) => (url ? `${url}${url.includes("?") ? "&" : "?"}${param}` : "");
/** Sign-in with the publish right for a network: YouTube — sign-in with the upload right, Instagram and Facebook — the shared Meta sign-in, Pinterest — with the write right. */
const publishLogin = (id, conn) =>
  ({
    youtube: withParam(conn.youtube?.login_url, "upload=1"),
    instagram: conn.instagram?.login_url || "",
    facebook: conn.instagram?.login_url || "",
    threads: loginUrl("threads"),
    pinterest: withParam(conn.pinterest?.login_url, "publish=1"),
  })[id] || "";

/**
 * One row per network: sign-in and expiry, the last sync and «Refresh», the publish right and «Grant publish right», the last
 * error. pub — { networks, access } from the publishing queue (null — the queue did not answer), conn — rows by id.
 */
/**
 * The «Google Drive» row: the right to read Drive is a sign-in like a network's, and its button is here, not only in the pickup block below.
 * d — the drive field of the publishing queue (access: true | false | null — not checked; last — the last folder check).
 */
function driveRow(r, d, conn) {
  const need = driveNeed(d),
    login = driveLogin(conn);
  const state = need
    ? st(t("connections.driveNoRight"), "warn")
    : d.access === true
      ? st(t("connections.rightYes"), "ok")
      : st(t("connections.unchecked"), "off");
  const enter = `<div class="conn-act"><a class="btn${need ? "" : " ghost"}" href="${esc(login)}">${need ? t("connections.driveLogin") : t("connections.relogin")}</a></div>`;
  const term = `<div class="muted">${t("connections.driveTerm")}</div>`;
  const checked = d.last ? when(d.last.at) : `<span class="muted">${t("connections.driveNotChecked")}</span>`;
  const folder = `<a href="#drive">${d.folder_id ? t("connections.folderSet") : t("connections.folderUnset")}</a>`;
  const errors = d.last && !d.last.ok ? esc(driveWhy(d.last.error)) : "";
  return `<tr id="net-${esc(r.id)}"><td><b>${esc(nameOf(r))}</b><div class="muted">${t("connections.files", { folder })}</div><div class="m-only">${state}${term}</div><div class="muted m-only">${t("connections.folderCheck", { at: d.last ? when(d.last.at) : "—" })}</div>${errors ? `<div class="down m-only">${errors}</div>` : ""}<div class="m-only">${enter}</div></td>
<td class="m-hide">${state}${term}${enter}</td><td class="m-hide">${checked}</td><td><span class="muted">—</span></td><td class="m-hide wrap${errors ? " down" : " muted"}">${errors || "—"}</td></tr>`;
}

/** How long the login of a network holds: never expires, until a day (and in how many days), unknown or not needed. */
function termOf(r) {
  if (r.token?.never) return t("connections.neverExpires");
  if (r.relogin_by)
    return r.days_left != null && r.days_left >= 0
      ? t("connections.untilIn", { day: day(r.relogin_by), days: r.days_left })
      : t("connections.until", { day: day(r.relogin_by) });
  return r.login ? t("connections.termUnknown") : t("connections.termNone");
}

function row(r, { pub = null, conn = {}, drive = null } = {}) {
  if (r.id === "gdrive" && drive) return driveRow(r, drive, conn);
  const [tone, key] = STATE[r.state] || ["off", null];
  const label = key ? t(key) : r.state;
  // a network has two words: «sign-in» and «publish right». «Sign in» — never signed in, «Sign in again» — renew the sign-in
  const enter = r.login_url
    ? `<div class="conn-act"><a class="btn${r.state === "ok" ? " ghost" : ""}" href="${esc(r.login_url)}">${r.state === "off" ? t("connections.login") : t("connections.relogin")}</a></div>`
    : "";
  const can = NETWORK[r.id]
    ? capabilities(NETWORK[r.id])
        .map((k) => t(CAN[k]))
        .join(", ")
    : "";
  const term = r.state === "planned" ? "" : `<div class="muted">${t("connections.term", { term: termOf(r) })}</div>`;
  const sync =
    r.state === "planned"
      ? '<span class="muted">—</span>'
      : `${r.last_ok_at ? when(r.last_ok_at) : `<span class="down">${t("connections.notInLog")}</span>`}${NETWORK[r.id]?.feed === true && r.state !== "off" ? `<form method="post" action="/admin/refresh" class="conn-act"><input type="hidden" name="from" value="connections"><button class="ghost" name="platform" value="${esc(r.id)}">${t("connections.refresh")}</button></form>` : ""}`;
  const has = pub?.access?.[r.id],
    publishes = pub?.networks?.includes(r.id);
  const right = !pub
    ? `<span class="muted">${t("connections.queueSilent")}</span>`
    : !publishes
      ? `<span class="muted">${t("connections.noPublish")}</span>`
      : `${has === true ? st(t("connections.rightYes"), "ok") : has === false ? st(t("connections.noPublishRight"), "warn") : st(t("connections.unchecked"), "off")}${has !== true && publishLogin(r.id, conn) ? `<div class="conn-act"><a class="btn ghost" href="${esc(publishLogin(r.id, conn))}">${t("connections.grantPublish")}</a></div>` : ""}`;
  const errors = [
    r.reason && !["planned", "ok"].includes(r.state) ? esc(plain(r.reason)) : "",
    r.last_sync?.warning ? t("connections.warning", { text: esc(plain(r.last_sync.warning)) }) : "",
  ]
    .filter(Boolean)
    .join("<br>");
  return `<tr id="net-${esc(r.id)}"><td><b>${esc(nameOf(r))}</b>${can ? `<div class="muted">${esc(can)}</div>` : ""}<div class="m-only">${st(label, tone)}${term}</div><div class="muted m-only">${t("connections.syncAt", { at: r.last_ok_at ? when(r.last_ok_at) : "—" })}</div>${errors ? `<div class="down m-only">${errors}</div>` : ""}<div class="m-only">${enter}</div></td>
<td class="m-hide">${st(label, tone)}${term}${enter}</td><td class="m-hide">${sync}</td><td>${right}</td><td class="m-hide wrap${errors ? " down" : " muted"}">${errors || "—"}</td></tr>`;
}

/** The connections body: c — the connections answer, q — the autopost_queue answer (Drive pickup and publish rights), stale — copies. */
export function connectionsBody({ c, q = null, error = "", stale = [] }) {
  const lead = t("connections.lead");
  const pub = q?.publish || null,
    conn = Object.fromEntries((c?.rows || []).map((r) => [r.id, r]));
  const red = (c?.rows || []).filter((r) => ["expired", "failing", "off"].includes(r.state)).length;
  const head = !c
    ? alertBox(
        "bad",
        t("connections.noState"),
        esc(error || t("components.noAnswer")),
        `<a class="btn ghost" href="${href("settings.connections")}?fresh=1">${t("components.retry")}</a>`,
      )
    : red
      ? alertBox("bad", t("connections.broken", { count: red }), t("connections.brokenHint"))
      : alertBox("ok", t("connections.allOk"));
  const table = c
    ? `<div class="card scroll wide" tabindex="0"><table class="conn"><tr><th>${t("connections.colNetwork")}</th><th class="m-hide">${t("connections.colLogin")}</th><th class="m-hide">${t("connections.colSync")}</th><th>${t("connections.colPublish")}</th><th class="m-hide">${t("connections.colError")}</th></tr>${c.rows.map((r) => row(r, { pub, conn, drive: q?.drive || null })).join("")}</table></div>
<form method="post" action="/admin/refresh" class="act"><input type="hidden" name="from" value="connections"><button name="platform" value="all">${t("connections.refreshAll")}</button><span class="muted">${t("connections.refreshAllHint")}</span></form>`
    : "";
  const unbuilt = q?.publish ? PUBLISH_IDS.filter((id) => !q.publish.networks.includes(id)).map(networkName) : [];
  const pubNote = q?.publish
    ? `<p class="muted">${q.publish.enabled ? t("connections.publishOn") : t("connections.publishOff")}${unbuilt.length ? ` ${t("connections.unbuilt", { networks: esc(unbuilt.join(", ")) })}` : ""}</p>`
    : "";
  const drive = q
    ? block("drive", t("connections.driveBlock"), driveHtml({ q, conn }), {
        open: !q.drive?.folder_id || (q.drive?.last && !q.drive.last.ok),
      })
    : { html: "", dev: "" };
  const more = `<p class="muted">${t("connections.moreHtml", { sources: href("settings.connections.sources"), status: href("settings.status") })}</p>`;
  return mergedBody({
    title: navName("settings.connections"),
    lead,
    top: `${staleNote(stale, `${href("settings.connections")}?fresh=1`)}${head}${table}${pubNote}`,
    blocks: [drive, { html: more, dev: "" }],
    dev: `${jsonLink("connections")}, ${jsonLink("autopost_queue")}, ${jsonLink("feeds")}.`,
  });
}
export function connectionsPage({ c, q = null, msg, error = "", stale = [], status = 200 }) {
  return page(navName("settings.connections"), connectionsBody({ c, q, error, stale }), {
    current: "settings.connections",
    msg,
    status,
    head: `<script src="/admin/autopost.js" defer></script>`,
  });
}
