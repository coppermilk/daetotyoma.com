// Раздел «Ссылки» админки: список коротких ссылок go.daetotyoma.com и страница одной ссылки.
// Данные — из API воркера go (GET /api/links, GET /api/links/<имя>), рисуем здесь.
import { esc, fmtN, when, countryName, page } from "./html.mjs";

const APP_NAMES = { tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook", telegram: "Telegram", youtube: "YouTube", pinterest: "Pinterest", x: "X (Twitter)", vk: "VK", web: "другие сайты", direct: "напрямую (без referrer)" };
const DEVICE_NAMES = { phone: "телефон", tablet: "планшет", desktop: "компьютер" };

function bars(items, labelOf, width = 760, maxBars = 31) {
  const list = items.slice(-maxBars);
  if (!list.length) return '<p class="muted">нет данных</p>';
  const max = Math.max(1, ...list.map((d) => d.n));
  const left = 36, bottom = 24, top = 18, h = 160, plotH = h - top - bottom, bw = (width - left) / list.length;
  const bar = (d, i) => {
    const bh = Math.round((plotH * d.n) / max);
    const x = left + i * bw + 2, y = top + plotH - bh;
    return `<rect class="bar" x="${x}" y="${y}" width="${Math.max(2, bw - 4)}" height="${bh}"><title>${esc(labelOf(d))}: ${fmtN(d.n)}</title></rect>${d.n ? `<text class="val" x="${x + (bw - 4) / 2}" y="${y - 4}" text-anchor="middle">${d.n}</text>` : ""}`;
  };
  const step = Math.ceil(list.length / 8);
  const ticks = list.map((d, i) => (i % step === 0 || i === list.length - 1 ? `<text class="tick" x="${left + i * bw + bw / 2}" y="${h - 6}" text-anchor="middle">${esc(d.tick ?? labelOf(d))}</text>` : "")).join("");
  return `<svg class="chart" viewBox="0 0 ${width} ${h}" role="img" aria-label="переходы"><line x1="${left}" y1="${top + plotH}" x2="${width}" y2="${top + plotH}" stroke="#E6DED2"/>${list.map(bar).join("")}${ticks}</svg>`;
}
const topTable = (rows, nameOf, total, label) => rows?.length
  ? `<table><tr><th>${esc(label)}</th><th class="num">Переходов</th><th class="num">Доля</th></tr>${rows.map((r) => `<tr><td>${esc(nameOf(r.key))}</td><td class="num">${fmtN(r.n)}</td><td class="num muted">${total ? Math.round((100 * r.n) / total) : 0}%</td></tr>`).join("")}</table>`
  : '<p class="muted">нет данных</p>';

export function linksList({ rows, q, host, goUrl, msg, error = "" }) {
  const list = rows || [];
  const shown = q ? list.filter((r) => `${r.slug} ${r.note} ${r.url}`.toLowerCase().includes(q.toLowerCase())) : list;
  const auto = list.filter((r) => r.source).length;
  const table = error ? `<p class="msg">${esc(error)}</p><p class="muted">Переходы по уже существующим коротким ссылкам это не затрагивает: редирект работает без пароля.</p>` : shown.length
    ? `<div class="scroll"><table><tr><th>Короткая ссылка</th><th>Куда ведёт</th><th>Заметка</th><th class="num">Сегодня</th><th class="num">7 дней</th><th class="num">Всего</th><th class="num">Боты</th><th>Последний переход</th><th></th></tr>
${shown.map((r) => `<tr><td><a class="short" href="/admin/links/${esc(r.slug)}">${esc(host)}/${esc(r.slug)}</a>${r.source ? '<br><span class="muted">на ролик</span>' : ""}</td><td><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\?.*$/, "").slice(0, 60))}</a></td><td>${esc(r.note)}</td><td class="num">${fmtN(r.today || 0)}</td><td class="num">${fmtN(r.week)}</td><td class="num"><b>${fmtN(r.clicks)}</b></td><td class="num muted">${fmtN(r.bots)}</td><td class="muted">${when(r.last)}</td><td><form method="post" action="/admin/links/${esc(r.slug)}/delete"><button class="light" type="submit">удалить</button></form></td></tr>`).join("\n")}</table></div>`
    : `<p class="muted">${q ? "Ничего не нашлось." : "Пока ни одной ссылки — создайте первую выше."}</p>`;
  return page("Ссылки", `<h1>Короткие ссылки</h1>
<p class="muted">Переход мгновенный: человек получает редирект сразу, запись о переходе пишется после. На один ролик — одна ссылка, какой бы формой адреса ни пришли; для отдельного места размещения (сторис, афиша с QR, другой канал) задайте своё имя — она посчитается отдельно. Из Telegram referrer не приходит: такие переходы видны как «напрямую», и именно поэтому стоит заводить для Telegram свою ссылку.</p>
<div class="card"><h2 class="first">Сократить ссылку</h2><form class="row" method="post" action="/admin/links">
<label>Адрес: ролик, товар, страница, что угодно<input name="url" type="url" required placeholder="https://www.amazon.de/dp/… или https://www.tiktok.com/@da_eto_tyoma/video/…"></label>
<label>Своё имя (необязательно)<input name="slug" pattern="[a-zA-Z0-9][a-zA-Z0-9-]{0,39}" placeholder="mikrofon"></label>
<label>Заметка<input name="note" maxlength="120" placeholder="Микрофон из ролика про Снейпа"></label>
<button type="submit">Найти или создать</button></form>
<p class="muted">Ролик получает имя из сети и id, одно на ролик, какой бы формой адреса ни пришли: ${esc(host)}/tiktok/n23x885. Чужой адрес — бренд и четыре знака: ${esc(host)}/amazon-k7mq; понятнее — задайте своё имя: ${esc(host)}/mikrofon. Параметры ?utm_… у короткой ссылки передаются дальше.</p></div>
<form method="get" class="row" style="grid-template-columns:1fr auto;align-items:end"><label>Поиск по имени, заметке или адресу<input name="q" value="${esc(q)}" placeholder="снейп"></label><button type="submit">Найти</button></form>
<div class="card">${table}</div>
<div class="card"><form method="post" action="/admin/links/sync" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><button type="submit">Завести ссылки на все видео</button>
<span class="muted">По желанию: заводит ссылку на каждый ролик из лент TikTok, YouTube, Instagram и Pinterest, у которого её ещё нет. Обычно не нужно — ссылка создаётся сама, когда её впервые спрашивают. Сейчас ссылок на ролики: ${fmtN(auto)} из ${fmtN(list.length)}.</span></form></div>
<p class="muted">Выгрузки: <a href="/admin/links.csv">все переходы CSV</a> · <a href="/admin/links.json">снимок всех ссылок JSON</a> (резервная копия со сборки сайта, восстанавливается запросом <code>POST /api/import</code>). Переходы хранятся бессрочно. Боты — превью-роботы мессенджеров и поисковиков, в переходы не считаются. Для ботов есть API: <a href="/developers/#api">как создавать ссылки запросом</a> (адрес сервиса ${esc(goUrl)}).</p>`, { current: "/admin/links/", msg });
}

