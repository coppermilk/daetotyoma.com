// Раздел «YouTube» админки: аналитика канала из воркера social (GET /youtube/analytics.json под паролем).
// Перенесено из дашборда воркера: KPI за 28 дней, просмотры по дням, источники, устройства, страны, аудитория,
// удержание, таблицы публикаций.
import { esc, fmtN, fmtPct, fmtDur, countryName, page } from "./html.mjs";

const YT_TRAFFIC = {
  ADVERTISING: "Реклама", ANNOTATION: "Аннотации", CAMPAIGN_CARD: "Карточки", END_SCREEN: "Конечные заставки", EXT_URL: "Внешние сайты и приложения",
  HASHTAGS: "Хештеги", LIVE_REDIRECT: "Перенаправления трансляций", NO_LINK_EMBEDDED: "Встроенный плеер", NO_LINK_OTHER: "Прямые и неизвестные",
  NOTIFICATION: "Уведомления", PLAYLIST: "Плейлисты", PRODUCT_PAGE: "Страницы товаров", PROMOTED: "Продвижение", RELATED_VIDEO: "Похожие видео",
  SHORTS: "Лента Shorts", SHORTS_CONTENT_LINKS: "Ссылки из Shorts", SOUND_PAGE: "Страницы звуков", SUBSCRIBER: "Главная и подписки",
  VIDEO_REMIXES: "Ремиксы", YT_CHANNEL: "Страницы каналов", YT_OTHER_PAGE: "Другие страницы YouTube", YT_PLAYLIST_PAGE: "Страницы плейлистов", YT_SEARCH: "Поиск YouTube",
};
const YT_DEVICES = { MOBILE: "Телефон", DESKTOP: "Компьютер", TABLET: "Планшет", TV: "Телевизор", GAME_CONSOLE: "Игровая приставка", UNKNOWN_PLATFORM: "Неизвестно" };
const YT_CONTENT = { SHORTS: "Shorts", VIDEO_ON_DEMAND: "Видео", LIVE_STREAM: "Трансляции", STORY: "Истории", UNSPECIFIED: "Другое" };
const YT_SUBSCRIBED = { SUBSCRIBED: "Подписчики", UNSUBSCRIBED: "Не подписаны" };
const YT_GENDER = { female: "Женщины", male: "Мужчины", user_specified: "Другое" };

const sumBy = (rows, key) => (rows || []).reduce((s, r) => s + (+r[key] || 0), 0);
const deltaTag = (cur, prev) => {
  if (!prev) return "";
  const p = Math.round(((cur - prev) / Math.abs(prev)) * 100);
  return ` <span class="${p >= 0 ? "up" : "down"}">${p >= 0 ? "+" : ""}${p}%</span>`;
};

