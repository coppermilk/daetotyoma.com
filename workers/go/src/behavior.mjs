// Поведение на сайте (решение Тёмы «сколько раз каждый пользователь нажимал на каждую кнопку, сколько времени был на страницах»):
// маячок сайта public/t.js шлёт сюда события — просмотр страницы (view), нажатие на ссылку или кнопку (click) и уход со
// страницы (leave: активное время в миллисекундах и глубина прокрутки в процентах). Без куки и без отпечатка устройства:
// человек — тот же код на сутки, что и у переходов по коротким ссылкам (хеш соли, дня, IP и User-Agent), IP и User-Agent
// целиком не хранятся. Записи, как и переходы, не удаляются. Раздел «Поведение» админки читает GET /api/behavior.
export const BEHAVIOR_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, visitor TEXT, host TEXT, path TEXT, type TEXT NOT NULL, target TEXT, url TEXT, value INTEGER, ref TEXT, country TEXT, device TEXT, os TEXT, browser TEXT, session TEXT)",
  "CREATE INDEX IF NOT EXISTS events_ts ON events (ts)",
  "CREATE INDEX IF NOT EXISTS events_visitor ON events (visitor)",
  "CREATE INDEX IF NOT EXISTS events_session ON events (session)",
];
const TYPES = new Set(["view", "click", "leave"]);
const MAX_EVENTS = 20, MAX_BODY = 8192, MAX_MS = 6 * 3_600_000; // больше шести часов на странице не верим

const clean = (v, n) => (v == null ? null : String(v).replace(/\s+/g, " ").trim().slice(0, n) || null);
const refHostOf = (r) => { try { return r ? new URL(String(r)).hostname.replace(/^www\./, "").slice(0, 80) : null; } catch { return null; } };

