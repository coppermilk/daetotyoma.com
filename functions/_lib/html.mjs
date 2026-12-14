// Общие кусочки админки daetotyoma.com/admin (Cloudflare Pages Functions, см. functions/admin/[[path]].js):
// оболочка страницы с разделами, экранирование, форматы дат и чисел, вызовы воркеров под паролем админки.

import { SOCIAL_URL, GO_URL } from "../../shared/site.mjs";
import { TIME_ZONE, intlLocale, fmtNumber, dateFormat, pluralForm } from "../../shared/i18n.mjs";
import { spoken } from "../../shared/phrases/refusals.mjs";
import { t, adminLocale, adminIntl, htmlLang, inPseudo } from "../../shared/phrases/admin.mjs";
import { markContent } from "../../shared/pseudo.mjs";
import { LOCK_SECONDS, safeEqual, passwordMatches, cacheFailStore, countedGate } from "../../shared/auth.mjs";
import { readSession, googleReady } from "./session.mjs";
import { SECTIONS, sectionOf, href, HOME, BAR } from "./nav.mjs";
import { ASSETS_V } from "./assets.gen.mjs";
import { phrasesSrc } from "./client-phrases.mjs";
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
/** Чужой текст ошибки без разметки: сети присылают «<code>playlistId</code>», на странице это выглядело поломкой. Экранировать — отдельно (esc). */
export const plain = (s) => String(s ?? "").replace(/<\/?[a-z][^>]*>/gi, "");
export const fmtN = (n) => (n == null || n === "" || Number.isNaN(+n) ? "—" : fmtNumber(Math.round(+n), adminIntl()));
export const fmtPct = (x) => (x == null || Number.isNaN(+x) ? "—" : `${(+x).toFixed(1).replace(".", ",")}%`);
export const fmtDur = (s) => {
  if (s == null || Number.isNaN(+s)) return "—";
  const t = Math.round(+s);
  const h = Math.floor(t / 3600),
    m = Math.floor((t % 3600) / 60),
    r = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};
export const TZ = TIME_ZONE;
export const when = (
  iso,
  /** @type {Intl.DateTimeFormatOptions} */
  opts = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" },
) => (iso ? dateFormat({ ...opts, timeZone: TZ }, adminIntl()).format(new Date(iso)) : "—");
// Один формат даты в админке: «08.12.2026» и «08.12.2026, 17:07», время по Вене. Свой формат на странице не заводить.
/** @type {Intl.DateTimeFormatOptions} */
export const DAY = { day: "2-digit", month: "2-digit", year: "numeric" };
export const whenDay = (iso) => when(iso, DAY);
/** The word for a count (without the number): plural(5, "ролик", "ролика", "роликов") → «роликов». One helper for the whole admin. */
export const plural = (k, one, few, many) => pluralForm(k, [one, few, many], adminIntl());
export const countryName = (code) => {
  if (!code) return "неизвестно";
  try {
    return new Intl.DisplayNames([intlLocale(adminIntl())], { type: "region" }).of(code) || code;
  } catch {
    return code;
  }
};

// Разделы админки — карта functions/_lib/nav.mjs: пять разделов, у страницы один раздел. Шапка (header), нижняя панель телефона
// (bottomNav) и подключение стилей (HEAD_ASSETS) одни на всё: функции рисуют их при запросе, страницы сборки
// (src/pages/admin/**/*.astro, src/pages/developers.astro) импортируют их отсюда — меню и вид везде одинаковые.
export { SECTIONS, sectionOf, pageOf, href, HOME } from "./nav.mjs";

/** Стрелка «наружу» инлайновым SVG, а не символом ↗ (телефоны рисуют символ эмодзи-картинкой; решение Тёмы «без эмодзи»). */
export const ARROW =
  '<svg class="arrow" width="0.78em" height="0.78em" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.5 12.5 12.5 3.5M5.5 3.5h7v7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
