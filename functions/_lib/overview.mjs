// Раздел «Обзор» админки — только главное (решение Тёмы: «сначала количество подписчиков и темпы прироста, остальное детали»):
// подписчики по сетям и всего с приростами, просмотры и их темп, одна строка состояния фидов, одна строка про сборку.
// Данные — команды feeds и growth реестра (functions/_lib/commands.mjs); подробности — в «Фидах» и «Аналитике».
import { esc, fmtN, when, page } from "./html.mjs";
import { logLine } from "./feeds.mjs";
import { versionsLine } from "./versions.mjs";
import { teamLine } from "./team.mjs";
import { delta, kpi, line } from "./ui.mjs";

export function overviewPage({ f, g, v = null, t = null, msg }) {
  const current = "/admin/today/";
  const T = g?.totals || {};
  const nets = (g?.networks || []).filter((n) => n.followers != null);
  const viewsTotal = T.views ?? null; // единый источник истины сборки, не своя сумма
  const sumGrowth = (field, d) => { const parts = nets.map((n) => n.growth?.[d]?.[field]).filter((x) => x != null); return parts.length ? parts.reduce((s, x) => s + x, 0) : null; };
  const gt = (d) => T.growth?.[d]?.followers ?? null;
  const spark = (n) => line((n.history || []).slice(-90).map((h) => ({ d: h.d, v: h.n })), `${n.name}: подписчики за 90 дней`, { width: 360, height: 70 }).replace(/<p class="muted">[^<]*<\/p>/, "");
  const main = `<div class="grid">
${kpi(fmtN(T.followers), "подписчиков всего", `${delta(gt(7), "за 7 дней")} за 7 дней · ${delta(gt(30), "за 30 дней")} за 30 дней`)}
${kpi(fmtN(viewsTotal), "просмотров всего", `${delta(sumGrowth("views", 7))} за 7 дней · ${delta(sumGrowth("views", 30))} за 30 дней`)}
</div>
<div class="grid">${nets.map((n) => `<div class="card kpi"><b>${fmtN(n.followers)}</b><span>${esc(n.name)}</span><small>${delta(n.growth[7].followers)} за 7 дней · ${delta(n.growth[30].followers)} за 30${n.views_total != null ? `<br>просмотров ${fmtN(n.views_total)} · ${delta(n.growth[7].views)} за 7 дней` : n.monthly_views != null ? `<br>показов ${fmtN(n.monthly_views)} за 30 дней` : ""}</small>${spark(n)}</div>`).join("")}</div>`;
  const feeds = f?.networks || []; // фиды сетей из команды feeds
  const bad = feeds.filter((x) => !x.connected);
  const okCount = feeds.length - bad.length;
  const feedsLine = !f ? "фиды: воркер не ответил"
    : `фиды: ${okCount} из ${feeds.length} в порядке${bad.length ? `, ${bad.map((x) => `${esc(x.name)} — ${esc(x.status?.error || (f.worker_alive ? "нет статуса" : "воркер не ответил"))}`).join("; ")}` : ""}`;
  const buildLine = `сборка сайта от ${g?.built_at ? when(g.built_at) : "—"} (Вена)${f?.fresh ? `; свежие ролики проверялись ${when(f.fresh.at)}` : ""}`;
  const empty = !nets.length ? '<p class="msg">В сборке нет данных фидов: откройте «Фиды», нажмите «Обновить всё» и подождите пересборку.</p>' : "";
  return page("Обзор", `<h1>Обзор</h1>
<p class="muted">Подписчики и темпы по всем сетям. Приросты — по истории синхронизаций (точка в день); пока история короче окна, вместо прироста стоит «—». Детали: <a href="/admin/analytics/growth/">Рост</a>, <a href="/admin/analytics/audience/">Аудитория</a>, <a href="/admin/analytics/site/">Сайт</a>; состояние и кнопки — <a href="/admin/system/data/">Фиды</a>; JSON — <a href="/admin/api/growth">/admin/api/growth</a>, оглавление команд — <a href="/admin/api/">/admin/api/</a>.</p>
${empty}${main}
<p class="muted">${feedsLine}${logLine(f?.log_summary)} · <a href="/admin/system/data/">Фиды</a> · <a href="/admin/system/data/log/">Журнал</a></p>
<p class="muted">${buildLine}${T.as_of ? `; цифры — по фидам на ${when(T.as_of)}, те же, что на сайте (<a href="/truth.json">truth.json</a>)` : ""} · <a href="/admin/video/">Ролики</a></p>
<p class="muted">${versionsLine(v) || "версии: сводка не получена"} · <a href="/admin/system/versions/">Версии</a></p>
<p class="muted">${teamLine(t) || "команда: сводка не получена"} · <a href="/admin/team/board/">Команда</a></p>`, { current, msg });
}
