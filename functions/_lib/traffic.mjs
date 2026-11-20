// Раздел «Трафик» админки: посещаемость сайта daetotyoma.com из архива воркера go (GET /api/traffic), который каждую ночь
// забирает у Cloudflare два набора и хранит их по дням навсегда (у самого Cloudflare они живут ограниченный срок):
//  - «сеть» — серверная статистика зоны: все запросы к сайту на уровне сети Cloudflare, 100 % без сэмплирования, блокировщики
//    на неё не влияют, но в неё входят и роботы (поисковики, превью мессенджеров, сканеры);
//  - «люди» — Cloudflare Web Analytics по маячку на страницах: визиты и просмотры живых людей, страницы, откуда пришли,
//    устройства; маячок режут блокировщики рекламы, так что это нижняя оценка.
import { esc, fmtN, when, page } from "./html.mjs";

export const PERIODS = [[7, "7 дней"], [30, "30 дней"], [90, "90 дней"], [365, "год"], [3660, "всё время"]];
const DEVICE = { desktop: "компьютер", mobile: "телефон", tablet: "планшет", "—": "неизвестно" };
const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const fmtBytes = (b) => {
  if (!b) return "0";
  const u = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
  let i = 0, x = b;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1).replace(".", ",")} ${u[i]}`;
};

/** Столбики по дням: pick(day) → число; подписи дат через равные шаги, значения над столбиками, когда их немного. */
function dayBarsSvg(list, label, width) {
  const narrow = width < 500;
  const max = Math.max(1, ...list.map((d) => d.n));
  const left = 8, bottom = 22, top = 16, h = narrow ? 150 : 170, plotH = h - top - bottom, bw = (width - left) / list.length;
  const showVals = bw >= 30; // число над столбиком только когда помещается
  const bar = (d, i) => {
    const bh = Math.round((plotH * d.n) / max);
    const x = left + i * bw + (bw > 6 ? 1.5 : 0.5), w = Math.max(1, bw - (bw > 6 ? 3 : 1)), y = top + plotH - bh;
    return `<rect class="bar${d.has ? "" : " none"}" x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${bh}"><title>${esc(dm(d.date))}: ${d.has ? fmtN(d.n) : "нет данных"}</title></rect>${showVals && d.n ? `<text class="val" x="${(x + w / 2).toFixed(1)}" y="${y - 4}" text-anchor="middle">${fmtN(d.n)}</text>` : ""}`;
  };
  const step = Math.max(1, Math.ceil(list.length / (narrow ? 5 : 10)));
  const ticks = list.map((d, i) => (i % step === 0 || i === list.length - 1 ? `<text class="tick" x="${(left + i * bw + bw / 2).toFixed(1)}" y="${h - 6}" text-anchor="middle">${dm(d.date)}</text>` : "")).join("");
  return `<svg class="chart" viewBox="0 0 ${width} ${h}" role="img" aria-label="${esc(label)} по дням"><line x1="${left}" y1="${top + plotH}" x2="${width}" y2="${top + plotH}" stroke="#E6DED2"/>${list.map(bar).join("")}${ticks}</svg>`;
}
/** Столбики по дням в двух версиях: широкая для экрана и узкая (360, последние 31 день) для телефона — переключает CSS. */
function dayBars(days, pick, label, width = 1100) {
  const list = days.map((d) => ({ date: d.date, n: pick(d) ?? 0, has: pick(d) != null }));
  if (!list.length || !list.some((d) => d.has)) return '<p class="muted">нет данных за этот период</p>';
  const short = list.slice(-31);
  return `<div class="chart-d">${dayBarsSvg(list, label, width)}</div><div class="chart-m">${dayBarsSvg(short, label, 360)}${short.length < list.length ? `<p class="muted">последние ${short.length} из ${list.length} дней</p>` : ""}</div>`;
}

const shareTable = (rows, label, unit, nameOf = (k) => k, limit = 15) => {
  if (!rows?.length) return '<p class="muted">нет данных</p>';
  const total = rows.reduce((s, r) => s + r.n, 0) || 1;
  return `<table class="share"><tr><th>${esc(label)}</th><th class="num">${esc(unit)}</th><th class="fill"></th></tr>${rows.slice(0, limit).map((r) => `<tr><td>${esc(nameOf(r.k))}</td><td class="num">${fmtN(r.n)} <span class="muted">${Math.round((100 * r.n) / total)}%</span></td><td class="fill"><span style="width:${Math.max(2, Math.round((100 * r.n) / rows[0].n))}%"></span></td></tr>`).join("")}</table>`;
};

