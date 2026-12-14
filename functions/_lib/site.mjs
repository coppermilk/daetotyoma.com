// Подраздел «Аналитика → Сайт»: всё о сайте на одной странице. Основа — свой маячок (public/t.js, события в воркере go):
// визиты и пути, цели и конверсии, воронка «площадки → сайт», страницы, кнопки, ролики в плеерах, срезы, битые адреса, люди по
// отдельности. Архив Cloudflare (все запросы по сети, 100 %, с роботами, и Web Analytics по маячку Cloudflare) — одной свёрнутой
// группой внизу: он нужен как вторая точка зрения, а не как второй набор тех же таблиц. Данные — команды site и visitor реестра.
// Решение Тёмы: «сколько раз каждый пользователь нажимал на каждую кнопку, сколько времени на страницах был».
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
import { href } from "./nav.mjs";

const BASE = "/admin/analytics/site";
const who = (p) =>
  [
    p.country ? countryName(p.country) : null,
    p.city,
    DEVICE_NAMES[p.device] || p.device,
    p.browser,
    p.app && p.app !== "direct" && p.app !== "web" ? `из ${APP_NAMES[p.app] || p.app}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
const code = (v) =>
  `<a class="short" href="${BASE}/people/${esc(v)}" title="все события этого человека">${esc(String(v).slice(0, 6))}</a>`;
const shortUrl = (u) =>
  esc(
    String(u || "")
      .replace(/^https?:\/\/(www\.)?/, "")
      .slice(0, 60),
  );
const appRow = (b, key) => (b.by_app || []).find((x) => x.key === key) || { n: 0, u: 0 };

const HOW = `<div class="card"><h2 class="first">Как это считается</h2>
<p class="muted">На страницах сайта стоит свой маячок (t.js). Он без куки, без localStorage и без отпечатка устройства, уважает
«Не отслеживать» в браузере. <b>Человек</b> — тот же код на сутки, что и у переходов по коротким ссылкам: назавтра тот же человек
получает другой код, поэтому «людей» за период — сумма по дням. <b>Визит</b> — просмотры одного человека подряд с паузой не больше
получаса; <b>отказ</b> — визит из одной страницы. <b>Время на странице</b> — только пока вкладка была видна; если человек закрыл
вкладку мгновенно, уход мог не записаться — поэтому рядом стоит число загрузок, по которым время известно. <b>Долистали до
половины</b> — доля загрузок, где прокрутили хотя бы 50 % страницы. <b>Нажатия</b> — любая ссылка, кнопка или раскрывашка;
<b>цели</b> — нажатия, ради которых сайт существует: написать, подписаться, перейти к роликам. <b>Метка</b> — хвост адреса, с которым
пришли (?s=…, utm_…), <b>приложение</b> — откуда открыли (встроенные браузеры TikTok и Instagram видны по браузеру). <b>Ролики на
сайте</b> — плееры TikTok и YouTube сообщают, докуда досмотрели; плеер Instagram этого не умеет. Переходы по коротким ссылкам — в
разделе «Ссылки», это другой счётчик; «по короткой ссылке на сайт» — люди, у которых в тот же день был переход по короткой ссылке,
ведущей на сайт. <b>Сеть (Cloudflare)</b> внизу — независимая вторая точка зрения: все запросы к сайту (100 %, с роботами) и
Web Analytics Cloudflare (его маячок режут блокировщики), архив по дням навсегда.</p></div>`;

const SETUP = `<p>Архив Cloudflare не настроен. Воркеру коротких ссылок нужны (Workers &amp; Pages → daetotyoma-go → Settings → Variables and Secrets):</p>
<ol class="top"><li>Секрет <code>CF_API_TOKEN</code> — API-токен (My Profile → API Tokens → Create Token → Custom) с правами <b>Account · Account Analytics · Read</b> и <b>Zone · Analytics · Read</b> для зоны daetotyoma.com.</li>
<li>Переменные <code>CF_ACCOUNT_ID</code> и <code>CF_ZONE_ID</code> — оба на странице домена daetotyoma.com (Overview, колонка справа, раздел API).</li>
<li><code>CF_SITE_TAG</code> — Site tag из Web Analytics (Analytics &amp; Logs → Web Analytics → сайт → Manage site); уже прописан в wrangler.toml.</li></ol>
<p>После этого «Deploy» воркера и кнопка «Собрать сейчас»: при первом сборе забираются все доступные дни назад (сеть — до года, Web Analytics — до 30 дней), дальше каждую ночь в 02:30 добавляются свежие. Удаления в архиве нет.</p>`;

/** Группа «Сеть (Cloudflare)»: t — ответ traffic (или null). Свёрнута по умолчанию, раскрыта только пока архив не настроен. */
function cloudflareGroup(t, error) {
  if (!t)
    return `<div class="card"><details><summary>Сеть (Cloudflare): архив не ответил</summary><p class="msg">${esc(error || "Сокращатель не ответил.")}</p><p class="muted">Архив трафика живёт в базе сокращателя.</p></details></div>`;
  const st = t.status;
  const status = st
    ? `${st.ok ? "Последний сбор" : '<span class="down">Последний сбор с ошибкой</span>'}: ${when(st.at)} (Вена)${st.ok ? `, дней обновлено: ${fmtN(st.days)}` : ""}${st.error ? ` — <span class="down">${esc(st.error)}</span>` : ""}${st.warning ? ` — <span class="down">${esc(st.warning?.error ?? st.warning)}</span>` : ""}.`
    : "Сбор ещё не запускался.";
  const archive = t.archive?.days
    ? ` В архиве ${fmtN(t.archive.days)} дней, с ${esc(dm(t.archive.first))}.${esc(String(t.archive.first).slice(0, 4))}.`
    : " Архив пуст.";
  // Одна кнопка на одно действие (этап 4 плана, 08.12.2026): «Собрать архив» и «Перечитать 30 дней» живут в «Источниках данных», здесь — статус и ссылка
  const control = `<p class="act"><a class="btn ghost" href="${href("settings.connections.sources")}#traffic">Собрать архив в «Источниках данных»</a><span class="muted">${status}${archive} Автоматически — каждую ночь в 02:30 (Вена), последние три дня перечитываются: Cloudflare дописывает статистику с задержкой. «Перечитать 30 дней» — всё окно, которое хранит Cloudflare (Web Analytics до 30 дней, сеть до года); непустые дни архива не затираются. Выгрузка всего архива — <a href="${BASE}.csv">CSV</a>.</span></p>`;
  if (!t.configured)
    return `<div class="card"><details open><summary>Сеть (Cloudflare): архив не настроен</summary>${SETUP}${control}</details></div>`;
  const T = t.totals || {},
    list = t.days || [],
    top = t.top || {};
  const rumShare = T.pageViews ? Math.round((100 * T.pageviews) / T.pageViews) : null;
  const dayRows = [...list]
    .reverse()
    .map(
      (d) =>
        `<tr><td>${esc(whenDay(d.date))}</td><td class="num">${d.rum ? fmtN(d.rum.visits) : '<span class="muted">—</span>'}</td><td class="num">${d.rum ? fmtN(d.rum.pageviews) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.pageViews) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.uniques) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.requests) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.threats) : '<span class="muted">—</span>'}</td><td class="num muted">${d.zone ? fmtBytes(d.zone.bytes) : "—"}</td></tr>`,
    )
    .join("");
  return `<div class="card"><details><summary>Сеть (Cloudflare): запросов ${fmtN(T.requests)}, просмотров страниц ${fmtN(T.pageViews)} по сети · визитов ${fmtN(T.visits)} по Web Analytics</summary>
