// go.daetotyoma.com — короткие ссылки со статистикой переходов для постов Тёмы (см. README.md рядом).
//
// Переход: GET /<имя> → 302 на адрес из базы. Ответ уходит сразу, запись о переходе пишется уже после него (waitUntil),
// так что человек задержки не замечает. Что сохраняем о переходе: время, страну, регион и город (их определяет Cloudflare),
// откуда пришли (хост referrer и приложение: TikTok, Instagram, Telegram, YouTube…), тип устройства и ОС, язык браузера,
// пометку «бот» для превью-ботов мессенджеров и поисковиков. IP-адрес, User-Agent целиком и куки не сохраняем.
// Админка /_admin — под паролем DASHBOARD_PASSWORD (тот же, что у social.daetotyoma.com): создать ссылку, посмотреть
// переходы по дням, странам, источникам, устройствам и часам, выгрузить CSV. API для ботов — /api/links с токеном API_TOKEN.

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BOT_RE = /bot\b|bot\/|crawler|spider|preview|facebookexternalhit|facebookcatalog|telegrambot|whatsapp|twitterbot|discordbot|slackbot|skypeuripreview|bytespider|yandexbot|googlebot|adsbot|bingbot|duckduckbot|applebot|curl\/|wget\/|python|java\/|okhttp|node-fetch|go-http-client|headlesschrome|lighthouse|pingdom|uptimerobot/i;
const RETENTION_DAYS = 400; // записи о переходах старше удаляются (cron в wrangler.toml); так и написано в /privacy/ сайта
const RESERVED = new Set(["api", "_admin", "robots.txt", "favicon.ico"]);
const RECENT = 50;          // последних переходов на странице ссылки
const SAMPLE = 5000;        // сколько переходов разбирать для таблиц на странице ссылки
const DAYS = 30;            // график по дням
const TZ = "Europe/Vienna";

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS links (slug TEXT PRIMARY KEY, url TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS clicks (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, slug TEXT NOT NULL, country TEXT, region TEXT, city TEXT, referrer TEXT, app TEXT, device TEXT, os TEXT, lang TEXT, bot INTEGER NOT NULL DEFAULT 0)",
  "CREATE INDEX IF NOT EXISTS clicks_slug_ts ON clicks (slug, ts)",
  "CREATE INDEX IF NOT EXISTS clicks_ts ON clicks (ts)",
  "CREATE TABLE IF NOT EXISTS auth_fail (ip TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0)",
];
let schemaReady = null;
const ensureSchema = (env) => (schemaReady ??= env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((err) => { schemaReady = null; throw err; }));

const siteUrl = (env) => (env.SITE_URL || "https://daetotyoma.com").replace(/\/$/, "");
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmtN = (n) => new Intl.NumberFormat("ru-RU").format(n ?? 0);
const when = (iso, opts = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) =>
  iso ? new Intl.DateTimeFormat("ru-RU", { ...opts, timeZone: TZ }).format(new Date(iso)) : "—";
const hourIn = (iso) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: TZ }).format(new Date(iso)));
const dayIn = (iso) => { const p = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: TZ }).formatToParts(new Date(iso)); const g = (t) => p.find((x) => x.type === t).value; return `${g("year")}-${g("month")}-${g("day")}`; };
let regionNames = null;
try { regionNames = new Intl.DisplayNames(["ru"], { type: "region" }); } catch { regionNames = null; }
const countryName = (code) => { if (!code) return "неизвестно"; try { return regionNames?.of(code) || code; } catch { return code; } };
const APP_NAMES = { tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook", telegram: "Telegram", youtube: "YouTube", pinterest: "Pinterest", x: "X (Twitter)", vk: "VK", web: "другие сайты", direct: "напрямую (без referrer)" };
const DEVICE_NAMES = { phone: "телефон", tablet: "планшет", desktop: "компьютер" };

const text = (body, status = 200, headers = {}) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers } });
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data, null, 1), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
const PAGE_HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'" };

