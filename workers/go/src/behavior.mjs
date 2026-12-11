// Поведение на сайте (решение Тёмы «сколько раз каждый пользователь нажимал на каждую кнопку, сколько времени был на страницах»):
// маячок сайта public/t.js шлёт сюда события — просмотр страницы (view), нажатие на ссылку или кнопку (click), уход со
// страницы (leave: активное время в миллисекундах и глубина прокрутки в процентах) и досмотр ролика в плеере (play: рубеж
// 0/25/50/75/100 %). Без куки и без отпечатка устройства: человек — тот же код на сутки, что и у переходов по коротким ссылкам
// (хеш соли, дня, IP и User-Agent), IP и User-Agent целиком не хранятся. Записи, как и переходы, хранятся 48 месяцев, затем
// сворачиваются в суммы по дням (retention.mjs): итоги, «по дням» и страницы долгих периодов складывают сырые строки и суммы.
// Раздел «Поведение» админки читает GET /api/behavior (через реестр команд сайта).
import { SITE_URL, LINK_DOMAIN } from "../../../shared/site.mjs";
import { overRate } from "./rate.mjs";
import { eventDaysSince } from "./retention.mjs";
import { hostingNet } from "./hosting.mjs";
import { postPlacement } from "./postlinks.mjs";

export const BEHAVIOR_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, visitor TEXT, host TEXT, path TEXT, type TEXT NOT NULL, target TEXT, url TEXT, value INTEGER, ref TEXT, country TEXT, device TEXT, os TEXT, browser TEXT, session TEXT, campaign TEXT, app TEXT, city TEXT, region TEXT, tz TEXT, lang TEXT, screen TEXT)",
  "CREATE INDEX IF NOT EXISTS events_ts ON events (ts)",
  "CREATE INDEX IF NOT EXISTS events_visitor ON events (visitor)",
  "CREATE INDEX IF NOT EXISTS events_session ON events (session)",
];
// База, созданная до этих колонок, дополняется ALTER (как CLICK_EXTRA у переходов)
export const BEHAVIOR_EXTRA = [
  "campaign TEXT",
  "app TEXT",
  "city TEXT",
  "region TEXT",
  "tz TEXT",
  "lang TEXT",
  "screen TEXT",
  "bot INTEGER",
  "own INTEGER",
];
const TYPES = new Set(["view", "click", "leave", "play"]);
/** Адрес события-цели «бриф отправлен»: форму на сайте шлёт маячок (public/t.js) после ответа «принято» от /api/brief. */
export const BRIEF_SENT = "brief:sent";
const MAX_EVENTS = 20,
  MAX_BODY = 8192,
  MAX_MS = 6 * 3_600_000; // больше шести часов на странице не верим
const VISIT_GAP = 30 * 60_000; // пауза, после которой начинается новый визит
const MAX_ROWS = 60_000; // предел строк просмотров для расчёта визитов за окно

const clean = (v, n) => (v == null ? null : String(v).replace(/\s+/g, " ").trim().slice(0, n) || null);
const refHostOf = (r) => {
  try {
    return r ? new URL(String(r)).hostname.replace(/^www\./, "").slice(0, 80) : null;
  } catch {
    return null;
  }
};