<p class="muted">Две независимые цифры про тот же сайт. <b>Сеть</b> — всё, что пришло на daetotyoma.com через Cloudflare: 100 % запросов без сэмплирования, блокировщики не влияют, но внутри и роботы (поисковики, превью ссылок в мессенджерах). <b>Web Analytics</b> — маячок Cloudflare: живые люди, но его режут блокировщики, поэтому это оценка снизу. Правда про людей — между этой группой и маячком сайта выше.</p>
${control}
<div class="grid">
${kpi(fmtN(T.visits), "визитов · Web Analytics", `за ${fmtN(T.rumDays)} дн.${T.rumMissing ? `, нет данных за ${fmtN(T.rumMissing)} дн.` : ""}`)}
${kpi(fmtN(T.pageviews), "просмотров · Web Analytics", rumShare != null ? `${rumShare}% от просмотров по сети` : "")}
${kpi(fmtN(T.pageViews), "просмотров страниц · сеть", `HTML-ответы за ${fmtN(T.zoneDays)} дн., с роботами`)}
${kpi(fmtN(T.uniques), "уникальных адресов · сеть", "сумма по дням")}
${kpi(fmtN(T.requests), "запросов · сеть", `${fmtBytes(T.bytes)} трафика`)}
${kpi(fmtN(T.threats), "угроз отбито", "заблокировано Cloudflare")}
</div>
<h3>Web Analytics по дням · визиты</h3>${dayBars(list, (d) => d.rum?.visits, "визиты")}
<h3>Сеть по дням · просмотры страниц</h3>${dayBars(list, (d) => d.zone?.pageViews, "просмотры страниц")}
<div class="cols">
<div class="card">${shareTable(top.paths, "Страница · Web Analytics", "Визитов")}</div>
<div class="card">${shareTable(top.refs, "Откуда пришли · Web Analytics", "Визитов", (k) => (k === "—" || !k ? "напрямую или без referrer" : k))}</div>
<div class="card">${shareTable(top.countries, "Страна · Web Analytics", "Визитов")}</div>
<div class="card">${shareTable(top.devices, "Устройство · Web Analytics", "Визитов", (k) => DEVICE_NAMES[k] || k)}</div>
<div class="card">${shareTable(top.zoneCountries, "Страна · сеть", "Запросов", (k) => (k === "XX" || k === "T1" ? "неизвестно" : k))}</div>
<div class="card">${shareTable(top.statuses, "Код ответа · сеть", "Запросов", (k) => `${k} ${STATUS[k] || ""}`.trim())}</div>
<div class="card">${shareTable(top.zoneBrowsers, "Браузер · сеть", "Просмотров")}</div>
<div class="card">${shareTable(top.notFound, "Битые адреса · сеть (404, без статики)", "Запросов")}</div>
</div>
<details${list.length <= 31 ? " open" : ""}><summary>Таблица по дням (${fmtN(list.length)} дн.)</summary><div class="scroll wide" tabindex="0"><table><tr><th>Дата</th><th class="num">Визиты · WA</th><th class="num">Просмотры · WA</th><th class="num">Просмотры · сеть</th><th class="num">Уник. адреса</th><th class="num">Запросы</th><th class="num">Угрозы</th><th class="num">Трафик</th></tr>${dayRows}</table></div></details>
</details></div>`;
}

/** Goals of the behaviour summary by key (goalsOf in workers/go/src/behavior.mjs): the worker answers with the key. */
const GOAL_TITLES = {
  brief: "Отправить бриф",
  contact: "Написать на почту",
  telegram: "Перейти в Telegram",
  tiktok: "Перейти в TikTok",
  youtube: "Перейти на YouTube",
  letterboxd: "Открыть фильм на Letterboxd",
  video: "Открыть ролик по короткой ссылке",
  donate: "Поддержать через Revolut",
  site: "Со «Ссылок» на сайт",
};
/** A goal's name; a key the site does not know yet (the worker is newer) shows as it is. */
export const goalTitle = (key) => (Object.hasOwn(GOAL_TITLES, key) ? GOAL_TITLES[key] : key);

/** Страница подраздела. s — ответ команды site: { behavior, behavior_error, traffic, traffic_error, instagram }. */
export function sitePage({ s, days, msg, error = "", names = new Map() }) {
  const current = `${BASE}/`;
  const pick = periods(current, days);
  const intro = pageHead({
    title: "Сайт",
    lead: `Что люди делают на daetotyoma.com: откуда приходят, сколько смотрят и остаются, докуда долистывают, на что нажимают, доходят ли до цели — и каждый человек по отдельности. Период: ${periodLabel(days)}.`,
    dev: `JSON — <a href="/admin/api/site?days=${days}">/admin/api/site?days=${days}</a>.`,
  });
  const b = s?.behavior || null,
    t = s?.traffic || null;
  if (!b)
    return page(
      "Сайт",
      `${intro}${pick}<p class="msg">${esc(s?.behavior_error || error || "Сокращатель не ответил.")}</p><p class="muted">События маячка хранятся в базе сокращателя, поэтому без него страница пуста.</p>${cloudflareGroup(t, s?.traffic_error)}${HOW}`,
      { current, msg },
    );
  const T = b.totals || {},
    V = b.visits || {};
  const kpis = `<div class="grid">
