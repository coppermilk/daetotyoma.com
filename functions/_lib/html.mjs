// Shared pieces of the daetotyoma.com/admin (Cloudflare Pages Functions, see functions/admin/[[path]].js):
// the page shell with sections, escaping, date and number formats, worker calls under the admin password.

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
import { ARROW } from "./arrow.mjs";
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
/** Foreign error text without markup: networks send «<code>playlistId</code>», on the page it looked broken. Escaping is separate (esc). */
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
// One date format in the admin: «08.12.2026» and «08.12.2026, 17:07», Vienna time. Do not invent a page's own format.
/** @type {Intl.DateTimeFormatOptions} */
export const DAY = { day: "2-digit", month: "2-digit", year: "numeric" };
export const whenDay = (iso) => when(iso, DAY);
/** The word for a count (without the number): plural(5, "ролик", "ролика", "роликов") → «роликов». One helper for the whole admin. */
export const plural = (k, one, few, many) => pluralForm(k, [one, few, many], adminIntl());
export const countryName = (code) => {
  if (!code) return t("shell.unknownCountry");
  try {
    return new Intl.DisplayNames([intlLocale(adminIntl())], { type: "region" }).of(code) || code;
  } catch {
    return code;
  }
};

// Admin sections — the map functions/_lib/nav.mjs: five sections, a page has one section. The header, the phone bottom bar
// (bottomNav) and the style includes (HEAD_ASSETS) are one for everything: functions draw them per request, build pages
// (src/pages/admin/**/*.astro, src/pages/developers.astro) import them from here — the menu and look are the same everywhere.
export { SECTIONS, sectionOf, pageOf, href, HOME } from "./nav.mjs";

// the "outward" arrow lives in a module without imports (arrow.mjs): the MCP App windows import it from there
export { ARROW };
/** The shared style file and shell script (⌘K search, keys, unsaved changes): public/admin/assets/, the address carries a content
 *  version (functions/_lib/assets.gen.mjs is written by scripts/admin-assets.mjs at build) — cached long and never stale after a deploy. */
export const STYLE_LINK = `<link rel="stylesheet" href="/admin/assets/admin.css?v=${ASSETS_V.css}">`;
/** Shell fonts are preloaded: without it the browser learns of them only after parsing the styles and fetches them in a second round
 *  (a measurable delay before load and a text repaint on every page). The version is the same as in url() of @font-face in admin.css
 *  (tests/admin-assets.test.mjs checks): otherwise the file is downloaded twice. */
export const FONT_FILES = ["inter-cyrillic", "inter-latin", "jetbrains-mono-cyrillic", "jetbrains-mono-latin"];
export const FONT_V = "1";
// the four tags are written as one string, with no call at the top level of the module (the MCP App windows once bundled this
// module and kept such calls as side effects; they now take only the arrow, from arrow.mjs)
const preloadFont = '<link rel="preload" as="font" type="font/woff2" href="/admin/assets/';
export const HEAD_ASSETS = `${preloadFont}inter-cyrillic.woff2?v=${FONT_V}" crossorigin>${preloadFont}inter-latin.woff2?v=${FONT_V}" crossorigin>${preloadFont}jetbrains-mono-cyrillic.woff2?v=${FONT_V}" crossorigin>${preloadFont}jetbrains-mono-latin.woff2?v=${FONT_V}" crossorigin>${STYLE_LINK}<script src="/admin/assets/admin.js?v=${ASSETS_V.js}" defer></script>`;
/** The shared head of a page in the language it is drawn in: the phrases of the client scripts first (functions/_lib/client-phrases.mjs),
 *  then HEAD_ASSETS, whose shell script reads them, as do the page's scripts after it (deferred scripts run in order). */
export const headAssets = () => `<script src="${phrasesSrc(adminLocale())}" defer></script>${HEAD_ASSETS}`;
/** Chart gradients — once per page, with the header: bars and sparklines refer to them by fill="url(#g-bar)", the stop colours come
 *  from the shared style file's tokens. */
const CHART_DEFS =
  '<svg class="defs" width="0" height="0" aria-hidden="true" focusable="false"><defs><linearGradient id="g-bar" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient><linearGradient id="g-area-up" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient><linearGradient id="g-area-down" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient><linearGradient id="g-area-flat" x1="0" y1="0" x2="0" y2="1"><stop class="a" offset="0"/><stop class="b" offset="1"/></linearGradient></defs></svg>';