// Перебор пароля и токена: после FAIL_LIMIT неверных попыток с одного IP — отказ 429 на LOCK_SECONDS (счётчик в D1).
// Считаются только запросы с заголовком Authorization: первый ответ 401 браузеру (без заголовка) попыткой не является.
const FAIL_LIMIT = 10, LOCK_SECONDS = 3600;
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
async function gate(env, request, check) {
  const ip = clientIp(request), now = Date.now();
  const rec = (await env.DB.prepare("SELECT n, until FROM auth_fail WHERE ip = ?").bind(ip).first()) || { n: 0, until: 0 };
  if (rec.until > now) return { locked: true };
  if (check(env, request)) return { ok: true };
  if (request.headers.get("authorization")) {
    let n = rec.n + 1, until = 0;
    if (n >= FAIL_LIMIT) { until = now + LOCK_SECONDS * 1000; n = 0; }
    await env.DB.prepare("INSERT INTO auth_fail (ip, n, until, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(ip) DO UPDATE SET n = ?2, until = ?3, at = ?4").bind(ip, n, until, now).run();
  }
  return { ok: false };
}
const tooMany = () => json({ error: "too many attempts" }, 429, { "Retry-After": String(LOCK_SECONDS) });

// ---------- переходы ----------

const linkCache = new Map(); // slug → { url, at }: на минуту, чтобы не ходить в базу на каждый переход
async function getLink(env, slug) {
  const hit = linkCache.get(slug);
  if (hit && Date.now() - hit.at < 60_000) return hit.url;
  const row = await env.DB.prepare("SELECT url FROM links WHERE slug = ?").bind(slug).first();
  const url = row?.url || null;
  linkCache.set(slug, { url, at: Date.now() });
  return url;
}

function sourceApp(ua, refHost) {
  if (/musical_ly|bytedancewebview|tiktok/i.test(ua) || /(^|\.)tiktok\.com$/.test(refHost)) return "tiktok";
  if (/instagram/i.test(ua) || /(^|\.)instagram\.com$/.test(refHost)) return "instagram";
  if (/fban|fbav|fb_iab/i.test(ua) || /(^|\.)facebook\.com$/.test(refHost)) return "facebook";
  if (/^t\.me$|(^|\.)telegram\.(org|me)$/.test(refHost) || /telegram/i.test(ua)) return "telegram";
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(refHost)) return "youtube";
  if (/(^|\.)pinterest\./.test(refHost)) return "pinterest";
  if (/(^|\.)(twitter|x)\.com$|^t\.co$/.test(refHost)) return "x";
  if (/(^|\.)vk\.(com|ru)$/.test(refHost)) return "vk";
  return refHost ? "web" : "direct";
}