${kpi(fmtN(V.count), "визитов", `${fmtN(T.views)} просмотров, ${fmtN(T.loads)} загрузок`)}
${kpi(fmtN(T.visitors), "людей", "код на сутки, сумма по дням")}
${kpi(pct(V.bounce), "отказов", "визит из одной страницы")}
${kpi(per(V.pages_avg), "страниц за визит", V.time_avg_ms != null ? `визит в среднем ${sec(V.time_avg_ms)}, медиана ${sec(V.time_median_ms)}` : "")}
${kpi(sec(T.avg_ms), "среднее время на странице", `медиана ${sec(T.median_ms)} · по ${fmtN(T.measured)} уходам`)}
${kpi(pct(T.scroll50), "долистали до половины", "доля загрузок")}
${kpi(fmtN(T.clicks), "нажатий", T.views ? `${per(T.clicks / T.views)} на просмотр` : "")}
</div>`;
  const chart = `<h2>Просмотры по дням (Вена)</h2><div class="card">${bars(
    b.by_day || [],
    (x) => dm(x.d),
    1100,
    365,
    (x) => `${x.d}: ${fmtN(x.n)} просмотров, ${fmtN(x.u)} людей`,
    "просмотры по дням",
  )}</div>`;
  const visits = `<h2>Визиты и пути</h2><div class="cols">