function svgBarsOne(rows, key, w) {
  const vals = rows.map((r) => +r[key] || 0);
  const max = Math.max(1, ...vals);
  const h = 140, bw = w / Math.max(1, vals.length);
  const b = vals.map((v, i) => {
    const bh = (v / max) * h;
    return `<rect x="${(i * bw).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${Math.max(1, bw - 1.5).toFixed(1)}" height="${bh.toFixed(1)}" fill="#C8202A"><title>${esc(rows[i].day || "")}: ${fmtN(v)}</title></rect>`;
  }).join("");
  return `<svg class="bars" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img">${b}</svg>`;
}
/** Столбики по дням: все дни для экрана, последние 30 для телефона (переключает CSS .chart-d / .chart-m). */
function svgBars(rows, key) {
  const short = rows.slice(-30);
  return `<div class="chart-d">${svgBarsOne(rows, key, 900)}</div><div class="chart-m">${svgBarsOne(short, key, 360)}${short.length < rows.length ? `<p class="muted">последние ${short.length} из ${rows.length} дней</p>` : ""}</div>`;
}
function svgRetention(rows) {
  const pts = rows.map((r) => [+r.elapsedVideoTimeRatio || 0, +r.audienceWatchRatio || 0]).sort((a, b) => a[0] - b[0]);
  if (!pts.length) return '<p class="muted">нет данных</p>';
  const w = 300, h = 90, maxY = Math.max(1, ...pts.map((p) => p[1]));
  const y = (v) => (h - (v / maxY) * h).toFixed(1);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${(p[0] * w).toFixed(1)},${y(p[1])}`).join(" ");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><line x1="0" x2="${w}" y1="${y(1)}" y2="${y(1)}" class="ref"/><path d="${d}"/></svg>`;
}
function shareTable(rows, nameOf, key = "views") {
  if (!rows?.length) return '<p class="muted">нет данных</p>';
  const total = sumBy(rows, key) || 1;
  return `<table class="share">${rows.map((r) => {
    const v = +r[key] || 0;
    return `<tr><td>${esc(nameOf(r))}</td><td class="fill"><span style="width:${((v / total) * 100).toFixed(1)}%"></span></td><td class="num">${fmtN(v)}</td><td class="num muted">${fmtPct((v / total) * 100)}</td></tr>`;
  }).join("")}</table>`;
}
// На телефоне (класс m-hide) остаются публикация, просмотры, средний просмотр, досмотр, лайки и комментарии
const VIDEO_HEAD = '<tr><th class="m-hide"></th><th>Публикация</th><th>Просмотры</th><th class="m-hide">Часы</th><th>Ср. просмотр</th><th>Досмотр</th><th>Лайки</th><th>Комм.</th><th class="m-hide">Репосты</th><th class="m-hide">+Подп.</th><th class="m-hide">Показы¹</th><th class="m-hide">CTR¹</th></tr>';
function videoRows(list, a, impressions) {
  return list.map(({ id, stats }) => {
    const it = a.items?.[id] || {};
    const imp = impressions[id] || {};
    const badge = it.short ? '<span class="tag">Shorts</span>' : "";
    const priv = it.privacy && it.privacy !== "public" ? ` <span class="tag muted">${esc(it.privacy)}</span>` : "";
    return `<tr>
<td class="thumb m-hide">${it.thumbnail ? `<img src="${esc(it.thumbnail)}" alt="" loading="lazy">` : ""}</td>
<td class="wrap"><a href="${esc(it.url || `https://www.youtube.com/watch?v=${id}`)}" target="_blank" rel="noopener">${esc(it.title || id)}</a> ${badge}${priv}<div class="muted">${esc((it.published_at || "").slice(0, 10))} · ${fmtDur(it.seconds)}</div></td>
<td class="num">${fmtN(stats.views ?? it.views)}</td><td class="num m-hide">${fmtN(stats.estimatedMinutesWatched != null ? stats.estimatedMinutesWatched / 60 : null)}</td>
<td class="num">${fmtDur(stats.averageViewDuration)}</td><td class="num">${fmtPct(stats.averageViewPercentage)}</td>
<td class="num">${fmtN(stats.likes ?? it.likes)}</td><td class="num">${fmtN(stats.comments ?? it.comments)}</td><td class="num m-hide">${fmtN(stats.shares)}</td>
<td class="num m-hide">${fmtN(stats.subscribersGained)}</td><td class="num m-hide">${fmtN(imp.videoThumbnailImpressions)}</td><td class="num m-hide">${fmtPct(imp.videoThumbnailImpressionsClickRate)}</td>
</tr>`;
  }).join("");
}

export function youtubePage(a, { socialUrl, error }) {
  if (!a) {
    return page("YouTube", `<h1>YouTube ещё не подключён</h1><p>Откройте <a href="${esc(socialUrl)}/login/youtube">${esc(socialUrl)}/login/youtube</a> и войдите аккаунтом канала; аналитика появится после первой синхронизации.</p>${error ? `<p class="err">${esc(error)}</p>` : ""}`, { current: "/admin/youtube/" });
  }
  const ch = a.channel || {};
  const daily = a.daily || [];
  const cur = daily.slice(-28), prev = daily.slice(-56, -28);
  const k = (rows) => {
    const views = sumBy(rows, "views"), minutes = sumBy(rows, "estimatedMinutesWatched");
    return { views, hours: minutes / 60, avg: views ? (minutes * 60) / views : null, subs: sumBy(rows, "subscribersGained") - sumBy(rows, "subscribersLost"), likes: sumBy(rows, "likes"), comments: sumBy(rows, "comments"), shares: sumBy(rows, "shares") };
  };
  const c = k(cur), p = k(prev);
  const kpi = (label, val, cv, pv) => `<div class="card kpi"><span>${label}</span><b>${val}</b>${prev.length >= 28 ? `<small>к прошлым 28 дням:${deltaTag(cv, pv) || " —"}</small>` : ""}</div>`;
  const impressions = Object.fromEntries((a.impressions || []).map((r) => [r.video, r]));
  const statsById = Object.fromEntries((a.videos || []).map((r) => [r.video, r]));
  const top = (a.videos || []).slice(0, 25).map((r) => ({ id: r.video, stats: r }));
  const recent = Object.entries(a.items || {})
    .sort((x, y) => String(y[1].published_at || "").localeCompare(String(x[1].published_at || "")))
    .slice(0, 20)
    .map(([id]) => ({ id, stats: statsById[id] || {} }));
  const ages = [...new Set((a.demographics || []).map((r) => r.ageGroup))].sort();
  const genders = [...new Set((a.demographics || []).map((r) => r.gender))];
  const demo = ages.length
    ? `<table><tr><th>Возраст</th>${genders.map((g) => `<th class="num">${esc(YT_GENDER[g] || g)}</th>`).join("")}</tr>${ages.map((age) => `<tr><td>${esc(String(age).replace("age", "").replace("-", "–"))}</td>${genders.map((g) => `<td class="num">${fmtPct((a.demographics.find((r) => r.ageGroup === age && r.gender === g) || {}).viewerPercentage)}</td>`).join("")}</tr>`).join("")}</table>`
    : '<p class="muted">нет данных (YouTube показывает аудиторию только при достаточном числе зрителей)</p>';
  const retention = Object.entries(a.retention || {}).map(([id, rows]) => `<div><p><a href="${esc(a.items?.[id]?.url || "#")}" target="_blank" rel="noopener">${esc(a.items?.[id]?.title || id)}</a></p>${svgRetention(rows)}</div>`).join("");
  const errors = Object.entries(a.errors || {});
  return page("YouTube", `<h1>${esc(ch.title || "YouTube")}</h1>
<p class="muted">${esc(ch.handle || "")} · подписчиков ${fmtN(ch.subscribers)} · просмотров всего ${fmtN(ch.views)} · видео ${fmtN(ch.videos)}<br>
Данные от ${esc((a.fetched_at || "").replace("T", " ").slice(0, 16))} UTC, последние 28 дней: ${esc(a.period?.start || "")} — ${esc(a.period?.end || "")}. <a href="/admin/youtube.json">JSON</a></p>
<div class="grid">
${kpi("Просмотры", fmtN(c.views), c.views, p.views)}
${kpi("Часы просмотра", fmtN(c.hours), c.hours, p.hours)}
${kpi("Средний просмотр", fmtDur(c.avg), c.avg || 0, p.avg || 0)}
${kpi("Подписчики (+/−)", `${c.subs >= 0 ? "+" : ""}${fmtN(c.subs)}`, c.subs, p.subs)}
${kpi("Лайки", fmtN(c.likes), c.likes, p.likes)}
${kpi("Репосты", fmtN(c.shares), c.shares, p.shares)}
</div>
<div class="card"><h2>Просмотры по дням, ${daily.length} дн.</h2>${svgBars(daily, "views")}<h2>Часы просмотра</h2>${svgBars(daily.map((r) => ({ ...r, hours: (+r.estimatedMinutesWatched || 0) / 60 })), "hours")}</div>
<div class="grid">
<div class="card"><h2>Откуда приходят зрители</h2>${shareTable(a.traffic, (r) => YT_TRAFFIC[r.insightTrafficSourceType] || r.insightTrafficSourceType)}</div>
<div class="card"><h2>Shorts и видео</h2>${shareTable(a.content_types, (r) => YT_CONTENT[r.creatorContentType] || r.creatorContentType)}<h2>Подписчики и нет</h2>${shareTable(a.subscribed, (r) => YT_SUBSCRIBED[r.subscribedStatus] || r.subscribedStatus)}</div>
<div class="card"><h2>Устройства</h2>${shareTable(a.devices, (r) => YT_DEVICES[r.deviceType] || r.deviceType)}</div>
<div class="card"><h2>Страны</h2>${shareTable(a.countries, (r) => countryName(r.country))}</div>
<div class="card"><h2>Возраст и пол зрителей, %</h2>${demo}</div>
</div>
<div class="card"><h2>Удержание: какая доля зрителей смотрит каждый момент</h2><p class="muted">Линия — 100%. Выше неё — пересматривают.</p><div class="ret">${retention || '<p class="muted">нет данных</p>'}</div></div>
<div class="card scroll wide"><h2>Последние публикации (статистика за всё время)</h2><table>${VIDEO_HEAD}${videoRows(recent, a, impressions)}</table></div>
<div class="card scroll wide"><h2>Топ по просмотрам за всё время</h2><table>${VIDEO_HEAD}${videoRows(top, a, impressions)}</table>
<p class="muted">¹ Показы обложки и CTR — за последние 28 дней, если YouTube отдаёт их через API.</p></div>
${errors.length ? `<div class="card"><h2>Не удалось получить</h2>${errors.map(([key, m]) => `<p class="err"><b>${esc(key)}</b>: ${esc(m)}</p>`).join("")}</div>` : ""}`, { current: "/admin/youtube/" });
}