/** Общий файл стилей и скрипт оболочки (поиск по ⌘K, клавиши, несохранённое): public/admin/assets/, адрес с версией по содержимому
 *  (functions/_lib/assets.gen.mjs пишет scripts/admin-assets.mjs при сборке) — кэшируется надолго и не устаревает после деплоя. */
export const STYLE_LINK = `<link rel="stylesheet" href="/admin/assets/admin.css?v=${ASSETS_V.css}">`;
/** Шрифты оболочки — предзагрузкой: без неё браузер узнаёт о них только после разбора стилей и качает вторым заходом (замер
 *  01.12.2026: «Сегодня» +200 мс до load и перерисовка текста на каждой странице). Номер версии — тот же, что в url() у @font-face
 *  в admin.css (tests/admin-assets.test.mjs сверяет): иначе файл скачается дважды. */
export const FONT_FILES = ["inter-cyrillic", "inter-latin", "jetbrains-mono-cyrillic", "jetbrains-mono-latin"];
export const FONT_V = "1";
// четыре тега записаны строкой, а не через map(): сборщик окон MCP (src/mcp-apps) берёт из этого модуля только ARROW и должен суметь
// выбросить остальное — вызов функции на верхнем уровне он считает побочным эффектом и оставил бы <link> в окне (tests/mcp-apps.test.mjs)
const preloadFont = '<link rel="preload" as="font" type="font/woff2" href="/admin/assets/';
export const HEAD_ASSETS = `${preloadFont}inter-cyrillic.woff2?v=${FONT_V}" crossorigin>${preloadFont}inter-latin.woff2?v=${FONT_V}" crossorigin>${preloadFont}jetbrains-mono-cyrillic.woff2?v=${FONT_V}" crossorigin>${preloadFont}jetbrains-mono-latin.woff2?v=${FONT_V}" crossorigin>${STYLE_LINK}<script src="/admin/assets/admin.js?v=${ASSETS_V.js}" defer></script>`;
/** The shared head of a page in the language it is drawn in: the phrases of the client scripts first (functions/_lib/client-phrases.mjs),
 *  then HEAD_ASSETS, whose shell script reads them, as do the page's scripts after it (deferred scripts run in order). */
export const headAssets = () => `<script src="${phrasesSrc(adminLocale())}" defer></script>${HEAD_ASSETS}`;
/** Градиенты графиков — один раз на страницу, вместе с шапкой: столбики и спарклайны ссылаются на них атрибутом fill="url(#g-bar)",
 *  цвета ступеней задаёт общий файл стилей из токенов. */
const CHART_DEFS =
  '<svg class="defs" width="0" height="0" aria-hidden="true" focusable="false"><defs><linearGradient id="g-bar" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient><linearGradient id="g-area-up" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient><linearGradient id="g-area-down" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient><linearGradient id="g-area-flat" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient></defs></svg>';
/** «+ Создать» в шапке: задача, ссылка, публикация — откуда угодно. */
const CREATE = [
  ["team.board", "?new=1#new", "shell.createTask"],
  ["analytics.links", "#new", "shell.createLink"],
  ["content.queue", "#new", "shell.createPost"],
  ["content.plan", "#pile-new", "shell.createCard"],
];
const withQuery = (base, tail) =>
  (tail.startsWith("?") && base.includes("?") ? `${base}&${tail.slice(1)}` : `${base}${tail}`).replace(/&/g, "&amp;");
/** Шапка админки — одна липкая «стеклянная» строка: ссылка «к содержимому», логотип (ведёт на первый экран), шесть разделов со
 *  значками (data-i — значок рисует общий файл стилей), поиск (⌘K; без скриптов — обычная форма), «+ Создать» и меню профиля
 *  («на сайт», «выйти»); второй липкой строкой — страницы текущего раздела. current — id страницы из nav.mjs или адрес. Прежние
 *  названия страниц в меню не пишутся: их помнит поиск (was в nav.mjs). На телефоне разделы уходят в нижнюю панель (bottomNav). */