/** Хосты, события с которых принимаем: сайт, www и link на домене ссылок; адреса разработки — только при DEV=1 (.dev.vars). */
export function hostAllowed(env, host) {
  const domain = LINK_DOMAIN;
  const site = SITE_URL.replace(/^https?:\/\//, "")
    .replace(/[/:].*$/, "")
    .toLowerCase();
  if (host === domain || host === site || host === `www.${domain}` || host === `link.${domain}`) return true;
  return String(env.DEV || "") === "1" && (host === "localhost" || host === "127.0.0.1");
}
export const originAllowed = (env, request) => {
  try {
    return hostAllowed(env, new URL(request.headers.get("origin") || "").hostname.toLowerCase());
  } catch {
    return false;
  }
};
/** Тело не больше max байт: по Content-Length до чтения, а поток — по счётчику, чтобы не буферизовать мегабайты. */
export async function readLimited(request, max) {
  if (Number(request.headers.get("content-length") || 0) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(all);
}
export function corsHeaders(env, request) {
  const origin = request.headers.get("origin") || "";
  let ok = false;
  try {
    ok = hostAllowed(env, new URL(origin).hostname.toLowerCase());
  } catch {
    ok = false;
  }
  return {
    ...(ok ? { "Access-Control-Allow-Origin": origin } : {}),
    Vary: "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
  };
}

/**
 * POST /api/events от маячка, без пароля. Тело — JSON (sendBeacon шлёт его как text/plain, без preflight):
 * { h: хост, p: путь, r: referrer, s: код загрузки страницы, q: хвост адреса (?s=…, utm_…), sc: экран «390x844@3»,
 *   e: [{ t: "view"|"click"|"leave"|"play", g: подпись, u: адрес, v: число }] }.
 * Ответ 204 сразу, запись — после ответа (ctx.waitUntil). Роботы, чужие хосты и мусор — молча мимо.
 * Защита без пароля: Origin — только страницы сайта (sendBeacon и fetch его шлют всегда), тело не больше 8 КБ ещё до чтения,
 * не больше 60 запросов в минуту с адреса (иначе скрипт за минуты выжег бы суточную квоту записей D1, и переходы по ссылкам
 * перестали бы писаться). Отказ всегда выглядит как 204: подбирать нечего.
 */
export async function handleEvents(request, env, ctx, helpers) {
  const headers = corsHeaders(env, request);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return new Response("method", { status: 405, headers });
  const ua = request.headers.get("user-agent") || "";
  if (!ua || helpers.isBot(ua, request.headers.get("accept-language")) || !originAllowed(env, request))
    return new Response(null, { status: 204, headers });
  if (await overRate(request, "events")) return new Response(null, { status: 204, headers });
  // тело читаем до ответа (после ответа поток запроса закрывается), запись в базу — уже после ответа
  const txt = await readLimited(request, MAX_BODY).catch(() => null);
  if (txt)
    ctx.waitUntil(
      recordEvents(txt, request, env, helpers, ua).catch((err) =>
        console.warn("events: не записаны:", err?.message || err),
      ),
    );
  return new Response(null, { status: 204, headers });
}

async function recordEvents(txt, request, env, helpers, ua) {
  if (!txt || txt.length > MAX_BODY) return;
  let body;
  try {
    body = JSON.parse(txt);
  } catch {
    return;
  }
  const host = String(body?.h || "")
    .toLowerCase()
    .slice(0, 80);
  if (!hostAllowed(env, host)) return;
  const path = (String(body.p || "/").split("?")[0] || "/").slice(0, 200);
  const session =
    String(body.s || "")
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 16) || null;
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
  const ts = new Date().toISOString(),
    refHost = refHostOf(body.r);
  const device = helpers.deviceOf(ua),
    os = helpers.osOf(ua),
    browser = helpers.browserOf(ua);
  // метка источника визита — из хвоста адреса посадочной страницы (?s=…, utm_…), как у переходов по ссылкам
  let tag = null;
  try {
    tag = helpers.campaignOf(
      new URL(`https://x${path}${String(body.q || "").startsWith("?") ? String(body.q).slice(0, 200) : ""}`),
    );
  } catch {
    tag = null;
  }
  // Telegram не отдаёт referrer: заход на страницу с меткой tg-… (?s=tg-post, tg-pin, tg-desc) без источника — это Telegram, как у перехода по короткой ссылке
  const { app, campaign } = postPlacement({ app: helpers.sourceApp(ua, refHost || ""), campaign: tag }, false);
  const lang = (request.headers.get("accept-language") || "").split(",")[0]?.split(";")[0]?.trim().slice(0, 12) || null;
  // сеть дата-центра (тот же список, что у переходов) — робот: страница открыта сканером или предпросмотром, а не человеком
  const bot = hostingNet(cf.asn, cf.asOrganization) ? 1 : 0;
  const screen = /^\d{2,5}x\d{2,5}@\d+(\.\d)?$/.test(String(body.sc || "")) ? String(body.sc) : null;
  // метка владельца: Тёма сам ставит её на свои устройства ссылкой /?own=1 (public/t.js), его заходы — отдельно, а не «посетители»
  const own = body.o === 1 ? 1 : 0;
  await env.DB.batch(
    rows.map((r) =>
      env.DB.prepare(
        "INSERT INTO events (ts, visitor, host, path, type, target, url, value, ref, country, device, os, browser, session, campaign, app, city, region, tz, lang, screen, bot, own) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        ts,
        visitor,
        host,
        path,
        r.type,
        r.target,
        r.url,
        r.value,
        refHost,
        cf.country || null,
        device,
        os,
        browser,
        session,
        campaign,
        app,
        cf.city || null,
        cf.region || null,
        cf.timezone || null,
        lang,
        screen,
        bot,
        own,
      ),
    ),
  );
}

// ---------- сводка для админки ----------

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pageKey = (r) => `${r.host}${r.path}`.replace(/\/$/, "") || r.host;
const topOf = (map, limit = 15) =>
  [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, n]) => ({ key, n }));

