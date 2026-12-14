// Подраздел «Аналитика → Рост»: подписчики и суммарные просмотры по сетям во времени — главные цифры по решению Тёмы
// («сначала количество подписчиков и темпы прироста, остальное детали»). Данные — команда growth реестра: история точек
// { d, n, v } из синхронизаций воркера social, приросты за 7/30/90 дней, подписчики Instagram по дням из инсайтов аккаунта.
import { esc, fmtN, when, whenDay, page } from "./html.mjs";
import { delta, kpi, line, bars, dm, periods, periodList } from "./ui.mjs";
import { pageHead, jsonLink } from "./components.mjs";
import { navName } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";
// The words are phrases of shared/phrases/<language>/admin/growth.mjs; the page's title is its name in the menu (nav).

const WINDOWS = periodList([30, 90, 365, 730]);

export function growthPage({ g, days, msg, error = "", wrap = page }) {
  const base = "/admin/analytics/growth/",
    current = base;
  const intro = pageHead({
    title: navName("analytics.growth"),
    lead: t("growth.lead", { built: g?.built_at ? when(g.built_at) : "—" }),
    dev: t("growth.devHtml", { json: jsonLink("growth") }),
  });
  if (!g)
    return wrap(navName("analytics.growth"), `${intro}<p class="msg">${esc(error || t("growth.noBuild"))}</p>`, {
      current,
      msg,
    });
  const T = g.totals || {};
  const nets = (g.networks || []).filter((n) => n.followers != null || n.history?.length);
  const viewsTotal = T.views ?? null; // единый источник истины сборки (то же число, что на сайте)
  const viewsGrowth = (d) => {
    const parts = nets.map((n) => n.growth?.[d]?.views).filter((x) => x != null);
    return parts.length ? parts.reduce((s, x) => s + x, 0) : null;
  };
  const gt = (d) => T.growth?.[d]?.followers ?? null;
  const kpis = `<div class="grid">
${kpi(
  fmtN(T.followers),
  t("growth.followersTotal"),
  t("growth.followersNote", {
    d7: delta(gt(7), t("growth.in7")),
    d30: delta(gt(30), t("growth.in30")),
    d90: delta(gt(90), t("growth.in90")),
  }),
)}
${kpi(
  fmtN(viewsTotal),
  t("growth.viewsTotal"),
  `${t("growth.growthNote", { d7: delta(viewsGrowth(7)), d30: delta(viewsGrowth(30)) })} · ${
    Object.keys(T.views_by || {})
      .map((id) => nets.find((n) => n.id === id)?.name || id)
      .join(", ") || t("growth.netsWithVideos")
  }`,
)}
${nets
  .filter((n) => n.followers != null)
  .map((n) =>
    kpi(
      fmtN(n.followers),
      t("growth.netFollowers", { net: n.name }),
      `${t("growth.growthNote", { d7: delta(n.growth[7].followers), d30: delta(n.growth[30].followers) })}${n.monthly_views != null ? ` · ${t("growth.monthlyViews", { views: fmtN(n.monthly_views) })}` : ""}`,
      { spark: (n.history || []).map((h) => h.n) },
    ),
  )
  .join("")}
</div>`;
  // колонка прироста есть, только когда хоть у одной сети истории хватает на её окно: на 19 днях истории «+30 д» и «+90 д» были
  // сплошными прочерками (шаг 4 плана упрощения админки)
  const has = (d, key) =>
    nets.some((n) => n.growth?.[d]?.[key] != null) || (key === "followers" ? gt(d) != null : viewsGrowth(d) != null);
  const fw = [7, 30, 90].filter((d) => has(d, "followers")),
    vw = [7, 30].filter((d) => has(d, "views"));
  const short = [7, 30, 90].filter((d) => !fw.includes(d));
  const th = (d, cls = "") => `<th class="num${cls}">${t("growth.plusDays", { days: d })}</th>`;
  const table = `<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>${t("growth.colNet")}</th><th class="num">${t("growth.colFollowers")}</th>${fw.map((d) => th(d)).join("")}<th class="num m-hide">${t("growth.colViews")}</th>${vw.map((d) => th(d, " m-hide")).join("")}<th class="m-hide">${t("growth.colHistory")}</th></tr>
${nets.map((n) => `<tr><td><b>${esc(n.name)}</b></td><td class="num">${n.followers != null ? fmtN(n.followers) : "—"}</td>${fw.map((d) => `<td class="num">${delta(n.growth[d].followers)}</td>`).join("")}<td class="num m-hide">${n.views_total != null ? fmtN(n.views_total) : "—"}</td>${vw.map((d) => `<td class="num m-hide">${delta(n.growth[d].views)}</td>`).join("")}<td class="muted m-hide">${n.history_points ? t("growth.historySince", { days: fmtN(n.history_points), since: esc(n.history_since) }) : t("growth.historyNone")}</td></tr>`).join("")}
<tr><td><b>${t("growth.total")}</b></td><td class="num"><b>${fmtN(T.followers)}</b></td>${fw.map((d) => `<td class="num">${delta(gt(d))}</td>`).join("")}<td class="num m-hide">${fmtN(viewsTotal)}</td>${vw.map((d) => `<td class="num m-hide">${delta(viewsGrowth(d))}</td>`).join("")}<td class="m-hide"></td></tr></table></div>
<p class="muted">${short.length ? `${t("growth.windowsLater", { days: short.reduce((a, b) => t("growth.and", { a, b })) })} ` : ""}${t("growth.dashNote")}</p></div>`;
  const charts = nets
    .map((n) => {
      const pts = n.history || [];
      const followers = line(
        pts.map((h) => ({ d: h.d, v: h.n })),
        t("growth.netFollowers", { net: n.name }),
        { width: 1100, height: 140 },
      );
      const views = pts.some((h) => h.v != null)
        ? `<h3>${t("growth.viewsTotalHeading")}</h3>${line(
            pts.map((h) => ({ d: h.d, v: h.v })),
            t("growth.netViews", { net: n.name }),
            { width: 1100, height: 140 },
          )}`
        : "";
      return `<div class="card"><h2 class="first">${esc(n.name)}</h2><h3>${t("growth.followers")}</h3>${followers}${views}</div>`;
    })
    .join("");
  const a = g.instagram_account;
  const daily = (metric) =>
    (a?.daily?.[metric] || []).map((x) => ({ d: x.d, n: x.n ?? 0, has: x.n != null, tick: dm(x.d) }));
  // reach и новые подписчики Meta отдаёт по дням, просмотры профиля и клики по ссылке в био — только итогом за 30 дней
  const ig = a
    ? `<h2>${t("growth.igHeading", { since: esc(whenDay(a.since)), until: esc(whenDay(a.until)) })}</h2>
<div class="grid">
${kpi(fmtN(a.totals?.reach), t("growth.reach"), t("growth.reachNote"))}
${kpi(fmtN(a.totals?.profile_views), t("growth.profileViews"), t("growth.total30"))}
${kpi(fmtN(a.totals?.website_clicks), t("growth.bioClicks"), t("growth.bioClicksNote"))}
${kpi(delta(a.totals?.follower_count ?? null), t("growth.newFollowers"), t("growth.newFollowersNote"))}
</div>
<div class="cols">
<div class="card"><h2 class="first">${t("growth.reachByDay")}</h2>${bars(daily("reach"), (x) => dm(x.d), 760, 31, null, t("growth.reachByDayLabel"))}</div>
<div class="card"><h2 class="first">${t("growth.newFollowersByDay")}</h2>${bars(daily("follower_count"), (x) => dm(x.d), 760, 31, null, t("growth.newFollowersByDayLabel"))}</div>
</div>${Object.keys(a.errors || {}).length ? `<p class="muted">${t("growth.metaMissing", { what: esc(Object.keys(a.errors).join(", ")) })}</p>` : ""}`
    : "";
  const pick = periods(base, days, `<a href="/admin/api/growth?days=${days}">JSON</a>`, WINDOWS);
  return wrap(
    navName("analytics.growth"),
    `${intro}${kpis}<h2>${t("growth.byNetwork")}</h2>${table}<h2>${t("growth.history")}</h2>${pick}${charts || `<p class="muted">${t("growth.noHistory")}</p>`}${ig}
<p class="muted">${t("growth.sourcesHtml")}</p>`,
    { current, msg },
  );
}
