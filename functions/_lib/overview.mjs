// Раздел «Обзор» админки — только главное (решение Тёмы: «сначала количество подписчиков и темпы прироста, остальное детали»):
// подписчики по сетям и всего с приростами, просмотры и их темп, одна строка состояния лент, одна строка про сборку.
// Данные — команды feeds и growth реестра (functions/_lib/commands.mjs); подробности — в «Лентах» и «Аналитике».
import { esc, fmtN, when, page } from "./html.mjs";
import { delta, kpi, line } from "./ui.mjs";

export function overviewPage({ f, g, msg }) {
  const current = "/admin/";
  const T = g?.totals || {};
  const nets = (g?.networks || []).filter((n) => n.followers != null);
  const viewsTotal = nets.reduce((s, n) => s + (n.views_total || 0), 0);
  const sumGrowth = (field, d) => { const parts = nets.map((n) => n.growth?.[d]?.[field]).filter((x) => x != null); return parts.length ? parts.reduce((s, x) => s + x, 0) : null; };
  const gt = (d) => T.growth?.[d]?.followers ?? null;
  const spark = (n) => line((n.history || []).slice(-90).map((h) => ({ d: h.d, v: h.n })), `${n.name}: подписчики за 90 дней`, { width: 360, height: 70 }).replace(/<p class="muted">[^<]*<\/p>/, "");
  const main = `<div class="grid">
${kpi(fmtN(T.followers ?? 0), "подписчиков всего", `${delta(gt(7), "за 7 дней")} за 7 дней · ${delta(gt(30), "за 30 дней")} за 30 дней`)}
${kpi(fmtN(viewsTotal), "просмотров всего", `${delta(sumGrowth("views", 7))} за 7 дней · ${delta(sumGrowth("views", 30))} за 30 дней`)}
</div>
<div class="grid">${nets.map((n) => `<div class="card kpi"><b>${fmtN(n.followers)}</b><span>${esc(n.name)}</span><small>${delta(n.growth[7].followers)} за 7 дней · ${delta(n.growth[30].followers)} за 30${n.views_total != null ? `<br>просмотров ${fmtN(n.views_total)} · ${delta(n.growth[7].views)} за 7 дней` : ""}</small>${spark(n)}</div>`).join("")}</div>`;
  const feeds = f?.networks || []; // ленты сетей из команды feeds
  const bad = feeds.filter((x) => !x.connected);
  const okCount = feeds.length - bad.length;
  const feedsLine = !f ? "ленты: воркер не ответил"
    : `ленты: ${okCount} из ${feeds.length} в порядке${bad.length ? `, ${bad.map((x) => `${esc(x.name)} — ${esc(x.status?.error || (f.worker_alive ? "нет статуса" : "воркер не ответил"))}`).join("; ")}` : ""}`;
  const buildLine = `сборка сайта от ${g?.built_at ? when(g.built_at) : "—"} (Вена)${f?.fresh ? `; свежие ролики проверялись ${when(f.fresh.at)}` : ""}`;
  const empty = !nets.length ? '<p class="msg">В сборке нет данных лент: откройте «Ленты», нажмите «Обновить всё» и подождите пересборку.</p>' : "";
  return page("Обзор", `<h1>Обзор</h1>
<p class="muted">Подписчики и темпы по всем сетям. Приросты — по истории синхронизаций (точка в день); пока история короче окна, вместо прироста стоит «—». Детали: <a href="/admin/analytics/">Рост</a>, <a href="/admin/analytics/audience/">Аудитория</a>, <a href="/admin/analytics/site/">Сайт</a>; состояние и кнопки — <a href="/admin/feeds/">Ленты</a>; JSON — <a href="/admin/api/growth">/admin/api/growth</a>, оглавление команд — <a href="/admin/api/">/admin/api/</a>.</p>
${empty}${main}
<p class="muted">${feedsLine} · <a href="/admin/feeds/">Ленты</a></p>
<p class="muted">${buildLine} · <a href="/admin/analytics/videos/">Ролики</a></p>`, { current, msg });
}