/** Цели — нажатия, ради которых сайт существует: написать, подписаться, перейти к роликам. */
function goalsOf(env) {
  const d = LINK_DOMAIN.replace(/\./g, "\\."),
    site = SITE_URL;
  const sub = (word) => new RegExp(`^https?://${word}\\.${d}/?(\\?|$)`, "i");
  return [
    { key: "brief", title: "Отправить бриф", test: (u) => u === BRIEF_SENT },
    { key: "contact", title: "Написать на почту", test: (u) => /^mailto:/i.test(u) },
    {
      key: "telegram",
      title: "Перейти в Telegram",
      test: (u) => sub("telegram").test(u) || /^https?:\/\/t\.me\//i.test(u),
    },
    { key: "tiktok", title: "Перейти в TikTok", test: (u) => sub("tiktok").test(u) || /tiktok\.com\/@/i.test(u) },
    { key: "youtube", title: "Перейти на YouTube", test: (u) => sub("youtube").test(u) || /youtube\.com\/@/i.test(u) },
    {
      key: "letterboxd",
      title: "Открыть фильм на Letterboxd",
      test: (u) => sub("letterboxd").test(u) || /letterboxd\.com\//i.test(u),
    },
    {
      key: "video",
      title: "Открыть ролик по короткой ссылке",
      test: (u) => new RegExp(`^https?://(tiktok|youtube|instagram|pinterest)\\.${d}/[a-z0-9]{6,12}`, "i").test(u),
    },
    { key: "donate", title: "Поддержать через Revolut", test: (u) => /^https?:\/\/(www\.)?revolut\.me\//i.test(u) },
    {
      key: "site",
      title: "Со «Ссылок» на сайт",
      test: (u, host) => host.startsWith("link.") && u.startsWith(`${site}/`),
    },
  ];
}

/**
 * События людей за период — подзапрос вместо таблицы events в сводке. Робот — строка с bot = 1 (сеть дата-центра при записи) или
 * код человека, у которого в те же сутки есть переход-робот по короткой ссылке (clicks.bot = 1: User-Agent, сеть хостинга, частота):
 * код — хеш IP и браузера на сутки, общий у переходов и маячка, поэтому так делятся и строки, записанные до колонки bot.
 * since — ISO-время из Date, в текст запроса вставляется как есть.
 */
const robotVisitors = (since) =>
  `SELECT visitor FROM clicks WHERE bot = 1 AND ts >= '${since}' AND visitor IS NOT NULL`;
const sqlList = (xs) => xs.map((x) => `'${x}'`).join(", ");
const flag = (cond) => `COALESCE((${cond}), 0)`; // NULL в колонке не должен выкидывать строку из NOT (…)
/**
 * Свои и проверки читаются по уже хранящимся полям, без нового сбора (решение audience-head, заметка №1580 от 01.12.2026):
 * свой телефон — iOS + en-GB + экран 430x932@3 + Вена или Эбрайхсдорф, любой браузер; проверки из облака — Windows Edge 158 + en-US +
 * 1920x1080 + Финляндия (Myyrmäki, Soest); дата-центры — города сетей хостинга (до колонки bot, после неё работает bot = 1).
 */
export const OWN_PHONE = { os: "iOS", lang: "en-GB", screen: "430x932@3", cities: ["Vienna", "Ebreichsdorf"] };
export const CLOUD_CHECK = {
  os: "Windows",
  browser: "Edge 158",
  lang: "en-US",
  screen: "1920x1080@1",
  cities: ["Myyrmäki", "Soest"],
};
export const DATACENTER_CITIES = [
  "Ashburn",
  "Boardman",
  "Council Bluffs",
  "Dallas",
  "Santa Clara",
  "Frankfurt",
  "Amsterdam",
  "Prineville",
  "Luleå",
];
const ownSql = flag(
  `own = 1 OR (os = '${OWN_PHONE.os}' AND lang = '${OWN_PHONE.lang}' AND screen = '${OWN_PHONE.screen}' AND city IN (${sqlList(OWN_PHONE.cities)}))`,
);
const checkSql = flag(
  `os = '${CLOUD_CHECK.os}' AND browser = '${CLOUD_CHECK.browser}' AND lang = '${CLOUD_CHECK.lang}' AND screen = '${CLOUD_CHECK.screen}' AND city IN (${sqlList(CLOUD_CHECK.cities)})`,
);
const robotSql = (since) =>
  flag(`bot = 1 OR city IN (${sqlList(DATACENTER_CITIES)}) OR visitor IN (${robotVisitors(since)})`);
// порядок делит строки без пересечений: свои → проверки → роботы → извне
const isHuman = (since) => `${ownSql} = 0 AND ${checkSql} = 0 AND ${robotSql(since)} = 0`;
const humanEvents = (since) => `(SELECT * FROM events WHERE ${isHuman(since)})`;

let sitemapCache = { at: 0, paths: null };
/** Пути страниц сайта из sitemap (кэш на час): просмотр чего-то вне списка — битый адрес, по которому кто-то пришёл. */
async function sitePaths(env) {
  if (sitemapCache.paths && Date.now() - sitemapCache.at < 3_600_000) return sitemapCache.paths;
  try {
    const res = await fetch(`${SITE_URL}/sitemap.xml`, { signal: AbortSignal.timeout(5000) });
    const xml = res.ok ? await res.text() : "";
    const paths = new Set();
    for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      try {
        paths.add(new URL(m[1]).pathname.replace(/\/$/, "") || "/");
      } catch {
        /* мимо */
      }
    }
    if (paths.size) sitemapCache = { at: Date.now(), paths };
    return paths.size ? paths : sitemapCache.paths || new Set();
  } catch {
    return sitemapCache.paths || new Set();
  }
}

