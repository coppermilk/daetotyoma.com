// Подраздел «Аналитика → Ссылки»: сократить ссылку, аналитика переходов по всем ссылкам за период, список ссылок и страница
// одной ссылки. Данные — команды links, links_stats, link реестра (API воркера go); общие графики и таблицы — ui.mjs.
// Что известно о каждом переходе — workers/go/README.md, «Что записывается о переходе» (то же на /developers/).
import { esc, fmtN, when, countryName, page } from "./html.mjs";
import { APP_NAMES, DEVICE_NAMES, PLATFORM_NAMES, pct, bare, bars, topTable, heat, periods } from "./ui.mjs";
import { pageHead, jsonLink, blockError, tabs } from "./components.mjs";
import { LINK_DOMAIN } from "../../shared/site.mjs";
import { linkMatches } from "../../shared/linksearch.mjs";

const PAGE = 50; // ссылок на странице списка (шаг 3 плана упрощения админки: длинные списки — порциями по 50)

const where = (r) => [r.country ? countryName(r.country) : null, r.region, r.city].filter(Boolean).join(" · ") || "—";
const deviceOf = (r) => [DEVICE_NAMES[r.device] || r.device, r.os_version || r.os, r.model].filter(Boolean).join(" · ");
const fromOf = (r) =>
  `${APP_NAMES[r.app] || r.app || "—"}${r.ref_path ? `<br><span class="muted">${esc(r.ref_path)}</span>` : r.referrer ? `<br><span class="muted">${esc(r.referrer)}</span>` : ""}`;
const visitorOf = (r) =>
  r.visitor
    ? `<span title="код человека на сутки">${esc(r.visitor.slice(0, 6))}</span>`
    : '<span class="muted">—</span>';

/** Таблица переходов: одна строка — один переход со всем, что о нём известно. */
function clickTable(list) {
  if (!list?.length) return '<p class="muted">переходов пока нет</p>';
  return `<div class="scroll wide" tabindex="0"><table class="clicks"><tr><th>Когда (Вена)</th><th>Откуда</th><th>Где</th><th>Устройство</th><th>Браузер</th><th>Оператор</th><th>Язык</th><th>Метка</th><th>Человек</th></tr>${list.map((r) => `<tr${r.bot ? ' class="muted"' : ""}><td class="num">${when(r.ts)}${r.bot ? " · бот" : ""}</td><td>${fromOf(r)}</td><td>${esc(where(r))}${r.tz ? `<br><span class="muted">${esc(r.tz)}</span>` : ""}</td><td>${esc(deviceOf(r))}</td><td>${esc(r.browser || "—")}</td><td>${esc(r.isp || "—")}</td><td>${esc(r.langs || r.lang || "—")}</td><td>${esc(r.campaign || "—")}</td><td>${visitorOf(r)}</td></tr>`).join("")}</table></div>`;
}

const slices = (st, total) => `<div class="cols">
<div class="card">${topTable(st.by_platform, (k) => PLATFORM_NAMES[k] || k, total, "Куда ведут")}</div>
<div class="card">${topTable(st.by_app, (k) => APP_NAMES[k] || k, total, "Откуда пришли")}</div>
<div class="card">${topTable(st.by_country, countryName, total, "Страна")}</div>
<div class="card">${topTable(st.by_city, (k) => k, total, "Город")}</div>
<div class="card">${topTable(st.by_device, (k) => DEVICE_NAMES[k] || k, total, "Устройство")}</div>
<div class="card">${topTable(st.by_os, (k) => k, total, "ОС")}</div>
<div class="card">${topTable(st.by_browser, (k) => k, total, "Браузер")}</div>
<div class="card">${topTable(st.by_isp, (k) => k, total, "Оператор, провайдер")}</div>
<div class="card">${topTable(st.by_lang, (k) => k, total, "Языки браузера")}</div>
<div class="card">${topTable(st.by_campaign, (k) => k, total, "Метка размещения")}</div>
<div class="card">${topTable(st.by_referrer, (k) => k, total, "Сайт-источник")}</div>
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
      ? `<p class="pager"><span>Показаны <b>${fmtN((pg - 1) * PAGE + 1)}–${fmtN(Math.min(pg * PAGE, shown.length))}</b> из ${fmtN(shown.length)}</span>${pg > 1 ? link(pg - 1, "← назад") : ""}${Array.from(
          { length: pages },
          (_, i) => i + 1,
        )
          .filter((n) => pages <= 8 || Math.abs(n - pg) <= 2 || n === 1 || n === pages)
          .map((n) => (n === pg ? `<b>${n}</b>` : link(n, String(n))))
          .join("")}${pg < pages ? link(pg + 1, "дальше →") : ""}</p>`
      : "";
  const form = `<div class="card" id="new"><h2 class="first">Сократить ссылку</h2><form class="row" method="post" action="/admin/analytics/links">