const kpi = (value, label, note = "") => `<div class="card kpi"><b>${value}</b><span>${esc(label)}</span>${note ? `<small>${esc(note)}</small>` : ""}</div>`;

const SETUP = `<div class="card"><h2 class="first">Как включить архив</h2>
<p>Данные приходят из Cloudflare. Воркеру коротких ссылок нужны (Workers &amp; Pages → daetotyoma-go → Settings → Variables and Secrets):</p>
<ol class="top"><li>Секрет <code>CF_API_TOKEN</code> — API-токен (My Profile → API Tokens → Create Token → Custom) с правами <b>Account · Account Analytics · Read</b> и <b>Zone · Analytics · Read</b> для зоны daetotyoma.com.</li>
<li>Переменные <code>CF_ACCOUNT_ID</code> и <code>CF_ZONE_ID</code> — оба на странице домена daetotyoma.com (Overview, колонка справа, раздел API).</li>
<li><code>CF_SITE_TAG</code> — Site tag из Web Analytics (Analytics &amp; Logs → Web Analytics → сайт → Manage site); уже прописан в wrangler.toml, но проверьте, что совпадает.</li></ol>
<p>После этого «Deploy» воркера и кнопка «Собрать сейчас» здесь: при первом сборе забираются все доступные дни назад (сеть — до года, Web Analytics — до 30 дней), дальше каждую ночь в 02:30 добавляются свежие. Удаления в архиве нет.</p></div>`;

