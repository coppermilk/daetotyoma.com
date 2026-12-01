// Подраздел «Аналитика → Рост»: подписчики и суммарные просмотры по сетям во времени — главные цифры по решению Тёмы
// («сначала количество подписчиков и темпы прироста, остальное детали»). Данные — команда growth реестра: история точек
// { d, n, v } из синхронизаций воркера social, приросты за 7/30/90 дней, подписчики Instagram по дням из инсайтов аккаунта.
import { esc, fmtN, when, page } from "./html.mjs";
import { delta, kpi, line, bars, dm, periods } from "./ui.mjs";
import { pageHead, jsonLink } from "./components.mjs";

const WINDOWS = [[30, "30 дней"], [90, "90 дней"], [365, "год"], [730, "2 года"]];

export function growthPage({ g, days, msg, error = "" }) {
  const base = "/admin/analytics/growth/", current = base;
  const intro = pageHead({ title: "Рост", lead: `Подписчики и просмотры по всем сетям вместе и по каждой отдельно. Точка истории пишется раз в день после синхронизации, поэтому приросты честные: разница между днями, а не оценка площадки. Сборка от ${g?.built_at ? when(g.built_at) : "—"} (Вена).`, dev: `${jsonLink("growth")}; те же цифры — <a href="/truth.json">/truth.json</a>.` });
  if (!g) return page("Рост", `${intro}<p class="msg">${esc(error || "Нет данных сборки.")}</p>`, { current, msg });
  const T = g.totals || {};
  const nets = (g.networks || []).filter((n) => n.followers != null || n.history?.length);
  const viewsTotal = T.views ?? null; // единый источник истины сборки (то же число, что на сайте)
  const viewsGrowth = (d) => { const parts = nets.map((n) => n.growth?.[d]?.views).filter((x) => x != null); return parts.length ? parts.reduce((s, x) => s + x, 0) : null; };
  const gt = (d) => T.growth?.[d]?.followers ?? null;
  const kpis = `<div class="grid">
${kpi(fmtN(T.followers), "подписчиков всего", `${delta(gt(7), "за 7 дней")} за 7 дней · ${delta(gt(30), "за 30 дней")} за 30 · ${delta(gt(90), "за 90 дней")} за 90`)}
${kpi(fmtN(viewsTotal), "просмотров всего", `${delta(viewsGrowth(7))} за 7 дней · ${delta(viewsGrowth(30))} за 30 · ${Object.keys(T.views_by || {}).map((id) => nets.find((n) => n.id === id)?.name || id).join(", ") || "сети с роликами"}`)}
${nets.filter((n) => n.followers != null).map((n) => kpi(fmtN(n.followers), `${n.name}: подписчики`, `${delta(n.growth[7].followers)} за 7 дней · ${delta(n.growth[30].followers)} за 30${n.monthly_views != null ? ` · показов ${fmtN(n.monthly_views)} за 30 дней` : ""}`, { spark: (n.history || []).map((h) => h.n) })).join("")}
</div>`;
  const table = `<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>Сеть</th><th class="num">Подписчиков</th><th class="num">+7 д</th><th class="num">+30 д</th><th class="num">+90 д</th><th class="num m-hide">Просмотров</th><th class="num m-hide">+7 д</th><th class="num m-hide">+30 д</th><th class="m-hide">История</th></tr>
${nets.map((n) => `<tr><td><b>${esc(n.name)}</b></td><td class="num">${n.followers != null ? fmtN(n.followers) : "—"}</td><td class="num">${delta(n.growth[7].followers)}</td><td class="num">${delta(n.growth[30].followers)}</td><td class="num">${delta(n.growth[90].followers)}</td><td class="num m-hide">${n.views_total != null ? fmtN(n.views_total) : "—"}</td><td class="num m-hide">${delta(n.growth[7].views)}</td><td class="num m-hide">${delta(n.growth[30].views)}</td><td class="muted m-hide">${n.history_points ? `${fmtN(n.history_points)} дн. с ${esc(n.history_since)}` : "ещё нет"}</td></tr>`).join("")}
<tr><td><b>Всего</b></td><td class="num"><b>${fmtN(T.followers)}</b></td><td class="num">${delta(gt(7))}</td><td class="num">${delta(gt(30))}</td><td class="num">${delta(gt(90))}</td><td class="num m-hide">${fmtN(viewsTotal)}</td><td class="num m-hide">${delta(viewsGrowth(7))}</td><td class="num m-hide">${delta(viewsGrowth(30))}</td><td class="m-hide"></td></tr></table></div>
<p class="muted">«—» в приросте — истории ещё мало: нужны точки на обоих концах окна. История начала копиться, когда воркер фидов получил эту возможность; дальше каждая ночная синхронизация добавляет день.</p></div>`;
  const charts = nets.map((n) => {
    const pts = n.history || [];
    const followers = line(pts.map((h) => ({ d: h.d, v: h.n })), `${n.name}: подписчики`, { width: 1100, height: 140 });
    const views = pts.some((h) => h.v != null) ? `<h3>Просмотров всего</h3>${line(pts.map((h) => ({ d: h.d, v: h.v })), `${n.name}: просмотры`, { width: 1100, height: 140 })}` : "";
    return `<div class="card"><h2 class="first">${esc(n.name)}</h2><h3>Подписчики</h3>${followers}${views}</div>`;
  }).join("");
  const a = g.instagram_account;
  const daily = (metric) => (a?.daily?.[metric] || []).map((x) => ({ d: x.d, n: x.n ?? 0, has: x.n != null, tick: dm(x.d) }));
  // reach и новые подписчики Meta отдаёт по дням, просмотры профиля и клики по ссылке в био — только итогом за 30 дней
  const ig = a ? `<h2>Instagram за 30 дней (инсайты аккаунта, ${esc(a.since)} — ${esc(a.until)})</h2>
<div class="grid">
${kpi(fmtN(a.totals?.reach), "охват за 30 дней", "разных аккаунтов, видевших публикации")}
${kpi(fmtN(a.totals?.profile_views), "просмотров профиля", "итог за 30 дней")}
${kpi(fmtN(a.totals?.website_clicks), "кликов по ссылке в био", "итог за 30 дней — верх воронки на сайт")}
${kpi(delta(a.totals?.follower_count ?? null), "новых подписчиков", "сумма по дням за 30 дней")}
</div>
<div class="cols">
<div class="card"><h2 class="first">Охват по дням</h2>${bars(daily("reach"), (x) => dm(x.d), 760, 31, null, "охват по дням")}</div>
<div class="card"><h2 class="first">Новые подписчики по дням</h2>${bars(daily("follower_count"), (x) => dm(x.d), 760, 31, null, "новые подписчики по дням")}</div>
</div>${Object.keys(a.errors || {}).length ? `<p class="muted">Meta не отдала: ${esc(Object.keys(a.errors).join(", "))}.</p>` : ""}` : "";
  const pick = periods(base, days, `<a href="/admin/api/growth?days=${days}">JSON</a>`, WINDOWS);
  return page("Рост", `${intro}${kpis}<h2>По сетям</h2>${table}<h2>История</h2>${pick}${charts || '<p class="muted">сетей с историей пока нет</p>'}${ig}
<p class="muted">Откуда цифры: подписчики и просмотры — из фидов воркера (TikTok Display API, YouTube Data API, Instagram Graph API, публичная страница канала Telegram); инсайты аккаунта Instagram — Graph API за 30 дней. Кто эти люди — в <a href="/admin/analytics/audience/">Аудитории</a>; как ведут себя на сайте — в <a href="/admin/analytics/site/">Сайте</a>.</p>`, { current, msg });
}
