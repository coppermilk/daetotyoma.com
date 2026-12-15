// Behavior on the site (how many times each person pressed each button, how long they stayed on pages):
// the site beacon public/t.js sends events here — a page view (view), a press on a link or button (click), leaving
// a page (leave: active time in milliseconds and scroll depth in percent) and watching a video in the player (play: milestone
// 0/25/50/75/100 %). No cookies and no device fingerprint: a person is the same day code as for short-link clicks
// (hash of salt, day, IP and User-Agent), the full IP and User-Agent are not stored. Records, like clicks, are kept 48 months, then
// folded into daily sums (retention.mjs): totals, "by day" and pages of long periods add up raw rows and sums.
// The admin's behavior section reads GET /api/behavior (through the site's command registry).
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
// A database created before these columns is extended with ALTER (like CLICK_EXTRA for clicks)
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
/** Address of the "brief sent" goal event: the beacon (public/t.js) sends it for the site form after the "accepted" answer from /api/brief. */
export const BRIEF_SENT = "brief:sent";
const MAX_EVENTS = 20,
  MAX_BODY = 8192,
  MAX_MS = 6 * 3_600_000; // more than six hours on a page is not believed
const VISIT_GAP = 30 * 60_000; // the pause after which a new visit begins
const MAX_ROWS = 60_000; // the row limit of views for computing visits over a window

const clean = (v, n) => (v == null ? null : String(v).replace(/\s+/g, " ").trim().slice(0, n) || null);
const refHostOf = (r) => {
  try {
    return r ? new URL(String(r)).hostname.replace(/^www\./, "").slice(0, 80) : null;
  } catch {
    return null;
  }
};

/** Hosts whose events are accepted: the site, www and link on the links domain; development addresses only with DEV=1 (.dev.vars). */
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
/** A body of at most max bytes: by Content-Length before reading, and the stream by a counter, so megabytes are not buffered. */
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
 * POST /api/events from the beacon, no password. The body is JSON (sendBeacon sends it as text/plain, without preflight):
 * { h: host, p: path, r: referrer, s: page load code, q: address tail (?s=…, utm_…), sc: screen "390x844@3",
 *   e: [{ t: "view"|"click"|"leave"|"play", g: label, u: address, v: number }] }.
 * The 204 answer goes at once, the write after it (ctx.waitUntil). Robots, foreign hosts and junk pass silently.
 * Protection without a password: Origin only from site pages (sendBeacon and fetch always send it), a body of at most 8 KB before reading,
 * at most 60 requests a minute from an address (otherwise a script would burn the daily D1 write quota in minutes, and short-link clicks
 * would stop being written). A refusal always looks like 204: there is nothing to probe.
 */