export function header(current = HOME) {
  const { section, page } = sectionOf(current);
  const cur = ' class="cur" aria-current="page"';
  const nav = SECTIONS.map(
    (s) => `<a href="${esc(s.pages[0].href)}" data-i="${s.id}"${s === section ? cur : ""}>${s.name}</a>`,
  ).join("");
  const subNav =
    section && section.pages.length > 1
      ? `<nav class="sub" aria-label="${t("shell.sectionPages", { section: section.name })}">${section.pages.map((p) => `<a href="${esc(p.href)}"${p.id === page.id ? cur : ""}>${p.name}</a>`).join("")}</nav>`
      : "";
  const create = `<details class="create"><summary class="btn">${t("shell.create")}</summary><div class="menu">${CREATE.map(([id, tail, key]) => `<a href="${withQuery(href(id), tail)}">${t(key)}</a>`).join("")}</div></details>`;
  const me = `<details class="me"><summary class="btn ghost" data-i="user" aria-label="${t("shell.profile")}"></summary><div class="menu"><a class="site" href="/">${t("shell.toSite")} ${ARROW}</a><form class="out" method="post" action="/admin/auth/logout"><button class="light" type="submit">${t("shell.logout")}</button></form></div></details>`;
  return `<a class="skip" href="#main">${t("shell.skip")}</a>${CHART_DEFS}<header class="top"><a class="brand" href="${HOME}">${t("shell.brandHtml")}<i>_</i></a><nav class="sections" aria-label="${t("shell.sections")}">${nav}</nav><form class="search" role="search" method="get" action="/admin/search/"><label class="sr-only" for="adm-q">${t("shell.searchLabel")}</label><input id="adm-q" type="search" name="q" maxlength="200" autocomplete="off" placeholder="${t("shell.searchPlaceholder")}" aria-keyshortcuts="Meta+K Control+K"><kbd aria-hidden="true">⌘K</kbd></form><a class="search-m" href="/admin/search/" data-i="search" aria-label="${t("shell.search")}"></a>${create}${me}${subNav}</header>`;
}
/** Нижняя панель телефона (≤600px): «Сегодня», «Команда», «Контент» и «Ещё» — остальные разделы со страницами, сайт и выход.
 *  У пунктов значки (data-i), у текущего — неоновый индикатор; «Ещё» открывает лист с размытием. */
export function bottomNav(current = HOME) {
  const { section, page } = sectionOf(current);
  const cur = ' class="cur" aria-current="page"';
  const main = BAR.map((id) => SECTIONS.find((s) => s.id === id)),
    rest = SECTIONS.filter((s) => !BAR.includes(s.id));
  const sheet = rest
    .map(
      (s) =>
        `<b class="h">${s.name}</b>${s.pages.map((p) => `<a href="${esc(p.href)}"${p.id === page?.id ? cur : ""}>${p.name}</a>`).join("")}`,
    )
    .join("");
  return `<nav class="bar" aria-label="${t("shell.bar")}">${main.map((s) => `<a href="${esc(s.pages[0].href)}" data-i="${s.id}"${s === section ? cur : ""}>${s.name}</a>`).join("")}<details${rest.includes(section) ? ' class="cur"' : ""}><summary data-i="more">${t("shell.more")}</summary><div class="sheet">${sheet}<b class="h">${t("shell.other")}</b><a href="/">${t("shell.toSite")} ${ARROW}</a><form method="post" action="/admin/auth/logout"><button class="ghost" type="submit">${t("shell.logout")}</button></form></div></details></nav>`;
}

/** CSP страниц функций: стили, скрипт оболочки и шрифты (Inter, JetBrains Mono — /admin/assets/*.woff2) — только файлами с этого же
 *  адреса (инлайновых скриптов нет; 'unsafe-inline' у стилей — ради атрибутов style: ширина полос, тон аватарки). */
