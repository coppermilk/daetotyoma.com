// Раздел «Ссылки» админки: сократить ссылку, аналитика переходов по всем ссылкам за период, список ссылок, лента последних
// переходов с фильтрами и страница одной ссылки. Данные — из API воркера go (GET /api/links, /api/stats, /api/clicks,
// /api/links/<имя>), рисуем здесь. Что известно о каждом переходе — docs/ANNOUNCE.md не про это, см. /developers/, глава 3.
import { esc, fmtN, when, countryName, page } from "./html.mjs";

const APP_NAMES = { tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook", telegram: "Telegram", youtube: "YouTube", pinterest: "Pinterest", x: "X (Twitter)", vk: "VK", web: "другие сайты", direct: "напрямую (без referrer)" };
const DEVICE_NAMES = { phone: "телефон", tablet: "планшет", desktop: "компьютер" };
const PLATFORM_NAMES = { tiktok: "TikTok", youtube: "YouTube", instagram: "Instagram", pinterest: "Pinterest", other: "другие адреса" };
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const PERIODS = [[7, "7 дней"], [30, "30 дней"], [90, "90 дней"], [365, "год"]];

function bars(items, labelOf, width = 760, maxBars = 31, titleOf = null) {
  const list = items.slice(-maxBars);
  if (!list.length) return '<p class="muted">нет данных</p>';
  const max = Math.max(1, ...list.map((d) => d.n));
  const left = 36, bottom = 24, top = 18, h = 160, plotH = h - top - bottom, bw = (width - left) / list.length;
  const bar = (d, i) => {
    const bh = Math.round((plotH * d.n) / max);
    const x = left + i * bw + 2, y = top + plotH - bh;
    return `<rect class="bar" x="${x}" y="${y}" width="${Math.max(2, bw - 4)}" height="${bh}"><title>${esc(titleOf ? titleOf(d) : `${labelOf(d)}: ${fmtN(d.n)}`)}</title></rect>${d.n && list.length <= 40 ? `<text class="val" x="${x + (bw - 4) / 2}" y="${y - 4}" text-anchor="middle">${d.n}</text>` : ""}`;
  };
  const step = Math.ceil(list.length / 8);
  const ticks = list.map((d, i) => (i % step === 0 || i === list.length - 1 ? `<text class="tick" x="${left + i * bw + bw / 2}" y="${h - 6}" text-anchor="middle">${esc(d.tick ?? labelOf(d))}</text>` : "")).join("");
  return `<svg class="chart" viewBox="0 0 ${width} ${h}" role="img" aria-label="переходы"><line x1="${left}" y1="${top + plotH}" x2="${width}" y2="${top + plotH}" stroke="#E6DED2"/>${list.map(bar).join("")}${ticks}</svg>`;
}

/** Таблица долей: строка = { key, n, u? }; u — уникальных людей, если есть. */
const topTable = (rows, nameOf, total, label, limit = 12) => rows?.length
  ? `<table class="share"><tr><th>${esc(label)}</th><th class="num">Переходов</th>${rows[0].u != null ? '<th class="num">Людей</th>' : ""}<th class="fill"></th></tr>${rows.slice(0, limit).map((r) => `<tr><td>${esc(nameOf(r.key))}</td><td class="num">${fmtN(r.n)} <span class="muted">${total ? Math.round((100 * r.n) / total) : 0}%</span></td>${r.u != null ? `<td class="num muted">${fmtN(r.u)}</td>` : ""}<td class="fill"><span style="width:${Math.max(2, Math.round((100 * r.n) / rows[0].n))}%"></span></td></tr>`).join("")}</table>`
  : '<p class="muted">нет данных</p>';

/** Тепловая карта «день недели × час» (Вена): чем темнее, тем больше переходов. */
function heat(grid) {
  if (!grid?.length) return '<p class="muted">нет данных</p>';
  const max = Math.max(1, ...grid.flat());
  const head = `<tr><th></th>${Array.from({ length: 24 }, (_, h) => `<th>${h % 3 === 0 ? h : ""}</th>`).join("")}</tr>`;
  const rows = grid.map((row, d) => `<tr><th>${WEEKDAYS[d]}</th>${row.map((n, h) => `<td style="background:rgba(200,32,42,${n ? (0.12 + 0.88 * n / max).toFixed(2) : 0})"><span class="sr-only">${WEEKDAYS[d]} ${h}:00 — ${n}</span></td>`).join("")}</tr>`).join("");
  return `<table class="heat" title="день недели × час, Вена">${head}${rows}</table>`;
}

const where = (r) => [r.country ? countryName(r.country) : null, r.region, r.city].filter(Boolean).join(" · ") || "—";
const deviceOf = (r) => [DEVICE_NAMES[r.device] || r.device, r.os_version || r.os, r.model].filter(Boolean).join(" · ");
const fromOf = (r) => `${APP_NAMES[r.app] || r.app || "—"}${r.ref_path ? `<br><span class="muted">${esc(r.ref_path)}</span>` : r.referrer ? `<br><span class="muted">${esc(r.referrer)}</span>` : ""}`;
const visitorOf = (r) => (r.visitor ? `<a href="/admin/links/?visitor=${esc(r.visitor)}#clicks" title="все переходы этого человека за день">${esc(r.visitor.slice(0, 6))}</a>` : '<span class="muted">—</span>');

/** Таблица переходов: одна строка — один переход со всем, что о нём известно. */
function clickTable(list, host, withSlug = true) {
  if (!list?.length) return '<p class="muted">переходов пока нет</p>';
  return `<div class="scroll"><table class="clicks"><tr><th>Когда (Вена)</th>${withSlug ? "<th>Ссылка</th>" : ""}<th>Откуда</th><th>Где</th><th>Устройство</th><th>Браузер</th><th>Оператор</th><th>Язык</th><th>Метка</th><th>Человек</th></tr>${list.map((r) => `<tr${r.bot ? ' class="muted"' : ""}><td class="num">${when(r.ts)}${r.bot ? " · бот" : ""}</td>${withSlug ? `<td><a class="short" href="/admin/links/${esc(r.slug)}">${esc(r.slug)}</a></td>` : ""}<td>${fromOf(r)}</td><td>${esc(where(r))}${r.tz ? `<br><span class="muted">${esc(r.tz)}</span>` : ""}</td><td>${esc(deviceOf(r))}</td><td>${esc(r.browser || "—")}</td><td>${esc(r.isp || "—")}</td><td>${esc(r.langs || r.lang || "—")}</td><td>${esc(r.campaign || "—")}</td><td>${visitorOf(r)}</td></tr>`).join("")}</table></div>`;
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
<div class="card">${topTable(st.by_campaign, (k) => k, total, "Метка размещения (?s=…)")}</div>
<div class="card">${topTable(st.by_referrer, (k) => k, total, "Сайт-источник")}</div>
</div>`;

export function linksList({ rows, stats, clicks, filters = {}, days = 30, q, host, goUrl, msg, error = "" }) {
  const list = rows || [];
  const shown = q ? list.filter((r) => `${r.slug} ${r.note} ${r.url}`.toLowerCase().includes(q.toLowerCase())) : list;
  const auto = list.filter((r) => r.source).length;
  const form = `<div class="card"><h2 class="first">Сократить ссылку</h2><form class="row" method="post" action="/admin/links">
<label>Адрес: ролик, товар, страница, что угодно<input name="url" type="url" required placeholder="https://www.amazon.de/dp/… или https://www.tiktok.com/@da_eto_tyoma/video/…"></label>
<label>Своё имя (необязательно)<input name="slug" pattern="[a-zA-Z0-9][a-zA-Z0-9-]{0,39}" placeholder="mikrofon"></label>
<label>Заметка<input name="note" maxlength="120" placeholder="Микрофон из ролика про Снейпа"></label>
<button type="submit">Найти или создать</button></form>
<p class="muted">Ролик получает имя из сети и id, одно на ролик, какой бы формой адреса ни пришли: ${esc(host)}/tiktok/n23x885. Чужой адрес — бренд и четыре знака: ${esc(host)}/amazon-k7mq; понятнее — задайте своё имя: ${esc(host)}/mikrofon. Параметры ?utm_… у короткой ссылки передаются дальше, а ?s=… (или utm_source) ещё и запоминается как метка размещения: ${esc(host)}/tiktok/n23x885?s=story.</p></div>`;
  if (error) {
    return page("Ссылки", `<h1>Короткие ссылки</h1>${form}<p class="msg">${esc(error)}</p><p class="muted">Переходы по уже существующим коротким ссылкам это не затрагивает: редирект работает без пароля.</p>`, { current: "/admin/links/", msg });
  }
  const st = stats || {};
  const T = st.totals || {};
  const periods = `<p class="periods">${PERIODS.map(([n, name]) => `<a href="/admin/links/?days=${n}"${n === days ? ' class="cur"' : ""}>${name}</a>`).join("")}</p>`;
  const overview = st.totals ? `<h2>Переходы за ${days === 365 ? "год" : `${days} дней`}</h2>${periods}
<div class="grid">
<div class="card kpi"><b>${fmtN(T.clicks)}</b><span>переходов людей</span><small>без роботов предпросмотра</small></div>
<div class="card kpi"><b>${fmtN(T.uniques)}</b><span>разных людей</span><small>сумма по дням: код человека живёт сутки</small></div>
<div class="card kpi"><b>${fmtN(T.links)}</b><span>ссылок с переходами</span><small>из ${fmtN(list.length)}</small></div>
<div class="card kpi"><b>${fmtN(T.bots)}</b><span>роботов предпросмотра</span><small>Telegram, WhatsApp, поисковики</small></div>
</div>
<div class="card"><h2 class="first">По дням (Вена)</h2>${bars(st.by_day || [], (x) => x.d.slice(8, 10) + "." + x.d.slice(5, 7), 1100, 365, (x) => `${x.d}: ${fmtN(x.n)} переходов, ${fmtN(x.u)} людей`)}</div>
<div class="cols"><div class="card"><h2 class="first">По часам суток</h2>${bars((st.by_hour || []).map((x) => ({ ...x, tick: String(x.h) })), (x) => `${x.h}:00`, 760, 24)}</div>
<div class="card"><h2 class="first">День недели × час</h2>${heat(st.by_weekday_hour)}</div></div>
${slices(st, T.clicks)}
<h2>Самые кликаемые ссылки</h2><div class="card">${st.top_links?.length ? `<div class="scroll"><table><tr><th>Ссылка</th><th>Куда ведёт</th><th class="num">Переходов</th><th class="num">Людей</th></tr>${st.top_links.map((l) => `<tr><td><a class="short" href="/admin/links/${esc(l.key)}">${esc(host)}/${esc(l.key)}</a></td><td>${esc(l.note || (l.url || "").replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</td><td class="num"><b>${fmtN(l.n)}</b></td><td class="num muted">${fmtN(l.u)}</td></tr>`).join("")}</table></div>` : '<p class="muted">нет переходов за период</p>'}</div>` : "";

  const table = shown.length
    ? `<div class="scroll"><table><tr><th>Короткая ссылка</th><th>Куда ведёт</th><th>Заметка</th><th class="num">Сегодня</th><th class="num">7 дней</th><th class="num">Всего</th><th class="num">Людей</th><th class="num">Боты</th><th>Последний переход</th><th></th></tr>
${shown.map((r) => `<tr><td><a class="short" href="/admin/links/${esc(r.slug)}">${esc(host)}/${esc(r.slug)}</a>${r.source ? '<br><span class="muted">на ролик</span>' : ""}</td><td><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\?.*$/, "").slice(0, 60))}</a></td><td>${esc(r.note)}</td><td class="num">${fmtN(r.today || 0)}</td><td class="num">${fmtN(r.week)}</td><td class="num"><b>${fmtN(r.clicks)}</b></td><td class="num muted">${fmtN(r.uniques)}</td><td class="num muted">${fmtN(r.bots)}</td><td class="muted">${when(r.last)}</td><td><form method="post" action="/admin/links/${esc(r.slug)}/delete"><button class="light" type="submit">удалить</button></form></td></tr>`).join("\n")}</table></div>`
    : `<p class="muted">${q ? "Ничего не нашлось." : "Пока ни одной ссылки — создайте первую выше."}</p>`;

  const f = filters;
  const sel = (name, options, cur) => `<select name="${name}"><option value="">${options[0]}</option>${Object.entries(options[1]).map(([v, t]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  const qs = (extra) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries({ days, ...f, ...extra })) if (v) p.set(k, v); return p.toString(); };
  const feed = clicks?.clicks || [];
  const recent = `<h2 id="clicks">Последние переходы</h2>
<div class="card"><form method="get" action="/admin/links/#clicks" class="bar">
<input type="hidden" name="days" value="${days}">
<label>Куда ведут ${sel("platform", ["все сети", PLATFORM_NAMES], f.platform || "")}</label>
<label>Откуда ${sel("app", ["отовсюду", APP_NAMES], f.app || "")}</label>
<label>Страна <input name="country" value="${esc(f.country || "")}" placeholder="AT" size="4" maxlength="2"></label>
<label>Ссылка <input name="slug" value="${esc(f.slug || "")}" placeholder="tiktok/n23x885" size="18"></label>
<label>Человек <input name="visitor" value="${esc(f.visitor || "")}" placeholder="код" size="10"></label>
<label><input type="checkbox" name="bots" value="1"${f.bots ? " checked" : ""}> с роботами</label>
<button type="submit">Показать</button>${Object.values(f).some(Boolean) ? ` <a href="/admin/links/?days=${days}#clicks">сбросить</a>` : ""}</form>
<p class="muted">Что известно о переходе: время, ссылка, приложение-источник и страница, с которой перешли, страна, регион, город и часовой пояс, тип устройства, версия ОС и модель, браузер, оператор связи или провайдер, языки браузера, метка размещения из адреса ссылки и код человека на сутки (один код — одни и те же человек и устройство в этот день). IP, полная строка браузера и имена не сохраняются: кто именно нажал, по этим данным не узнать, только откуда, когда и с чего. Telegram открывает ссылки без referrer, поэтому его переходы видны как «напрямую» — для Telegram заводите отдельные имена или метку ?s=tg.</p>
${clickTable(feed, host, true)}
${clicks?.next ? `<p><a href="/admin/links/?${qs({ before: clicks.next })}#clicks">ещё раньше →</a></p>` : ""}</div>`;

  return page("Ссылки", `<h1>Короткие ссылки</h1>
<p class="muted">Переход мгновенный: человек получает редирект сразу, запись о переходе пишется после. На один ролик — одна ссылка, какой бы формой адреса ни пришли; для отдельного места размещения (сторис, афиша с QR, другой канал) задайте своё имя или добавьте метку ?s=… — она посчитается отдельно.</p>
${form}
${overview}
<h2>Все ссылки</h2>
<div class="card"><form method="get" class="row" style="grid-template-columns:1fr auto;align-items:end"><label>Поиск по имени, заметке или адресу<input name="q" value="${esc(q)}" placeholder="снейп"></label><button type="submit">Найти</button></form>
<p class="muted">Ссылок: ${fmtN(list.length)}, из них на ролики: ${fmtN(auto)}. «Людей» — разных людей по коду на сутки.</p>${table}</div>
${recent}
<div class="card"><form method="post" action="/admin/links/sync" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><button type="submit">Завести ссылки на все видео</button>
<span class="muted">Бекфил: хешевое имя каждому ролику из лент TikTok, YouTube, Instagram и Pinterest, у которого его ещё нет; старые имена остаются работать.</span></form>
<p class="muted">Выгрузки: <a href="/admin/links.csv">все переходы CSV</a> (все поля) · <a href="/admin/links.json">снимок всех ссылок JSON</a> (резервная копия со сборки сайта, восстановление — POST /api/import, см. <a href="/developers/">/developers/</a>).</p></div>`, { current: "/admin/links/", msg });
}

export function linkDetail({ d, host }) {
  const hours = (d.by_hour || []).map((x) => ({ ...x, tick: String(x.h) }));
  const days = (d.by_day_vienna || []).map((x) => ({ ...x, tick: x.d.slice(8, 10) + "." + x.d.slice(5, 7) }));
  const n = d.clicks || 0;
  const recent = d.recent || [];
  const lifeLabel = (h) => (h == null ? "позже месяца" : h < 24 ? `${h} ч` : h < 168 ? `${h / 24} дн.` : h < 720 ? `${h / 168} нед.` : "месяц");
  let acc = 0;
  const lifetime = (d.lifetime || []).map((x) => { acc += x.n; return { ...x, acc }; });
  const sampleN = d.sample || 0;
  return page(`${host}/${d.slug}`, `<h1>${esc(host)}/${esc(d.slug)}</h1>
<p class="wrap">Ведёт на <a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url)}</a>${d.note ? ` · ${esc(d.note)}` : ""} · создана ${when(d.created_at)} · <a href="/admin/links/${esc(d.slug)}.csv">переходы CSV</a> · <a href="/admin/links/?slug=${esc(d.slug)}#clicks">все переходы с фильтрами</a> · <a href="/admin/links/">ко всем ссылкам</a></p>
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
<div class="card"><h2 class="first">Метки размещения</h2>${topTable(d.by_campaign, (k) => k, n, "Метка (?s=…)")}</div>
<div class="card"><h2 class="first">Страны</h2>${topTable(d.by_country, countryName, n, "Страна")}</div>
<div class="card"><h2 class="first">Города</h2>${topTable(d.by_city, (k) => k, n, "Город")}</div>
<div class="card"><h2 class="first">Часовые пояса</h2>${topTable(d.by_tz, (k) => k, n, "Пояс")}</div>
<div class="card"><h2 class="first">Устройства и ОС</h2>${topTable(d.by_device_os, (k) => k, n, "Устройство")}</div>
<div class="card"><h2 class="first">Модели</h2>${topTable(d.by_model, (k) => k, n, "Модель")}</div>
<div class="card"><h2 class="first">Браузеры</h2>${topTable(d.by_browser, (k) => k, n, "Браузер")}</div>
<div class="card"><h2 class="first">Операторы и провайдеры</h2>${topTable(d.by_isp, (k) => k, n, "Оператор")}</div>
<div class="card"><h2 class="first">Языки браузера</h2>${topTable(d.by_lang, (k) => k, n, "Языки")}</div>
<div class="card"><h2 class="first">Сайты-источники</h2>${topTable(d.by_referrer, (k) => k, n, "Хост")}</div>
</div>
<h2>Последние переходы</h2><div class="card">${clickTable(recent, host, false)}
<p class="muted">Срезы считаются по последним ${fmtN(sampleN)} переходам, итоги сверху — по всем. Город, регион, часовой пояс и оператора определяет Cloudflare по адресу сети, точность — до города. Код человека живёт сутки: по нему видно повторные нажатия в один день, но не человека.</p></div>`, { current: "/admin/links/" });
}
