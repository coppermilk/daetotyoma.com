// Подраздел «Аналитика → Ссылки»: сократить ссылку, аналитика переходов по всем ссылкам за период, список ссылок и страница
// одной ссылки. Данные — команды links, links_stats, link реестра (API воркера go); общие графики и таблицы — ui.mjs.
// Что известно о каждом переходе — workers/go/README.md, «Что записывается о переходе» (то же на /developers/).
import { esc, fmtN, when, countryName, page } from "./html.mjs";
import { APP_NAMES, DEVICE_NAMES, PLATFORM_NAMES, pct, bare, bars, topTable, heat, periods } from "./ui.mjs";
import { pageHead, jsonLink, blockError, tabs } from "./components.mjs";
import { LINK_DOMAIN } from "../../shared/site.mjs";
import { linkMatches } from "../../shared/linksearch.mjs";
import { navName } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";
// The words are phrases of shared/phrases/<language>/admin/links.mjs; the page's title is its name in the menu (nav).

const PAGE = 50; // ссылок на странице списка (шаг 3 плана упрощения админки: длинные списки — порциями по 50)

const where = (r) => [r.country ? countryName(r.country) : null, r.region, r.city].filter(Boolean).join(" · ") || "—";
const deviceOf = (r) => [DEVICE_NAMES[r.device] || r.device, r.os_version || r.os, r.model].filter(Boolean).join(" · ");
const fromOf = (r) =>
  `${APP_NAMES[r.app] || r.app || "—"}${r.ref_path ? `<br><span class="muted">${esc(r.ref_path)}</span>` : r.referrer ? `<br><span class="muted">${esc(r.referrer)}</span>` : ""}`;
const visitorOf = (r) =>
  r.visitor
    ? `<span title="${t("links.visitorCode")}">${esc(r.visitor.slice(0, 6))}</span>`
    : '<span class="muted">—</span>';

/** Таблица переходов: одна строка — один переход со всем, что о нём известно. */
function clickTable(list) {
  if (!list?.length) return `<p class="muted">${t("links.noClicksYet")}</p>`;
  return `<div class="scroll wide" tabindex="0"><table class="clicks"><tr><th>${t("links.colWhen")}</th><th>${t("links.colFrom")}</th><th>${t("links.colWhere")}</th><th>${t("links.device")}</th><th>${t("links.browser")}</th><th>${t("links.colIsp")}</th><th>${t("links.colLang")}</th><th>${t("links.colCampaign")}</th><th>${t("links.colVisitor")}</th></tr>${list.map((r) => `<tr${r.bot ? ' class="muted"' : ""}><td class="num">${when(r.ts)}${r.bot ? ` · ${t("links.bot")}` : ""}</td><td>${fromOf(r)}</td><td>${esc(where(r))}${r.tz ? `<br><span class="muted">${esc(r.tz)}</span>` : ""}</td><td>${esc(deviceOf(r))}</td><td>${esc(r.browser || "—")}</td><td>${esc(r.isp || "—")}</td><td>${esc(r.langs || r.lang || "—")}</td><td>${esc(r.campaign || "—")}</td><td>${visitorOf(r)}</td></tr>`).join("")}</table></div>`;
}

const slices = (st, total) => `<div class="cols">
<div class="card">${topTable(st.by_platform, (k) => PLATFORM_NAMES[k] || k, total, t("links.leadsTo"))}</div>
<div class="card">${topTable(st.by_app, (k) => APP_NAMES[k] || k, total, t("links.cameFrom"))}</div>
<div class="card">${topTable(st.by_country, countryName, total, t("links.country"))}</div>
<div class="card">${topTable(st.by_city, (k) => k, total, t("links.city"))}</div>
<div class="card">${topTable(st.by_device, (k) => DEVICE_NAMES[k] || k, total, t("links.device"))}</div>
<div class="card">${topTable(st.by_os, (k) => k, total, t("links.os"))}</div>
<div class="card">${topTable(st.by_browser, (k) => k, total, t("links.browser"))}</div>
<div class="card">${topTable(st.by_isp, (k) => k, total, t("links.isp"))}</div>
<div class="card">${topTable(st.by_lang, (k) => k, total, t("links.langs"))}</div>
<div class="card">${topTable(st.by_campaign, (k) => k, total, t("links.campaign"))}</div>
<div class="card">${topTable(st.by_referrer, (k) => k, total, t("links.referrer"))}</div>
</div>`;

