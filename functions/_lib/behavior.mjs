// Раздел «Поведение» админки: что люди делают на сайте — просмотры, время на странице, глубина прокрутки, нажатия на кнопки
// и ссылки, и каждый человек (код на сутки) по отдельности. Данные — события маячка сайта (public/t.js) из воркера go:
// GET /api/behavior?days=N и /api/behavior/visitor/<код>. Решение Тёмы: «сколько раз каждый пользователь нажимал на каждую
// кнопку, сколько времени на страницах был».
import { esc, fmtN, fmtDur, when, countryName, page } from "./html.mjs";
import { bars, topTable } from "./links.mjs";

export const PERIODS = [[7, "7 дней"], [30, "30 дней"], [90, "90 дней"], [365, "год"], [3660, "всё время"]];
const DEVICE = { phone: "телефон", tablet: "планшет", desktop: "компьютер" };
const sec = (ms) => (ms == null ? "—" : fmtDur(Math.round(ms / 1000)));
const pct = (x) => (x == null || Number.isNaN(x) ? "—" : `${Math.round(x * 100)}%`);
const per = (x) => (x == null ? "—" : (Math.round(x * 10) / 10).toString().replace(".", ","));
const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const kpi = (value, label, note = "") => `<div class="card kpi"><b>${value}</b><span>${esc(label)}</span>${note ? `<small>${esc(note)}</small>` : ""}</div>`;
const who = (p) => [p.country ? countryName(p.country) : null, DEVICE[p.device] || p.device, p.browser].filter(Boolean).join(" · ");
const code = (v) => `<a class="short" href="/admin/behavior/${esc(v)}" title="все события этого человека">${esc(String(v).slice(0, 6))}</a>`;

const HOW = `<div class="card"><h2 class="first">Как это считается</h2>
<p class="muted">На страницах сайта стоит свой маячок (t.js). Он без куки, без localStorage и без отпечатка устройства, уважает
«Не отслеживать» в браузере. <b>Человек</b> — тот же код на сутки, что и у переходов по коротким ссылкам: назавтра тот же человек
получает другой код, поэтому «людей» за период — сумма по дням. <b>Время на странице</b> — только пока вкладка была видна
(переключился в другое приложение — счёт встал); если человек закрыл вкладку мгновенно, уход мог не записаться — поэтому рядом
стоит число загрузок, по которым время известно. <b>Долистали до половины</b> — доля загрузок, где прокрутили хотя бы 50 % страницы.
<b>Нажатия</b> — любая ссылка, кнопка или раскрывашка; плееры TikTok и YouTube живут внутри своих окон, нажатия в них не видны.
Переходы по коротким ссылкам (в том числе со страниц сайта) — в разделе «Ссылки», это другой счётчик.</p></div>`;