export async function handleEvents(request, env, ctx, helpers) {
  const headers = corsHeaders(env, request);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return new Response("method", { status: 405, headers });
  const ua = request.headers.get("user-agent") || "";
  if (!ua || helpers.isBot(ua, request.headers.get("accept-language")) || !originAllowed(env, request))
    return new Response(null, { status: 204, headers });
  if (await overRate(request, "events")) return new Response(null, { status: 204, headers });
  // the body is read before the answer (after it the request stream closes), the database write goes after the answer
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
  // the visit source tag — from the landing page address tail (?s=…, utm_…), as for short-link clicks
  let tag = null;
  try {
    tag = helpers.campaignOf(
      new URL(`https://x${path}${String(body.q || "").startsWith("?") ? String(body.q).slice(0, 200) : ""}`),
    );
  } catch {
    tag = null;
  }
  // Telegram sends no referrer: a visit to a page tagged tg-… (?s=tg-post, tg-pin, tg-desc) without a source is Telegram, as for a short-link click
  const { app, campaign } = postPlacement({ app: helpers.sourceApp(ua, refHost || ""), campaign: tag }, false);
  const lang = (request.headers.get("accept-language") || "").split(",")[0]?.split(";")[0]?.trim().slice(0, 12) || null;
  // a data-centre network (the same list as for clicks) is a robot: the page was opened by a scanner or a preview, not a person
  const bot = hostingNet(cf.asn, cf.asOrganization) ? 1 : 0;
  const screen = /^\d{2,5}x\d{2,5}@\d+(\.\d)?$/.test(String(body.sc || "")) ? String(body.sc) : null;
  // the owner tag: Tyoma sets it on his own devices with the /?own=1 link (public/t.js); his visits are separate, not "visitors"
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

// ---------- summary for the admin ----------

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

/** Goals — the presses the site exists for: write, follow, go to the videos. */
function goalsOf(env) {
  const d = LINK_DOMAIN.replace(/\./g, "\\."),
    site = SITE_URL;
  const sub = (word) => new RegExp(`^https?://${word}\\.${d}/?(\\?|$)`, "i");
  // a goal is its key in the answer: the site names it (GOAL_TITLES in functions/_lib/site.mjs)
  return [
    { key: "brief", test: (u) => u === BRIEF_SENT },
    { key: "contact", test: (u) => /^mailto:/i.test(u) },
    { key: "telegram", test: (u) => sub("telegram").test(u) || /^https?:\/\/t\.me\//i.test(u) },
    { key: "tiktok", test: (u) => sub("tiktok").test(u) || /tiktok\.com\/@/i.test(u) },
    { key: "youtube", test: (u) => sub("youtube").test(u) || /youtube\.com\/@/i.test(u) },
    { key: "letterboxd", test: (u) => sub("letterboxd").test(u) || /letterboxd\.com\//i.test(u) },
    {
      key: "video",
      test: (u) => new RegExp(`^https?://(tiktok|youtube|instagram|pinterest)\\.${d}/[a-z0-9]{6,12}`, "i").test(u),
    },
    { key: "donate", test: (u) => /^https?:\/\/(www\.)?revolut\.me\//i.test(u) },
    { key: "site", test: (u, host) => host.startsWith("link.") && u.startsWith(`${site}/`) },
  ];
}

/**
 * People's events for a period — a subquery instead of the events table in the summary. A robot is a row with bot = 1 (data-centre network at write time) or
 * a visitor code that has a robot short-link click on the same day (clicks.bot = 1: User-Agent, hosting network, rate):
 * the code is a day hash of IP and browser shared by clicks and the beacon, so rows written before the bot column split this way too.
 * since — an ISO time from Date, inserted into the query text as is.
 */
const robotVisitors = (since) =>
  `SELECT visitor FROM clicks WHERE bot = 1 AND ts >= '${since}' AND visitor IS NOT NULL`;
const sqlList = (xs) => xs.map((x) => `'${x}'`).join(", ");
const flag = (cond) => `COALESCE((${cond}), 0)`; // NULL in the column must not drop the row out of NOT (…)
/**
 * Own visits and checks are recognised by fields already stored, without new collection:
 * own phone — iOS + en-GB + screen 430x932@3 + Vienna or Ebreichsdorf, any browser; checks from the cloud — Windows Edge 158 + en-US +
 * 1920x1080 + Finland (Myyrmäki, Soest); data centres — cities of hosting networks (before the bot column; after it bot = 1 works).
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
// the order splits rows without overlap: own → checks → robots → outside
const isHuman = (since) => `${ownSql} = 0 AND ${checkSql} = 0 AND ${robotSql(since)} = 0`;
const humanEvents = (since) => `(SELECT * FROM events WHERE ${isHuman(since)})`;

let sitemapCache = { at: 0, paths: null };
/** Site page paths from the sitemap (cached for an hour): a view of something outside the list is a broken address someone came by. */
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
        /* skip */
      }
    }
    if (paths.size) sitemapCache = { at: Date.now(), paths };
    return paths.size ? paths : sitemapCache.paths || new Set();
  } catch {
    return sitemapCache.paths || new Set();
  }
}

/**
 * GET /api/behavior?days=N — totals, visits and paths, by day, pages, buttons, goals, people from short links, where from and on what,
 * broken addresses, videos on the site, people. Time on a page is the maximum of the leave events of one load (session); a visit is the views
 * of one person with pauses of at most 30 minutes.
 */
/** Pages of the period: raw rows plus sums of deleted days (the same host and path), again by views descending, the first 60. */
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
  const old = await eventDaysSince(env.DB, since); // days older than 48 months — as sums (retention.mjs)
  const sum = (k) => (raw?.[k] || 0) + (old.totals?.[k] || 0);
  const totals = { views: sum("views"), visitors: sum("visitors"), clicks: sum("clicks"), loads: sum("loads") };
  // leaving a page: per load — the maximum active time and scroll depth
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

  // visits: views of one person in a row with pauses ≤ 30 minutes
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

  // pages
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

  // buttons and goals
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
        clicks: hits.length,
        visitors,
        conversion: totals?.visitors ? visitors / totals.visitors : null,
        by_page: topOf(by, 5),
      };
    })
    .filter((g) => g.clicks > 0);

  // people who came to the site by a short link (a click on a link to the site on the same day — the same visitor code)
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

  // broken addresses: views of paths missing from the sitemap (the beacon on the 404 page records the requested path)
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

  // videos on the site: watch milestones per load (play: label "network:id", value 0/25/50/75/100)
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
  // robots and owner visits of the period — separately: how many codes and views were filtered out of all the numbers above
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
    // totals and everything above are "outside"; next to them the rest, so the sum matches everyone
    outside: { visitors: totals.visitors, views: totals.views, clicks: totals.clicks },
    everyone,
    own,
    checks,
    robots,
  };
}

/** GET /api/behavior/visitor/<code> — all events of a person (the code lives a day), in order, grouped by page loads. */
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