<div class="card"><h2 class="first">Входные страницы</h2>${listTable(V.entry, "С чего начали")}</div>
<div class="card"><h2 class="first">Выходные страницы</h2>${listTable(V.exit, "На чём закончили")}</div>
<div class="card"><h2 class="first">Пути</h2>${V.paths?.length ? listTable(V.paths, "Цепочка страниц (визиты из двух и больше)") : '<p class="muted">визитов из нескольких страниц пока нет</p>'}</div>
</div>`;
  const goals = b.goals?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>Цель</th><th class="num">Нажатий</th><th class="num">Людей</th><th class="num">Конверсия</th><th class="m-hide">Где нажимают</th></tr>${b.goals.map((g) => `<tr><td><b>${esc(goalTitle(g.key))}</b></td><td class="num">${fmtN(g.clicks)}</td><td class="num">${fmtN(g.visitors)}</td><td class="num"><b>${pct(g.conversion)}</b></td><td class="muted m-hide">${g.by_page.map((p) => `${esc(p.key)} (${fmtN(p.n)})`).join(", ")}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">нажатий по целям за период пока нет</p>';
  const ig = s?.instagram;
  const igApp = appRow(b, "instagram"),
    ttApp = appRow(b, "tiktok");
  const funnel = `${ig ? `<p>Instagram за ${esc(whenDay(ig.since))} — ${esc(whenDay(ig.until))} (по данным Instagram): просмотров профиля ${fmtN(ig.profile_views)}, <b>кликов по ссылке в био ${fmtN(ig.website_clicks)}</b> → на сайте за период просмотров из приложения Instagram ${fmtN(igApp.n)} (людей ${fmtN(igApp.u)}).</p>` : '<p class="muted">Клики по ссылке в био Instagram появятся, когда воркер фидов синхронизирует инсайты аккаунта.</p>'}
<p class="muted">TikTok: клики по ссылке в био TikTok не отдаёт по API — сравнивайте с TikTok Studio руками; на сайте просмотров из приложения TikTok за период ${fmtN(ttApp.n)} (людей ${fmtN(ttApp.u)}).</p>`;
  const via = b.via_links?.top?.length
    ? `<p class="muted">Людей, пришедших на сайт по короткой ссылке: ${fmtN(b.via_links.visitors)}.</p><div class="scroll wide" tabindex="0"><table><tr><th>Ссылка</th><th class="num">Людей на сайте</th><th class="num">Страниц за визит</th><th class="num">Дошли до цели</th><th class="m-hide">Откуда</th></tr>${b.via_links.top.map((l) => `<tr><td><a class="short" href="/admin/analytics/links/${esc(l.slug)}">${esc(l.slug)}</a></td><td class="num">${fmtN(l.visitors)}</td><td class="num">${per(l.pages_avg)}</td><td class="num">${fmtN(l.goal_visitors)} <span class="muted">${pct(l.visitors ? l.goal_visitors / l.visitors : null)}</span></td><td class="muted m-hide">${l.apps.map((a) => `${esc(APP_NAMES[a.key] || a.key)} ${fmtN(a.n)}`).join(", ")}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">за период никто не пришёл на сайт по короткой ссылке (или такие ссылки ещё не заведены: например go.daetotyoma.com/tg для описания канала)</p>';
  const pages = b.pages?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>Страница</th><th class="num">Просмотры</th><th class="num">Людей</th><th class="num">Среднее время</th><th class="num m-hide">Медиана</th><th class="num m-hide">Знаем время</th><th class="num">До половины</th><th class="num">Нажатий</th></tr>${b.pages.map((p) => `<tr><td class="wrap"><b>${esc(p.page)}</b></td><td class="num">${fmtN(p.views)}</td><td class="num muted">${fmtN(p.visitors)}</td><td class="num">${sec(p.avg_ms)}</td><td class="num muted m-hide">${sec(p.median_ms)}</td><td class="num muted m-hide">${fmtN(p.measured)}</td><td class="num">${pct(p.scroll50)}</td><td class="num">${fmtN(p.clicks)}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">просмотров за период пока нет</p>';
  const buttons = b.buttons?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>Страница</th><th>Кнопка или ссылка</th><th class="num">Нажатий</th><th class="num">Людей</th><th class="num">На человека</th><th class="num m-hide">Доля зрителей страницы</th></tr>${b.buttons.map((x) => `<tr><td class="wrap muted">${esc(x.page)}</td><td class="wrap">${esc(x.target || "(без подписи)")}${x.url ? `<br><span class="muted">${shortUrl(x.url)}</span>` : ""}</td><td class="num"><b>${fmtN(x.clicks)}</b></td><td class="num muted">${fmtN(x.visitors)}</td><td class="num">${per(x.per_visitor)}</td><td class="num muted m-hide">${pct(x.share)}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">нажатий за период пока нет</p>';
  const videos = b.videos?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>Ролик</th><th class="num">Запусков</th><th class="num">Людей</th><th class="num">25 %</th><th class="num">50 %</th><th class="num">75 %</th><th class="num">До конца</th><th class="m-hide">Где</th></tr>${b.videos.map((v) => `<tr><td class="wrap"><b>${esc(names.get(v.video) || v.video)}</b>${names.get(v.video) ? `<br><span class="muted">${esc(v.video)}</span>` : ""}</td><td class="num">${fmtN(v.starts)}</td><td class="num muted">${fmtN(v.visitors)}</td><td class="num">${pct(v.q25)}</td><td class="num">${pct(v.q50)}</td><td class="num">${pct(v.q75)}</td><td class="num"><b>${pct(v.done)}</b></td><td class="muted m-hide">${v.pages.map((p) => esc(p.key)).join(", ")}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">запусков роликов за период пока нет (считаются плееры TikTok и YouTube на страницах сайта)</p>';
  const slices = `<div class="cols">
<div class="card">${topTable(b.by_app, (k) => APP_NAMES[k] || k, T.views, "Приложение-источник", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_ref, (k) => k, T.views, "Сайт-источник", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_campaign, (k) => k, T.views, "Метка (?s=…, utm)", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_country, countryName, T.views, "Страна", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_city, (k) => k, T.views, "Город", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_device, (k) => DEVICE_NAMES[k] || k, T.views, "Устройство", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_browser, (k) => k, T.views, "Браузер", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_lang, (k) => k, T.views, "Язык браузера", 12, "Просмотров")}</div>
<div class="card">${topTable(b.by_screen, (k) => k, T.views, "Экран (ш × в @ плотность)", 12, "Просмотров")}</div>
</div>`;
  const notFound = b.not_found?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>Адрес</th><th class="num">Просмотров</th><th class="num">Людей</th><th class="m-hide">Откуда пришли</th></tr>${b.not_found.map((r) => `<tr><td class="wrap"><b>${esc(r.page)}</b></td><td class="num">${fmtN(r.n)}</td><td class="num muted">${fmtN(r.u)}</td><td class="muted m-hide">${esc(r.ref || "—")}</td></tr>`).join("")}</table></div><p class="muted">Такие адреса сайт показывает как 404. Если сюда ведёт старый пост или опечатка в описании — поправить ссылку или завести редирект. По сети (все запросы, с роботами) 404 смотрите в группе «Сеть (Cloudflare)» ниже.</p>`
    : '<p class="muted">за период никто не приходил на несуществующие адреса (по маячку; по сети — в группе «Сеть (Cloudflare)» ниже)</p>';
  const people = b.people?.length
    ? `<div class="scroll wide" tabindex="0"><table><tr><th>Человек</th><th>Последний раз</th><th class="m-hide">Откуда</th><th class="num">Страниц</th><th class="num">Просмотров</th><th class="num">Нажатий</th><th class="num">Время</th><th class="num">Цель</th></tr>${b.people.map((p) => `<tr><td>${code(p.visitor)}</td><td class="muted">${when(p.last)}</td><td class="muted m-hide">${esc(who(p))}${p.ref ? ` · ${esc(p.ref)}` : ""}${p.campaign ? ` · ${esc(p.campaign)}` : ""}</td><td class="num">${fmtN(p.pages)}</td><td class="num">${fmtN(p.views)}</td><td class="num">${fmtN(p.clicks)}</td><td class="num">${sec(p.time_ms)}</td><td class="num">${p.goal ? "да" : '<span class="muted">—</span>'}</td></tr>`).join("")}</table></div>`
    : '<p class="muted">людей за период пока нет</p>';
  return page(
    "Сайт",
    `${intro}${pick}${kpis}${chart}
${visits}
<h2>Цели</h2><div class="card"><p class="muted">Конверсия — доля всех людей за период, которые нажали на цель хотя бы раз.</p>${goals}</div>
<h2>Площадки → сайт</h2><div class="card">${funnel}<h3>По короткой ссылке на сайт</h3>${via}</div>
<h2>Страницы</h2><div class="card">${pages}</div>
<h2>Кнопки и ссылки</h2><div class="card"><p class="muted">«На человека» — сколько раз в среднем нажимал один и тот же человек; «доля зрителей страницы» — какая часть людей, открывших страницу, нажала.</p>${buttons}</div>
<h2>Ролики на сайте</h2><div class="card"><p class="muted">Докуда досматривают ролики в плеерах на страницах сайта: доля запусков, дошедших до четверти, половины, трёх четвертей и конца. Только TikTok и YouTube: плеер Instagram событий не отдаёт.</p>${videos}</div>
<h2>Откуда и на чём</h2>${slices}
<h2>Битые адреса</h2><div class="card">${notFound}</div>
<h2>Люди</h2><div class="card"><p class="muted">Последние ${fmtN(b.people?.length || 0)} человек за период, новые сверху. Код живёт сутки: по нему видно всё, что человек делал в этот день, но не кто он. Клик по коду — все его события.</p>${people}</div>
<h2>Сеть (Cloudflare)</h2>${cloudflareGroup(t, s?.traffic_error)}
${HOW}`,
    { current, msg },
  );
}

/** Страница одного человека: загрузки страниц по порядку, у каждой — время, глубина, нажатия и ролики. */
export function visitorPage({ v }) {
  const current = `${BASE}/`;
  const rows = (v.sessions || [])
    .map(
      (s) =>
        `<tr><td class="muted when">${when(s.started)}</td><td class="wrap"><b>${esc(s.page)}</b>${s.ref ? `<br><span class="muted">с ${esc(s.ref)}</span>` : ""}${s.campaign ? `<br><span class="muted">метка ${esc(s.campaign)}</span>` : ""}</td><td class="num">${sec(s.time_ms)}</td><td class="num">${s.scroll == null ? "—" : `${s.scroll}%`}</td><td class="wrap">${s.clicks.length || s.plays?.length ? `<ul class="top">${s.clicks.map((c) => `<li>${esc(c.target || "(без подписи)")}${c.url ? ` <span class="muted">→ ${shortUrl(c.url)}</span>` : ""}</li>`).join("")}${(s.plays || []).map((p) => `<li>▶ ${esc(p.video)} <span class="muted">досмотрел до ${p.reached}%</span></li>`).join("")}</ul>` : '<span class="muted">—</span>'}</td></tr>`,
    )
    .join("");
  const about = [who(v), v.lang, v.screen ? `экран ${v.screen}` : null].filter(Boolean).join(" · ");
  return page(
    `Человек ${String(v.visitor).slice(0, 6)}`,
    `<h1>Человек ${esc(String(v.visitor).slice(0, 6))}</h1>
<p class="muted">${esc(about)} · первый раз ${when(v.first)}, последний ${when(v.last)} · событий ${fmtN(v.events)} · <a href="${BASE}/">ко всем</a></p>
<p class="muted">Код живёт сутки и не разворачивается в человека: это один и тот же посетитель в один день, а не аккаунт.</p>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>Когда (Вена)</th><th>Страница</th><th class="num">Время</th><th class="num">Долистал</th><th>Нажатия и ролики</th></tr>${rows || '<tr><td colspan="5" class="muted">событий нет</td></tr>'}</table></div></div>`,
    { current },
  );
}

/** CSV всего архива Cloudflare (BOM и «;» для Excel на русском). */
export function trafficCsv(t) {
  const head = [
    "Дата",
    "Визиты (Web Analytics)",
    "Просмотры (Web Analytics)",
    "Просмотры страниц (сеть)",
    "Уникальные адреса (сеть)",
    "Запросы (сеть)",
    "Из кэша (сеть)",
    "Угрозы (сеть)",
    "Байты (сеть)",
  ];
  const rows = (t?.days || []).map((d) => [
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
