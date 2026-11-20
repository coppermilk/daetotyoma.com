// Раздел «Обзор» админки: состояние лент (живое, из воркера social), кнопки «Обновить», сводка последней сборки сайта
// (/admin/data.json: сколько роликов и подписчиков, что в топе «Контента», из чего сложились цифры главной).
import { esc, fmtN, when, plural, page, ARROW } from "./html.mjs";

const NAMES = { tiktok: "TikTok", youtube: "YouTube", instagram: "Instagram", pinterest: "Pinterest", telegram: "Telegram" };
const count = (k, one, few, many) => `${fmtN(k)} ${plural(k, one, few, many)}`;

export function overviewPage({ statuses, data, msg, socialUrl }) {
  const nets = (data?.nets || []).length ? data.nets : Object.keys(NAMES).map((id) => ({ id, name: NAMES[id] }));
  const cards = nets.map((n) => {
    const st = statuses?.[n.id];
    const live = !st ? '<span class="muted">воркер не ответил</span>'
      : st.ok ? `синхронизация ок, элементов ${fmtN(st.items)} · ${when(st.at)}`
      : `<span class="down">${esc(st.error || "ошибка")}</span>`;
    const connected = !!st?.ok;
    const growth = n.growth7 != null ? ` <span class="${n.growth7 >= 0 ? "up" : "down"}" title="изменение за 7 дней по истории синхронизаций">${n.growth7 >= 0 ? "+" : ""}${fmtN(n.growth7)} за неделю</span>` : "";
    const ins = n.insights ? `<p class="muted">За 30 дней по данным Instagram: охват ${fmtN(n.insights.reach)}, просмотров профиля ${fmtN(n.insights.profile_views)}, <b>кликов по ссылке в био ${fmtN(n.insights.website_clicks)}</b>${n.insights.errors ? ` · часть метрик Meta не отдала (${n.insights.errors})` : ""}</p>` : "";
    const login = n.id === "telegram" ? "" : connected ? "" : `<a href="${esc(socialUrl)}/login/${esc(n.id)}">Подключить ${ARROW}</a>`; // Telegram без входа: публичный канал
    return `<div class="card net"><h3>${esc(n.name)}</h3>
<p class="muted">${live}</p>
<p>${esc(n.summary || "в сборке сайта данных нет")}${n.followers != null ? ` · ${count(n.followers, "подписчик", "подписчика", "подписчиков")}${growth}` : ""}</p>${ins}
<div class="actions"><form method="post" action="/admin/refresh"><button name="platform" value="${esc(n.id)}">Обновить</button></form>${login}</div></div>`;
  }).join("");
  const top = (data?.top || []).length
    ? `<ol class="top">${data.top.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a> <span class="muted">${esc(NAMES[s.platform] || s.platform)} · ${fmtN(s.views)}${s.copies?.length ? ` · ещё ${s.copies.map((c) => `${NAMES[c.platform] || c.platform} ${fmtN(c.views)}`).join(", ")}` : ""}</span></li>`).join("")}</ol>`
    : '<p class="muted">лент не было при сборке</p>';
  const r = data?.reach;
  const reach = r
    ? `<div class="scroll"><table><tr><th>Сеть</th><th class="num">Роликов за год</th><th class="num">Просмотров за год</th><th class="num">Подписчиков</th></tr>${Object.entries(r.breakdown || {}).map(([p, b]) => `<tr><td>${esc(NAMES[p] || p)}</td><td class="num">${fmtN(b.videos)}</td><td class="num">${fmtN(b.views)}</td><td class="num">${fmtN(r.followers?.by?.[p])}</td></tr>`).join("")}<tr><th>Итого</th><th class="num">${fmtN(Object.values(r.breakdown || {}).reduce((s, b) => s + b.videos, 0))}</th><th class="num">${fmtN(r.year?.views)}</th><th class="num">${fmtN(r.followers?.total)}</th></tr></table></div>
<p class="muted">«За год» — ролики, вышедшие за последние 365 дней, со всеми их просмотрами. Просмотров за всё время: ${fmtN(r.allTimeViews)}. На главной стоит «по данным соцсетей на ${esc(r.asOfText || "")}».</p>`
    : '<p class="muted">ленты TikTok не было при сборке — на главной цифры из data/audience.json</p>';
  return page("Обзор", `<h1>Обзор</h1>
<p class="muted">Состояние лент — живое, из воркера. Цифры и топ — из последней сборки сайта${data?.builtAt ? ` от ${when(data.builtAt)} (Вена)` : ""}. Кнопка «Обновить» забирает свежую ленту и запускает пересборку сайта: через 1–3 минуты обновятся и сайт, и раздел «Видео».</p>
<div class="nets">${cards}</div>
${statuses?.fresh ? `<p class="muted">Свежие ролики: последняя проверка ${when(statuses.fresh.at)} (${statuses.fresh.reason === "slot" ? "окно публикаций" : "ежечасная"})${statuses.fresh.found?.length ? `, найдено: ${esc(statuses.fresh.found.join(", "))}${statuses.fresh.deployed ? ", сайт пересобран" : ""}` : ", новых нет"}${statuses.fresh.errors?.length ? ` · <span class="down">${esc(statuses.fresh.errors.join("; "))}</span>` : ""}. В окне публикаций (пн и чт 17:00–18:00 по Вене и три часа после) проверка каждые пять минут, иначе раз в час.</p>` : ""}
<div class="card"><form method="post" action="/admin/refresh" class="act"><button name="platform" value="all">Обновить всё и пересобрать сайт</button><span class="muted">все сети по очереди, потом сборка; обычно 1–3 минуты</span></form></div>
<h2>Короткие видео на «Контенте» сейчас</h2><div class="card">${top}${data?.total ? `<p class="muted">Самые популярные среди всех сетей, один скетч один раз; разных скетчей во всех лентах: ${fmtN(data.total)}. Подробно — раздел «Видео».</p>` : ""}</div>
<h2>Цифры на главной и в «Коллаборациях»</h2><div class="card">${reach}</div>`, { current: "/admin/", msg });
}