async function logClick(env, request, slug) {
  const ua = request.headers.get("user-agent") || "";
  let refHost = "";
  try { const ref = request.headers.get("referer"); if (ref) refHost = new URL(ref).hostname.replace(/^www\./, ""); } catch { refHost = ""; }
  const cf = request.cf || {};
  const device = /ipad|tablet/i.test(ua) ? "tablet" : /mobi|iphone|android/i.test(ua) ? "phone" : "desktop";
  const os = /iphone|ipad|ipod/i.test(ua) ? "iOS" : /android/i.test(ua) ? "Android" : /windows/i.test(ua) ? "Windows" : /mac os/i.test(ua) ? "macOS" : /linux/i.test(ua) ? "Linux" : "другое";
  const lang = (request.headers.get("accept-language") || "").split(",")[0].trim().slice(0, 12) || null;
  await env.DB.prepare("INSERT INTO clicks (ts, slug, country, region, city, referrer, app, device, os, lang, bot) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(new Date().toISOString(), slug, cf.country || null, cf.region || null, cf.city || null, refHost || null, sourceApp(ua, refHost), device, os, lang, BOT_RE.test(ua) ? 1 : 0)
    .run();
}

async function redirect(request, env, ctx, slug) {
  await ensureSchema(env);
  const target = await getLink(env, slug);
  if (!target) return notFound(env);
  const to = new URL(target);
  for (const [k, v] of new URL(request.url).searchParams) to.searchParams.append(k, v); // ?utm… из короткой ссылки — дальше
  ctx.waitUntil(logClick(env, request, slug).catch(() => {}));
  return new Response(null, { status: 302, headers: { Location: to.href, "Cache-Control": "no-store, private", "X-Robots-Tag": "noindex" } });
}

const notFound = (env) => new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ссылки нет</title>
<style>body{font-family:system-ui,sans-serif;background:#F6F1E9;color:#1C1517;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}a{color:#C8202A}</style>
<body><div><p>Такой короткой ссылки нет.</p><p><a href="${esc(siteUrl(env))}/">На сайт «Да это Тёма»</a></p></div></body></html>`, { status: 404, headers: PAGE_HEADERS });

// ---------- админка ----------

function authorized(env, request) {
  if (!env.DASHBOARD_PASSWORD) return false;
  const m = (request.headers.get("authorization") || "").match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!m) return false;
  let given;
  try {
    const raw = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    given = raw.slice(raw.indexOf(58) + 1); // всё после первого «:» — пароль, имя любое
  } catch { return false; }
  const want = new TextEncoder().encode(env.DASHBOARD_PASSWORD);
  let diff = given.length ^ want.length;
  for (let i = 0; i < Math.max(given.length, want.length); i++) diff |= (given[i] || 0) ^ (want[i] || 0);
  return diff === 0;
}
const denied = (env) => env.DASHBOARD_PASSWORD
  ? text("Нужен пароль", 401, { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' })
  : text("Задайте секрет DASHBOARD_PASSWORD в настройках воркера", 503);

const CSS = `
:root{--cream:#F6F1E9;--ink:#1C1517;--red:#C8202A;--muted:#5E524D;--body:#2B2325;--slot:#EAE2D5;--white:#fff}
*{box-sizing:border-box}body{margin:0;background:var(--cream);color:var(--body);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:28px 16px 60px}h1{font-size:28px;margin:0 0 6px;color:var(--ink)}h2{font-size:18px;margin:28px 0 10px;color:var(--ink)}
a{color:var(--red)}.muted{color:var(--muted);font-size:13px}.card{background:var(--white);border:1px solid var(--slot);padding:16px 18px;margin:14px 0}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:7px 8px;border-bottom:1px solid var(--slot);text-align:left;vertical-align:top}
th{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
form.new{display:grid;gap:10px;grid-template-columns:2fr 1fr 1.4fr auto;align-items:end}form.new label{display:grid;gap:4px;font-size:13px;color:var(--muted)}
input{font:inherit;padding:8px 10px;border:2px solid var(--ink);background:var(--white);min-width:0;width:100%}
button{font:inherit;font-weight:800;letter-spacing:.06em;text-transform:uppercase;font-size:13px;padding:10px 16px;border:0;background:var(--ink);color:#fff;cursor:pointer}button:hover{background:var(--red)}
button.light{background:transparent;color:var(--red);padding:2px 0;letter-spacing:0;text-transform:none;font-weight:700}
code{background:var(--slot);padding:1px 6px;font-size:13px}pre{white-space:pre-wrap;word-break:break-all;background:var(--slot);padding:10px 12px;font-size:12px;margin:8px 0}.short{font-weight:700;color:var(--ink);white-space:nowrap}.msg{border:2px solid var(--red);padding:10px 14px;font-weight:700;margin:12px 0;color:var(--ink)}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}.kpi b{display:block;font-size:30px;color:var(--ink);line-height:1.1}.kpi span{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.chart{width:100%;height:auto;display:block}.bar{fill:var(--red)}.tick{font-size:11px;fill:var(--muted)}.val{font-size:11px;fill:var(--ink);font-weight:700}
@media(max-width:760px){form.new{grid-template-columns:1fr}}`;

const shell = (title, body, env) => new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} — ссылки daetotyoma.com</title><style>${CSS}</style>
<body><main><p class="muted"><a href="/_admin">Все ссылки</a> · <a href="${esc(siteUrl(env))}/admin/">Дашборд сайта</a></p>${body}</main></body></html>`, { headers: PAGE_HEADERS });

const slugOf = (s) => String(s || "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
const randomSlug = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const safeEqual = (a, b) => {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
};

// API для ботов (/api/links): заголовок Authorization: Bearer <API_TOKEN> — отдельный секрет, не пароль админки; пароль тоже подходит
function apiAuthorized(env, request) {
  const m = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (m && env.API_TOKEN && safeEqual(m[1].trim(), env.API_TOKEN)) return true;
  return authorized(env, request);
}

/** Создать или обновить ссылку. Без имени: если на этот адрес ссылка уже есть, вернётся она (reuse: false — завести новую). */
async function createLink(env, input) {
  let target;
  try {
    target = new URL(String(input.url || "").trim());
    if (!/^https?:$/.test(target.protocol)) throw new Error("protocol");
  } catch {
    return { error: "Нужен адрес вида https://…" };
  }
  let slug = slugOf(input.slug);
  if (slug && (!SLUG_RE.test(slug) || RESERVED.has(slug))) return { error: "Имя — латиница, цифры и дефис, до 40 знаков (api и _admin заняты)" };
  const note = String(input.note || "").trim().slice(0, 120);
  if (!slug && input.reuse !== false) {
    const same = await env.DB.prepare("SELECT slug, note, created_at FROM links WHERE url = ? ORDER BY created_at DESC LIMIT 1").bind(target.href).first();
    if (same) return { slug: same.slug, url: target.href, note: same.note, created_at: same.created_at, existing: true };
  }
  if (!slug) {
    do slug = randomSlug();
    while (await env.DB.prepare("SELECT 1 FROM links WHERE slug = ?").bind(slug).first());
  }
  const exists = await env.DB.prepare("SELECT created_at FROM links WHERE slug = ?").bind(slug).first();
  const created_at = exists?.created_at || new Date().toISOString();
  if (exists) await env.DB.prepare("UPDATE links SET url = ?, note = ? WHERE slug = ?").bind(target.href, note, slug).run();
  else await env.DB.prepare("INSERT INTO links (slug, url, note, created_at) VALUES (?,?,?,?)").bind(slug, target.href, note, created_at).run();
  linkCache.delete(slug);
  return { slug, url: target.href, note, created_at, updated: !!exists };
}

const LINK_ROWS_SQL = `SELECT l.slug, l.url, l.note, l.created_at,
      (SELECT COUNT(*) FROM clicks c WHERE c.slug = l.slug AND c.bot = 0) AS clicks,
      (SELECT COUNT(*) FROM clicks c WHERE c.slug = l.slug AND c.bot = 0 AND c.ts >= ?1) AS week,
      (SELECT COUNT(*) FROM clicks c WHERE c.slug = l.slug AND c.bot = 1) AS bots,
      (SELECT MAX(ts) FROM clicks c WHERE c.slug = l.slug AND c.bot = 0) AS last
    FROM links l ORDER BY l.created_at DESC`;
const linkRows = async (env) => (await env.DB.prepare(LINK_ROWS_SQL).bind(new Date(Date.now() - 7 * 86_400_000).toISOString()).all()).results;

/** Сводка по ссылке для API: итоги, по дням (UTC, 30 дней), источники, страны, устройства. */
async function linkSummary(env, slug) {
  const link = await env.DB.prepare("SELECT * FROM links WHERE slug = ?").bind(slug).first();
  if (!link) return null;
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const [totals, byDay, byApp, byCountry, byDevice] = await Promise.all([
    env.DB.prepare("SELECT SUM(bot = 0) AS clicks, SUM(bot = 1) AS bots, MIN(ts) AS first, MAX(ts) AS last FROM clicks WHERE slug = ?").bind(slug).first(),
    env.DB.prepare("SELECT substr(ts, 1, 10) AS day, COUNT(*) AS n FROM clicks WHERE slug = ? AND bot = 0 AND ts >= ? GROUP BY day ORDER BY day").bind(slug, since).all(),
    env.DB.prepare("SELECT app, COUNT(*) AS n FROM clicks WHERE slug = ? AND bot = 0 GROUP BY app ORDER BY n DESC").bind(slug).all(),
    env.DB.prepare("SELECT country, COUNT(*) AS n FROM clicks WHERE slug = ? AND bot = 0 GROUP BY country ORDER BY n DESC LIMIT 10").bind(slug).all(),
    env.DB.prepare("SELECT device, COUNT(*) AS n FROM clicks WHERE slug = ? AND bot = 0 GROUP BY device ORDER BY n DESC").bind(slug).all(),
  ]);
  return { ...link, clicks: totals.clicks || 0, bots: totals.bots || 0, first: totals.first, last: totals.last, by_day: byDay.results, by_app: byApp.results, by_country: byCountry.results, by_device: byDevice.results };
}

async function api(request, env, url) {
  await ensureSchema(env);
  const g = await gate(env, request, apiAuthorized);
  if (g.locked) return tooMany();
  if (!g.ok) return json({ error: "unauthorized" }, 401);
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "links", имя?]
  if (parts[1] !== "links") return json({ error: "not found" }, 404);
  const slug = parts[2] ? slugOf(parts[2]) : null;
  const short = (s) => `${url.origin}/${s}`;
  if (request.method === "POST" && !slug) {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return json({ error: "Нужен JSON: {\"url\": \"https://…\", \"slug\"?: \"имя\", \"note\"?: \"заметка\", \"reuse\"?: false}" }, 400);
    const r = await createLink(env, body);
    if (r.error) return json({ error: r.error }, 400);
    return json({ short: short(r.slug), ...r }, r.existing || r.updated ? 200 : 201);
  }
  if (request.method === "GET" && !slug) return json({ generated_at: new Date().toISOString(), links: (await linkRows(env)).map((r) => ({ short: short(r.slug), ...r })) });
  if (request.method === "GET" && slug) {
    const summary = await linkSummary(env, slug);
    return summary ? json({ short: short(slug), ...summary }) : json({ error: "not found" }, 404);
  }
  if (request.method === "DELETE" && slug) {
    const existed = await env.DB.prepare("SELECT 1 FROM links WHERE slug = ?").bind(slug).first();
    if (!existed) return json({ error: "not found" }, 404);
    await env.DB.batch([env.DB.prepare("DELETE FROM links WHERE slug = ?").bind(slug), env.DB.prepare("DELETE FROM clicks WHERE slug = ?").bind(slug)]);
    linkCache.delete(slug);
    return json({ deleted: slug });
  }
  return json({ error: "method" }, 405);
}

async function listPage(env, request, url) {
  const host = url.host;
  const now = Date.now();
  const today = dayIn(new Date(now).toISOString());
  const rows = await linkRows(env);
  // «сегодня» по Вене считаем отдельно: граница суток не совпадает с UTC
  const todayRows = (await env.DB.prepare("SELECT slug, ts FROM clicks WHERE bot = 0 AND ts >= ?").bind(new Date(now - 2 * 86_400_000).toISOString()).all()).results;
  const todayBy = {};
  for (const r of todayRows) if (dayIn(r.ts) === today) todayBy[r.slug] = (todayBy[r.slug] || 0) + 1;
  const msg = url.searchParams.get("msg");
  const table = rows.length
    ? `<table><tr><th>Короткая ссылка</th><th>Куда ведёт</th><th>Заметка</th><th class="num">Сегодня</th><th class="num">7 дней</th><th class="num">Всего</th><th class="num">Боты</th><th>Последний переход</th><th></th></tr>
${rows.map((r) => `<tr><td><a class="short" href="/_admin/links/${esc(r.slug)}">${esc(host)}/${esc(r.slug)}</a></td><td><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</a></td><td>${esc(r.note)}</td><td class="num">${fmtN(todayBy[r.slug] || 0)}</td><td class="num">${fmtN(r.week)}</td><td class="num"><b>${fmtN(r.clicks)}</b></td><td class="num muted">${fmtN(r.bots)}</td><td class="muted">${when(r.last)}</td><td><form method="post" action="/_admin/links/${esc(r.slug)}/delete"><button class="light" type="submit">удалить</button></form></td></tr>`).join("\n")}</table>`
    : '<p class="muted">Пока ни одной ссылки — создайте первую выше.</p>';
  return shell("Ссылки", `<h1>Короткие ссылки</h1>
<p class="muted">Переход мгновенный: человек получает редирект сразу, запись о переходе пишется после. Для каждого поста и каждой сети — своя ссылка: так видно, откуда идут люди (из Telegram referrer обычно не приходит, поэтому помогает отдельная ссылка).</p>
${msg ? `<p class="msg">${esc(msg)}</p>` : ""}
<div class="card"><form class="new" method="post" action="/_admin/links">
<label>Куда ведёт (адрес)<input name="url" type="url" required placeholder="https://www.tiktok.com/@da_eto_tyoma/video/…"></label>
<label>Короткое имя (необязательно)<input name="slug" pattern="[a-zA-Z0-9][a-zA-Z0-9-]{0,39}" placeholder="snape-tg"></label>
<label>Заметка<input name="note" maxlength="120" placeholder="Telegram, скетч про Снейпа, 20.11"></label>
<button type="submit">Создать</button></form>
<p class="muted">Имя — латиница, цифры и дефис; без имени придумается случайное. Параметры ?utm_… у короткой ссылки передаются дальше.</p></div>
<div class="card">${table}</div>
<p class="muted">Выгрузки: <a href="/_admin/export.csv">все переходы CSV</a> · <a href="/_admin/stats.json">итоги JSON</a>. Боты — превью-роботы мессенджеров и поисковиков, в переходы не считаются.</p>
<div class="card"><h2 style="margin-top:0">API для ботов</h2><p class="muted">Создать ссылку одним запросом (токен — секрет воркера API_TOKEN):</p>
<pre>curl -X POST ${esc(url.origin)}/api/links -H "Authorization: Bearer ТОКЕН" -H "Content-Type: application/json" -d '{"url":"https://www.tiktok.com/@da_eto_tyoma/video/…","slug":"snape-tt","note":"TikTok, Снейп"}'</pre>
<p class="muted">Ответ — JSON с полем <code>short</code>. Без <code>slug</code> имя придумается само; если ссылка на этот адрес уже есть, вернётся она (<code>"reuse": false</code> — завести новую). Ещё: <code>GET /api/links</code> — все ссылки с переходами, <code>GET /api/links/имя</code> — сводка, <code>DELETE /api/links/имя</code>. Подробно, по главам: <a href="${esc(siteUrl(env))}/developers/">страница для разработчиков</a>.</p></div>`, env);
}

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

const topTable = (rows, nameOf, total, label) => rows.length
  ? `<table><tr><th>${esc(label)}</th><th class="num">Переходов</th><th class="num">Доля</th></tr>${rows.map(([k, n]) => `<tr><td>${esc(nameOf(k))}</td><td class="num">${fmtN(n)}</td><td class="num muted">${total ? Math.round((100 * n) / total) : 0}%</td></tr>`).join("")}</table>`
  : '<p class="muted">нет данных</p>';
const count = (list, key) => Object.entries(list.reduce((m, r) => { const k = key(r) ?? "—"; m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);

async function linkPage(env, url, slug) {
  const link = await env.DB.prepare("SELECT * FROM links WHERE slug = ?").bind(slug).first();
  if (!link) return shell("Нет ссылки", `<h1>Такой ссылки нет</h1>`, env);
  const totals = await env.DB.prepare("SELECT SUM(bot = 0) AS humans, SUM(bot = 1) AS bots, MIN(ts) AS first, MAX(ts) AS last FROM clicks WHERE slug = ?").bind(slug).first();
  const sample = (await env.DB.prepare("SELECT ts, country, region, city, referrer, app, device, os, lang, bot FROM clicks WHERE slug = ? ORDER BY ts DESC LIMIT ?").bind(slug, SAMPLE).all()).results;
  const humans = sample.filter((r) => !r.bot);
  const byDay = {};
  for (const r of humans) { const d = dayIn(r.ts); byDay[d] = (byDay[d] || 0) + 1; }
  const days = [];
  for (let i = DAYS - 1; i >= 0; i--) { const d = dayIn(new Date(Date.now() - i * 86_400_000).toISOString()); days.push({ d, n: byDay[d] || 0, tick: d.slice(8, 10) + "." + d.slice(5, 7) }); }
  const hours = Array.from({ length: 24 }, (_, h) => ({ h, n: 0, tick: String(h) }));
  for (const r of humans) hours[hourIn(r.ts)].n++;
  const n = humans.length;
  const recent = sample.slice(0, RECENT);
  return shell(`${url.host}/${slug}`, `<h1>${esc(url.host)}/${esc(slug)}</h1>
<p>Ведёт на <a href="${esc(link.url)}" target="_blank" rel="noopener">${esc(link.url)}</a>${link.note ? ` · ${esc(link.note)}` : ""} · создана ${when(link.created_at)} · <a href="/_admin/links/${esc(slug)}.csv">переходы CSV</a></p>
<div class="grid">
<div class="card kpi"><span>Переходов людей</span><b>${fmtN(totals.humans)}</b></div>
<div class="card kpi"><span>Превью-ботов</span><b>${fmtN(totals.bots)}</b></div>
<div class="card kpi"><span>Первый переход</span><b style="font-size:18px">${when(totals.first)}</b></div>
<div class="card kpi"><span>Последний переход</span><b style="font-size:18px">${when(totals.last)}</b></div>
</div>
<h2>По дням, последние ${DAYS} (время Вены)</h2><div class="card">${bars(days, (d) => d.d)}</div>
<h2>По часам суток (Вена)</h2><div class="card">${bars(hours, (d) => `${d.h}:00`, 760, 24)}</div>
<div class="grid">
<div class="card"><h2 style="margin-top:0">Откуда пришли</h2>${topTable(count(humans, (r) => r.app), (k) => APP_NAMES[k] || k, n, "Источник")}</div>
<div class="card"><h2 style="margin-top:0">Страны</h2>${topTable(count(humans, (r) => r.country).slice(0, 12), countryName, n, "Страна")}</div>
<div class="card"><h2 style="margin-top:0">Города</h2>${topTable(count(humans, (r) => (r.city ? `${r.city}${r.country ? ", " + r.country : ""}` : null)).slice(0, 12), (k) => k, n, "Город")}</div>
<div class="card"><h2 style="margin-top:0">Устройства и ОС</h2>${topTable(count(humans, (r) => `${DEVICE_NAMES[r.device] || r.device} · ${r.os}`), (k) => k, n, "Устройство")}</div>
<div class="card"><h2 style="margin-top:0">Сайты-источники</h2>${topTable(count(humans.filter((r) => r.referrer), (r) => r.referrer).slice(0, 12), (k) => k, n, "Хост")}</div>
<div class="card"><h2 style="margin-top:0">Языки браузера</h2>${topTable(count(humans, (r) => r.lang).slice(0, 10), (k) => k, n, "Язык")}</div>
</div>
<h2>Последние переходы</h2><div class="card">${recent.length ? `<table><tr><th>Когда (Вена)</th><th>Откуда</th><th>Где</th><th>Устройство</th><th>Язык</th></tr>${recent.map((r) => `<tr${r.bot ? ' class="muted"' : ""}><td>${when(r.ts, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td><td>${r.bot ? "бот · " : ""}${esc(APP_NAMES[r.app] || r.app)}${r.referrer ? ` · ${esc(r.referrer)}` : ""}</td><td>${esc([r.city, r.region, countryName(r.country)].filter(Boolean).join(", "))}</td><td>${esc(DEVICE_NAMES[r.device] || r.device)} · ${esc(r.os)}</td><td>${esc(r.lang || "")}</td></tr>`).join("")}</table>` : '<p class="muted">переходов пока не было</p>'}</div>
<p class="muted">Таблицы считаются по последним ${fmtN(SAMPLE)} переходам, итоги сверху — по всем. Город и регион определяет Cloudflare по адресу сети, точность — примерно до города; IP не сохраняется.</p>`, env);
}

const csvCell = (v) => { const s = v == null ? "" : String(v); return /[";\n,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
async function exportCsv(env, slug) {
  const q = slug ? env.DB.prepare("SELECT * FROM clicks WHERE slug = ? ORDER BY ts").bind(slug) : env.DB.prepare("SELECT * FROM clicks ORDER BY ts");
  const rows = (await q.all()).results;
  const cols = ["ts", "slug", "country", "region", "city", "referrer", "app", "device", "os", "lang", "bot"];
  const body = [cols.join(";"), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(";"))].join("\r\n");
  return new Response("﻿" + body + "\r\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="clicks${slug ? "-" + slug : ""}.csv"`, "Cache-Control": "no-store" } });
}

const statsJson = async (env) => json({ generated_at: new Date().toISOString(), links: await linkRows(env) });

async function admin(request, env, url) {
  await ensureSchema(env);
  const g = await gate(env, request, authorized);
  if (g.locked) return tooMany();
  if (!g.ok) return denied(env);
  const parts = url.pathname.split("/").filter(Boolean); // ["_admin", ...]
  if (request.method === "POST") {
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return json({ error: "cross-site" }, 403);
    const form = await request.formData().catch(() => null);
    const back = (msg) => new Response(null, { status: 303, headers: { Location: `/_admin?msg=${encodeURIComponent(msg)}`, "Cache-Control": "no-store" } });
    if (parts[1] === "links" && parts.length === 2) {
      const r = await createLink(env, { url: form?.get("url"), slug: form?.get("slug"), note: form?.get("note"), reuse: false });
      if (r.error) return back(r.error);
      return back(`${r.updated ? "Обновлена" : "Создана"} ссылка ${url.host}/${r.slug}`);
    }
    if (parts[1] === "links" && parts[3] === "delete") {
      const slug = slugOf(parts[2]);
      await env.DB.batch([env.DB.prepare("DELETE FROM links WHERE slug = ?").bind(slug), env.DB.prepare("DELETE FROM clicks WHERE slug = ?").bind(slug)]);
      linkCache.delete(slug);
      return back(`Удалена ссылка ${url.host}/${slug} вместе с её статистикой`);
    }
    return json({ error: "not found" }, 404);
  }
  if (parts.length === 1) return listPage(env, request, url);
  if (parts[1] === "export.csv") return exportCsv(env, null);
  if (parts[1] === "stats.json") return statsJson(env);
  if (parts[1] === "links" && parts[2]) {
    if (parts[2].endsWith(".csv")) return exportCsv(env, slugOf(parts[2].slice(0, -4)));
    return linkPage(env, url, slugOf(parts[2]));
  }
  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/") return Response.redirect(`${siteUrl(env)}/`, 302);
    if (path === "/robots.txt") return text("User-agent: *\nDisallow: /_admin\n");
    if (path === "/favicon.ico") return new Response(null, { status: 204 });
    if (path === "/_admin" || path.startsWith("/_admin/")) return admin(request, env, url);
    if (path === "/api" || path.startsWith("/api/")) return api(request, env, url);
    if (request.method !== "GET" && request.method !== "HEAD") return text("method", 405);
    const slug = path.slice(1).toLowerCase();
    if (!SLUG_RE.test(slug)) return notFound(env);
    return redirect(request, env, ctx, slug);
  },

  // Раз в сутки: записи о переходах старше RETENTION_DAYS удаляются
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureSchema(env).then(() => env.DB.batch([
      env.DB.prepare("DELETE FROM clicks WHERE ts < ?").bind(new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString()),
      env.DB.prepare("DELETE FROM auth_fail WHERE at < ?").bind(Date.now() - 2 * LOCK_SECONDS * 1000),
    ])));
  },
};