export const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": PAGE_CSP,
};
/** CSP для статических страниц админки из сборки (их отдаёт роутер через ASSETS): скрипт фильтров внешним файлом, картинки
 *  с любых https (обложки роликов живут на CDN сетей), стили инлайном из shell(). */
export const STATIC_ADMIN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** Целый документ (строка): заголовок, тело main, текущая страница (id из nav.mjs или адрес), сообщение (?msg=…); head —
 *  дополнительные теги в <head> (скрипт страницы). Стили — только общий файл, встроенного CSS у страниц нет. */
export function shell({ title, body, current = HOME, msg = "", head = "", wide = false }) {
  const suffix = t("shell.titleSuffix");
  return `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${esc(title)} — ${suffix}</title>${headAssets()}${head}</head>
<body>${header(current)}<main id="main"${wide ? ' class="wide"' : ""}>${msg ? `<p class="msg" role="status">${esc(msg)}</p>` : ""}${body}</main>${bottomNav(current)}</body></html>`;
}
/** Страница админки как ответ функции. */
export function page(title, body, opts = {}) {
  return new Response(shell({ title, body, ...opts }), {
    status: opts.status || 200,
    headers: opts.headers ? { ...HEADERS, ...opts.headers } : HEADERS,
  });
}
/**
 * Форма со своей страницы? Fetch Metadata (Sec-Fetch-Site) — главный признак: same-origin или none (адрес набран руками).
 * Origin — лишь запасной признак для браузеров без Sec-Fetch-*: при Referrer-Policy: no-referrer браузеры по спецификации Fetch
 * шлют Origin: null даже на свою же форму (23.11.2026 так «Обновить» отвечало голым словом «origin»), поэтому у страниц админки
 * политика same-origin. Возвращает null, если форму можно принять, иначе причину словами.
 */
export function foreignForm(request, url) {
  const site = request.headers.get("sec-fetch-site");
  if (site)
    return site === "same-origin" || site === "none" ? null : `форма пришла с другого сайта (Sec-Fetch-Site: ${site})`;
  const origin = request.headers.get("origin");
  if (!origin || origin === url.origin) return null;
  return `форма пришла с другого адреса (Origin: ${origin}, ожидался ${url.origin})`;
}
export const redirect = (to) =>
  new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