/** Страница раздела. t — ответ /api/traffic (или null, если воркер не ответил). */
export function trafficPage({ t, days, msg, error }) {
  const base = "/admin/traffic", current = `${base}/`;
  const periods = `<p class="periods">${PERIODS.map(([n, name]) => `<a href="${current}?days=${n}"${n === days ? ' class="cur"' : ""}>${name}</a>`).join("")}<a href="${base}.csv">выгрузка CSV (весь архив)</a><a href="${base}.json?days=${days}">JSON</a></p>`;
  const intro = `<h1>Трафик сайта</h1>
<p class="muted">Два источника, оба хранятся у нас по дням и никогда не удаляются. <b>Сеть</b> — всё, что пришло на daetotyoma.com через Cloudflare: 100&nbsp;% запросов без сэмплирования, блокировщики на цифру не влияют, но в ней есть и роботы (поисковики, превью ссылок в мессенджерах). <b>Люди</b> — Cloudflare Web Analytics по маячку на страницах: живые посетители, их страницы, источники и устройства; маячок режут блокировщики, поэтому это оценка снизу. Правду про людей смотрите между этими двумя цифрами.</p>`;
  if (!t) return page("Трафик", `${intro}<p class="msg">${esc(error || "Сокращатель не ответил.")}</p><p class="muted">Архив трафика живёт в базе сокращателя, поэтому без него раздел пуст.</p>${SETUP}`, { current, msg });

  const st = t.status;
  const status = st
    ? `${st.ok ? "Последний сбор" : '<span class="down">Последний сбор с ошибкой</span>'}: ${when(st.at)} (Вена)${st.ok ? `, дней обновлено: ${fmtN(st.days)}` : ""}${st.error ? ` — <span class="down">${esc(st.error)}</span>` : ""}.`
    : "Сбор ещё не запускался.";
  const archive = t.archive?.days ? ` В архиве ${fmtN(t.archive.days)} дней, с ${esc(dm(t.archive.first))}.${esc(t.archive.first.slice(0, 4))}.` : " Архив пуст.";
  const control = `<div class="card"><form method="post" action="${base}/sync" class="act"><button type="submit">Собрать сейчас</button><span class="muted">${status}${archive} Автоматически — каждую ночь в 02:30 (Вена), последние три дня перечитываются: Cloudflare дописывает статистику с задержкой.</span></form></div>`;
  if (!t.configured) return page("Трафик", `${intro}${SETUP}${control}`, { current, msg });

  const T = t.totals || {};
  const list = t.days || [];
  const rumShare = T.pageViews ? Math.round((100 * T.pageviews) / T.pageViews) : null;
  const kpis = `<div class="grid">
${kpi(fmtN(T.visits), "визитов · люди", `Web Analytics за ${fmtN(T.rumDays)} дн.`)}
${kpi(fmtN(T.pageviews), "просмотров · люди", rumShare != null ? `${rumShare}% от просмотров по сети` : "")}
${kpi(fmtN(T.pageViews), "просмотров страниц · сеть", `HTML-ответы за ${fmtN(T.zoneDays)} дн., с роботами`)}
${kpi(fmtN(T.uniques), "уникальных адресов · сеть", "сумма по дням")}
${kpi(fmtN(T.requests), "запросов · сеть", `${fmtBytes(T.bytes)} трафика`)}
${kpi(fmtN(T.threats), "угроз отбито", "заблокировано Cloudflare")}
</div>`;
  const top = t.top || {};
  const charts = `<h2>Люди по дням · визиты (Web Analytics)</h2><div class="card">${dayBars(list, (d) => d.rum?.visits, "визиты")}</div>
<h2>Сеть по дням · просмотры страниц (все запросы HTML)</h2><div class="card">${dayBars(list, (d) => d.zone?.pageViews, "просмотры страниц")}</div>`;
  const tables = `<h2>Люди: что смотрят и откуда пришли</h2>
<div class="cols">
<div class="card">${shareTable(top.paths, "Страница", "Визитов")}</div>
<div class="card">${shareTable(top.refs, "Откуда пришли", "Визитов", (k) => (k === "—" || !k ? "напрямую или без referrer" : k))}</div>
<div class="card">${shareTable(top.countries, "Страна · люди", "Визитов")}</div>
<div class="card">${shareTable(top.devices, "Устройство", "Визитов", (k) => DEVICE[k] || k)}</div>
<div class="card">${shareTable(top.browsers, "Браузер · люди", "Визитов")}</div>
</div>
<h2>Сеть: откуда идут запросы и что отвечает сайт</h2>
<div class="cols">
<div class="card">${shareTable(top.zoneCountries, "Страна · сеть", "Запросов", (k) => (k === "XX" || k === "T1" ? "неизвестно" : k))}</div>
<div class="card">${shareTable(top.statuses, "Код ответа", "Запросов", (k) => `${k} ${STATUS[k] || ""}`.trim())}</div>
<div class="card">${shareTable(top.zoneBrowsers, "Браузер · сеть", "Просмотров")}</div>
<div class="card">${shareTable(top.notFound, "Битые адреса · сеть (ответ 404, без статики)", "Запросов")}</div>
</div>`;
  const dayRows = [...list].reverse().map((d) => `<tr><td>${esc(d.date)}</td><td class="num">${d.rum ? fmtN(d.rum.visits) : '<span class="muted">—</span>'}</td><td class="num">${d.rum ? fmtN(d.rum.pageviews) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.pageViews) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.uniques) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.requests) : '<span class="muted">—</span>'}</td><td class="num">${d.zone ? fmtN(d.zone.threats) : '<span class="muted">—</span>'}</td><td class="num muted">${d.zone ? fmtBytes(d.zone.bytes) : "—"}</td></tr>`).join("");
  const table = `<h2>По дням</h2><div class="card"><details${list.length <= 31 ? " open" : ""}><summary>Таблица за период (${fmtN(list.length)} дн.) — полный архив в <a href="${base}.csv">CSV</a></summary><div class="scroll wide"><table><tr><th>Дата</th><th class="num">Визиты · люди</th><th class="num">Просмотры · люди</th><th class="num">Просмотры · сеть</th><th class="num">Уник. адреса</th><th class="num">Запросы</th><th class="num">Угрозы</th><th class="num">Трафик</th></tr>${dayRows}</table></div></details></div>`;
  return page("Трафик", `${intro}${periods}${kpis}${control}${charts}${tables}${table}`, { current, msg });
}

const STATUS = { 200: "ок", 204: "пусто", 301: "переезд", 302: "редирект", 304: "не изменилось", 307: "редирект", 308: "редирект", 400: "плохой запрос", 401: "нужен пароль", 403: "запрещено", 404: "не найдено", 405: "метод", 410: "удалено", 429: "слишком часто", 500: "ошибка", 502: "воркер не ответил", 503: "недоступно", 520: "ошибка источника", 522: "таймаут", 524: "таймаут" };

/** CSV всего архива (BOM и «;» для Excel на русском). */
export function trafficCsv(t) {
  const head = ["Дата", "Визиты (люди)", "Просмотры (люди)", "Просмотры страниц (сеть)", "Уникальные адреса (сеть)", "Запросы (сеть)", "Из кэша (сеть)", "Угрозы (сеть)", "Байты (сеть)"];
  const rows = (t?.days || []).map((d) => [d.date, d.rum?.visits ?? "", d.rum?.pageviews ?? "", d.zone?.pageViews ?? "", d.zone?.uniques ?? "", d.zone?.requests ?? "", d.zone?.cached ?? "", d.zone?.threats ?? "", d.zone?.bytes ?? ""]);
  return "﻿" + [head, ...rows].map((r) => r.join(";")).join("\r\n") + "\r\n";
}