export function linkDetail({ d, host }) {
  const hours = (d.by_hour || []).map((x) => ({ ...x, tick: String(x.h) }));
  const days = (d.by_day_vienna || []).map((x) => ({ ...x, tick: x.d.slice(8, 10) + "." + x.d.slice(5, 7) }));
  const n = d.clicks || 0;
  const recent = d.recent || [];
  return page(`${host}/${d.slug}`, `<h1>${esc(host)}/${esc(d.slug)}</h1>
<p>Ведёт на <a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url)}</a>${d.note ? ` · ${esc(d.note)}` : ""} · создана ${when(d.created_at)} · <a href="/admin/links/${esc(d.slug)}.csv">переходы CSV</a> · <a href="/admin/links/">ко всем ссылкам</a></p>
<div class="grid">
<div class="card kpi"><span>Переходов людей</span><b>${fmtN(d.clicks)}</b></div>
<div class="card kpi"><span>Превью-ботов</span><b>${fmtN(d.bots)}</b></div>
<div class="card kpi"><span>Первый переход</span><b style="font-size:18px">${when(d.first)}</b></div>
<div class="card kpi"><span>Последний переход</span><b style="font-size:18px">${when(d.last)}</b></div>
</div>
<h2>По дням, последние 30 (время Вены)</h2><div class="card">${bars(days, (x) => x.d)}</div>
<h2>По часам суток (Вена)</h2><div class="card">${bars(hours, (x) => `${x.h}:00`, 760, 24)}</div>
<div class="grid">
<div class="card"><h2>Откуда пришли</h2>${topTable(d.by_app, (k) => APP_NAMES[k] || k, n, "Источник")}</div>
<div class="card"><h2>Страны</h2>${topTable(d.by_country, countryName, n, "Страна")}</div>
<div class="card"><h2>Города</h2>${topTable(d.by_city, (k) => k, n, "Город")}</div>
<div class="card"><h2>Устройства и ОС</h2>${topTable(d.by_device_os, (k) => k, n, "Устройство")}</div>
<div class="card"><h2>Сайты-источники</h2>${topTable(d.by_referrer, (k) => k, n, "Хост")}</div>
<div class="card"><h2>Языки браузера</h2>${topTable(d.by_lang, (k) => k, n, "Язык")}</div>
</div>
<h2>Последние переходы</h2><div class="card scroll">${recent.length ? `<table><tr><th>Когда (Вена)</th><th>Откуда</th><th>Где</th><th>Устройство</th><th>Язык</th></tr>${recent.map((r) => `<tr${r.bot ? ' class="muted"' : ""}><td>${when(r.ts, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td><td>${r.bot ? "бот · " : ""}${esc(APP_NAMES[r.app] || r.app)}${r.referrer ? ` · ${esc(r.referrer)}` : ""}</td><td>${esc([r.city, r.region, countryName(r.country)].filter(Boolean).join(", "))}</td><td>${esc(DEVICE_NAMES[r.device] || r.device)} · ${esc(r.os)}</td><td>${esc(r.lang || "")}</td></tr>`).join("")}</table>` : '<p class="muted">переходов пока не было</p>'}</div>
<p class="muted">Таблицы считаются по последним ${fmtN(d.sample)} переходам, итоги сверху — по всем. Город и регион определяет Cloudflare по адресу сети, точность — примерно до города; IP не сохраняется.</p>`, { current: "/admin/links/" });
}