// Адрес может нести якорь («…/queue/#list»): сообщение ставится перед ним, иначе сервер его не увидит, а якорь не сработает.
export const back = (section, msg) => {
  const [path, hash] = String(section).split("#");
  return redirect(`${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}${hash ? `#${hash}` : ""}`);
};
export const text = (body, status = 200, headers = {}) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

// ---------- пароль ----------

// The comparison, the Basic parser, the limits and the counter step are shared with both workers: shared/auth.mjs.
export { safeEqual };
/** Вход в админку: пароль (Basic) или cookie сессии Google (functions/_lib/google-login.mjs) — один вход для /admin, /admin/api и /oauth. */
export async function authorized(env, request) {
  return passwordMatches(request, env.DASHBOARD_PASSWORD) || !!(await readSession(env, request));
}
// Перебор пароля: после FAIL_LIMIT неверных попыток с одного IP — 429 на LOCK_SECONDS (числа — shared/auth.mjs). Счётчик — в KV,
// если к проекту Pages привязано пространство (глобально), иначе в кэше Cloudflare этого дата-центра (без настройки, но счётчик
// свой у каждого дата-центра). Считаются только запросы с заголовком Authorization: первый ответ 401 браузеру попыткой не является.
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
const CACHE_FAILS = cacheFailStore("admin-throttle");
const failStore = (env) =>
  env.ADMIN_KV
    ? {
        read: async (ip) => (await env.ADMIN_KV.get(`auth:${ip}`, "json")) || { n: 0, until: 0 },
        write: (ip, rec) => env.ADMIN_KV.put(`auth:${ip}`, JSON.stringify(rec), { expirationTtl: LOCK_SECONDS }),
      }
    : CACHE_FAILS;
/** Общий ограничитель перебора для любой схемы входа (пароль админки, токены MCP в functions/mcp.js): check() → есть ли доступ,
 *  deny() → ответ при отказе. null — можно работать; иначе готовый ответ (отказ или 429). Счётчик неверных попыток один на IP. */
export async function throttle(env, request, check, deny, attempted = () => !!request.headers.get("authorization")) {
  const g = await countedGate(failStore(env), clientIp(request), check, { attempted });
  if (g.locked)
    return text("Слишком много неверных попыток, попробуйте через час", 429, { "Retry-After": String(LOCK_SECONDS) });
  return g.ok ? null : deny();
}
/** Пароль админки: null — можно работать; иначе готовый ответ (401 или 429). */
export const gate = (env, request) =>
  throttle(
    env,
    request,
    () => authorized(env, request),
    () => denied(env),
  );

const BASIC = { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' };
// Браузер сначала спрашивает пароль; «Отмена» показывает тело ответа — там кнопка входа через Google, если он настроен.
const loginPage = () =>
  new Response(
    `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${t("shell.loginTitle")}</title>${STYLE_LINK}</head>
<body><header class="top"><span class="brand">${t("shell.loginBrand")}<i>_</i></span></header><main class="login"><h1>${t("shell.loginHeading")}</h1><p><a class="google" href="/admin/auth/google">${t("shell.loginGoogle")} ${ARROW}</a></p><p class="muted">${t("shell.loginHint")}</p></main></body></html>`,
    { status: 401, headers: { ...HEADERS, ...BASIC } },
  );
export const denied = (env) =>
  env.DASHBOARD_PASSWORD || googleReady(env)
    ? googleReady(env)
      ? loginPage()
      : text("Нужен пароль админки (имя пользователя любое)", 401, BASIC)
    : text(
        "Пароль админки не задан. Cloudflare → Workers & Pages → проект сайта → Settings → Variables and Secrets → Production: переменная DASHBOARD_PASSWORD (тот же пароль, что у воркеров). Pages применяет переменные только к новому деплою: после добавления нажмите Deployments → последний деплой → Retry deployment (или дождитесь следующей сборки).",
        503,
      );

// ---------- воркеры ----------

// Адреса воркеров — из shared/site.mjs (data/links.json). SOCIAL_URL и GO_URL в .dev.vars — только чтобы локальная админка ходила в локальные воркеры
export const socialUrl = (env) => (env?.SOCIAL_URL || SOCIAL_URL).replace(/\/$/, "");
export const goUrl = (env) => (env?.GO_URL || GO_URL).replace(/\/$/, "");
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const basicAuth = (env) => `Basic ${b64(`admin:${env.DASHBOARD_PASSWORD}`)}`;

/** The service binding for this address, if the project has one: GO_API for the worker go, SOCIAL_API for the worker social. */
function bindingFor(env, target) {
  if (env?.WORKER_TRANSPORT === "http") return null; // rollback switch: back to the public address and the password
  if (target.startsWith(`${goUrl(env)}/`)) return env?.GO_API?.fetch ? env.GO_API : null;
  if (target.startsWith(`${socialUrl(env)}/`)) return env?.SOCIAL_API?.fetch ? env.SOCIAL_API : null;
  return null;
}
/** How the site reaches this worker right now: "binding" or "http" (field `transport` of the command versions, «Состояние»). */
export const workerTransport = (env, base) => (bindingFor(env, `${base}/`) ? "binding" : "http");

/**
 * The one door from the site to its workers. With a service binding (entrypoint Internal of the worker) the request
 * never leaves Cloudflare and carries no password; without one — local development, or a project where the bindings
 * are not set up yet — it goes to the public address with the password, as it always did. This is the only place in
 * the Pages functions where the password is put into an outgoing request.
 */
export function workerFetch(env, url, init = {}) {
  const target = String(url);
  const binding = bindingFor(env, target);
  if (binding) return binding.fetch(target, init);
  return fetch(target, { ...init, headers: { Authorization: basicAuth(env), ...(init.headers || {}) } });
}

/** Тело ответа замка перебора у воркера go (tooMany() в workers/go/src/index.mjs). */
export const LOCK_ERROR = "too many attempts";
const D1_ERROR_RE = /\bD1\b|D1_|SQLITE_|exceeded|limit/i;
/** Ответ — лимит платформы, а не замок: 429 без тела замка или ошибка базы D1 в тексте ответа. */
export const platformLimit = (r) =>
  (r.status === 429 && r.data?.error !== LOCK_ERROR) ||
  (r.status >= 500 && D1_ERROR_RE.test(String(r.data?.error || "")));
/** Почему воркер не ответил как надо — человеческим языком, для сообщений админки. r — результат call(). */
export function workerProblem(r, worker) {
  const why = problemText(r, worker);
  return r?.raw ? why.replace(/\.?$/, (m) => `${rawHint(r)}${m}`) : why;
}
/** Почему воркер не ответил как надо: [код, условие, фраза] — первое подошедшее. Один список на код ошибки и на фразу.
 *  @type {Array<[string, (r: any) => boolean, (r: any, worker: string) => string]>} */
const WORKER_PROBLEMS = [
  [
    "worker_auth",
    (r) => r.status === 401,
    (r, worker) =>
      `${worker} не принял пароль сайта: секрет DASHBOARD_PASSWORD у этого воркера не задан или отличается от пароля проекта Pages. Cloudflare → Workers & Pages → воркер → Settings → Variables and Secrets → DASHBOARD_PASSWORD (Secret) — то же значение, что у сайта; затем Deploy.`,
  ],
  // Замок перебора — только 429 с телом tooMany() воркера go ({ error: "too many attempts" }). Остальное 429 и ошибки базы — лимиты
  // Cloudflare (запросы воркера за сутки, чтение D1): пароль тут ни при чём, и советовать его менять — уводить не туда (#262, #266).
  [
    "worker_locked",
    (r) => r.status === 429 && r.data?.error === LOCK_ERROR,
    (r, worker) =>
      `${worker} временно не пускает этот адрес после неверных попыток входа (обычно это и есть несовпавший пароль DASHBOARD_PASSWORD). Исправьте секрет и подождите час.`,
  ],
  // Код 1015 в теле — правило WAF Rate limiting: отпускает через retry-after секунд, а не в 00:00 UTC, и D1 тут ни при чём (#315).
  [
    "worker_rate_limited",
    (r) => r.raw?.code === "1015",
    (r, worker) =>
      `${worker}: ответило правило Rate limiting Cloudflare (код 1015), это не пароль — повтор через ${r.raw.retryAfter ? `${r.raw.retryAfter} с` : "несколько секунд"}; пароль и секреты не трогать.`,
  ],
  [
    "worker_platform_limit",
    (r) => platformLimit(r),
    (r, worker) =>
      `${worker}: упёрлись в лимит Cloudflare (запросы или чтение D1), это не пароль — ответ ${r.status}${r.data?.error ? `: ${String(r.data.error).slice(0, 200)}` : ""}. Лимит сбрасывается в 00:00 UTC; пароль и секреты не трогать.`,
  ],
  [
    "worker_crashed",
    (r) => r.status >= 500 && !r.data,
    (r, worker) =>
      `${worker} упал с ошибкой ${r.status}: обычно это сбой базы D1, в том числе исчерпанный лимит чтения, — это не пароль. Журнал — Cloudflare → Workers & Pages → воркер → Logs.`,
  ],
  ["worker_unconfigured", (r) => r.status === 503, (r, worker) => `${worker}: ${r.data?.error || "не настроен"}`],
  [
    "worker_stale",
    (r) => r.status === 404,
    (r, worker) => `${worker} отвечает, но такого пути у него нет: развёрнут старый код, нужен деплой из ветки main.`,
  ],
  [
    "worker_unreachable",
    () => true,
    (r, worker) =>
      `${worker} не ответил (${r.status || r.error || "нет связи"})${r.status ? "" : ": воркер не развёрнут или к нему не подключён домен, см. README рядом с его кодом"}.`,
  ],
];
const problemOf = (r) => WORKER_PROBLEMS.find(([, test]) => test(r));
const problemText = (r, worker) => problemOf(r)[2](r, worker);
/** Причина кодом — для ответа команды ({ code, params }); фраза для человека — workerProblem. */
export const workerProblemCode = (r) => problemOf(r || {})[0];
/** Коды причин: их же знает словарь ошибок команд (commands/errors.mjs). */
export const WORKER_PROBLEM_CODES = WORKER_PROBLEMS.map(([code]) => code);
export const GO_NAME = "Сокращатель go.daetotyoma.com (воркер daetotyoma-go)";
export const SOCIAL_NAME = "Воркер фидов social.daetotyoma.com (daetotyoma-social)";

/** Кто ответил не-JSON (#285): воркер go/social всегда отвечает JSON, значит, не JSON — это Cloudflare (WAF, лимит, платформа) или прокси.
 *  Только безопасные приметы, проверенные по форме: тип тела, cf-mitigated, retry-after, номер ошибки Cloudflare из тела («error code: 1015»).
 *  Сырой HTML, адреса, IP и cf-ray сюда не попадают. */
export function rawInfo(res, body = "") {
  const h = (k) => String(res.headers?.get?.(k) || "").trim();
  const type = (h("content-type").match(/^[\w.+-]+\/[\w.+-]+/) || [""])[0].toLowerCase();
  const mitigated = /^[a-z_-]{1,30}$/i.test(h("cf-mitigated")) ? h("cf-mitigated").toLowerCase() : "";
  const retryAfter = /^\d{1,6}$/.test(h("retry-after")) ? h("retry-after") : "";
  const code = (String(body).match(/error code:?\s*(\d{3,5})\b/i) || [])[1] || "";
  return { type, mitigated, retryAfter, code, empty: !String(body).trim() };
}
/** Хвост к тексту ошибки одной скобкой: «(не JSON, text/html, cf-mitigated: challenge, код 1015)»; у JSON-ответа — пусто. */
export function rawHint(r) {
  const x = r?.raw;
  if (!x || !r.status) return "";
  const parts = [
    "не JSON",
    x.type || null,
    x.empty ? "тело пустое" : null,
    x.mitigated ? `cf-mitigated: ${x.mitigated}` : null,
    x.retryAfter ? `retry-after: ${x.retryAfter} с` : null,
    x.code ? `код ${x.code}` : null,
  ];
  return ` (${parts.filter(Boolean).join(", ")})`;
}

/** Запрос к воркеру (workerFetch: привязка или пароль админки); { ok, status, data } — data разобранный JSON или null. */
export async function call(env, url, init = {}) {
  const { timeoutMs = 25_000, ...rest } = init; // долгие команды (синхронизация сети) просят больше
  try {
    const res = await workerFetch(env, url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.text().catch(() => "");
    let data = null;
    try {
      data = JSON.parse(body);
    } catch {
      data = null;
    }
    // a worker refuses with a code and parameters; the phrase is put in here, at the edge (shared/phrases/refusals.mjs), in
    // the language of the request; on a pseudo-locale page what the worker sent is content and is marked as such
    return data === null
      ? { ok: res.ok, status: res.status, data, raw: rawInfo(res, body) }
      : { ok: res.ok, status: res.status, data: spoken(inPseudo() ? markContent(data) : data, adminLocale()) };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err.message };
  }
}