/** «+ Create» in the header: a task, a link, a publication — from anywhere. */
const CREATE = [
  ["team.board", "?new=1#new", "shell.createTask"],
  ["analytics.links", "#new", "shell.createLink"],
  ["content.queue", "#new", "shell.createPost"],
  ["content.plan", "#pile-new", "shell.createCard"],
];
const withQuery = (base, tail) =>
  (tail.startsWith("?") && base.includes("?") ? `${base}&${tail.slice(1)}` : `${base}${tail}`).replace(/&/g, "&amp;");
/** The admin header is one sticky «glass» row: a skip-to-content link, the logo (leads to the first screen), six sections with icons
 *  (data-i — the shared style file draws the icon), search (⌘K; without scripts — a plain form), «+ Create» and the profile menu
 *  (to the site, sign out); the second sticky row holds the pages of the current section. current — a page id from nav.mjs or an
 *  address. Former page names are not written in the menu: search remembers them (was in nav.mjs). On a phone sections go to the
 *  bottom bar (bottomNav). */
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
/** Phone bottom bar (≤600px): Today, Team, Content and «More» — the other sections with pages, the site and sign-out.
 *  Items have icons (data-i), the current one a neon indicator; «More» opens a blurred sheet. */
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

/** CSP of function pages: styles, the shell script and fonts (Inter, JetBrains Mono — /admin/assets/*.woff2) only as files from the same
 *  address (no inline scripts; 'unsafe-inline' for styles is for style attributes: bar width, avatar tone). */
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
/** CSP for static admin pages from the build (the router serves them through ASSETS): the filter script as an external file, images
 *  from any https (video covers live on the networks' CDNs), inline styles from shell(). */
export const STATIC_ADMIN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** A whole document (string): title, body of main, current page (id from nav.mjs or an address), message (?msg=…); head —
 *  extra tags in <head> (the page script). Styles are only the shared file, pages have no embedded CSS. */
export function shell({ title, body, current = HOME, msg = "", head = "", wide = false }) {
  const suffix = t("shell.titleSuffix");
  return `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${esc(title)} — ${suffix}</title>${headAssets()}${head}</head>
<body>${header(current)}<main id="main"${wide ? ' class="wide"' : ""}>${msg ? `<p class="msg" role="status">${esc(msg)}</p>` : ""}${body}</main>${bottomNav(current)}</body></html>`;
}
/** An admin page as a function response. */
export function page(title, body, opts = {}) {
  return new Response(shell({ title, body, ...opts }), {
    status: opts.status || 200,
    headers: opts.headers ? { ...HEADERS, ...opts.headers } : HEADERS,
  });
}
/**
 * A form from our own page? Fetch Metadata (Sec-Fetch-Site) is the main sign: same-origin or none (address typed by hand).
 * Origin is only a fallback for browsers without Sec-Fetch-*: with Referrer-Policy: no-referrer browsers send Origin: null even for
 * one's own form per the Fetch spec (this once made «Refresh» answer with a bare «origin»), so admin pages use the same-origin
 * policy. Returns null if the form can be accepted, otherwise the reason in words.
 */
export function foreignForm(request, url) {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none" ? null : t("shell.formForeignSite", { site });
  const origin = request.headers.get("origin");
  if (!origin || origin === url.origin) return null;
  return t("shell.formForeignOrigin", { origin, expected: url.origin });
}
export const redirect = (to) =>
  new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
