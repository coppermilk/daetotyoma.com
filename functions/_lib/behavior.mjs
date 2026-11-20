// Раздел «Поведение» админки: что люди делают на сайте — визиты и пути, просмотры, время на странице, глубина прокрутки,
// нажатия на кнопки и ссылки, цели, люди по коротким ссылкам, ролики на сайте, битые адреса и каждый человек (код на сутки)
// по отдельности. Данные — команды `behavior` и `visitor` реестра (functions/_lib/commands.mjs), под ними события маячка сайта
// (public/t.js) в воркере go. Решение Тёмы: «сколько раз каждый пользователь нажимал на каждую кнопку, сколько времени на
// страницах был».
import { esc, fmtN, fmtDur, when, countryName, page } from "./html.mjs";
import { bars, topTable } from "./links.mjs";

export const PERIODS = [[7, "7 дней"], [30, "30 дней"], [90, "90 дней"], [365, "год"], [3660, "всё время"]];
const DEVICE = { phone: "телефон", tablet: "планшет", desktop: "компьютер" };
const APP = { tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook", telegram: "Telegram", youtube: "YouTube", pinterest: "Pinterest", x: "X (Twitter)", vk: "VK", web: "другие сайты", direct: "напрямую (без referrer)" };
const sec = (ms) => (ms == null ? "—" : fmtDur(Math.round(ms / 1000)));
const pct = (x) => (x == null || Number.isNaN(x) ? "—" : `${Math.round(x * 100)}%`);
const per = (x) => (x == null ? "—" : (Math.round(x * 10) / 10).toString().replace(".", ","));
const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const kpi = (value, label, note = "") => `<div class="card kpi"><b>${value}</b><span>${esc(label)}</span>${note ? `<small>${esc(note)}</small>` : ""}</div>`;
const who = (p) => [p.country ? countryName(p.country) : null, p.city, DEVICE[p.device] || p.device, p.browser, p.app && p.app !== "direct" && p.app !== "web" ? `из ${APP[p.app] || p.app}` : null].filter(Boolean).join(" · ");
const code = (v) => `<a class="short" href="/admin/behavior/${esc(v)}" title="все события этого человека">${esc(String(v).slice(0, 6))}</a>`;
const shortUrl = (u) => esc(String(u || "").replace(/^https?:\/\/(www\.)?/, "").slice(0, 60));
const listTable = (rows, label, unit = "Визитов") => (rows?.length ? `<table class="share"><tr><th>${esc(label)}</th><th class="num">${esc(unit)}</th></tr>${rows.map((r) => `<tr><td class="wrap">${esc(r.key)}</td><td class="num">${fmtN(r.n)}</td></tr>`).join("")}</table>` : '<p class="muted">нет данных</p>');

const HOW = `<div class="card"><h2 class="first">Как это считается</h2>
<p class="muted">На страницах сайта стоит свой маячок (t.js). Он без куки, без localStorage и без отпечатка устройства, уважает
«Не отслеживать» в браузере. <b>Человек</b> — тот же код на сутки, что и у переходов по коротким ссылкам: назавтра тот же человек
получает другой код, поэтому «людей» за период — сумма по дням. <b>Визит</b> — просмотры одного человека подряд с паузой не больше
получаса; <b>отказ</b> — визит из одной страницы. <b>Время на странице</b> — только пока вкладка была видна (переключился в другое
приложение — счёт встал); если человек закрыл вкладку мгновенно, уход мог не записаться — поэтому рядом стоит число загрузок, по
которым время известно. <b>Долистали до половины</b> — доля загрузок, где прокрутили хотя бы 50 % страницы. <b>Нажатия</b> — любая
ссылка, кнопка или раскрывашка; <b>цели</b> — нажатия, ради которых сайт существует: написать, подписаться, перейти к роликам.
<b>Метка</b> — хвост адреса, с которым пришли (?s=…, utm_…), <b>приложение</b> — откуда открыли (встроенные браузеры TikTok и
Instagram видны по браузеру). <b>Ролики на сайте</b> — плееры TikTok и YouTube сообщают, докуда досмотрели; плеер Instagram этого
не умеет. Переходы по коротким ссылкам (в том числе со страниц сайта) — в разделе «Ссылки», это другой счётчик; «по короткой
ссылке на сайт» ниже — люди, у которых в тот же день был переход по короткой ссылке, ведущей на сайт.</p></div>`;

/** Страница раздела. b — ответ команды behavior (или null, если воркер не ответил). */
export function behaviorPage({ b, days, msg, error, names = new Map(), funnel = null }) {
  const base = "/admin/behavior", current = `${base}/`;
  const periods = `<p class="periods">${PERIODS.map(([n, name]) => `<a href="${current}?days=${n}"${n === days ? ' class="cur"' : ""}>${name}</a>`).join("")}<a href="${base}.json?days=${days}">JSON</a></p>`;
  const intro = `<h1>Поведение на сайте</h1>
<p class="muted">Что люди делают на страницах: откуда приходят, сколько смотрят и остаются, докуда долистывают, на что нажимают, доходят ли до цели — и каждый человек по отдельности. Период ${days >= 3660 ? "всё время" : days === 365 ? "год" : `${days} дн.`}.</p>`;
  if (!b) return page("Поведение", `${intro}<p class="msg">${esc(error || "Сокращатель не ответил.")}</p><p class="muted">События хранятся в базе сокращателя, поэтому без него раздел пуст.</p>${HOW}`, { current, msg });
  const T = b.totals || {}, V = b.visits || {};
  const kpis = `<div class="grid">
${kpi(fmtN(V.count), "визитов", `${fmtN(T.views)} просмотров, ${fmtN(T.loads)} загрузок`)}
${kpi(fmtN(T.visitors), "людей", "код на сутки, сумма по дням")}
${kpi(pct(V.bounce), "отказов", "визит из одной страницы")}
${kpi(per(V.pages_avg), "страниц за визит", V.time_avg_ms != null ? `визит в среднем ${sec(V.time_avg_ms)}, медиана ${sec(V.time_median_ms)}` : "")}
${kpi(sec(T.avg_ms), "среднее время на странице", `медиана ${sec(T.median_ms)} · по ${fmtN(T.measured)} уходам`)}
${kpi(pct(T.scroll50), "долистали до половины", "доля загрузок")}
${kpi(fmtN(T.clicks), "нажатий", T.views ? `${per(T.clicks / T.views)} на просмотр` : "")}
</div>`;
  const chart = `<h2>Просмотры по дням (Вена)</h2><div class="card">${bars(b.by_day || [], (x) => dm(x.d), 1100, 365, (x) => `${x.d}: ${fmtN(x.n)} просмотров, ${fmtN(x.u)} людей`)}</div>`;
  const visits = `<h2>Визиты и пути</h2><div class="cols">
<div class="card"><h2 class="first">Входные страницы</h2>${listTable(V.entry, "С чего начали")}</div>
<div class="card"><h2 class="first">Выходные страницы</h2>${listTable(V.exit, "На чём закончили")}</div>
<div class="card"><h2 class="first">Пути</h2>${V.paths?.length ? `<table class="share"><tr><th>Цепочка страниц (визиты из двух и больше)</th><th class="num">Визитов</th></tr>${V.paths.map((r) => `<tr><td class="wrap">${esc(r.key)}</td><td class="num">${fmtN(r.n)}</td></tr>`).join("")}</table>` : '<p class="muted">визитов из нескольких страниц пока нет</p>'}</div>
</div>`;
  const goals = b.goals?.length
    ? `<div class="scroll wide"><table><tr><th>Цель</th><th class="num">Нажатий</th><th class="num">Людей</th><th class="num">Конверсия</th><th class="m-hide">Где нажимают</th></tr>${b.goals.map((g) => `<tr><td><b>${esc(g.title)}</b></td><td class="num">${fmtN(g.clicks)}</td><td class="num">${fmtN(g.visitors)}</td><td class="num"><b>${pct(g.conversion)}</b></td><td class="muted m-hide">${g.by_page.map((p) => `${esc(p.key)} (${fmtN(p.n)})`).join(", ")}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">нажатий по целям за период пока нет</p>';
  const via = b.via_links?.top?.length
    ? `<p class="muted">Людей, пришедших на сайт по короткой ссылке: ${fmtN(b.via_links.visitors)}.</p><div class="scroll wide"><table><tr><th>Ссылка</th><th class="num">Людей на сайте</th><th class="num">Страниц за визит</th><th class="num">Дошли до цели</th><th class="m-hide">Откуда</th></tr>${b.via_links.top.map((l) => `<tr><td><a class="short" href="/admin/links/${esc(l.slug)}">${esc(l.slug)}</a></td><td class="num">${fmtN(l.visitors)}</td><td class="num">${per(l.pages_avg)}</td><td class="num">${fmtN(l.goal_visitors)} <span class="muted">${pct(l.visitors ? l.goal_visitors / l.visitors : null)}</span></td><td class="muted m-hide">${l.apps.map((a) => `${esc(APP[a.key] || a.key)} ${fmtN(a.n)}`).join(", ")}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">за период никто не пришёл на сайт по короткой ссылке (или такие ссылки ещё не заведены: например go.daetotyoma.com/tg для описания канала)</p>';
  const pages = b.pages?.length
    ? `<div class="scroll wide"><table><tr><th>Страница</th><th class="num">Просмотры</th><th class="num">Людей</th><th class="num">Среднее время</th><th class="num m-hide">Медиана</th><th class="num m-hide">Знаем время</th><th class="num">До половины</th><th class="num">Нажатий</th></tr>${b.pages.map((p) => `<tr><td class="wrap"><b>${esc(p.page)}</b></td><td class="num">${fmtN(p.views)}</td><td class="num muted">${fmtN(p.visitors)}</td><td class="num">${sec(p.avg_ms)}</td><td class="num muted m-hide">${sec(p.median_ms)}</td><td class="num muted m-hide">${fmtN(p.measured)}</td><td class="num">${pct(p.scroll50)}</td><td class="num">${fmtN(p.clicks)}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">просмотров за период пока нет</p>';
  const buttons = b.buttons?.length
    ? `<div class="scroll wide"><table><tr><th>Страница</th><th>Кнопка или ссылка</th><th class="num">Нажатий</th><th class="num">Людей</th><th class="num">На человека</th><th class="num m-hide">Доля зрителей страницы</th></tr>${b.buttons.map((x) => `<tr><td class="wrap muted">${esc(x.page)}</td><td class="wrap">${esc(x.target || "(без подписи)")}${x.url ? `<br><span class="muted">${shortUrl(x.url)}</span>` : ""}</td><td class="num"><b>${fmtN(x.clicks)}</b></td><td class="num muted">${fmtN(x.visitors)}</td><td class="num">${per(x.per_visitor)}</td><td class="num muted m-hide">${pct(x.share)}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">нажатий за период пока нет</p>';
  const videos = b.videos?.length
    ? `<div class="scroll wide"><table><tr><th>Ролик</th><th class="num">Запусков</th><th class="num">Людей</th><th class="num">25 %</th><th class="num">50 %</th><th class="num">75 %</th><th class="num">До конца</th><th class="m-hide">Где</th></tr>${b.videos.map((v) => `<tr><td class="wrap"><b>${esc(names.get(v.video) || v.video)}</b>${names.get(v.video) ? `<br><span class="muted">${esc(v.video)}</span>` : ""}</td><td class="num">${fmtN(v.starts)}</td><td class="num muted">${fmtN(v.visitors)}</td><td class="num">${pct(v.q25)}</td><td class="num">${pct(v.q50)}</td><td class="num">${pct(v.q75)}</td><td class="num"><b>${pct(v.done)}</b></td><td class="muted m-hide">${v.pages.map((p) => esc(p.key)).join(", ")}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">запусков роликов за период пока нет (считаются плееры TikTok и YouTube на страницах сайта)</p>';
  const slices = `<div class="cols">
<div class="card">${topTable(b.by_app, (k) => APP[k] || k, T.views, "Приложение-источник", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_ref, (k) => k, T.views, "Сайт-источник", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_campaign, (k) => k, T.views, "Метка (?s=…, utm)", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_country, countryName, T.views, "Страна", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_city, (k) => k, T.views, "Город", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_device, (k) => DEVICE[k] || k, T.views, "Устройство", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_browser, (k) => k, T.views, "Браузер", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_lang, (k) => k, T.views, "Язык браузера", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_screen, (k) => k, T.views, "Экран (ш × в @ плотность)", 12, "Просмотров")}</div>
</div>`;
  const notFound = b.not_found?.length
    ? `<div class="scroll wide"><table><tr><th>Адрес</th><th class="num">Просмотров</th><th class="num">Людей</th><th class="m-hide">Откуда пришли</th></tr>${b.not_found.map((r) => `<tr><td class="wrap"><b>${esc(r.page)}</b></td><td class="num">${fmtN(r.n)}</td><td class="num muted">${fmtN(r.u)}</td><td class="muted m-hide">${esc(r.ref || "—")}</td></tr>`).join("")}</table></div><p class="muted">Такие адреса сайт показывает как 404. Если сюда ведёт старый пост или опечатка в описании — поправить ссылку или завести редирект.</p>`
    : '<p class="muted">за период никто не приходил на несуществующие адреса</p>';
  const people = b.people?.length
    ? `<div class="scroll wide"><table><tr><th>Человек</th><th>Последний раз</th><th class="m-hide">Откуда</th><th class="num">Страниц</th><th class="num">Просмотров</th><th class="num">Нажатий</th><th class="num">Время</th><th class="num">Цель</th></tr>${b.people.map((p) => `<tr><td>${code(p.visitor)}</td><td class="muted">${when(p.last)}</td><td class="muted m-hide">${esc(who(p))}${p.ref ? ` · ${esc(p.ref)}` : ""}${p.campaign ? ` · ${esc(p.campaign)}` : ""}</td><td class="num">${fmtN(p.pages)}</td><td class="num">${fmtN(p.views)}</td><td class="num">${fmtN(p.clicks)}</td><td class="num">${sec(p.time_ms)}</td><td class="num">${p.goal ? "да" : '<span class="muted">—</span>'}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">людей за период пока нет</p>';
  return page("Поведение", `${intro}${periods}${kpis}${chart}
${visits}
<h2>Цели</h2><div class="card"><p class="muted">Конверсия — доля всех людей за период, которые нажали на цель хотя бы раз.</p>${goals}</div>
<h2>Площадки → сайт</h2><div class="card">${funnel ? `<p>Instagram за ${esc(funnel.since)} — ${esc(funnel.until)} (по данным Instagram): просмотров профиля ${fmtN(funnel.ig_profile_views)}, <b>кликов по ссылке в био ${fmtN(funnel.ig_clicks)}</b> → на сайте за период просмотров из приложения Instagram ${fmtN((b.by_app || []).find((x) => x.key === "instagram")?.n || 0)} (людей ${fmtN((b.by_app || []).find((x) => x.key === "instagram")?.u || 0)}).</p>` : '<p class="muted">Клики по ссылке в био Instagram появятся, когда воркер лент синхронизирует инсайты аккаунта.</p>'}
<p class="muted">TikTok: клики по ссылке в био TikTok не отдаёт по API — сравнивайте с TikTok Studio руками; на сайте просмотров из приложения TikTok за период ${fmtN((b.by_app || []).find((x) => x.key === "tiktok")?.n || 0)} (людей ${fmtN((b.by_app || []).find((x) => x.key === "tiktok")?.u || 0)}).</p>
<h3>По короткой ссылке на сайт</h3>${via}</div>
<h2>Страницы</h2><div class="card">${pages}</div>
<h2>Кнопки и ссылки</h2><div class="card"><p class="muted">«На человека» — сколько раз в среднем нажимал один и тот же человек; «доля зрителей страницы» — какая часть людей, открывших страницу, нажала.</p>${buttons}</div>
<h2>Ролики на сайте</h2><div class="card"><p class="muted">Докуда досматривают ролики в плеерах на страницах сайта: доля запусков, дошедших до четверти, половины, трёх четвертей и конца. Только TikTok и YouTube: плеер Instagram событий не отдаёт.</p>${videos}</div>
<h2>Откуда и на чём</h2>${slices}
<h2>Битые адреса</h2><div class="card">${notFound}</div>
<h2>Люди</h2><div class="card"><p class="muted">Последние ${fmtN(b.people?.length || 0)} человек за период, новые сверху. Код живёт сутки: по нему видно всё, что человек делал в этот день, но не кто он. Клик по коду — все его события.</p>${people}</div>
${HOW}`, { current, msg });
}

/** Страница одного человека: загрузки страниц по порядку, у каждой — время, глубина, нажатия и ролики. */
export function visitorPage({ v }) {
  const current = "/admin/behavior/";
  const rows = (v.sessions || []).map((s) => `<tr><td class="muted when">${when(s.started)}</td><td class="wrap"><b>${esc(s.page)}</b>${s.ref ? `<br><span class="muted">с ${esc(s.ref)}</span>` : ""}${s.campaign ? `<br><span class="muted">метка ${esc(s.campaign)}</span>` : ""}</td><td class="num">${sec(s.time_ms)}</td><td class="num">${s.scroll == null ? "—" : `${s.scroll}%`}</td><td class="wrap">${s.clicks.length || s.plays?.length ? `<ul class="top">${s.clicks.map((c) => `<li>${esc(c.target || "(без подписи)")}${c.url ? ` <span class="muted">→ ${shortUrl(c.url)}</span>` : ""}</li>`).join("")}${(s.plays || []).map((p) => `<li>▶ ${esc(p.video)} <span class="muted">досмотрел до ${p.reached}%</span></li>`).join("")}</ul>` : '<span class="muted">—</span>'}</td></tr>`).join("");
  const about = [who(v), v.lang, v.screen ? `экран ${v.screen}` : null].filter(Boolean).join(" · ");
  return page(`Человек ${String(v.visitor).slice(0, 6)}`, `<h1>Человек ${esc(String(v.visitor).slice(0, 6))}</h1>
<p class="muted">${esc(about)} · первый раз ${when(v.first)}, последний ${when(v.last)} · событий ${fmtN(v.events)} · <a href="/admin/behavior/">ко всем</a></p>
<p class="muted">Код живёт сутки и не разворачивается в человека: это один и тот же посетитель в один день, а не аккаунт.</p>
<div class="card"><div class="scroll wide"><table><tr><th>Когда (Вена)</th><th>Страница</th><th class="num">Время</th><th class="num">Долистал</th><th>Нажатия и ролики</th></tr>${rows || '<tr><td colspan="5" class="muted">событий нет</td></tr>'}</table></div></div>`, { current });
}
