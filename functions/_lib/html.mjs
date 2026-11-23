// Общие кусочки админки daetotyoma.com/admin (Cloudflare Pages Functions, см. functions/admin/[[path]].js):
// оболочка страницы с разделами, экранирование, форматы дат и чисел, вызовы воркеров под паролем админки.

export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const fmtN = (n) => (n == null || n === "" || Number.isNaN(+n) ? "—" : new Intl.NumberFormat("ru-RU").format(Math.round(+n)));
export const fmtPct = (x) => (x == null || Number.isNaN(+x) ? "—" : `${(+x).toFixed(1).replace(".", ",")}%`);
export const fmtDur = (s) => {
  if (s == null || Number.isNaN(+s)) return "—";
  const t = Math.round(+s);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), r = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};
export const TZ = "Europe/Vienna";
export const when = (iso, opts = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) =>
  iso ? new Intl.DateTimeFormat("ru-RU", { ...opts, timeZone: TZ }).format(new Date(iso)) : "—";
export const plural = (k, one, few, many) => {
  const m10 = k % 10, m100 = k % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
export const countryName = (code) => {
  if (!code) return "неизвестно";
  try { return new Intl.DisplayNames(["ru"], { type: "region" }).of(code) || code; } catch { return code; }
};

// Разделы админки в два уровня: раздел → подразделы. Шапка (header) и стили (CSS) одни на всё: функции рисуют их при запросе,
// страницы сборки (src/pages/admin/**/*.astro, src/pages/developers.astro) импортируют их отсюда — меню и вид везде одинаковые.
export const SECTIONS = [
  { href: "/admin/", name: "Обзор" },
  { href: "/admin/feeds/", name: "Фиды", sub: [["/admin/feeds/", "Все фиды"], ["/admin/feeds/posts/", "Посты"], ["/admin/feeds/log/", "Журнал"]] },
  { href: "/admin/analytics/", name: "Аналитика", sub: [["/admin/analytics/", "Рост"], ["/admin/analytics/audience/", "Аудитория"], ["/admin/analytics/videos/", "Ролики"], ["/admin/analytics/site/", "Сайт"], ["/admin/analytics/links/", "Ссылки"]] },
  { href: "/admin/dashboard/", name: "Команда" },
  { href: "/admin/versions/", name: "Версии" },
  { href: "/developers/", name: "Документация" },
];
const norm = (p) => (String(p || "").replace(/\/+$/, "") || "/") + "/";
/** Раздел и подраздел по адресу: раздел — по префиксу (кроме «Обзора», у него только корень), подраздел — самый длинный подходящий префикс. */
export function sectionOf(current) {
  const cur = norm(current);
  const section = SECTIONS.find((s) => s.href !== "/admin/" && cur.startsWith(s.href)) || SECTIONS[0];
  const sub = (section.sub || []).filter(([href]) => cur.startsWith(href)).sort((a, b) => b[0].length - a[0].length)[0] || null;
  return { section, sub };
}
/** Стрелка «наружу» инлайновым SVG, а не символом ↗ (телефоны рисуют символ эмодзи-картинкой; решение Тёмы «без эмодзи»). */
export const ARROW = '<svg class="arrow" width="0.78em" height="0.78em" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.5 12.5 12.5 3.5M5.5 3.5h7v7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
/** Шапка админки: логотип-ссылка, разделы (текущий подчёркнут), ссылка на сайт, второй строкой — подразделы текущего раздела.
 *  На телефоне «на сайт» остаётся в строке логотипа, обе строки меню переносятся ниже с высотой под палец (44px). */
export function header(current = "/admin/") {
  const { section, sub } = sectionOf(current);
  const nav = SECTIONS.map((s) => `<a href="${s.href}"${s === section ? ' class="cur" aria-current="page"' : ""}>${s.name}</a>`).join("");
  const subNav = section.sub ? `<nav class="sub" aria-label="Подразделы">${section.sub.map(([href, name]) => `<a href="${href}"${sub && href === sub[0] ? ' class="cur" aria-current="page"' : ""}>${name}</a>`).join("")}</nav>` : "";
  return `<header class="top"><a class="brand" href="/admin/">да это Тёма · админка</a><nav aria-label="Разделы админки">${nav}</nav><a class="site" href="/">на сайт ${ARROW}</a>${subNav}</header>`;
}

/** Шапка публичной доски агентов (daetotyoma.com/dashboard): без админского меню, с форматами и ссылкой на сайт. */

export const CSS = `
:root{--cream:#F6F1E9;--ink:#1C1517;--red:#C8202A;--muted:#5E524D;--body:#2B2325;--slot:#EAE2D5;--white:#fff;--good:#2E7D4F}
*{box-sizing:border-box}body{margin:0;background:var(--cream);color:var(--body);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header.top{display:flex;flex-wrap:wrap;align-items:center;gap:6px 18px;padding:14px 16px;border-bottom:2px solid var(--ink);background:var(--white)}
header.top .brand{font-weight:800;color:var(--ink);text-decoration:none;margin-right:10px}header.top nav{display:flex;flex-wrap:wrap;gap:4px 14px}header.top .site{margin-left:auto}
header.top nav a{color:var(--body);text-decoration:none;font-weight:700;padding:4px 0;border-bottom:2px solid transparent}header.top nav a.cur{color:var(--red);border-color:var(--red)}header.top nav a:hover{color:var(--red)}
header.top nav.sub{flex-basis:100%;order:3;gap:4px 14px;margin-top:2px;padding-top:6px;border-top:1px solid var(--slot)}header.top nav.sub a{font-weight:600;font-size:14px;color:var(--muted)}header.top nav.sub a.cur{color:var(--red)}
main{max-width:1180px;margin:0 auto;padding:24px 16px 60px}h1{font-size:28px;margin:0 0 6px;color:var(--ink)}h2{font-size:18px;margin:26px 0 10px;color:var(--ink)}h2.first,.card h2:first-child{margin-top:0}
a{color:var(--red)}.muted{color:var(--muted);font-size:13px}.card{background:var(--white);border:1px solid var(--slot);padding:16px 18px;margin:14px 0}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:7px 8px;border-bottom:1px solid var(--slot);text-align:left;vertical-align:top}
th{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
form.row{display:grid;gap:10px;grid-template-columns:2fr 1fr 1.4fr auto;align-items:end}form.row label{display:grid;gap:4px;font-size:13px;color:var(--muted)}
input,select{font:inherit;padding:8px 10px;border:2px solid var(--ink);background:var(--white);color:var(--ink);min-width:0;width:100%}
button{font:inherit;font-weight:800;letter-spacing:.06em;text-transform:uppercase;font-size:13px;padding:10px 16px;border:0;background:var(--ink);color:#fff;cursor:pointer}button:hover{background:var(--red)}
button.light{background:transparent;color:var(--red);padding:2px 0;letter-spacing:0;text-transform:none;font-weight:700}
code{background:var(--slot);padding:1px 6px;font-size:13px}pre{white-space:pre-wrap;word-break:break-all;background:var(--slot);padding:10px 12px;font-size:12px;margin:8px 0}
.short{font-weight:700;color:var(--ink);white-space:nowrap}.msg{border:2px solid var(--red);padding:10px 14px;font-weight:700;margin:12px 0;color:var(--ink);background:var(--white)}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}.kpi b{display:block;font-size:28px;color:var(--ink);line-height:1.1}.kpi>span{display:block;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.kpi small{color:var(--muted)}.up{color:var(--good)}.down{color:var(--red)}
.chart{width:100%;height:auto;display:block}.chart.line path{fill:none;stroke:var(--red);stroke-width:2}.chart.line circle{fill:var(--red)}.bar{fill:var(--red)}.tick{font-size:11px;fill:var(--muted)}.val{font-size:11px;fill:var(--ink);font-weight:700}
.bars{width:100%;height:140px;display:block}.spark{width:100%;height:90px;display:block}.spark path{fill:none;stroke:var(--red);stroke-width:2}.spark .ref{stroke:var(--slot)}
.share td:first-child{min-width:150px}.share .fill{width:32%}.share .fill span{display:block;height:8px;border-radius:4px;background:var(--red);margin-top:7px}
.thumb img{width:96px;height:54px;object-fit:cover;display:block}.tag{font-size:11px;border:1px solid var(--slot);padding:0 5px}.scroll{overflow-x:auto}
.ret{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}.ret p{margin:0 0 6px;font-size:13px}.err{font-size:13px;color:var(--muted)}
.nets{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}.net h3{margin:0 0 4px;font-size:18px;color:var(--ink)}.net .actions{display:flex;gap:12px;align-items:center;margin-top:10px;flex-wrap:wrap}
ol.top{padding-left:1.4em;margin:0}ol.top li{margin:4px 0}
.periods{display:flex;gap:8px 10px;flex-wrap:wrap;align-items:center;margin:10px 0 4px}.periods a{font-weight:700;text-decoration:none;padding:4px 10px;border:2px solid var(--ink);color:var(--ink);font-size:13px}.periods a.cur{background:var(--ink);color:#fff}.periods a:hover{border-color:var(--red);color:var(--red)}.periods a.cur:hover{background:var(--red);color:#fff}
.cols{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(300px,1fr))}.cols .card{margin:0}
.heat{table-layout:fixed;font-size:11px}.heat th{padding:2px;font-size:10px;letter-spacing:0;text-transform:none;text-align:center}.heat th:first-child{width:2.2em;text-align:left}.heat td{height:16px;padding:0;border:1px solid var(--white);background:transparent}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
table.clicks{font-size:13px}table.clicks td{line-height:1.4}
h1,.wrap,.share th:first-child,.share td:first-child{overflow-wrap:anywhere}@media(max-width:520px){.share td:first-child{min-width:90px}.share .fill{width:18%}}.bar.none{fill:var(--slot)}summary{cursor:pointer;font-weight:700;color:var(--ink)}
.arrow{display:inline-block;vertical-align:-0.02em}
.scroll{position:relative}form.act{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.chart-m{display:none}.m-only{display:none}
.pager{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center;margin:12px 0 0;font-size:13px;color:var(--muted)}.pager a{font-weight:700;text-decoration:none;padding:6px 10px;border:2px solid var(--ink);color:var(--ink);font-size:13px}.pager a:hover{border-color:var(--red);color:var(--red)}.pager b{color:var(--ink)}
.note{padding:12px 16px}.note.reply{margin-left:22px}.note-head{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;font-size:13px}.note-text{margin:8px 0 0;overflow-wrap:anywhere}
.vote{display:inline}.vote button,.note .act button{min-height:0;padding:0 4px;font-size:14px}.score{min-width:2.2em;text-align:center;color:var(--good)}.score.neg{color:var(--red)}.chip{font-size:11px;border:1px solid var(--slot);padding:0 5px}a.chip{color:inherit;text-decoration:none}a.chip:hover{border-color:var(--red);color:var(--red)}.note.st-open{border-left:4px solid var(--ink)}.note.st-doing{border-left:4px solid #B26A00}.note.st-done{border-left:4px solid #1F5FA8}.note.st-approved{border-left:4px solid var(--good)}.note.st-rejected{border-left:4px solid var(--red)}.stt-doing{color:#B26A00}.stt-done{color:#1F5FA8}.stt-approved{color:var(--good)}.stt-rejected{color:var(--red)}.note.archived{border-left:4px solid var(--slot);background:var(--cream)}.note.archived .note-text{color:var(--muted)}.arch{font-style:italic}.arch-form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}.arch-form select,.arch-form input{min-height:0;padding:4px 6px;font-size:14px}.arch-form input{flex:1 1 160px;min-width:0}
.filters{display:flex;flex-wrap:wrap;gap:6px 12px;margin:10px 0;font-size:14px}.filters a{text-decoration:none;font-weight:700}.filters a.cur{color:var(--ink);border-bottom:2px solid var(--red)}
.write label{display:grid;gap:4px;font-size:13px;color:var(--muted);margin:8px 0}.write .row{display:grid;gap:10px;grid-template-columns:2fr 1fr 1.4fr}.note .act form{display:inline}.help pre{font-size:12px;word-break:break-word}
textarea{font:inherit;padding:8px 10px;border:2px solid var(--ink);background:var(--white);color:var(--ink);width:100%;min-width:0;resize:vertical}
.chip.human{background:#E7F2EA;color:#2E7D4F;border-color:#2E7D4F}.chip.agent{background:#EEE9E1;color:var(--muted)}
.tasks{list-style:none;margin:0 0 10px;padding:0}.tasks .task b,.tasks .task .muted,.note-text,.role .note-text{overflow-wrap:anywhere}.tasks .task{padding:8px 0;border-bottom:1px solid var(--slot)}.tasks .task:last-child{border-bottom:0}.tasks .task.stale b{color:var(--red)}
.team-owner h3,.team-timeline h3{margin:14px 0 4px;font-size:15px}.team-staff .role .note-text{margin:6px 0}.plan-form{flex-wrap:wrap;gap:8px}.plan-form label{display:flex;flex-direction:column;font-size:12px;color:var(--muted)}.plan-form input,.plan-form select{min-width:0}
.task-fields{margin:8px 0}.task-fields summary{cursor:pointer;color:var(--muted)}
@media(max-width:760px){form.row{grid-template-columns:1fr}.write .row{grid-template-columns:1fr}.plan-form label{flex-basis:100%}}
@media(max-width:600px){
header.top{gap:2px 12px;padding:6px 16px}header.top .brand{margin-right:0;padding:8px 0}header.top .site{order:1;padding:8px 0}
header.top nav{order:2;flex-basis:100%;gap:0 2px;margin:0 -8px}header.top nav a{display:inline-flex;align-items:center;min-height:44px;padding:8px}header.top nav.sub{order:3;margin-top:0;padding-top:0;border-top:0}
main{padding:18px 16px 48px}h1{font-size:26px}.card{padding:14px}
.grid:has(>.kpi){grid-template-columns:1fr 1fr;gap:10px}.kpi b{font-size:24px}.kpi>span{font-size:11px;letter-spacing:.04em}.kpi small{display:block;font-size:12px;line-height:1.35;margin-top:2px}
input,select,textarea{font-size:16px}button{padding:12px 16px}button.light{padding:8px 0;min-height:36px}.periods a{padding:9px 12px}.vote button,.note .act button{min-height:0;padding:4px 6px}.note.reply{margin-left:10px}
form.act button,form.row button{width:100%}form.act span{flex-basis:100%}
th,td{padding:7px 6px}th.num{white-space:normal}.m-hide{display:none}.m-only{display:block}.scroll.wide td.wrap{min-width:200px}
.chart-d{display:none}.chart-m{display:block}
.scroll.wide::before{content:"таблица листается вбок →";display:block;font-size:12px;color:var(--muted);margin:0 0 6px}
.nets .actions a{padding:10px 0}.thumb img{width:64px;height:36px}
}`;

const HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'; base-uri 'none'" };
/** CSP для статических страниц админки из сборки (их отдаёт роутер через ASSETS): скрипт фильтров внешним файлом, картинки
 *  с любых https (обложки роликов живут на CDN сетей), стили инлайном из shell(). */
export const STATIC_ADMIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** Целый документ (строка): заголовок, тело main, текущий раздел, сообщение (?msg=…); chrome — admin (меню админки) или board
 *  (публичная доска агентов: своя шапка без разделов админки); head — дополнительные теги в <head> (например, ссылка на Atom). */
export function shell({ title, body, current = "/admin/", msg = "", chrome = "admin", head = "" }) {
  const suffix = "админка daetotyoma.com";
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} — ${suffix}</title>${head}<style>${CSS}</style></head>
<body>${header(current)}<main>${msg ? `<p class="msg">${esc(msg)}</p>` : ""}${body}</main></body></html>`;
}
/** Страница админки как ответ функции. */
export function page(title, body, opts = {}) {
  return new Response(shell({ title, body, ...opts }), { status: opts.status || 200, headers: HEADERS });
}
/**
 * Форма со своей страницы? Fetch Metadata (Sec-Fetch-Site) — главный признак: same-origin или none (адрес набран руками).
 * Origin — лишь запасной признак для браузеров без Sec-Fetch-*: при Referrer-Policy: no-referrer браузеры по спецификации Fetch
 * шлют Origin: null даже на свою же форму (23.11.2026 так «Обновить» отвечало голым словом «origin»), поэтому у страниц админки
 * политика same-origin. Возвращает null, если форму можно принять, иначе причину словами.
 */
export function foreignForm(request, url) {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none" ? null : `форма пришла с другого сайта (Sec-Fetch-Site: ${site})`;
  const origin = request.headers.get("origin");
  if (!origin || origin === url.origin) return null;
  return `форма пришла с другого адреса (Origin: ${origin}, ожидался ${url.origin})`;
}
export const redirect = (to) => new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
export const back = (section, msg) => redirect(`${section}?msg=${encodeURIComponent(msg)}`);
export const text = (body, status = 200, headers = {}) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers } });

// ---------- пароль ----------

export const safeEqual = (a, b) => {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
};
export function authorized(env, request) {
  if (!env.DASHBOARD_PASSWORD) return false;
  const m = (request.headers.get("authorization") || "").match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!m) return false;
  try {
    const raw = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    const given = new TextDecoder().decode(raw.slice(raw.indexOf(58) + 1)); // всё после первого «:» — пароль, имя любое
    return safeEqual(given, env.DASHBOARD_PASSWORD);
  } catch { return false; }
}
// Перебор пароля: после FAIL_LIMIT неверных попыток с одного IP — 429 на LOCK_SECONDS. Счётчик — в KV, если к проекту Pages
// привязано пространство ADMIN_KV (глобально), иначе в кэше Cloudflare этого дата-центра (без настройки, но счётчик свой у
// каждого дата-центра). Считаются только запросы с заголовком Authorization: первый ответ 401 браузеру попыткой не является.
const FAIL_LIMIT = 10, LOCK_SECONDS = 3600;
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
const cacheKey = (ip) => new Request(`https://admin-throttle.invalid/${encodeURIComponent(ip)}`);
async function readFails(env, ip) {
  if (env.ADMIN_KV) return (await env.ADMIN_KV.get(`auth:${ip}`, "json")) || { n: 0, until: 0 };
  const hit = await caches.default.match(cacheKey(ip)).catch(() => null);
  return hit ? await hit.json().catch(() => ({ n: 0, until: 0 })) : { n: 0, until: 0 };
}
async function writeFails(env, ip, rec) {
  if (env.ADMIN_KV) return env.ADMIN_KV.put(`auth:${ip}`, JSON.stringify(rec), { expirationTtl: LOCK_SECONDS });
  await caches.default.put(cacheKey(ip), new Response(JSON.stringify(rec), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${LOCK_SECONDS}` } })).catch(() => {});
}
/** Общий ограничитель перебора для любой схемы входа (пароль админки, токены MCP в functions/mcp.js): check() → есть ли доступ,
 *  deny() → ответ при отказе. null — можно работать; иначе готовый ответ (отказ или 429). Счётчик неверных попыток один на IP. */
export async function throttle(env, request, check, deny, attempted = () => !!request.headers.get("authorization")) {
  const ip = clientIp(request);
  const rec = await readFails(env, ip);
  if (rec.until > Date.now()) return text("Слишком много неверных попыток, попробуйте через час", 429, { "Retry-After": String(LOCK_SECONDS) });
  if (await check()) return null;
  if (attempted()) {
    rec.n += 1;
    if (rec.n >= FAIL_LIMIT) { rec.until = Date.now() + LOCK_SECONDS * 1000; rec.n = 0; }
    await writeFails(env, ip, rec);
  }
  return deny();
}
/** Пароль админки: null — можно работать; иначе готовый ответ (401 или 429). */
export const gate = (env, request) => throttle(env, request, () => authorized(env, request), () => denied(env));

export const denied = (env) => env.DASHBOARD_PASSWORD
  ? text("Нужен пароль админки (имя пользователя любое)", 401, { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' })
  : text("Пароль админки не задан. Cloudflare → Workers & Pages → проект сайта → Settings → Variables and Secrets → Production: переменная DASHBOARD_PASSWORD (тот же пароль, что у воркеров). Pages применяет переменные только к новому деплою: после добавления нажмите Deployments → последний деплой → Retry deployment (или дождитесь следующей сборки).", 503);

// ---------- воркеры ----------

export const socialUrl = (env) => (env.SOCIAL_URL || "https://social.daetotyoma.com").replace(/\/$/, "");
export const goUrl = (env) => (env.GO_URL || "https://go.daetotyoma.com").replace(/\/$/, "");
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
export const basicAuth = (env) => `Basic ${b64(`admin:${env.DASHBOARD_PASSWORD}`)}`;

/** Почему воркер не ответил как надо — человеческим языком, для сообщений админки. r — результат call(). */
export function workerProblem(r, worker) {
  if (r.status === 401) return `${worker} не принял пароль сайта: секрет DASHBOARD_PASSWORD у этого воркера не задан или отличается от пароля проекта Pages. Cloudflare → Workers & Pages → воркер → Settings → Variables and Secrets → DASHBOARD_PASSWORD (Secret) — то же значение, что у сайта; затем Deploy.`;
  if (r.status === 429) return `${worker} временно не пускает этот адрес после неверных попыток входа (обычно это и есть несовпавший пароль DASHBOARD_PASSWORD). Исправьте секрет и подождите час.`;
  if (r.status === 503) return `${worker}: ${r.data?.error || "не настроен"}`;
  if (r.status === 404) return `${worker} отвечает, но такого пути у него нет: развёрнут старый код, нужен деплой из ветки main.`;
  return `${worker} не ответил (${r.status || r.error || "нет связи"})${r.status ? "" : ": воркер не развёрнут или к нему не подключён домен, см. README рядом с его кодом"}.`;
}
export const GO_NAME = "Сокращатель go.daetotyoma.com (воркер daetotyoma-go)";
export const SOCIAL_NAME = "Воркер фидов social.daetotyoma.com (daetotyoma-social)";

/** Запрос к воркеру под паролем админки; { ok, status, data } — data разобранный JSON или null. */
export async function call(env, url, init = {}) {
  const { timeoutMs = 25_000, ...rest } = init; // долгие команды (синхронизация сети) просят больше
  try {
    const res = await fetch(url, { ...rest, headers: { Authorization: basicAuth(env), ...(rest.headers || {}) }, signal: AbortSignal.timeout(timeoutMs) });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err.message };
  }
}