export function linksList({ rows, stats, days = 30, q, pageNo = 1, msg, error = "", newUrl = "", all = false }) {
  const list = rows || [];
  // по умолчанию — только ссылки, по которым переходили (шаг 7 плана упрощения: из 751 ссылки переходы были у 31); ссылки без
  // переходов не удаляются — они открываются переключателем «все» и находятся поиском
  const clicked = list.filter((r) => (r.clicks || 0) > 0);
  const scope = all || q ? list : clicked;
  const shown = q ? list.filter((r) => linkMatches(r, q)) : scope;
  const auto = list.filter((r) => r.source).length;
  const dom = LINK_DOMAIN;
  // Постранично по PAGE: списку в полтысячи строк на телефоне не место на одной странице
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const pg = Math.min(Math.max(1, Math.floor(+pageNo) || 1), pages);
  const slice = shown.slice((pg - 1) * PAGE, pg * PAGE);
  const link = (n, label) =>
    `<a href="/admin/analytics/links/?${new URLSearchParams({ ...(q ? { q } : {}), ...(all ? { all: "1" } : {}), ...(days !== 30 ? { days: String(days) } : {}), page: String(n) })}">${label}</a>`;
  const pager =
    pages > 1
      ? `<p class="pager"><span>${t("links.shownHtml", { from: fmtN((pg - 1) * PAGE + 1), to: fmtN(Math.min(pg * PAGE, shown.length)), total: fmtN(shown.length) })}</span>${pg > 1 ? link(pg - 1, t("links.back")) : ""}${Array.from(
          { length: pages },
          (_, i) => i + 1,
        )
          .filter((n) => pages <= 8 || Math.abs(n - pg) <= 2 || n === 1 || n === pages)
          .map((n) => (n === pg ? `<b>${n}</b>` : link(n, String(n))))
          .join("")}${pg < pages ? link(pg + 1, t("links.next")) : ""}</p>`
      : "";
  const form = `<div class="card" id="new"><h2 class="first">${t("links.shorten")}</h2><form class="row" method="post" action="/admin/analytics/links">
<label>${t("links.urlLabel")}<input name="url" type="url" required${/^https?:\/\//.test(newUrl) ? ` value="${esc(newUrl)}"` : ""} placeholder="${t("links.urlPlaceholder")}"></label>
<label>${t("links.slugLabel")}<input name="slug" pattern="[a-zA-Z0-9][a-zA-Z0-9-]{0,39}" placeholder="mikrofon"></label>
<label>${t("links.noteLabel")}<input name="note" maxlength="120" placeholder="${t("links.notePlaceholder")}"></label>
<button type="submit">${t("links.findOrCreate")}</button></form>
<p class="muted">${t("links.formHelp", { domain: esc(dom) })}</p></div>`;
  if (error) {
    return page(
      navName("analytics.links"),
      `${pageHead({ title: t("links.title") })}${form}${blockError(t("links.listBlock"), error, "/admin/analytics/links/")}<p class="muted">${t("links.redirectWorks")}</p>`,
      { current: "/admin/analytics/links/", msg },
    );
  }
  const st = stats || {};
  const T = st.totals || {};
  const overview = st.totals
    ? `<h2>${days >= 3660 ? t("links.clicksAllTime") : days === 365 ? t("links.clicksYear") : t("links.clicksDays", { days })}</h2>${periods("/admin/analytics/links/", days)}
<div class="grid">
<div class="card kpi"><b>${fmtN(T.clicks)}</b><span>${t("links.peopleClicks")}</span><small>${t("links.noPreviewBots")}</small></div>
<div class="card kpi"><b>${fmtN(T.uniques)}</b><span>${t("links.distinctPeople")}</span><small>${t("links.distinctPeopleNote")}</small></div>
<div class="card kpi"><b>${fmtN(T.links)}</b><span>${t("links.linksWithClicks")}</span><small>${t("links.ofTotal", { total: fmtN(list.length) })}</small></div>
<div class="card kpi"><b>${fmtN(T.bots)}</b><span>${t("links.previewBots")}</span><small>${t("links.previewBotsNote")}</small></div>
</div>
<div class="card"><h2 class="first">${t("links.byDayVienna")}</h2>${bars(
        st.by_day || [],
        (x) => x.d.slice(8, 10) + "." + x.d.slice(5, 7),
        1100,
        365,
        (x) => t("links.dayTitle", { day: x.d, clicks: fmtN(x.n), people: fmtN(x.u) }),
      )}</div>
<div class="cols"><div class="card"><h2 class="first">${t("links.byHour")}</h2>${bars(
        (st.by_hour || []).map((x) => ({ ...x, tick: String(x.h) })),
        (x) => `${x.h}:00`,
        760,
        24,
      )}</div>
<div class="card"><h2 class="first">${t("links.weekdayHour")}</h2>${heat(st.by_weekday_hour)}</div></div>
${slices(st, T.clicks)}
<h2>${t("links.topLinks")}</h2><div class="card">${st.top_links?.length ? `<div class="scroll"><table><tr><th>${t("links.colLink")}</th><th>${t("links.colTarget")}</th><th class="num">${t("links.colClicks")}</th><th class="num">${t("links.colPeople")}</th></tr>${st.top_links.map((l) => `<tr><td><a class="short" href="/admin/analytics/links/${esc(l.key)}">${esc(l.short ? bare(l.short) : l.key)}</a></td><td>${esc(l.note || (l.url || "").replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</td><td class="num"><b>${fmtN(l.n)}</b></td><td class="num muted">${fmtN(l.u)}</td></tr>`).join("")}</table></div>` : `<p class="muted">${t("links.noClicksPeriod")}</p>`}</div>`
    : "";

  const table = shown.length
    ? `${pager}<div class="scroll"><table><tr><th>${t("links.colShort")}</th><th class="m-hide">${t("links.colTarget")}</th><th class="num m-hide">${t("links.colToday")}</th><th class="num m-hide">${t("links.col7Days")}</th><th class="num">${t("links.colTotal")}</th><th class="num m-hide">${t("links.colPeople")}</th><th class="m-hide">${t("links.colTopApp")}</th><th class="m-hide">${t("links.colTopCountry")}</th><th class="num m-hide">${t("links.colPhone")}</th><th class="m-hide">${t("links.colLast")}</th><th class="m-hide"></th></tr>
${slice
  .map((r) => {
    const target = esc(
      r.url
        .replace(/^https?:\/\/(www\.)?/, "")
        .replace(/\?.*$/, "")
        .slice(0, 50),
    );
    return `<tr><td class="wrap"><a class="short" href="/admin/analytics/links/${esc(r.slug)}">${esc(r.short ? bare(r.short) : r.slug)}</a>${r.note ? `<br><span class="muted">${esc(r.note)}</span>` : r.source ? `<br><span class="muted">${t("links.toVideo")}</span>` : ""}<span class="m-only muted">→ <a href="${esc(r.url)}" target="_blank" rel="noopener">${target}</a></span><form class="m-only" method="post" action="/admin/analytics/links/${esc(r.slug)}/delete"><button class="light" type="submit">${t("links.delete")}</button></form></td><td class="wrap m-hide"><a href="${esc(r.url)}" target="_blank" rel="noopener">${target}</a></td><td class="num m-hide">${fmtN(r.today || 0)}</td><td class="num m-hide">${fmtN(r.week)}</td><td class="num"><b>${fmtN(r.clicks)}</b></td><td class="num muted m-hide">${fmtN(r.uniques)}</td><td class="m-hide">${r.top_app ? `${esc(APP_NAMES[r.top_app] || r.top_app)} <span class="muted">${pct(r.top_app_share)}</span>` : '<span class="muted">—</span>'}</td><td class="m-hide">${r.top_country ? `${esc(countryName(r.top_country))} <span class="muted">${pct(r.top_country_share)}</span>` : '<span class="muted">—</span>'}</td><td class="num muted m-hide">${pct(r.phone_share) || "—"}</td><td class="muted m-hide">${when(r.last)}</td><td class="m-hide"><form method="post" action="/admin/analytics/links/${esc(r.slug)}/delete"><button class="light" type="submit">${t("links.delete")}</button></form></td></tr>`;
  })
  .join("\n")}</table></div>${pager}`
    : `<p class="muted">${q ? t("links.nothingFound") : t("links.noLinks")}</p>`;

  return page(
    navName("analytics.links"),
    `${pageHead({ title: t("links.title"), lead: t("links.lead"), dev: t("links.devHtml", { links: jsonLink("links"), stats: jsonLink("links_stats") }) })}
${form}
${overview}
<h2>${t("links.allLinks")}</h2>
<div class="card"><form method="get" class="row" style="grid-template-columns:1fr auto;align-items:end"><label>${t("links.filterLabel")}<input name="q" value="${esc(q)}" placeholder="${t("links.filterPlaceholder")}" type="search"></label><button type="submit">${t("links.apply")}</button></form>
${
  q
    ? ""
    : tabs(
        [
          ["/admin/analytics/links/", t("links.withClicks"), clicked.length],
          ["/admin/analytics/links/?all=1", t("links.all"), list.length],
        ],
        all ? "/admin/analytics/links/?all=1" : "/admin/analytics/links/",
        t("links.whichLinks"),
      )
}
<p class="muted">${t("links.summary", { total: fmtN(list.length), videos: fmtN(auto), clicked: fmtN(clicked.length) })}${shown.length > PAGE ? `; ${t("links.perPage", { count: PAGE })}` : ""}.</p>${table}</div>
<div class="card"><form method="post" action="/admin/analytics/links/sync" class="act"><button type="submit">${t("links.syncAll")}</button>
<span class="muted">${t("links.syncNote")}</span></form>
<p class="muted">${t("links.exportsHtml")}</p></div>`,
    { current: "/admin/analytics/links/", msg },
  );
}

