// The admin feeds page: all system feeds with addresses and «where it comes from» chains, so it is clear at once what comes from
// where. Three blocks: networks (live state from the social worker, the original source, what is in the build, growth, buttons),
// what runs on schedule (fresh videos, nightly sync, the Cloudflare traffic archive) and what the build gives out (posts for the
// poster, links backup, videos, media kit, llms.txt, sitemap…). Data — the registry command feeds (functions/_lib/commands.mjs);
// the «Posts» subsection is a static build page with feed details; the «Log» subsection is the worker's sync log (command
// feeds_log): errors are not swallowed silently but visible.
import { plain, esc, fmtN, when, page, phraseMap, ARROW } from "./html.mjs";
import { delta, NET_NAMES } from "./ui.mjs";
import { pageHead, jsonLink } from "./components.mjs";
import { navName } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const ext = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)} ${ARROW}</a>`;
/** Who may read an output: the key of its word. */
const AUTH = { password: "feeds.authPassword", public: "feeds.authPublic" };

/** Networks: state, the chain «original source → worker → build file → site», what is in the build, followers, views, history, buttons. */
function networkRows(f) {
  return (f.networks || [])
    .map((x) => {
      const st = x.status;
      const live = !f.worker_alive
        ? `<span class="muted">${t("feeds.workerSilent")}</span>`
        : !st
          ? `<span class="muted">${t("feeds.noStatus")}</span>`
          : st.ok
            ? `${t("feeds.ok")} · ${when(st.at)}${st.items != null ? ` · ${t("feeds.items", { count: fmtN(st.items) })}` : ""}`
            : `<span class="down">${esc(st.error || t("feeds.error"))}</span>`;
      const connect =
        x.login_url && !x.connected ? ` <a href="${esc(x.login_url)}">${t("feeds.connect")} ${ARROW}</a>` : "";
      const warn = `${x.warning ? `<div class="down">${esc(x.warning)}</div>` : ""}${x.hint ? `<div class="muted"><b>${t("feeds.whatToDo")}</b> ${esc(x.hint)}${x.login_url ? ` <a href="${esc(x.login_url)}">${t("feeds.relogin")} ${ARROW}</a>` : ""}</div>` : ""}`;
      const origin = `${x.origin?.url ? ext(x.origin.url, x.origin.name || t("feeds.origin")) : esc(x.origin?.name || t("feeds.origin"))} → ${ext(x.feed_url, t("feeds.workerSocial"))} → <code>${esc(x.built_file)}</code> → ${t("feeds.site")}`;
      const links = x.links
        ? `<div class="muted">${t("feeds.links", { total: fmtN(x.links.total), untracked: fmtN(x.links.untracked) })}</div>`
        : "";
      return `<tr><td><b>${esc(x.name)}</b><div class="muted">${live}${connect}</div>${warn}<div class="muted m-only">${origin}</div></td>
