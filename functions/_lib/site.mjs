// Analytics → Site: everything about the site on one page. The base is our own beacon (public/t.js, events in the go worker): visits
// and paths, goals and conversions, the «platforms → site» funnel, pages, buttons, videos in players, slices, broken addresses, people
// one by one. The Cloudflare archive (all requests over the network, 100 %, with robots, and Web Analytics by the Cloudflare beacon)
// is one collapsed group at the bottom: it is needed as a second point of view, not as a second set of the same tables. Data — the
// registry commands site and visitor. Goal: how many times each user pressed each button and how long they stayed on pages.
import { esc, fmtN, when, whenDay, countryName, page } from "./html.mjs";
import {
  APP_NAMES,
  DEVICE_NAMES,
  STATUS,
  pct,
  per,
  sec,
  dm,
  fmtBytes,
  periodLabel,
  periods,
  kpi,
  bars,
  dayBars,
  topTable,
  shareTable,
  listTable,
} from "./ui.mjs";
import { pageHead } from "./components.mjs";
import { href, navName } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";
// The words are phrases of shared/phrases/<language>/admin/site.mjs; the page's title is its name in the menu (nav).

const BASE = "/admin/analytics/site";
const who = (p) =>
  [
    p.country ? countryName(p.country) : null,
    p.city,
    DEVICE_NAMES[p.device] || p.device,
    p.browser,
    p.app && p.app !== "direct" && p.app !== "web" ? t("site.fromApp", { app: APP_NAMES[p.app] || p.app }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
const code = (v) =>
  `<a class="short" href="${BASE}/people/${esc(v)}" title="${t("site.allEvents")}">${esc(String(v).slice(0, 6))}</a>`;
const shortUrl = (u) =>
  esc(
    String(u || "")
      .replace(/^https?:\/\/(www\.)?/, "")
      .slice(0, 60),
  );
const appRow = (b, key) => (b.by_app || []).find((x) => x.key === key) || { n: 0, u: 0 };

const how = () => `<div class="card"><h2 class="first">${t("site.howTitle")}</h2>
<p class="muted">${t("site.howHtml")}</p></div>`;

const setup = () => `<p>${t("site.setupIntroHtml")}</p>
<ol class="top"><li>${t("site.setupTokenHtml")}</li>
<li>${t("site.setupIdsHtml")}</li>
<li>${t("site.setupTagHtml")}</li></ol>
<p>${t("site.setupAfter")}</p>`;

/** The «Network (Cloudflare)» group: tr — the traffic answer (or null). Collapsed by default, expanded only while the archive is not set up. */
function cloudflareGroup(tr, error) {
  if (!tr)
    return `<div class="card"><details><summary>${t("site.archiveNoAnswer")}</summary><p class="msg">${esc(error || t("site.noShortener"))}</p><p class="muted">${t("site.archiveLives")}</p></details></div>`;
  const st = tr.status;
  const status = st
    ? `${st.ok ? t("site.lastRun", { at: when(st.at) }) : t("site.lastRunFailedHtml", { at: when(st.at) })}${st.ok ? `, ${t("site.daysUpdated", { days: fmtN(st.days) })}` : ""}${st.error ? ` — <span class="down">${esc(st.error)}</span>` : ""}${st.warning ? ` — <span class="down">${esc(st.warning?.error ?? st.warning)}</span>` : ""}.`
    : t("site.neverRun");
  const archive = tr.archive?.days
    ? ` ${t("site.archiveDays", { days: fmtN(tr.archive.days), since: `${esc(dm(tr.archive.first))}.${esc(String(tr.archive.first).slice(0, 4))}` })}`
    : ` ${t("site.archiveEmpty")}`;
  // One button per action: «Collect archive» and «Reread 30 days» live in «Data sources», here — the status and a link
  const control = `<p class="act"><a class="btn ghost" href="${href("settings.connections.sources")}#traffic">${t("site.collectArchive")}</a><span class="muted">${status}${archive} ${t("site.autoHtml", { csv: `${BASE}.csv` })}</span></p>`;
  if (!tr.configured)
    return `<div class="card"><details open><summary>${t("site.archiveNotSet")}</summary>${setup()}${control}</details></div>`;
  const T = tr.totals || {},
    list = tr.days || [],
    top = tr.top || {};
  const rumShare = T.pageViews ? Math.round((100 * T.pageviews) / T.pageViews) : null;
  const dayRows = [...list]
    .reverse()
    .map(
      (d) =>
        `<tr><td>${esc(whenDay(d.date))}</td><td class="num">${d.rum ? fmtN(d.rum.visits) : '<span class="muted">—</span>'}</td><td class="num">${d.rum ? fmtN(d.rum.pageviews) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.pageViews) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.uniques) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.requests) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.threats) : '<span class="muted">—</span>'}</td><td class="num muted">${d.zone ? fmtBytes(d.zone.bytes) : "—"}</td></tr>`,
    )
    .join("");
  return `<div class="card"><details><summary>${t("site.netSummary", { requests: fmtN(T.requests), pageViews: fmtN(T.pageViews), visits: fmtN(T.visits) })}</summary>
<p class="muted">${t("site.netAboutHtml")}</p>
${control}
<div class="grid">
${kpi(fmtN(T.visits), t("site.rumVisits"), `${t("site.overDays", { days: fmtN(T.rumDays) })}${T.rumMissing ? `, ${t("site.missingDays", { days: fmtN(T.rumMissing) })}` : ""}`)}
${kpi(fmtN(T.pageviews), t("site.rumViews"), rumShare != null ? t("site.rumShare", { share: rumShare }) : "")}
${kpi(fmtN(T.pageViews), t("site.zoneViews"), t("site.zoneViewsNote", { days: fmtN(T.zoneDays) }))}
${kpi(fmtN(T.uniques), t("site.zoneUniques"), t("site.sumByDay"))}
${kpi(fmtN(T.requests), t("site.zoneRequests"), t("site.zoneTraffic", { bytes: fmtBytes(T.bytes) }))}
${kpi(fmtN(T.threats), t("site.threats"), t("site.threatsNote"))}
</div>
<h3>${t("site.rumByDay")}</h3>${dayBars(list, (d) => d.rum?.visits, t("site.rumByDayLabel"))}
<h3>${t("site.zoneByDay")}</h3>${dayBars(list, (d) => d.zone?.pageViews, t("site.zoneByDayLabel"))}
<div class="cols">
<div class="card">${shareTable(top.paths, t("site.rumPage"), t("site.visitsUnit"))}</div>
<div class="card">${shareTable(top.refs, t("site.rumRef"), t("site.visitsUnit"), (k) => (k === "—" || !k ? t("site.direct") : k))}</div>
<div class="card">${shareTable(top.countries, t("site.rumCountry"), t("site.visitsUnit"))}</div>
<div class="card">${shareTable(top.devices, t("site.rumDevice"), t("site.visitsUnit"), (k) => DEVICE_NAMES[k] || k)}</div>
<div class="card">${shareTable(top.zoneCountries, t("site.zoneCountry"), t("site.requestsUnit"), (k) => (k === "XX" || k === "T1" ? t("site.unknownCountry") : k))}</div>
<div class="card">${shareTable(top.statuses, t("site.zoneStatus"), t("site.requestsUnit"), (k) => `${k} ${STATUS[k] || ""}`.trim())}</div>
<div class="card">${shareTable(top.zoneBrowsers, t("site.zoneBrowser"), t("site.viewsUnit"))}</div>
<div class="card">${shareTable(top.notFound, t("site.zoneNotFound"), t("site.requestsUnit"))}</div>
</div>
<details${list.length <= 31 ? " open" : ""}><summary>${t("site.dayTable", { days: fmtN(list.length) })}</summary><div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colDate")}</th><th class="num">${t("site.colRumVisits")}</th><th class="num">${t("site.colRumViews")}</th><th class="num">${t("site.colZoneViews")}</th><th class="num">${t("site.colZoneUniques")}</th><th class="num">${t("site.colRequests")}</th><th class="num">${t("site.colThreats")}</th><th class="num">${t("site.colTraffic")}</th></tr>${dayRows}</table></div></details>
</details></div>`;
}

/** The subsection page. s — the site command answer: { behavior, behavior_error, traffic, traffic_error, instagram }. */
export function sitePage({ s, days, msg, error = "", names = new Map() }) {
  const current = `${BASE}/`;
  const pick = periods(current, days);
  const intro = pageHead({
    title: navName("analytics.site"),
    lead: t("site.lead", { period: periodLabel(days) }),
    dev: `JSON — <a href="/admin/api/site?days=${days}">/admin/api/site?days=${days}</a>.`,
  });
  const b = s?.behavior || null,
    traffic = s?.traffic || null;
  if (!b)
    return page(
      navName("analytics.site"),
      `${intro}${pick}<p class="msg">${esc(s?.behavior_error || error || t("site.noShortener"))}</p><p class="muted">${t("site.beaconInShortener")}</p>${cloudflareGroup(traffic, s?.traffic_error)}${how()}`,
      { current, msg },
    );
  const T = b.totals || {},
    V = b.visits || {};
  const kpis = `<div class="grid">
${kpi(fmtN(V.count), t("site.visits"), t("site.visitsNote", { views: fmtN(T.views), loads: fmtN(T.loads) }))}
${kpi(fmtN(T.visitors), t("site.people"), t("site.peopleNote"))}
${kpi(pct(V.bounce), t("site.bounces"), t("site.bounceNote"))}
${kpi(per(V.pages_avg), t("site.pagesPerVisit"), V.time_avg_ms != null ? t("site.visitTime", { avg: sec(V.time_avg_ms), median: sec(V.time_median_ms) }) : "")}
${kpi(sec(T.avg_ms), t("site.avgTime"), t("site.avgTimeNote", { median: sec(T.median_ms), measured: fmtN(T.measured) }))}
${kpi(pct(T.scroll50), t("site.scrolledHalf"), t("site.shareOfLoads"))}
${kpi(fmtN(T.clicks), t("site.clicks"), T.views ? t("site.clicksPerView", { per: per(T.clicks / T.views) }) : "")}
</div>`;
  const chart = `<h2>${t("site.viewsByDayVienna")}</h2><div class="card">${bars(
    b.by_day || [],
    (x) => dm(x.d),
    1100,
    365,
    (x) => t("site.dayTitle", { day: x.d, views: fmtN(x.n), people: fmtN(x.u) }),
    t("site.viewsByDay"),
  )}</div>`;
  const visits = `<h2>${t("site.visitsAndPaths")}</h2><div class="cols">
<div class="card"><h2 class="first">${t("site.entryPages")}</h2>${listTable(V.entry, t("site.startedOn"))}</div>
<div class="card"><h2 class="first">${t("site.exitPages")}</h2>${listTable(V.exit, t("site.endedOn"))}</div>
<div class="card"><h2 class="first">${t("site.paths")}</h2>${V.paths?.length ? listTable(V.paths, t("site.pathChain")) : `<p class="muted">${t("site.noPaths")}</p>`}</div>
</div>`;
  const goals = b.goals?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colGoal")}</th><th class="num">${t("site.colClicks")}</th><th class="num">${t("site.colPeople")}</th><th class="num">${t("site.colConversion")}</th><th class="m-hide">${t("site.colWhereClicked")}</th></tr>${b.goals.map((g) => `<tr><td><b>${esc(g.title ?? g.key)}</b></td><td class="num">${fmtN(g.clicks)}</td><td class="num">${fmtN(g.visitors)}</td><td class="num"><b>${pct(g.conversion)}</b></td><td class="muted m-hide">${g.by_page.map((p) => `${esc(p.key)} (${fmtN(p.n)})`).join(", ")}</td></tr>`).join("")}</table></div>`
    : `<p class="muted">${t("site.noGoals")}</p>`;
  const ig = s?.instagram;
  const igApp = appRow(b, "instagram"),
    ttApp = appRow(b, "tiktok");
  const funnel = `${ig ? `<p>${t("site.igFunnelHtml", { since: esc(whenDay(ig.since)), until: esc(whenDay(ig.until)), profile: fmtN(ig.profile_views), clicks: fmtN(ig.website_clicks), views: fmtN(igApp.n), people: fmtN(igApp.u) })}</p>` : `<p class="muted">${t("site.igLater")}</p>`}
<p class="muted">${t("site.tiktokFunnel", { views: fmtN(ttApp.n), people: fmtN(ttApp.u) })}</p>`;
  const via = b.via_links?.top?.length
    ? `<p class="muted">${t("site.viaLinks", { people: fmtN(b.via_links.visitors) })}</p><div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colLink")}</th><th class="num">${t("site.colOnSite")}</th><th class="num">${t("site.colPagesPerVisit")}</th><th class="num">${t("site.colReachedGoal")}</th><th class="m-hide">${t("site.colFrom")}</th></tr>${b.via_links.top.map((l) => `<tr><td><a class="short" href="/admin/analytics/links/${esc(l.slug)}">${esc(l.slug)}</a></td><td class="num">${fmtN(l.visitors)}</td><td class="num">${per(l.pages_avg)}</td><td class="num">${fmtN(l.goal_visitors)} <span class="muted">${pct(l.visitors ? l.goal_visitors / l.visitors : null)}</span></td><td class="muted m-hide">${l.apps.map((a) => `${esc(APP_NAMES[a.key] || a.key)} ${fmtN(a.n)}`).join(", ")}</td></tr>`).join("")}</table></div>`
    : `<p class="muted">${t("site.noVia")}</p>`;
  const pages = b.pages?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colPage")}</th><th class="num">${t("site.colViews")}</th><th class="num">${t("site.colPeople")}</th><th class="num">${t("site.colAvgTime")}</th><th class="num m-hide">${t("site.colMedian")}</th><th class="num m-hide">${t("site.colMeasured")}</th><th class="num">${t("site.colHalf")}</th><th class="num">${t("site.colClicks")}</th></tr>${b.pages.map((p) => `<tr><td class="wrap"><b>${esc(p.page)}</b></td><td class="num">${fmtN(p.views)}</td><td class="num muted">${fmtN(p.visitors)}</td><td class="num">${sec(p.avg_ms)}</td><td class="num muted m-hide">${sec(p.median_ms)}</td><td class="num muted m-hide">${fmtN(p.measured)}</td><td class="num">${pct(p.scroll50)}</td><td class="num">${fmtN(p.clicks)}</td></tr>`).join("")}</table></div>`
    : `<p class="muted">${t("site.noViews")}</p>`;
  const buttons = b.buttons?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colPage")}</th><th>${t("site.colButton")}</th><th class="num">${t("site.colClicks")}</th><th class="num">${t("site.colPeople")}</th><th class="num">${t("site.colPerVisitor")}</th><th class="num m-hide">${t("site.colPageShare")}</th></tr>${b.buttons.map((x) => `<tr><td class="wrap muted">${esc(x.page)}</td><td class="wrap">${esc(x.target || t("site.noLabel"))}${x.url ? `<br><span class="muted">${shortUrl(x.url)}</span>` : ""}</td><td class="num"><b>${fmtN(x.clicks)}</b></td><td class="num muted">${fmtN(x.visitors)}</td><td class="num">${per(x.per_visitor)}</td><td class="num muted m-hide">${pct(x.share)}</td></tr>`).join("")}</table></div>`
    : `<p class="muted">${t("site.noClicks")}</p>`;
  const videos = b.videos?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colVideo")}</th><th class="num">${t("site.colStarts")}</th><th class="num">${t("site.colPeople")}</th><th class="num">${t("site.colQ25")}</th><th class="num">${t("site.colQ50")}</th><th class="num">${t("site.colQ75")}</th><th class="num">${t("site.colDone")}</th><th class="m-hide">${t("site.colWhere")}</th></tr>${b.videos.map((v) => `<tr><td class="wrap"><b>${esc(names.get(v.video) || v.video)}</b>${names.get(v.video) ? `<br><span class="muted">${esc(v.video)}</span>` : ""}</td><td class="num">${fmtN(v.starts)}</td><td class="num muted">${fmtN(v.visitors)}</td><td class="num">${pct(v.q25)}</td><td class="num">${pct(v.q50)}</td><td class="num">${pct(v.q75)}</td><td class="num"><b>${pct(v.done)}</b></td><td class="muted m-hide">${v.pages.map((p) => esc(p.key)).join(", ")}</td></tr>`).join("")}</table></div>`
    : `<p class="muted">${t("site.noVideos")}</p>`;
  const slices = `<div class="cols">
<div class="card">${topTable(b.by_app, (k) => APP_NAMES[k] || k, T.views, t("site.byApp"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_ref, (k) => k, T.views, t("site.byRef"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_campaign, (k) => k, T.views, t("site.byCampaign"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_country, countryName, T.views, t("site.byCountry"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_city, (k) => k, T.views, t("site.byCity"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_device, (k) => DEVICE_NAMES[k] || k, T.views, t("site.byDevice"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_browser, (k) => k, T.views, t("site.byBrowser"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_lang, (k) => k, T.views, t("site.byLang"), 12, t("site.viewsUnit"))}</div>
<div class="card">${topTable(b.by_screen, (k) => k, T.views, t("site.byScreen"), 12, t("site.viewsUnit"))}</div>
</div>`;
  const notFound = b.not_found?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colAddress")}</th><th class="num">${t("site.viewsUnit")}</th><th class="num">${t("site.colPeople")}</th><th class="m-hide">${t("site.colCameFrom")}</th></tr>${b.not_found.map((r) => `<tr><td class="wrap"><b>${esc(r.page)}</b></td><td class="num">${fmtN(r.n)}</td><td class="num muted">${fmtN(r.u)}</td><td class="muted m-hide">${esc(r.ref || "—")}</td></tr>`).join("")}</table></div><p class="muted">${t("site.notFoundNote")}</p>`
    : `<p class="muted">${t("site.noNotFound")}</p>`;
  const people = b.people?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colPerson")}</th><th>${t("site.colLastTime")}</th><th class="m-hide">${t("site.colFrom")}</th><th class="num">${t("site.colPages")}</th><th class="num">${t("site.viewsUnit")}</th><th class="num">${t("site.colClicks")}</th><th class="num">${t("site.colTime")}</th><th class="num">${t("site.colGoal")}</th></tr>${b.people.map((p) => `<tr><td>${code(p.visitor)}</td><td class="muted">${when(p.last)}</td><td class="muted m-hide">${esc(who(p))}${p.ref ? ` · ${esc(p.ref)}` : ""}${p.campaign ? ` · ${esc(p.campaign)}` : ""}</td><td class="num">${fmtN(p.pages)}</td><td class="num">${fmtN(p.views)}</td><td class="num">${fmtN(p.clicks)}</td><td class="num">${sec(p.time_ms)}</td><td class="num">${p.goal ? t("site.yes") : '<span class="muted">—</span>'}</td></tr>`).join("")}</table></div>`
    : `<p class="muted">${t("site.noPeople")}</p>`;
  return page(
    navName("analytics.site"),
    `${intro}${pick}${kpis}${chart}
${visits}
<h2>${t("site.goals")}</h2><div class="card"><p class="muted">${t("site.conversionNote")}</p>${goals}</div>
<h2>${t("site.funnel")}</h2><div class="card">${funnel}<h3>${t("site.viaShortLink")}</h3>${via}</div>
<h2>${t("site.pages")}</h2><div class="card">${pages}</div>
<h2>${t("site.buttons")}</h2><div class="card"><p class="muted">${t("site.buttonsNote")}</p>${buttons}</div>
<h2>${t("site.videosOnSite")}</h2><div class="card"><p class="muted">${t("site.videosNote")}</p>${videos}</div>
<h2>${t("site.slices")}</h2>${slices}
<h2>${t("site.notFound")}</h2><div class="card">${notFound}</div>
<h2>${t("site.peopleTitle")}</h2><div class="card"><p class="muted">${t("site.peopleLead", { count: fmtN(b.people?.length || 0) })}</p>${people}</div>
<h2>${t("site.network")}</h2>${cloudflareGroup(traffic, s?.traffic_error)}
${how()}`,
    { current, msg },
  );
}

/** One person's page: page loads in order, each with time, depth, clicks and videos. */
export function visitorPage({ v }) {
  const current = `${BASE}/`;
  const rows = (v.sessions || [])
    .map(
      (s) =>
        `<tr><td class="muted when">${when(s.started)}</td><td class="wrap"><b>${esc(s.page)}</b>${s.ref ? `<br><span class="muted">${t("site.fromRef", { ref: esc(s.ref) })}</span>` : ""}${s.campaign ? `<br><span class="muted">${t("site.campaign", { campaign: esc(s.campaign) })}</span>` : ""}</td><td class="num">${sec(s.time_ms)}</td><td class="num">${s.scroll == null ? "—" : `${s.scroll}%`}</td><td class="wrap">${s.clicks.length || s.plays?.length ? `<ul class="top">${s.clicks.map((c) => `<li>${esc(c.target || t("site.noLabel"))}${c.url ? ` <span class="muted">→ ${shortUrl(c.url)}</span>` : ""}</li>`).join("")}${(s.plays || []).map((p) => `<li>▶ ${esc(p.video)} <span class="muted">${t("site.watchedTo", { reached: p.reached })}</span></li>`).join("")}</ul>` : '<span class="muted">—</span>'}</td></tr>`,
    )
    .join("");
  const about = [who(v), v.lang, v.screen ? t("site.screen", { screen: v.screen }) : null].filter(Boolean).join(" · ");
  return page(
    t("site.person", { code: String(v.visitor).slice(0, 6) }),
    `<h1>${t("site.person", { code: esc(String(v.visitor).slice(0, 6)) })}</h1>
<p class="muted">${esc(about)} · ${t("site.visitorTimes", { first: when(v.first), last: when(v.last) })} · ${t("site.events", { count: fmtN(v.events) })} · <a href="${BASE}/">${t("site.toAll")}</a></p>
<p class="muted">${t("site.codeNote")}</p>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>${t("site.colWhenVienna")}</th><th>${t("site.colPage")}</th><th class="num">${t("site.colTime")}</th><th class="num">${t("site.colScrolled")}</th><th>${t("site.colClicksAndVideos")}</th></tr>${rows || `<tr><td colspan="5" class="muted">${t("site.noEvents")}</td></tr>`}</table></div></div>`,
    { current },
  );
}

/** CSV of the whole Cloudflare archive (BOM and «;» for Excel in Russian). */
export function trafficCsv(tr) {
  const head = [
    t("site.colDate"),
    t("site.csvRumVisits"),
    t("site.csvRumViews"),
    t("site.csvZoneViews"),
    t("site.csvZoneUniques"),
    t("site.csvRequests"),
    t("site.csvCached"),
    t("site.csvThreats"),
    t("site.csvBytes"),
  ];
  const rows = (tr?.days || []).map((d) => [
    d.date,
    d.rum?.visits ?? "",
    d.rum?.pageviews ?? "",
    d.zone?.pageViews ?? "",
    d.zone?.uniques ?? "",
    d.zone?.requests ?? "",
    d.zone?.cached ?? "",
    d.zone?.threats ?? "",
    d.zone?.bytes ?? "",
  ]);
  return "﻿" + [head, ...rows].map((r) => r.join(";")).join("\r\n") + "\r\n";
}