export function linkDetail({ d }) {
  const hours = (d.by_hour || []).map((x) => ({ ...x, tick: String(x.h) }));
  const days = (d.by_day_vienna || []).map((x) => ({ ...x, tick: x.d.slice(8, 10) + "." + x.d.slice(5, 7) }));
  const n = d.clicks || 0;
  const recent = d.recent || [];
  const lifeLabel = (h) =>
    h == null
      ? t("links.lifeLater")
      : h < 24
        ? t("links.lifeHours", { hours: h })
        : h < 168
          ? t("links.lifeDays", { days: h / 24 })
          : h < 720
            ? t("links.lifeWeeks", { weeks: h / 168 })
            : t("links.lifeMonth");
  let acc = 0;
  const lifetime = (d.lifetime || []).map((x) => {
    acc += x.n;
    return { ...x, acc };
  });
  const sampleN = d.sample || 0;
  const name = d.short ? bare(d.short) : d.slug;
  return page(
    name,
    `<h1>${esc(name).replace(/\//g, "/<wbr>")}</h1>
<p class="wrap">${t("links.goesTo", { url: `<a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url)}</a>` })}${d.note ? ` · ${esc(d.note)}` : ""} · ${t("links.created", { at: when(d.created_at) })} · <a href="/admin/analytics/links/${esc(d.slug)}.csv">${t("links.clicksCsv")}</a> · <a href="/admin/analytics/links/">${t("links.toAllLinks")}</a></p>
<div class="grid">
<div class="card kpi"><b>${fmtN(d.clicks)}</b><span>${t("links.peopleClicks")}</span></div>
<div class="card kpi"><b>${fmtN(d.uniques)}</b><span>${t("links.distinctPeople")}</span><small>${t("links.repeatClicks", { count: fmtN(d.repeat_clicks) })}</small></div>
<div class="card kpi"><b>${fmtN(d.bots)}</b><span>${t("links.previewBots")}</span></div>
<div class="card kpi"><b style="font-size:18px">${when(d.first)}</b><span>${t("links.firstClick")}</span><small>${t("links.lastClick", { at: when(d.last) })}</small></div>
</div>
<h2>${t("links.lastDays", { count: days.length })}</h2><div class="card">${bars(days, (x) => x.d, 1100, 60)}</div>
<div class="cols"><div class="card"><h2 class="first">${t("links.byHour")}</h2>${bars(hours, (x) => `${x.h}:00`, 760, 24)}</div>
<div class="card"><h2 class="first">${t("links.weekdayHour")}</h2>${heat(d.by_weekday_hour)}</div></div>
<div class="card"><h2 class="first">${t("links.lifeTitle")}</h2><p class="muted">${t("links.lifeLead", { count: fmtN(sampleN) })}</p>
${sampleN ? `<table class="share"><tr><th>${t("links.colFirst")}</th><th class="num">${t("links.colClicks")}</th><th class="num">${t("links.colAccrued")}</th><th class="fill"></th></tr>${lifetime.map((x) => `<tr><td>${lifeLabel(x.h)}</td><td class="num">${fmtN(x.n)}</td><td class="num muted">${Math.round((100 * x.acc) / sampleN)}%</td><td class="fill"><span style="width:${Math.max(1, Math.round((100 * x.n) / Math.max(1, ...lifetime.map((y) => y.n))))}%"></span></td></tr>`).join("")}</table>` : `<p class="muted">${t("ui.noData")}</p>`}</div>
<div class="cols">
<div class="card"><h2 class="first">${t("links.cameFrom")}</h2>${topTable(d.by_app, (k) => APP_NAMES[k] || k, n, t("links.source"))}</div>
<div class="card"><h2 class="first">${t("links.refPages")}</h2>${topTable(d.by_ref_path, (k) => k, n, t("links.page"))}</div>
<div class="card"><h2 class="first">${t("links.campaigns")}</h2>${topTable(d.by_campaign, (k) => k, n, t("links.colCampaign"))}</div>
<div class="card"><h2 class="first">${t("links.countries")}</h2>${topTable(d.by_country, countryName, n, t("links.country"))}</div>
<div class="card"><h2 class="first">${t("links.cities")}</h2>${topTable(d.by_city, (k) => k, n, t("links.city"))}</div>
<div class="card"><h2 class="first">${t("links.timezones")}</h2>${topTable(d.by_tz, (k) => k, n, t("links.timezone"))}</div>
<div class="card"><h2 class="first">${t("links.devicesOs")}</h2>${topTable(d.by_device_os, (k) => k, n, t("links.device"))}</div>
<div class="card"><h2 class="first">${t("links.models")}</h2>${topTable(d.by_model, (k) => k, n, t("links.model"))}</div>
<div class="card"><h2 class="first">${t("links.browsers")}</h2>${topTable(d.by_browser, (k) => k, n, t("links.browser"))}</div>
<div class="card"><h2 class="first">${t("links.isps")}</h2>${topTable(d.by_isp, (k) => k, n, t("links.colIsp"))}</div>
<div class="card"><h2 class="first">${t("links.langs")}</h2>${topTable(d.by_lang, (k) => k, n, t("links.langsShort"))}</div>
<div class="card"><h2 class="first">${t("links.referrers")}</h2>${topTable(d.by_referrer, (k) => k, n, t("links.host"))}</div>
</div>
<div class="card"><details><summary>${t("links.recent", { count: fmtN(recent.length) })}</summary>${clickTable(recent)}</details>
<p class="muted">${t("links.slicesNote", { count: fmtN(sampleN) })}</p></div>`,
    { current: "/admin/analytics/links/" },
  );
}