<td class="m-hide wrap">${origin}</td>
<td class="m-hide wrap">${esc(x.summary || t("feeds.noBuildData"))}${links}${x.built_from ? `<div class="muted">${t("feeds.dataFrom", { at: when(x.built_from) })}</div>` : ""}</td>
<td class="num">${x.followers != null ? `<b>${fmtN(x.followers)}</b><div class="muted">${delta(x.growth7, t("feeds.days7"))} · ${delta(x.growth30, t("feeds.days30"))}</div>` : '<span class="muted">—</span>'}</td>
<td class="num m-hide">${x.views_total != null ? `${fmtN(x.views_total)}<div class="muted">${delta(x.views_growth7, t("feeds.days7"))} · ${delta(x.views_growth30, t("feeds.days30"))}</div>` : x.monthly_views != null ? `${fmtN(x.monthly_views)}<div class="muted">${t("feeds.impressions30")}</div>` : '<span class="muted">—</span>'}</td>
<td class="m-hide muted">${x.history_points ? t("feeds.historyDays", { count: fmtN(x.history_points), since: esc(x.history_since) }) : t("feeds.notYet")}</td>
<td><form method="post" action="/admin/refresh" class="act"><button name="platform" value="${esc(x.id)}">${t("feeds.refresh")}</button></form><div class="muted"><a class="tap" href="${esc(x.feed_url)}" target="_blank" rel="noopener">${t("feeds.feedJson")} ${ARROW}</a></div></td></tr>`;
    })
    .join("");
}

/** What took the place of the nightly sync: the key of its word by the source of the last sync. */
const NIGHTLY_BY = { manual: "feeds.byHand", login: "feeds.atLogin", fresh: "feeds.byFresh" };
/** On schedule: fresh videos, nightly sync, traffic archive — when it last happened and what came out. */
function sourceRows(f) {
  return (f.sources || [])
    .map((s) => {
      let last = `<span class="muted">${t("feeds.never")}</span>`,
        note = "";
      if (s.id === "fresh" && s.last)
        last = `${when(s.last.at)} (${s.last.reason === "slot" ? t("feeds.slotWindow") : t("feeds.hourly")})${s.last.found?.length ? `, ${t("feeds.foundNew", { list: esc(s.last.found.join(", ")) })}` : `, ${t("feeds.noneNew")}`}${s.last.deployed ? `, ${t("feeds.rebuilt")}` : ""}`;
      if (s.id === "nightly")
        last = s.last
          ? when(s.last)
          : s.last_any
            ? t("feeds.nightlyMissing", {
                at: when(s.last_any.at),
                source: NIGHTLY_BY[s.last_any.source] ? t(NIGHTLY_BY[s.last_any.source]) : esc(s.last_any.source),
              })
            : `<span class="muted">${t("feeds.never")}</span>`;
      if (s.id === "traffic") {
        const st = s.status;
        last = s.error
          ? `<span class="down">${esc(s.error)}</span>`
          : !s.configured
            ? `<span class="down">${t("feeds.archiveUnset")}</span>`
            : st
              ? `${st.ok ? "" : `<span class="down">${t("feeds.withError")}</span> `}${t("feeds.trafficDays", { at: when(st.at), zone: fmtN(st.zone ?? 0), rum: fmtN(st.rum ?? 0) })}${st.error ? ` — <span class="down">${esc(st.error)}</span>` : ""}${st.warning ? ` — <span class="down">${esc(st.warning?.error ?? st.warning)}</span>` : ""}`
              : t("feeds.neverCollected");
        note = s.archive?.days
          ? t("feeds.archiveDays", { count: fmtN(s.archive.days), since: esc(s.archive.first) })
          : "";
      }
      const action =
        s.id === "traffic"
          ? `<form method="post" action="/admin/feeds/traffic-sync" class="act"><button type="submit">${t("feeds.collect")}</button><button type="submit" name="backfill" value="1" class="light">${t("feeds.reread30")}</button></form>`
          : "";
      const json = s.url.startsWith("http") ? ext(s.url, "JSON") : `<a href="${esc(s.url)}">JSON ${ARROW}</a>`;
      return `<tr${s.id === "traffic" ? ' id="traffic"' : ""}><td><b>${esc(s.name)}</b><div class="muted m-only">${esc(s.schedule)}</div><div class="muted m-only">${esc(s.chain)}</div></td>
<td class="m-hide wrap muted">${esc(s.schedule)}</td>
<td class="wrap">${last}${note ? `<div class="muted">${note}</div>` : ""}</td>
<td class="m-hide wrap muted">${esc(s.chain)}</td>
<td>${action}<div class="muted">${json}${s.page && s.page !== "/admin/settings/connections/sources/" ? ` · <a href="${esc(s.page)}">${t("feeds.more")}</a>` : ""}</div></td></tr>`;
    })
    .join("");
}

/** What we give out: outgoing build feeds — address, made from what, for whom, how much is in it, when built, access. */
function outputRows(f) {
  return (f.outputs || [])
    .map((o) => {
      const name = o.page ? `<a class="tap" href="${esc(o.page)}"><b>${esc(o.name)}</b></a>` : `<b>${esc(o.name)}</b>`;
      const addr = `<a class="tap" href="${esc(o.path)}">${esc(o.path)}</a>${o.alt ? ` · <a class="tap" href="${esc(o.alt)}">${esc(o.alt.split(".").pop().toUpperCase())}</a>` : ""}`;
      const count = o.count != null ? `${fmtN(o.count)} ${esc(o.unit || "")}` : "";
      const inside = `${count}${o.note ? `<div class="muted">${esc(o.note)}</div>` : ""}`;
      return `<tr><td>${name}<div class="muted m-only">${addr}</div><div class="muted m-only">${esc(o.for)}</div>${inside ? `<div class="m-only">${inside}</div>` : ""}</td>