<label>Адрес: ролик, товар, страница, что угодно<input name="url" type="url" required${/^https?:\/\//.test(newUrl) ? ` value="${esc(newUrl)}"` : ""} placeholder="https://www.amazon.de/dp/… или https://www.tiktok.com/@da_eto_tyoma/video/…"></label>
<label>Своё имя (необязательно)<input name="slug" pattern="[a-zA-Z0-9][a-zA-Z0-9-]{0,39}" placeholder="mikrofon"></label>
<label>Заметка<input name="note" maxlength="120" placeholder="Микрофон из ролика про Снейпа"></label>
<button type="submit">Найти или создать</button></form>
<p class="muted">Ролик получает имя из сети и id, одно на ролик, какой бы формой адреса ни пришли: tiktok.${esc(dom)}/n23x885 — слово впереди говорит, куда ведёт, важен только код. Чужой адрес — бренд и четыре знака: amazon.${esc(dom)}/k7mq; понятнее — задайте своё имя (mikrofon): людям его адрес покажется, только если ссылка ведёт на страницу сайта. Профили соцсетей — просто слово: telegram.${esc(dom)}. Откуда нажали на сайте, видно само (метка размещения по странице: links, home, contact…); для ссылки в чужом месте метку можно задать хвостом ?s=story (или utm_source), он же передаётся дальше.</p></div>`;
  if (error) {
    return page(
      "Ссылки",
      `${pageHead({ title: "Короткие ссылки" })}${form}${blockError("Список ссылок", error, "/admin/analytics/links/")}<p class="muted">Переходы по уже существующим коротким ссылкам это не затрагивает: редирект работает без пароля.</p>`,
      { current: "/admin/analytics/links/", msg },
    );
  }
  const st = stats || {};
  const T = st.totals || {};
  const overview = st.totals
    ? `<h2>Переходы ${days >= 3660 ? "за всё время" : days === 365 ? "за год" : `за ${days} дней`}</h2>${periods("/admin/analytics/links/", days)}
<div class="grid">
<div class="card kpi"><b>${fmtN(T.clicks)}</b><span>переходов людей</span><small>без роботов предпросмотра</small></div>
<div class="card kpi"><b>${fmtN(T.uniques)}</b><span>разных людей</span><small>сумма по дням: код человека живёт сутки</small></div>
<div class="card kpi"><b>${fmtN(T.links)}</b><span>ссылок с переходами</span><small>из ${fmtN(list.length)}</small></div>
<div class="card kpi"><b>${fmtN(T.bots)}</b><span>роботов предпросмотра</span><small>Telegram, WhatsApp, поисковики</small></div>
</div>
<div class="card"><h2 class="first">По дням (Вена)</h2>${bars(
        st.by_day || [],
        (x) => x.d.slice(8, 10) + "." + x.d.slice(5, 7),
        1100,
        365,
        (x) => `${x.d}: ${fmtN(x.n)} переходов, ${fmtN(x.u)} людей`,
      )}</div>
<div class="cols"><div class="card"><h2 class="first">По часам суток</h2>${bars(
        (st.by_hour || []).map((x) => ({ ...x, tick: String(x.h) })),
        (x) => `${x.h}:00`,
        760,
        24,
      )}</div>
<div class="card"><h2 class="first">День недели × час</h2>${heat(st.by_weekday_hour)}</div></div>
${slices(st, T.clicks)}
<h2>Самые кликаемые ссылки</h2><div class="card">${st.top_links?.length ? `<div class="scroll"><table><tr><th>Ссылка</th><th>Куда ведёт</th><th class="num">Переходов</th><th class="num">Людей</th></tr>${st.top_links.map((l) => `<tr><td><a class="short" href="/admin/analytics/links/${esc(l.key)}">${esc(l.short ? bare(l.short) : l.key)}</a></td><td>${esc(l.note || (l.url || "").replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</td><td class="num"><b>${fmtN(l.n)}</b></td><td class="num muted">${fmtN(l.u)}</td></tr>`).join("")}</table></div>` : '<p class="muted">нет переходов за период</p>'}</div>`
    : "";

  const table = shown.length
    ? `${pager}<div class="scroll"><table><tr><th>Короткая ссылка</th><th class="m-hide">Куда ведёт</th><th class="num m-hide">Сегодня</th><th class="num m-hide">7 дней</th><th class="num">Всего</th><th class="num m-hide">Людей</th><th class="m-hide">Откуда чаще</th><th class="m-hide">Страна чаще</th><th class="num m-hide">Телефон</th><th class="m-hide">Последний переход</th><th class="m-hide"></th></tr>
${slice
  .map((r) => {
    const target = esc(
      r.url
        .replace(/^https?:\/\/(www\.)?/, "")
        .replace(/\?.*$/, "")
        .slice(0, 50),
    );
    return `<tr><td class="wrap"><a class="short" href="/admin/analytics/links/${esc(r.slug)}">${esc(r.short ? bare(r.short) : r.slug)}</a>${r.note ? `<br><span class="muted">${esc(r.note)}</span>` : r.source ? '<br><span class="muted">на ролик</span>' : ""}<span class="m-only muted">→ <a href="${esc(r.url)}" target="_blank" rel="noopener">${target}</a></span><form class="m-only" method="post" action="/admin/analytics/links/${esc(r.slug)}/delete"><button class="light" type="submit">удалить</button></form></td><td class="wrap m-hide"><a href="${esc(r.url)}" target="_blank" rel="noopener">${target}</a></td><td class="num m-hide">${fmtN(r.today || 0)}</td><td class="num m-hide">${fmtN(r.week)}</td><td class="num"><b>${fmtN(r.clicks)}</b></td><td class="num muted m-hide">${fmtN(r.uniques)}</td><td class="m-hide">${r.top_app ? `${esc(APP_NAMES[r.top_app] || r.top_app)} <span class="muted">${pct(r.top_app_share)}</span>` : '<span class="muted">—</span>'}</td><td class="m-hide">${r.top_country ? `${esc(countryName(r.top_country))} <span class="muted">${pct(r.top_country_share)}</span>` : '<span class="muted">—</span>'}</td><td class="num muted m-hide">${pct(r.phone_share) || "—"}</td><td class="muted m-hide">${when(r.last)}</td><td class="m-hide"><form method="post" action="/admin/analytics/links/${esc(r.slug)}/delete"><button class="light" type="submit">удалить</button></form></td></tr>`;
  })
  .join("\n")}</table></div>${pager}`
    : `<p class="muted">${q ? "Ничего не нашлось." : "Пока ни одной ссылки — создайте первую выше."}</p>`;

  return page(
    "Ссылки",
    `${pageHead({ title: "Короткие ссылки", lead: "Сократить ссылку и увидеть, кто и откуда по ней переходит. На один ролик — одна ссылка; для отдельного места размещения (сторис, афиша с QR, другой канал) задайте своё имя — оно посчитается отдельно.", dev: `Переход мгновенный: редирект сразу, запись о переходе — после. Метка размещения — хвост <code>?s=…</code> (или utm_source); переходы со страниц сайта получают метку сами (links, home, contact…). Здесь накопленные цифры; отдельные переходы — в CSV, в API и свёрнутым списком на странице ссылки. ${jsonLink("links")}, ${jsonLink("links_stats")}.` })}
${form}
${overview}
<h2>Все ссылки</h2>
<div class="card"><form method="get" class="row" style="grid-template-columns:1fr auto;align-items:end"><label>Фильтр: имя, заметка или адрес, в том числе короткий из поста<input name="q" value="${esc(q)}" placeholder="снейп" type="search"></label><button type="submit">Применить</button></form>
${
  q
    ? ""
    : tabs(
        [
          ["/admin/analytics/links/", "С переходами", clicked.length],
          ["/admin/analytics/links/?all=1", "Все", list.length],
        ],
        all ? "/admin/analytics/links/?all=1" : "/admin/analytics/links/",
        "Какие ссылки показать",
      )
}
<p class="muted">Ссылок: ${fmtN(list.length)}, из них на ролики: ${fmtN(auto)}, с переходами: ${fmtN(clicked.length)}. Ссылки без переходов не удаляются — они во вкладке «Все» и в поиске. Цифры накоплены за всё время: «Людей» — разных людей по коду на сутки, «Откуда чаще» и «Страна чаще» — главный источник и страна с долей, «Телефон» — доля переходов с телефона. Подробный портрет каждой ссылки — по клику на имя${shown.length > PAGE ? `; по ${PAGE} ссылок на странице` : ""}.</p>${table}</div>
<div class="card"><form method="post" action="/admin/analytics/links/sync" class="act"><button type="submit">Завести ссылки на все видео</button>
<span class="muted">Бекфил: хешевое имя каждому ролику из фидов TikTok, YouTube, Instagram и Pinterest, у которого его ещё нет; старые имена из названий без переходов удаляются, с переходами остаются.</span></form>
<p class="muted">Выгрузки: <a href="/admin/analytics/links.csv">все переходы CSV</a> (все поля) · <a href="/admin/api/links">ссылки JSON</a> · <a href="/admin/api/links_stats?days=30">переходы JSON</a> · <a href="/admin/links.json">снимок всех ссылок JSON</a> (резервная копия со сборки сайта, восстановление — POST /api/import, см. <a href="/developers/">/developers/</a>).</p></div>`,
    { current: "/admin/analytics/links/", msg },
  );
}

/** A device with its OS as the go worker counts them (by_device_os): the device is its key — "phone · iOS 17" → "телефон · iOS 17". */
export const deviceOsName = (k) => {
  const text = String(k),
    at = text.indexOf(" · ");
  const device = at < 0 ? text : text.slice(0, at);
  return `${Object.hasOwn(DEVICE_NAMES, device) ? DEVICE_NAMES[device] : device}${at < 0 ? "" : text.slice(at)}`;
};

export function linkDetail({ d }) {
  const hours = (d.by_hour || []).map((x) => ({ ...x, tick: String(x.h) }));
  const days = (d.by_day_vienna || []).map((x) => ({ ...x, tick: x.d.slice(8, 10) + "." + x.d.slice(5, 7) }));
  const n = d.clicks || 0;
  const recent = d.recent || [];
  const lifeLabel = (h) =>
    h == null ? "позже месяца" : h < 24 ? `${h} ч` : h < 168 ? `${h / 24} дн.` : h < 720 ? `${h / 168} нед.` : "месяц";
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
<p class="wrap">Ведёт на <a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url)}</a>${d.note ? ` · ${esc(d.note)}` : ""} · создана ${when(d.created_at)} · <a href="/admin/analytics/links/${esc(d.slug)}.csv">переходы CSV</a> · <a href="/admin/analytics/links/">ко всем ссылкам</a></p>
<div class="grid">
<div class="card kpi"><b>${fmtN(d.clicks)}</b><span>переходов людей</span></div>
<div class="card kpi"><b>${fmtN(d.uniques)}</b><span>разных людей</span><small>повторных нажатий: ${fmtN(d.repeat_clicks)}</small></div>
<div class="card kpi"><b>${fmtN(d.bots)}</b><span>роботов предпросмотра</span></div>
<div class="card kpi"><b style="font-size:18px">${when(d.first)}</b><span>первый переход</span><small>последний: ${when(d.last)}</small></div>
</div>
<h2>По дням, последние ${days.length} (Вена)</h2><div class="card">${bars(days, (x) => x.d, 1100, 60)}</div>
<div class="cols"><div class="card"><h2 class="first">По часам суток</h2>${bars(hours, (x) => `${x.h}:00`, 760, 24)}</div>
<div class="card"><h2 class="first">День недели × час</h2>${heat(d.by_weekday_hour)}</div></div>
<div class="card"><h2 class="first">Сколько ссылка живёт</h2><p class="muted">Через сколько после создания пришли переходы (по последним ${fmtN(sampleN)}): так видно, когда пост перестаёт приводить людей.</p>
${sampleN ? `<table class="share"><tr><th>В первые</th><th class="num">Переходов</th><th class="num">Накоплено</th><th class="fill"></th></tr>${lifetime.map((x) => `<tr><td>${lifeLabel(x.h)}</td><td class="num">${fmtN(x.n)}</td><td class="num muted">${Math.round((100 * x.acc) / sampleN)}%</td><td class="fill"><span style="width:${Math.max(1, Math.round((100 * x.n) / Math.max(1, ...lifetime.map((y) => y.n))))}%"></span></td></tr>`).join("")}</table>` : '<p class="muted">нет данных</p>'}</div>
<div class="cols">
<div class="card"><h2 class="first">Откуда пришли</h2>${topTable(d.by_app, (k) => APP_NAMES[k] || k, n, "Источник")}</div>
<div class="card"><h2 class="first">Страницы-источники</h2>${topTable(d.by_ref_path, (k) => k, n, "Страница")}</div>
<div class="card"><h2 class="first">Метки размещения</h2>${topTable(d.by_campaign, (k) => k, n, "Метка")}</div>
<div class="card"><h2 class="first">Страны</h2>${topTable(d.by_country, countryName, n, "Страна")}</div>
<div class="card"><h2 class="first">Города</h2>${topTable(d.by_city, (k) => k, n, "Город")}</div>
<div class="card"><h2 class="first">Часовые пояса</h2>${topTable(d.by_tz, (k) => k, n, "Пояс")}</div>
<div class="card"><h2 class="first">Устройства и ОС</h2>${topTable(d.by_device_os, deviceOsName, n, "Устройство")}</div>
<div class="card"><h2 class="first">Модели</h2>${topTable(d.by_model, (k) => k, n, "Модель")}</div>
<div class="card"><h2 class="first">Браузеры</h2>${topTable(d.by_browser, (k) => k, n, "Браузер")}</div>
<div class="card"><h2 class="first">Операторы и провайдеры</h2>${topTable(d.by_isp, (k) => k, n, "Оператор")}</div>
<div class="card"><h2 class="first">Языки браузера</h2>${topTable(d.by_lang, (k) => k, n, "Языки")}</div>
<div class="card"><h2 class="first">Сайты-источники</h2>${topTable(d.by_referrer, (k) => k, n, "Хост")}</div>
</div>
<div class="card"><details><summary>Последние ${fmtN(recent.length)} переходов по одному</summary>${clickTable(recent)}</details>
<p class="muted">Срезы считаются по последним ${fmtN(sampleN)} переходам, итоги сверху — по всем. Город, регион, часовой пояс и оператора определяет Cloudflare по адресу сети, точность — до города. Код человека живёт сутки: по нему видно повторные нажатия в один день, но не человека.</p></div>`,
    { current: "/admin/analytics/links/" },
  );
}