/** Хосты, события с которых принимаем: сайт, www и link на домене ссылок; локально — адреса разработки. */
function hostAllowed(env, host) {
  const domain = (env.LINK_DOMAIN || "daetotyoma.com").toLowerCase();
  const site = (env.SITE_URL || "https://daetotyoma.com").replace(/^https?:\/\//, "").replace(/[/:].*$/, "").toLowerCase();
  return host === domain || host === site || host === `www.${domain}` || host === `link.${domain}` || host === "localhost" || host === "127.0.0.1";
}
function corsHeaders(env, request) {
  const origin = request.headers.get("origin") || "";
  let ok = false;
  try { ok = hostAllowed(env, new URL(origin).hostname.toLowerCase()); } catch { ok = false; }
  return { ...(ok ? { "Access-Control-Allow-Origin": origin } : {}), Vary: "Origin", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", "Cache-Control": "no-store" };
}

/**
 * POST /api/events от маячка, без пароля. Тело — JSON (sendBeacon шлёт его как text/plain, без preflight):
 * { h: хост, p: путь, r: referrer, s: код загрузки страницы, e: [{ t: "view"|"click"|"leave", g: подпись, u: адрес, v: число }] }.
 * Ответ 204 сразу, запись — после ответа (ctx.waitUntil). Роботы, чужие хосты и мусор — молча мимо.
 */
export async function handleEvents(request, env, ctx, helpers) {
  const headers = corsHeaders(env, request);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return new Response("method", { status: 405, headers });
  const ua = request.headers.get("user-agent") || "";
  if (!ua || helpers.isBot(ua)) return new Response(null, { status: 204, headers });
  // тело читаем до ответа (после ответа поток запроса закрывается), запись в базу — уже после ответа
  const txt = await request.text().catch(() => "");
  ctx.waitUntil(recordEvents(txt, request, env, helpers, ua).catch(() => {}));
  return new Response(null, { status: 204, headers });
}

async function recordEvents(txt, request, env, helpers, ua) {
  if (!txt || txt.length > MAX_BODY) return;
  let body;
  try { body = JSON.parse(txt); } catch { return; }
  const host = String(body?.h || "").toLowerCase().slice(0, 80);
  if (!hostAllowed(env, host)) return;
  const path = (String(body.p || "/").split("?")[0] || "/").slice(0, 200);
  const session = String(body.s || "").replace(/[^a-z0-9]/gi, "").slice(0, 16) || null;
  const list = Array.isArray(body.e) ? body.e.slice(0, MAX_EVENTS) : [];
  const rows = [];
  for (const e of list) {
    const type = String(e?.t || "");
    if (!TYPES.has(type)) continue;
    const value = Number.isFinite(+e.v) ? Math.round(Math.max(0, Math.min(+e.v, MAX_MS))) : null;
    rows.push({ type, target: clean(e.g, 120), url: clean(e.u, 300), value });
  }
  if (!rows.length) return;
  await helpers.ensureSchema(env);
  const cf = request.cf || {};
  const visitor = await helpers.visitorOf(env, request, ua);
  const ts = new Date().toISOString(), ref = refHostOf(body.r);
  const device = helpers.deviceOf(ua), os = helpers.osOf(ua), browser = helpers.browserOf(ua);
  await env.DB.batch(rows.map((r) => env.DB.prepare(
    "INSERT INTO events (ts, visitor, host, path, type, target, url, value, ref, country, device, os, browser, session) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).bind(ts, visitor, host, path, r.type, r.target, r.url, r.value, ref, cf.country || null, device, os, browser, session)));
}

// ---------- сводка для админки ----------

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pageKey = (r) => `${r.host}${r.path}`.replace(/\/$/, "") || r.host;

/**
 * GET /api/behavior?days=N — итоги, по дням, страницы, кнопки, откуда пришли, страны и устройства, люди.
 * Время на странице — максимум из событий leave одной загрузки (session); среднее и медиана считаются по загрузкам.
 */
export async function behaviorStats(env, days = 30) {
  const since = new Date(Date.now() - Math.min(Math.max(days, 1), 3660) * 86_400_000).toISOString();
  const all = (sql, ...args) => env.DB.prepare(sql).bind(since, ...args).all().then((r) => r.results);
  const totals = await env.DB.prepare("SELECT SUM(type='view') AS views, COUNT(DISTINCT CASE WHEN type='view' THEN visitor END) AS visitors, SUM(type='click') AS clicks, COUNT(DISTINCT CASE WHEN type='view' THEN session END) AS loads FROM events WHERE ts >= ?").bind(since).first();
  // уход со страницы: по загрузке — максимум активного времени и глубины прокрутки
  const leaves = await all("SELECT host, path, session, visitor, MAX(value) AS v, MAX(CAST(target AS INTEGER)) AS scroll FROM events WHERE type='leave' AND ts >= ? AND session IS NOT NULL GROUP BY session");
  const times = leaves.map((l) => l.v).filter((v) => v != null);
  const byPageTime = new Map();
  for (const l of leaves) { const k = pageKey(l); const o = byPageTime.get(k) || { times: [], scroll: [] }; if (l.v != null) o.times.push(l.v); if (l.scroll != null) o.scroll.push(l.scroll); byPageTime.set(k, o); }
  const pagesRaw = await all("SELECT host, path, COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors FROM events WHERE type='view' AND ts >= ? GROUP BY host, path ORDER BY views DESC LIMIT 60");
  const clicksByPage = new Map((await all("SELECT host, path, COUNT(*) AS n FROM events WHERE type='click' AND ts >= ? GROUP BY host, path")).map((r) => [pageKey(r), r.n]));
  const pages = pagesRaw.map((p) => {
    const k = pageKey(p), t = byPageTime.get(k) || { times: [], scroll: [] };
    return { page: k, views: p.views, visitors: p.visitors, clicks: clicksByPage.get(k) || 0, avg_ms: avg(t.times), median_ms: median(t.times), measured: t.times.length, scroll50: t.scroll.length ? t.scroll.filter((s) => s >= 50).length / t.scroll.length : null };
  });
  const pageVisitors = new Map(pagesRaw.map((p) => [pageKey(p), p.visitors]));
  const buttons = (await all("SELECT host, path, COALESCE(target, '') AS target, url, COUNT(*) AS clicks, COUNT(DISTINCT visitor) AS visitors FROM events WHERE type='click' AND ts >= ? GROUP BY host, path, target, url ORDER BY clicks DESC LIMIT 120"))
    .map((b) => { const k = pageKey(b); return { page: k, target: b.target, url: b.url, clicks: b.clicks, visitors: b.visitors, per_visitor: b.visitors ? b.clicks / b.visitors : null, share: pageVisitors.get(k) ? b.visitors / pageVisitors.get(k) : null }; });
  const by_day = (await all("SELECT date(ts, '+1 hour') AS d, SUM(type='view') AS n, COUNT(DISTINCT CASE WHEN type='view' THEN visitor END) AS u FROM events WHERE ts >= ? GROUP BY d ORDER BY d")).map((r) => ({ d: r.d, n: r.n, u: r.u }));
  const group = (col, limit = 12) => all(`SELECT ${col} AS key, COUNT(*) AS n, COUNT(DISTINCT visitor) AS u FROM events WHERE type='view' AND ts >= ? AND ${col} IS NOT NULL GROUP BY key ORDER BY n DESC LIMIT ${limit}`);
  const timeByVisitor = new Map();
  for (const l of leaves) if (l.visitor && l.v != null) timeByVisitor.set(l.visitor, (timeByVisitor.get(l.visitor) || 0) + l.v);
  const people = (await all("SELECT visitor, MIN(ts) AS first, MAX(ts) AS last, SUM(type='view') AS views, SUM(type='click') AS clicks, COUNT(DISTINCT host || path) AS pages, MAX(country) AS country, MAX(device) AS device, MAX(browser) AS browser, MAX(ref) AS ref FROM events WHERE ts >= ? AND visitor IS NOT NULL GROUP BY visitor ORDER BY last DESC LIMIT 200"))
    .map((p) => ({ ...p, time_ms: timeByVisitor.get(p.visitor) || 0 }));
  return {
    days, since,
    totals: { views: totals?.views || 0, visitors: totals?.visitors || 0, clicks: totals?.clicks || 0, loads: totals?.loads || 0, measured: times.length, avg_ms: avg(times), median_ms: median(times), scroll50: leaves.length ? leaves.filter((l) => l.scroll != null && l.scroll >= 50).length / leaves.filter((l) => l.scroll != null).length || 0 : null },
    by_day, pages, buttons, by_ref: await group("ref"), by_country: await group("country"), by_device: await group("device"), by_browser: await group("browser"), people,
  };
}

/** GET /api/behavior/visitor/<код> — все события человека (код живёт сутки), по порядку, с группировкой по загрузкам страниц. */
export async function visitorEvents(env, code) {
  const rows = (await env.DB.prepare("SELECT ts, host, path, type, target, url, value, ref, country, device, os, browser, session FROM events WHERE visitor = ? ORDER BY ts, id LIMIT 1000").bind(code).all()).results;
  const sessions = [];
  const byId = new Map();
  for (const r of rows) {
    const key = r.session || `${r.ts}|${r.path}`;
    let s = byId.get(key);
    if (!s) { s = { session: r.session, page: pageKey(r), started: r.ts, ended: r.ts, ref: r.ref, time_ms: null, scroll: null, clicks: [] }; byId.set(key, s); sessions.push(s); }
    s.ended = r.ts;
    if (r.type === "leave") { if (r.value != null) s.time_ms = Math.max(s.time_ms || 0, r.value); const sc = Number(r.target); if (Number.isFinite(sc)) s.scroll = Math.max(s.scroll || 0, sc); }
    if (r.type === "click") s.clicks.push({ ts: r.ts, target: r.target, url: r.url });
  }
  const first = rows[0] || {};
  return { visitor: code, events: rows.length, country: first.country || null, device: first.device || null, os: first.os || null, browser: first.browser || null, first: first.ts || null, last: rows[rows.length - 1]?.ts || null, sessions };
}