<td class="m-hide wrap">${addr}</td>
<td class="m-hide wrap muted">${esc(o.made_from)}</td>
<td class="m-hide wrap muted">${esc(o.for)}</td>
<td class="num m-hide">${inside}</td>
<td class="m-hide muted">${o.built_at ? when(o.built_at) : "—"}</td>
<td class="muted">${esc(AUTH[o.auth] ? t(AUTH[o.auth]) : o.auth || "")}</td></tr>`;
    })
    .join("");
}

export function feedsPage({ f, msg, socialUrl, error = "" }) {
  const current = "/admin/settings/connections/sources/";
  const intro = pageHead({
    title: navName("settings.connections.sources"),
    back: ["/admin/settings/connections/", navName("settings.connections")],
    lead: f?.built_at ? t("feeds.leadAt", { at: when(f.built_at) }) : t("feeds.lead"),
    dev: t("feeds.dev", { json: jsonLink("feeds") }),
  });
  if (!f)
    return page(t("feeds.title"), `${intro}<p class="msg">${esc(error || t("feeds.noFeeds"))}</p>`, {
      current,
      msg,
    });
  const log = f.log_summary
    ? `<p class="muted">${t("feeds.syncLog")}${logLine(f.log_summary)} · <a href="/admin/settings/status/#log">${t("feeds.log")}</a></p>`
    : "";
  // the last manual refresh by button: when, what came out (while running — «still running»)
  const r = f.refresh;
  const manual = r
    ? `<p class="muted">${t("feeds.lastManual", { at: when(r.at), targets: esc((r.targets || []).join(", ")), result: r.results ? esc(r.message || r.results.join("; ")) : t("feeds.stillRunning") })}</p>`
    : "";
  return page(
    t("feeds.title"),
    `${intro}${log}${manual}
<h2>${t("feeds.networks")}</h2>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>${t("feeds.colNetwork")}</th><th class="m-hide">${t("feeds.colFrom")}</th><th class="m-hide">${t("feeds.colBuilt")}</th><th class="num">${t("feeds.colFollowers")}</th><th class="num m-hide">${t("feeds.colViews")}</th><th class="m-hide">${t("feeds.colHistory")}</th><th></th></tr>${networkRows(f)}</table></div>
<form method="post" action="/admin/refresh" class="act"><button name="platform" value="all">${t("connections.refreshAll")}</button><span class="muted">${t("feeds.refreshAllHintHtml", { url: esc(socialUrl) })}</span></form></div>
<h2>${t("feeds.scheduled")}</h2>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>${t("feeds.colSource")}</th><th class="m-hide">${t("feeds.colSchedule")}</th><th>${t("feeds.colLastRun")}</th><th class="m-hide">${t("feeds.colChain")}</th><th></th></tr>${sourceRows(f)}</table></div></div>
<h2>${t("feeds.outputs")}</h2>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>${t("feeds.colFeed")}</th><th class="m-hide">${t("feeds.colAddress")}</th><th class="m-hide">${t("feeds.colMadeFrom")}</th><th class="m-hide">${t("feeds.colFor")}</th><th class="num m-hide">${t("feeds.colInside")}</th><th class="m-hide">${t("feeds.colBuiltAt")}</th><th>${t("feeds.colAccess")}</th></tr>${outputRows(f)}</table></div>
<p class="muted">${t("feeds.footerHtml")}</p></div>`,
    { current, msg },
  );
}

// ---------- sync log: «Feeds → Log» ----------

export const WHO = phraseMap(
  { fresh: "feeds.whoFresh", deploy: "feeds.whoDeploy", traffic: "feeds.whoTraffic" },
  NET_NAMES,
);
export const SOURCE = phraseMap({
  daily: "feeds.sourceDaily",
  manual: "feeds.sourceManual",
  login: "feeds.sourceLogin",
  slot: "feeds.sourceSlot",
  hourly: "feeds.sourceHourly",
  fresh: "feeds.sourceFresh",
  archive: "feeds.sourceArchive",
});
export const sourceOf = (e) =>
  SOURCE[e.source] || (e.platform === "deploy" ? esc(e.source || "") : esc(e.source || "—"));

/** A summary line for the overview and feeds: «; за 7 дней без ошибок» or «; за 7 дней 2 ошибки, последняя: Instagram 23.11.2026, 04:01 — …». */
export function logLine(ls) {
  if (!ls) return "";
  if (!ls.errors)
    return `; ${ls.warnings ? t("feeds.cleanWarnings", { days: ls.days, warnings: t("feeds.warnings", { n: ls.warnings }) }) : t("feeds.clean", { days: ls.days })}`;
  // red only for what is broken now; an error after which the source synced again is already history
  const e = ls.open || ls.last_error,
    live = ls.open_errors ?? (ls.last_error && !ls.last_error.resolved ? 1 : 0);
  const what = e ? `${esc(WHO[e.platform] || e.platform)} ${when(e.at)} — ${esc(plain(e.error || ""))}` : "";
  if (!live) {
    const errors = t("feeds.errors", { n: ls.errors });
    const fixed =
      ls.errors === 1 ? t("feeds.fixedOne", { days: ls.days, errors }) : t("feeds.fixedAll", { days: ls.days, errors });
    return `; ${fixed}${what ? ` ${t("feeds.lastError", { what })}` : ""}`;
  }
  return `; <span class="down">${t("feeds.brokenNow", { what })}</span>`;
}