/** Страница раздела. b — ответ /api/behavior (или null, если воркер не ответил). */
export function behaviorPage({ b, days, msg, error }) {
  const base = "/admin/behavior", current = `${base}/`;
  const periods = `<p class="periods">${PERIODS.map(([n, name]) => `<a href="${current}?days=${n}"${n === days ? ' class="cur"' : ""}>${name}</a>`).join("")}<a href="${base}.json?days=${days}">JSON</a></p>`;
  const intro = `<h1>Поведение на сайте</h1>
<p class="muted">Что люди делают на страницах: сколько смотрят, сколько остаются, докуда долистывают, на что нажимают — и каждый человек по отдельности. Период ${days >= 3660 ? "всё время" : days === 365 ? "год" : `${days} дн.`}.</p>`;
  if (!b) return page("Поведение", `${intro}<p class="msg">${esc(error || "Сокращатель не ответил.")}</p><p class="muted">События хранятся в базе сокращателя, поэтому без него раздел пуст.</p>${HOW}`, { current, msg });
  const T = b.totals || {};
  const kpis = `<div class="grid">
${kpi(fmtN(T.views), "просмотров страниц", `${fmtN(T.loads)} загрузок`)}
${kpi(fmtN(T.visitors), "людей", "код на сутки, сумма по дням")}
${kpi(sec(T.avg_ms), "среднее время на странице", `медиана ${sec(T.median_ms)} · по ${fmtN(T.measured)} уходам`)}
${kpi(fmtN(T.clicks), "нажатий", T.views ? `${per(T.clicks / T.views)} на просмотр` : "")}
${kpi(pct(T.scroll50), "долистали до половины", "доля загрузок")}
</div>`;
  const chart = `<h2>Просмотры по дням (Вена)</h2><div class="card">${bars(b.by_day || [], (x) => dm(x.d), 1100, 365, (x) => `${x.d}: ${fmtN(x.n)} просмотров, ${fmtN(x.u)} людей`)}</div>`;
  const pages = b.pages?.length
    ? `<div class="scroll wide"><table><tr><th>Страница</th><th class="num">Просмотры</th><th class="num">Людей</th><th class="num">Среднее время</th><th class="num m-hide">Медиана</th><th class="num m-hide">Знаем время</th><th class="num">До половины</th><th class="num">Нажатий</th></tr>${b.pages.map((p) => `<tr><td class="wrap"><b>${esc(p.page)}</b></td><td class="num">${fmtN(p.views)}</td><td class="num muted">${fmtN(p.visitors)}</td><td class="num">${sec(p.avg_ms)}</td><td class="num muted m-hide">${sec(p.median_ms)}</td><td class="num muted m-hide">${fmtN(p.measured)}</td><td class="num">${pct(p.scroll50)}</td><td class="num">${fmtN(p.clicks)}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">просмотров за период пока нет</p>';
  const buttons = b.buttons?.length
    ? `<div class="scroll wide"><table><tr><th>Страница</th><th>Кнопка или ссылка</th><th class="num">Нажатий</th><th class="num">Людей</th><th class="num">На человека</th><th class="num m-hide">Доля зрителей страницы</th></tr>${b.buttons.map((x) => `<tr><td class="wrap muted">${esc(x.page)}</td><td class="wrap">${esc(x.target || "(без подписи)")}${x.url ? `<br><span class="muted">${esc(x.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</span>` : ""}</td><td class="num"><b>${fmtN(x.clicks)}</b></td><td class="num muted">${fmtN(x.visitors)}</td><td class="num">${per(x.per_visitor)}</td><td class="num muted m-hide">${pct(x.share)}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">нажатий за период пока нет</p>';
  const slices = `<div class="cols">
<div class="card">${topTable(b.by_ref, (k) => k, T.views, "Откуда пришли", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_country, countryName, T.views, "Страна", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_device, (k) => DEVICE[k] || k, T.views, "Устройство", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_browser, (k) => k, T.views, "Браузер", 12, "Просмотров")}</div>
</div>`;
  const people = b.people?.length
    ? `<div class="scroll wide"><table><tr><th>Человек</th><th>Последний раз</th><th class="m-hide">Откуда</th><th class="num">Страниц</th><th class="num">Просмотров</th><th class="num">Нажатий</th><th class="num">Время</th></tr>${b.people.map((p) => `<tr><td>${code(p.visitor)}</td><td class="muted">${when(p.last)}</td><td class="muted m-hide">${esc(who(p))}${p.ref ? ` · ${esc(p.ref)}` : ""}</td><td class="num">${fmtN(p.pages)}</td><td class="num">${fmtN(p.views)}</td><td class="num">${fmtN(p.clicks)}</td><td class="num">${sec(p.time_ms)}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">людей за период пока нет</p>';
  return page("Поведение", `${intro}${periods}${kpis}${chart}
<h2>Страницы</h2><div class="card">${pages}</div>
<h2>Кнопки и ссылки</h2><div class="card"><p class="muted">«На человека» — сколько раз в среднем нажимал один и тот же человек; «доля зрителей страницы» — какая часть людей, открывших страницу, нажала.</p>${buttons}</div>
<h2>Откуда и на чём</h2>${slices}
<h2>Люди</h2><div class="card"><p class="muted">Последние ${fmtN(b.people?.length || 0)} человек за период, новые сверху. Код живёт сутки: по нему видно всё, что человек делал в этот день, но не кто он. Клик по коду — все его события.</p>${people}</div>
${HOW}`, { current, msg });
}

/** Страница одного человека: загрузки страниц по порядку, у каждой — время, глубина и нажатия. */
export function visitorPage({ v }) {
  const current = "/admin/behavior/";
  const rows = (v.sessions || []).map((s) => `<tr><td class="muted when">${when(s.started)}</td><td class="wrap"><b>${esc(s.page)}</b>${s.ref ? `<br><span class="muted">с ${esc(s.ref)}</span>` : ""}</td><td class="num">${sec(s.time_ms)}</td><td class="num">${s.scroll == null ? "—" : `${s.scroll}%`}</td><td class="wrap">${s.clicks.length ? `<ul class="top">${s.clicks.map((c) => `<li>${esc(c.target || "(без подписи)")}${c.url ? ` <span class="muted">→ ${esc(c.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</span>` : ""}</li>`).join("")}</ul>` : '<span class="muted">—</span>'}</td></tr>`).join("");
  return page(`Человек ${String(v.visitor).slice(0, 6)}`, `<h1>Человек ${esc(String(v.visitor).slice(0, 6))}</h1>
<p class="muted">${esc(who(v))} · первый раз ${when(v.first)}, последний ${when(v.last)} · событий ${fmtN(v.events)} · <a href="/admin/behavior/">ко всем</a></p>
<p class="muted">Код живёт сутки и не разворачивается в человека: это один и тот же посетитель в один день, а не аккаунт.</p>
<div class="card"><div class="scroll wide"><table><tr><th>Когда (Вена)</th><th>Страница</th><th class="num">Время</th><th class="num">Долистал</th><th>Нажатия</th></tr>${rows || '<tr><td colspan="5" class="muted">событий нет</td></tr>'}</table></div></div>`, { current });
}