/**
 * GET /api/behavior?days=N — итоги, визиты и пути, по дням, страницы, кнопки, цели, люди по коротким ссылкам, откуда и на чём,
 * битые адреса, ролики на сайте, люди. Время на странице — максимум из событий leave одной загрузки (session); визит — просмотры
 * одного человека с паузой не больше 30 минут.
 */
/** Страницы периода: сырые строки плюс суммы удалённых дней (те же host и path), снова по убыванию просмотров, 60 первых. */
function mergePages(rows, old) {
  if (!old?.length) return rows;
  const by = new Map(rows.map((r) => [pageKey(r), { ...r }]));
  for (const p of old) {
    const k = pageKey(p),
      o = by.get(k) || { host: p.host, path: p.path, views: 0, visitors: 0 };
    o.views += p.views || 0;
    o.visitors += p.visitors || 0;
    by.set(k, o);
  }
  return [...by.values()].sort((a, b) => b.views - a.views).slice(0, 60);
}

export async function behaviorStats(env, days = 30) {
  const since = new Date(Date.now() - Math.min(Math.max(days, 1), 3660) * 86_400_000).toISOString();
  const all = (sql, ...args) =>
    env.DB.prepare(sql)
      .bind(since, ...args)
      .all()
      .then((r) => r.results);
  const domain = LINK_DOMAIN,
    ev = humanEvents(since);
  const raw = await env.DB.prepare(
    `SELECT SUM(type='view') AS views, COUNT(DISTINCT CASE WHEN type='view' THEN visitor END) AS visitors, SUM(type='click') AS clicks, COUNT(DISTINCT CASE WHEN type='view' THEN session END) AS loads FROM ${ev} WHERE ts >= ?`,
  )
    .bind(since)
    .first();
  const old = await eventDaysSince(env.DB, since); // дни старше 48 месяцев — суммами (retention.mjs)
  const sum = (k) => (raw?.[k] || 0) + (old.totals?.[k] || 0);
  const totals = { views: sum("views"), visitors: sum("visitors"), clicks: sum("clicks"), loads: sum("loads") };
  // уход со страницы: по загрузке — максимум активного времени и глубины прокрутки
  const leaves = await all(
    `SELECT host, path, session, visitor, MAX(value) AS v, MAX(CAST(target AS INTEGER)) AS scroll FROM ${ev} WHERE type='leave' AND ts >= ? AND session IS NOT NULL GROUP BY session`,
  );
  const times = leaves.map((l) => l.v).filter((v) => v != null);
  const leaveBySession = new Map(leaves.map((l) => [l.session, l.v || 0]));
  const byPageTime = new Map();
  for (const l of leaves) {
    const k = pageKey(l);
    const o = byPageTime.get(k) || { times: [], scroll: [] };
    if (l.v != null) o.times.push(l.v);
    if (l.scroll != null) o.scroll.push(l.scroll);
    byPageTime.set(k, o);
  }

  // визиты: просмотры одного человека подряд с паузой ≤ 30 минут
  const views = await all(
    `SELECT ts, visitor, host, path, session, ref, app, campaign FROM ${ev} WHERE type='view' AND ts >= ? AND visitor IS NOT NULL ORDER BY visitor, ts LIMIT ${MAX_ROWS}`,
  );
  const visits = [];
  let cur = null;
  for (const v of views) {
    const t = Date.parse(v.ts),
      k = pageKey(v);
    if (!cur || cur.visitor !== v.visitor || t - cur.lastT > VISIT_GAP) {
      cur = {
        visitor: v.visitor,
        start: v.ts,
        lastT: t,
        pages: [k],
        sessions: [v.session],
        ref: v.ref,
        app: v.app,
        campaign: v.campaign,
      };
      visits.push(cur);
    } else {
      cur.lastT = t;
      cur.pages.push(k);
      cur.sessions.push(v.session);
    }
  }
  for (const vi of visits) {
    vi.time = vi.sessions.reduce((s, id) => s + (leaveBySession.get(id) || 0), 0);
    vi.entry = vi.pages[0];
    vi.exit = vi.pages[vi.pages.length - 1];
    vi.depth = vi.pages.length;
  }
  const entry = new Map(),
    exit = new Map(),
    paths = new Map();
  for (const vi of visits) {
    entry.set(vi.entry, (entry.get(vi.entry) || 0) + 1);
    exit.set(vi.exit, (exit.get(vi.exit) || 0) + 1);
    if (vi.depth > 1) {
      const key = vi.pages.slice(0, 6).join(" → ");
      paths.set(key, (paths.get(key) || 0) + 1);
    }
  }
  const visitTimes = visits.map((v) => v.time).filter((t) => t > 0);
  const visitsSummary = {
    count: visits.length,
    bounce: visits.length ? visits.filter((v) => v.depth === 1).length / visits.length : null,
    pages_avg: avg(visits.map((v) => v.depth)),
    time_avg_ms: avg(visitTimes),
    time_median_ms: median(visitTimes),
    entry: topOf(entry),
    exit: topOf(exit),
    paths: topOf(paths, 20),
  };

  // страницы
  const pagesRaw = mergePages(
    await all(
      `SELECT host, path, COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors FROM ${ev} WHERE type='view' AND ts >= ? GROUP BY host, path ORDER BY views DESC LIMIT 60`,
    ),
    old.pages,
  );
  const clicksByPage = new Map(
    (await all(`SELECT host, path, COUNT(*) AS n FROM ${ev} WHERE type='click' AND ts >= ? GROUP BY host, path`)).map(
      (r) => [pageKey(r), r.n],
    ),
  );
  for (const p of old.pages) if (p.clicks) clicksByPage.set(pageKey(p), (clicksByPage.get(pageKey(p)) || 0) + p.clicks);
  const pages = pagesRaw.map((p) => {
    const k = pageKey(p),
      t = byPageTime.get(k) || { times: [], scroll: [] };
    return {
      page: k,
      views: p.views,
      visitors: p.visitors,
      clicks: clicksByPage.get(k) || 0,
      avg_ms: avg(t.times),
      median_ms: median(t.times),
      measured: t.times.length,
      scroll50: t.scroll.length ? t.scroll.filter((s) => s >= 50).length / t.scroll.length : null,
    };
  });
  const pageVisitors = new Map(pagesRaw.map((p) => [pageKey(p), p.visitors]));

  // кнопки и цели
  const buttons = (
    await all(
      `SELECT host, path, COALESCE(target, '') AS target, url, COUNT(*) AS clicks, COUNT(DISTINCT visitor) AS visitors FROM ${ev} WHERE type='click' AND ts >= ? GROUP BY host, path, target, url ORDER BY clicks DESC LIMIT 120`,
    )
  ).map((b) => {
    const k = pageKey(b);
    return {
      page: k,
      target: b.target,
      url: b.url,
      clicks: b.clicks,
      visitors: b.visitors,
      per_visitor: b.visitors ? b.clicks / b.visitors : null,
      share: pageVisitors.get(k) ? b.visitors / pageVisitors.get(k) : null,
    };
  });
  const clickRows = await all(
    `SELECT host, path, url, visitor FROM ${ev} WHERE type='click' AND ts >= ? AND url IS NOT NULL AND visitor IS NOT NULL LIMIT ${MAX_ROWS}`,
  );
  const goals = goalsOf(env)
    .map((g) => {
      const hits = clickRows.filter((c) => g.test(c.url, c.host));
      const by = new Map();
      for (const c of hits) {
        const k = pageKey(c);
        by.set(k, (by.get(k) || 0) + 1);
      }
      const visitors = new Set(hits.map((c) => c.visitor)).size;
      return {
        key: g.key,
        title: g.title,
        clicks: hits.length,
        visitors,
        conversion: totals?.visitors ? visitors / totals.visitors : null,
        by_page: topOf(by, 5),
      };
    })
    .filter((g) => g.clicks > 0);

  // люди, пришедшие на сайт по короткой ссылке (переход по ссылке на сайт в тот же день — тот же код человека)
  const inbound = (
    await all(
      "SELECT c.visitor, c.slug, c.app, l.url FROM clicks c LEFT JOIN links l ON l.slug = c.slug WHERE c.ts >= ? AND c.visitor IS NOT NULL AND c.bot = 0 AND l.url IS NOT NULL",
    )
  ).filter((c) => {
    try {
      const h = new URL(c.url).hostname.toLowerCase();
      return h === domain || h.endsWith(`.${domain}`);
    } catch {
      return false;
    }
  });
  const visitsByVisitor = new Map();
  for (const vi of visits) visitsByVisitor.set(vi.visitor, [...(visitsByVisitor.get(vi.visitor) || []), vi]);
  const goalVisitors = new Set(
    clickRows.filter((c) => goalsOf(env).some((g) => g.test(c.url, c.host))).map((c) => c.visitor),
  );
  const bySlug = new Map();
  for (const c of inbound) {
    if (!visitsByVisitor.has(c.visitor)) continue;
    const o = bySlug.get(c.slug) || { slug: c.slug, visitors: new Set(), pages: 0, goals: new Set(), apps: new Map() };
    o.visitors.add(c.visitor);
    if (goalVisitors.has(c.visitor)) o.goals.add(c.visitor);
    o.apps.set(c.app || "—", (o.apps.get(c.app || "—") || 0) + 1);
    bySlug.set(c.slug, o);
  }
  for (const [slug, o] of bySlug)
    o.pages = avg([...o.visitors].flatMap((v) => (visitsByVisitor.get(v) || []).map((x) => x.depth)));
  const via_links = {
    visitors: new Set(inbound.filter((c) => visitsByVisitor.has(c.visitor)).map((c) => c.visitor)).size,
    top: [...bySlug.values()]
      .map((o) => ({
        slug: o.slug,
        visitors: o.visitors.size,
        pages_avg: o.pages,
        goal_visitors: o.goals.size,
        apps: topOf(o.apps, 3),
      }))
      .sort((a, b) => b.visitors - a.visitors)
      .slice(0, 20),
  };

  // битые адреса: просмотры путей, которых нет в карте сайта (маячок на странице 404 записывает запрошенный путь)
  const known = await sitePaths(env);
  const site = SITE_URL.replace(/^https?:\/\//, "").toLowerCase();
  const not_found = known.size
    ? (
        await all(
          `SELECT host, path, COUNT(*) AS n, COUNT(DISTINCT visitor) AS u, MAX(ref) AS ref FROM ${ev} WHERE type='view' AND ts >= ? GROUP BY host, path ORDER BY n DESC LIMIT 300`,
        )
      )
        .filter((r) => {
          const p = r.path.replace(/\/$/, "") || "/";
          const h = (r.host || "").toLowerCase();
          if (h === `link.${domain}`) return p !== "/";
          if (h === domain || h === site || h === `www.${domain}`)
            return !known.has(p) && !p.startsWith("/admin") && !p.startsWith("/developers");
          return false;
        })
        .slice(0, 30)
        .map((r) => ({ page: pageKey(r), n: r.n, u: r.u, ref: r.ref }))
    : [];

  // ролики на сайте: рубежи досмотра по загрузке (play: подпись «сеть:id», значение 0/25/50/75/100)
  const plays = await all(
    `SELECT target, host, path, session, visitor, MAX(value) AS reached FROM ${ev} WHERE type='play' AND ts >= ? AND target IS NOT NULL GROUP BY target, session`,
  );
  const byVideo = new Map();
  for (const p of plays) {
    const o = byVideo.get(p.target) || {
      video: p.target,
      starts: 0,
      visitors: new Set(),
      reached: [],
      pages: new Map(),
    };
    o.starts++;
    o.visitors.add(p.visitor);
    o.reached.push(p.reached || 0);
    const k = pageKey(p);
    o.pages.set(k, (o.pages.get(k) || 0) + 1);
    byVideo.set(p.target, o);
  }
  const videos = [...byVideo.values()]
    .map((o) => ({
      video: o.video,
      starts: o.starts,
      visitors: o.visitors.size,
      q25: o.reached.filter((r) => r >= 25).length / o.starts,
      q50: o.reached.filter((r) => r >= 50).length / o.starts,
      q75: o.reached.filter((r) => r >= 75).length / o.starts,
      done: o.reached.filter((r) => r >= 100).length / o.starts,
      pages: topOf(o.pages, 3),
    }))
    .sort((a, b) => b.starts - a.starts)
    .slice(0, 60);

  const by_day = [
    ...old.by_day,
    ...(await all(
      `SELECT date(ts, '+1 hour') AS d, SUM(type='view') AS n, COUNT(DISTINCT CASE WHEN type='view' THEN visitor END) AS u FROM ${ev} WHERE ts >= ? GROUP BY d ORDER BY d`,
    )),
  ].reduce((m, r) => {
    const o = m.get(r.d) || { d: r.d, n: 0, u: 0 };
    o.n += r.n || 0;
    o.u += r.u || 0;
    return m.set(r.d, o);
  }, new Map());
  const group = (col, limit = 12) =>
    all(
      `SELECT ${col} AS key, COUNT(*) AS n, COUNT(DISTINCT visitor) AS u FROM ${ev} WHERE type='view' AND ts >= ? AND ${col} IS NOT NULL GROUP BY key ORDER BY n DESC LIMIT ${limit}`,
    );
  const timeByVisitor = new Map();
  for (const l of leaves)
    if (l.visitor && l.v != null) timeByVisitor.set(l.visitor, (timeByVisitor.get(l.visitor) || 0) + l.v);
  const people = (
    await all(
      `SELECT visitor, MIN(ts) AS first, MAX(ts) AS last, SUM(type='view') AS views, SUM(type='click') AS clicks, COUNT(DISTINCT host || path) AS pages, MAX(country) AS country, MAX(city) AS city, MAX(device) AS device, MAX(browser) AS browser, MAX(ref) AS ref, MAX(app) AS app, MAX(campaign) AS campaign FROM ${ev} WHERE ts >= ? AND visitor IS NOT NULL GROUP BY visitor ORDER BY last DESC LIMIT 200`,
    )
  ).map((p) => ({ ...p, time_ms: timeByVisitor.get(p.visitor) || 0, goal: goalVisitors.has(p.visitor) }));
  // роботы и заходы владельца периода — отдельно: сколько кодов и просмотров отсеяно из всех цифр выше
  const kind = (cond) =>
    env.DB.prepare(
      `SELECT COUNT(DISTINCT CASE WHEN type='view' THEN visitor END) AS visitors, SUM(type='view') AS views, SUM(type='click') AS clicks FROM events WHERE ts >= ? AND ${cond}`,
    )
      .bind(since)
      .first()
      .then((r) => ({ visitors: r?.visitors || 0, views: r?.views || 0, clicks: r?.clicks || 0 }));
  const own = await kind(`${ownSql} = 1`);
  const checks = await kind(`${ownSql} = 0 AND ${checkSql} = 1`);
  const robots = await kind(`${ownSql} = 0 AND ${checkSql} = 0 AND ${robotSql(since)} = 1`);
  const everyone = await kind("1 = 1");
  return {
    days,
    since,
    totals: {
      views: totals?.views || 0,
      visitors: totals?.visitors || 0,
      clicks: totals?.clicks || 0,
      loads: totals?.loads || 0,
      measured: times.length,
      avg_ms: avg(times),
      median_ms: median(times),
      scroll50: leaves.length
        ? leaves.filter((l) => l.scroll != null && l.scroll >= 50).length /
            leaves.filter((l) => l.scroll != null).length || 0
        : null,
    },
    visits: visitsSummary,
    by_day: [...by_day.values()].sort((a, b) => (a.d < b.d ? -1 : 1)),
    pages,
    buttons,
    goals,
    via_links,
    not_found,
    videos,
    by_ref: await group("ref"),
    by_app: await group("app"),
    by_campaign: await group("campaign"),
    by_country: await group("country"),
    by_city: await group("CASE WHEN city IS NULL THEN NULL ELSE city || ', ' || country END"),
    by_device: await group("device"),
    by_browser: await group("browser"),
    by_lang: await group("lang"),
    by_screen: await group("screen"),
    people,
    // totals и всё выше — «извне»; рядом — остальное, чтобы сумма сходилась с everyone
    outside: { visitors: totals.visitors, views: totals.views, clicks: totals.clicks },
    everyone,
    own,
    checks,
    robots,
  };
}

/** GET /api/behavior/visitor/<код> — все события человека (код живёт сутки), по порядку, с группировкой по загрузкам страниц. */
export async function visitorEvents(env, code) {
  const rows = (
    await env.DB.prepare(
      "SELECT ts, host, path, type, target, url, value, ref, country, city, device, os, browser, session, app, campaign, lang, screen FROM events WHERE visitor = ? ORDER BY ts, id LIMIT 1000",
    )
      .bind(code)
      .all()
  ).results;
  const sessions = [];
  const byId = new Map();
  for (const r of rows) {
    const key = r.session || `${r.ts}|${r.path}`;
    let s = byId.get(key);
    if (!s) {
      s = {
        session: r.session,
        page: pageKey(r),
        started: r.ts,
        ended: r.ts,
        ref: r.ref,
        campaign: r.campaign,
        time_ms: null,
        scroll: null,
        clicks: [],
        plays: [],
      };
      byId.set(key, s);
      sessions.push(s);
    }
    s.ended = r.ts;
    if (r.type === "leave") {
      if (r.value != null) s.time_ms = Math.max(s.time_ms || 0, r.value);
      const sc = Number(r.target);
      if (Number.isFinite(sc)) s.scroll = Math.max(s.scroll || 0, sc);
    }
    if (r.type === "click") s.clicks.push({ ts: r.ts, target: r.target, url: r.url });
    if (r.type === "play") {
      const p = s.plays.find((x) => x.video === r.target);
      if (p) p.reached = Math.max(p.reached, r.value || 0);
      else s.plays.push({ video: r.target, reached: r.value || 0 });
    }
  }
  const first = rows[0] || {};
  return {
    visitor: code,
    events: rows.length,
    country: first.country || null,
    city: first.city || null,
    device: first.device || null,
    os: first.os || null,
    browser: first.browser || null,
    app: first.app || null,
    lang: first.lang || null,
    screen: first.screen || null,
    first: first.ts || null,
    last: rows[rows.length - 1]?.ts || null,
    sessions,
  };
}