// The address may carry an anchor («…/queue/#list»): the message goes before it, otherwise the server would not see it and the anchor would not work.
export const back = (section, msg) => {
  const [path, hash] = String(section).split("#");
  return redirect(`${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}${hash ? `#${hash}` : ""}`);
};
export const text = (body, status = 200, headers = {}) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

// ---------- password ----------

// The comparison, the Basic parser, the limits and the counter step are shared with both workers: shared/auth.mjs.
export { safeEqual };
/** Admin sign-in: password (Basic) or a Google session cookie (functions/_lib/google-login.mjs) — one sign-in for /admin, /admin/api and /oauth. */
export async function authorized(env, request) {
  return passwordMatches(request, env.DASHBOARD_PASSWORD) || !!(await readSession(env, request));
}
// Password brute force: after FAIL_LIMIT wrong attempts from one IP — 429 for LOCK_SECONDS (numbers — shared/auth.mjs). The counter is
// in KV if a namespace is bound to the Pages project (global), otherwise in the Cloudflare cache of this data centre (no setup, but
// each data centre has its own counter). Only requests with an Authorization header count: the first 401 to the browser is not an attempt.
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
const CACHE_FAILS = cacheFailStore("admin-throttle");
const failStore = (env) =>
  env.ADMIN_KV
    ? {
        read: async (ip) => (await env.ADMIN_KV.get(`auth:${ip}`, "json")) || { n: 0, until: 0 },
        write: (ip, rec) => env.ADMIN_KV.put(`auth:${ip}`, JSON.stringify(rec), { expirationTtl: LOCK_SECONDS }),
      }
    : CACHE_FAILS;
/** A shared brute-force limiter for any sign-in scheme (admin password, MCP tokens in functions/mcp.js): check() → whether access is
 *  granted, deny() → the response on refusal. null — go ahead; else a ready response (refusal or 429). One wrong-attempt counter per IP. */
export async function throttle(env, request, check, deny, attempted = () => !!request.headers.get("authorization")) {
  const g = await countedGate(failStore(env), clientIp(request), check, { attempted });
  if (g.locked) return text(t("shell.tooManyAttempts"), 429, { "Retry-After": String(LOCK_SECONDS) });
  return g.ok ? null : deny();
}
/** Admin password: null — go ahead; else a ready response (401 or 429). */
export const gate = (env, request) =>
  throttle(
    env,
    request,
    () => authorized(env, request),
    () => denied(env),
  );

const BASIC = { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' };
/** The section of the Cloudflare dashboard as Cloudflare writes it, for the phrases that show the way to a setting: a
 *  parameter, because a phrase without markup carries no «&». */
export const CF_MENU = "Workers & Pages";
// The browser asks for the password first; «Cancel» shows the response body — it has a Google sign-in button if Google is configured.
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
      : text(t("shell.passwordNeeded"), 401, BASIC)
    : text(t("shell.passwordUnset", { menu: CF_MENU }), 503);

// ---------- workers ----------

// Worker addresses come from shared/site.mjs (data/links.json). SOCIAL_URL and GO_URL in .dev.vars only let the local admin call local workers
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
/** How the site reaches this worker right now: "binding" or "http" (field `transport` of the command versions, «Status»). */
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

/** The body of the go worker's brute-force lock response (tooMany() in workers/go/src/index.mjs). */
export const LOCK_ERROR = "too many attempts";
const D1_ERROR_RE = /\bD1\b|D1_|SQLITE_|exceeded|limit/i;
/** The response is a platform limit, not the lock: 429 without the lock body, or a D1 database error in the response text. */
export const platformLimit = (r) =>
  (r.status === 429 && r.data?.error !== LOCK_ERROR) ||
  (r.status >= 500 && D1_ERROR_RE.test(String(r.data?.error || "")));
/** Why the worker did not answer properly — in human words, for admin messages. r — the result of call(). */
export function workerProblem(r, worker) {
  const why = problemText(r, worker);
  return r?.raw ? why.replace(/\.?$/, (m) => `${rawHint(r)}${m}`) : why;
}
/** Why the worker did not answer properly: [code, condition, phrase] — the first that matches. One list for the error code and the phrase.
 *  @type {Array<[string, (r: any) => boolean, (r: any, worker: string) => string]>} */
const WORKER_PROBLEMS = [
  ["worker_auth", (r) => r.status === 401, (r, worker) => t("worker.auth", { worker, menu: CF_MENU })],
  // The brute-force lock is only a 429 with the go worker's tooMany() body ({ error: "too many attempts" }). Other 429s and database
  // errors are Cloudflare limits (worker requests per day, D1 reads): the password has nothing to do with it, and advising to change it misleads.
  [
    "worker_locked",
    (r) => r.status === 429 && r.data?.error === LOCK_ERROR,
    (r, worker) => t("worker.locked", { worker }),
  ],
  // Code 1015 in the body is a WAF Rate limiting rule: it releases after retry-after seconds, not at 00:00 UTC, and D1 is not involved.
  [
    "worker_rate_limited",
    (r) => r.raw?.code === "1015",
    (r, worker) =>
      r.raw.retryAfter
        ? t("worker.rateLimited", { worker, seconds: r.raw.retryAfter })
        : t("worker.rateLimitedSoon", { worker }),
  ],
  [
    "worker_platform_limit",
    (r) => platformLimit(r),
    (r, worker) =>
      r.data?.error
        ? t("worker.platformLimitError", { worker, status: r.status, error: String(r.data.error).slice(0, 200) })
        : t("worker.platformLimit", { worker, status: r.status }),
  ],
  [
    "worker_crashed",
    (r) => r.status >= 500 && !r.data,
    (r, worker) => t("worker.crashed", { worker, status: r.status, menu: CF_MENU }),
  ],
  [
    "worker_unconfigured",
    (r) => r.status === 503,
    (r, worker) => `${worker}: ${r.data?.error || t("worker.notConfigured")}`,
  ],
  ["worker_stale", (r) => r.status === 404, (r, worker) => t("worker.stale", { worker })],
  [
    "worker_unreachable",
    () => true,
    (r, worker) =>
      r.status
        ? t("worker.unreachableStatus", { worker, status: r.status })
        : t("worker.unreachable", { worker, error: r.error || t("worker.offline") }),
  ],
];
const problemOf = (r) => WORKER_PROBLEMS.find(([, test]) => test(r));
const problemText = (r, worker) => problemOf(r)[2](r, worker);
/** The reason as a code — for a command answer ({ code, params }); the phrase for a human is workerProblem. */
export const workerProblemCode = (r) => problemOf(r || {})[0];
/** Reason codes: the command error dictionary (commands/errors.mjs) knows them too. */
export const WORKER_PROBLEM_CODES = /* @__PURE__ */ WORKER_PROBLEMS.map(([code]) => code);
/** Names read from the catalog each time one is asked for: phraseMap({ done: "status.done" }).done is t("status.done") in the
 *  language of the request, over the names of `base`. For maps other modules import by name: an object of strings would
 *  keep the language of the import. @param {Record<string, string>} keys @param {Record<string, string>} [base] */
export const phraseMap = (keys, base = {}) =>
  /** @type {Record<string, string>} */ (
    Object.defineProperties(
      { ...base },
      Object.fromEntries(Object.entries(keys).map(([k, key]) => [k, { get: () => t(key), enumerable: true }])),
    )
  );
/** A name read from the catalog each time it is turned into text (`${GO_NAME}`, String(GO_NAME)): a string constant would
 *  keep the language of the import, the request chooses its own. */
const phraseText = (key) => ({ toString: () => t(key), valueOf: () => t(key), toJSON: () => t(key) });
/** The workers by name (worker.goName, worker.socialName), for the phrases of workerProblem. */
export const GO_NAME = /* @__PURE__ */ phraseText("worker.goName");
export const SOCIAL_NAME = /* @__PURE__ */ phraseText("worker.socialName");

/** Who answered non-JSON: the go/social worker always answers JSON, so non-JSON is Cloudflare (WAF, limit, platform) or a proxy.
 *  Only safe signs, checked by shape: body type, cf-mitigated, retry-after, Cloudflare error number from the body («error code: 1015»).
 *  Raw HTML, addresses, IPs and cf-ray never get here. */
export function rawInfo(res, body = "") {
  const h = (k) => String(res.headers?.get?.(k) || "").trim();
  const type = (h("content-type").match(/^[\w.+-]+\/[\w.+-]+/) || [""])[0].toLowerCase();
  const mitigated = /^[a-z_-]{1,30}$/i.test(h("cf-mitigated")) ? h("cf-mitigated").toLowerCase() : "";
  const retryAfter = /^\d{1,6}$/.test(h("retry-after")) ? h("retry-after") : "";
  const code = (String(body).match(/error code:?\s*(\d{3,5})\b/i) || [])[1] || "";
  return { type, mitigated, retryAfter, code, empty: !String(body).trim() };
}
/** A tail for the error text in one bracket: «(не JSON, text/html, cf-mitigated: challenge, код 1015)»; empty for a JSON answer. */
export function rawHint(r) {
  const x = r?.raw;
  if (!x || !r.status) return "";
  const parts = [
    t("worker.rawNotJson"),
    x.type || null,
    x.empty ? t("worker.rawEmpty") : null,
    x.mitigated ? `cf-mitigated: ${x.mitigated}` : null,
    x.retryAfter ? t("worker.rawRetryAfter", { seconds: x.retryAfter }) : null,
    x.code ? t("worker.rawCode", { code: x.code }) : null,
  ];
  return ` (${parts.filter(Boolean).join(", ")})`;
}

/** A request to a worker (workerFetch: binding or admin password); { ok, status, data } — data is the parsed JSON or null. */
export async function call(env, url, init = {}) {
  const { timeoutMs = 25_000, ...rest } = init; // long commands (network sync) ask for more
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
