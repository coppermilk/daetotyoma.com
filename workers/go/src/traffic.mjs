// The daetotyoma.com traffic archive (the admin's traffic section). Every night (cron) and on a button press the worker fetches two sets from
// Cloudflare GraphQL Analytics and stores them by day in D1 for good — Cloudflare keeps them for a limited time,
// we do not lose them:
//  - zone: server-side zone statistics (httpRequests1dGroups) — all requests at the network level, 100 % without sampling and unaffected by
//    blockers: requests, page views, unique addresses, bytes, threats, countries, response codes, browsers;
//  - rum: Cloudflare Web Analytics (rumPageloadEventsAdaptiveGroups) — real people by the beacon: visits and views by day, pages,
//    where they came from, countries, devices, browsers (blockers cut the beacon, Cloudflare samples adaptively under heavy load).
// Secret CF_API_TOKEN (rights: Account Analytics Read, Zone Analytics Read), variables CF_ACCOUNT_ID, CF_ZONE_ID, CF_SITE_TAG.
// For tests the API address is overridden by the CF_API_BASE variable.

import { refuse } from "../../../shared/refusal.mjs";

const API = (env) => (env.CF_API_BASE || "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
const RECENT_DAYS = 3; // how many latest days to reread every time (Cloudflare fills in data with a delay)
const BACKFILL_ZONE = 365; // with an empty archive: how many days of the zone can be fetched back (as long as Cloudflare keeps)
const BACKFILL_RUM = 30; // the same for Web Analytics
const TOP = 60; // how many values to keep in each breakdown per day

export const TRAFFIC_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS traffic_days (date TEXT PRIMARY KEY, zone TEXT, rum TEXT, fetched_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
];

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const configured = (env) => !!(env.CF_API_TOKEN && env.CF_ACCOUNT_ID && env.CF_ZONE_ID);
const q = (s) => JSON.stringify(String(s)); // string into a GraphQL literal

async function graphql(env, query) {
  const res = await fetch(`${API(env)}/graphql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(25_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Cloudflare API ${res.status}: ${JSON.stringify(data?.errors || data).slice(0, 200)}`);
  if (data?.errors?.length)
    throw new Error(
      `GraphQL: ${data.errors
        .map((e) => e.message)
        .join("; ")
        .slice(0, 300)}`,
    );
  return data.data;
}

const top = (map) =>
  Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP)
    .map(([k, n]) => ({ k, n }));

/** Server-side zone statistics by day: 100 % of requests. */
async function fetchZone(env, from, to) {
  const data = await graphql(
    env,
    `{ viewer { zones(filter: { zoneTag: ${q(env.CF_ZONE_ID)} }) {
    days: httpRequests1dGroups(limit: 400, filter: { date_geq: ${q(from)}, date_leq: ${q(to)} }, orderBy: [date_ASC]) {
      dimensions { date }
      sum { requests pageViews bytes threats cachedRequests
        countryMap { clientCountryName requests }
        responseStatusMap { edgeResponseStatus requests }
        browserMap { uaBrowserFamily pageViews } }
      uniq { uniques }
    } } } }`,
  );
  const out = {};
  for (const d of data?.viewer?.zones?.[0]?.days || []) {
    const s = d.sum || {};
    out[d.dimensions.date] = {
      requests: s.requests || 0,
      pageViews: s.pageViews || 0,
      uniques: d.uniq?.uniques || 0,
      bytes: s.bytes || 0,
      threats: s.threats || 0,
      cached: s.cachedRequests || 0,
      countries: top(
        Object.fromEntries((s.countryMap || []).map((c) => [c.clientCountryName || "—", c.requests || 0])),
      ),
      statuses: top(
        Object.fromEntries((s.responseStatusMap || []).map((c) => [String(c.edgeResponseStatus), c.requests || 0])),
      ),
      browsers: top(Object.fromEntries((s.browserMap || []).map((c) => [c.uaBrowserFamily || "—", c.pageViews || 0]))),
    };
  }
  return out;
}

/** Web Analytics by day with breakdowns; one query group per window, to stay within the subrequest limit. */
async function fetchRum(env, from, to) {
  const site = env.CF_SITE_TAG;
  if (!site) return {};
  const dims = {
    days: "",
    paths: "requestPath",
    refs: "refererHost",
    countries: "countryName",
    devices: "deviceType",
    browsers: "userAgentBrowser",
  };
  const fields = Object.entries(dims)
    .map(
      ([key, dim]) =>
        `${key}: rumPageloadEventsAdaptiveGroups(limit: 5000, filter: { siteTag: ${q(site)}, datetime_geq: ${q(`${from}T00:00:00Z`)}, datetime_leq: ${q(`${to}T23:59:59Z`)} }, orderBy: [date_ASC]) { count sum { visits } dimensions { date ${dim} } }`,
    )
    .join("\n");
  const data = await graphql(
    env,
    `{ viewer { accounts(filter: { accountTag: ${q(env.CF_ACCOUNT_ID)} }) { ${fields} } } }`,
  );
  const acc = data?.viewer?.accounts?.[0] || {};
  const out = {};
  const day = (d) =>
    (out[d] ??= { visits: 0, pageviews: 0, paths: {}, refs: {}, countries: {}, devices: {}, browsers: {} });
  for (const g of acc.days || []) {
    const x = day(g.dimensions.date);
    x.visits += g.sum?.visits || 0;
    x.pageviews += g.count || 0;
  }
  for (const [key, dim] of Object.entries(dims)) {
    if (!dim) continue;
    for (const g of acc[key] || []) {
      const x = day(g.dimensions.date);
      const name = g.dimensions[dim] || "—";
      x[key][name] = (x[key][name] || 0) + (g.sum?.visits || 0);
    }
  }
  for (const d of Object.keys(out))
    for (const key of ["paths", "refs", "countries", "devices", "browsers"]) out[d][key] = top(out[d][key]);
  return out;
}

/** Addresses people come to and find nothing: network requests answered 404 by path (a sampled selection, the count is weighted). */
async function fetchNotFound(env, from, to) {
  const data = await graphql(
    env,
    `{ viewer { zones(filter: { zoneTag: ${q(env.CF_ZONE_ID)} }) { nf: httpRequestsAdaptiveGroups(limit: 2000, filter: { date_geq: ${q(from)}, date_leq: ${q(to)}, edgeResponseStatus: 404, requestSource: "eyeball" }, orderBy: [count_DESC]) { count avg { sampleInterval } dimensions { date clientRequestPath } } } } }`,
  );
  const out = {};
  for (const g of data?.viewer?.zones?.[0]?.nf || []) {
    const d = g.dimensions.date,
      p = (g.dimensions.clientRequestPath || "/").slice(0, 120);
    if (/^\/(_astro|images|icons|cdn-cgi)\//.test(p)) continue; // bot junk and old assets are not interesting
    (out[d] ??= {})[p] = (out[d][p] || 0) + Math.round((g.count || 0) * (g.avg?.sampleInterval || 1));
  }
  for (const d of Object.keys(out)) out[d] = top(out[d], 30);
  return out;
}

/**
 * The refusal for the sources that gave nothing (zone — the network, rum — Web Analytics): the code names which of them
 * failed, the words of Cloudflare are parameters; a source that failed without words has a code of its own.
 * @param {{ zone?: string, rum?: string }} failed
 */
function failure({ zone, rum }) {
  if (rum === undefined)
    return zone ? refuse("traffic.zone_failed", { message: zone }) : refuse("traffic.zone_failed_silent");
  if (zone === undefined)
    return rum ? refuse("traffic.rum_failed", { message: rum }) : refuse("traffic.rum_failed_silent");
  if (zone && rum) return refuse("traffic.both_failed", { zone, rum });
  if (rum) return refuse("traffic.both_failed_zone_silent", { rum });
  if (zone) return refuse("traffic.both_failed_rum_silent", { zone });
  return refuse("traffic.both_failed_silent");
}

// The status of a sync carries a refusal as a code in error (and params), a warning as a refusal object in `warning`
// (shared/refusal.mjs); the edge puts the phrases in.
/** Fetch the fresh days (and everything possible if the archive is empty or backfill is requested) and store them; nothing is deleted. */
export async function syncTraffic(env, { backfill = false } = {}) {
  if (!configured(env)) return { ok: false, ...refuse("traffic.not_configured") };
  const now = Date.now();
  const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM traffic_days").first())?.n || 0;
  const to = ymd(now);
  const from = (span) => ymd(now - (span - 1) * 86_400_000);
  // With an empty archive (or on a backfill request — e.g. after changing CF_SITE_TAG) take as far back as possible; if Cloudflare
  // does not give such a window (plan limit) — try a shorter one. Non-empty archive days are not overwritten (COALESCE below).
  const full = backfill || !count;
  const spansZone = full ? [BACKFILL_ZONE, 180, 90, 30, RECENT_DAYS] : [RECENT_DAYS];
  const spansRum = full ? [BACKFILL_RUM, 7, RECENT_DAYS] : [RECENT_DAYS];
  const status = { at: new Date(now).toISOString(), ok: true, backfill: full, zone: null, rum: null, days: 0 };
  // what each source that gave nothing said: the words of Cloudflare, or "" when it said none
  const failed = {};
  const attempt = async (name, spans, fetcher) => {
    let lastErr = null;
    for (const span of spans) {
      try {
        const r = await fetcher(env, from(span), to);
        return r;
      } catch (err) {
        lastErr = err;
      }
    }
    status.ok = false;
    failed[name] = String(lastErr?.message || "");
    return {};
  };
  const zone = await attempt("zone", spansZone, fetchZone);
  status.zone = Object.keys(zone).length;
  const rum = await attempt("rum", spansRum, fetchRum);
  status.rum = Object.keys(rum).length;
  if (!status.ok) Object.assign(status, failure(failed));
  // An empty Web Analytics answer is not an API error, but not zero visits either: most often it is the wrong CF_SITE_TAG. Say so plainly.
  if (!env.CF_SITE_TAG) status.warning = refuse("traffic.rum_skipped");
  else if (status.ok && status.rum === 0 && status.zone > 0) status.warning = refuse("traffic.rum_empty");
  // 404s by path — only for days that have network statistics (otherwise a full day would be overwritten with an empty one)
  const nf = await fetchNotFound(env, from(RECENT_DAYS), to).catch(() => ({}));
  for (const d of Object.keys(nf)) if (zone[d]) zone[d].notFound = nf[d];
  const dates = [...new Set([...Object.keys(zone), ...Object.keys(rum)])].sort();
  const stmts = dates.map((d) =>
    env.DB.prepare(
      "INSERT INTO traffic_days (date, zone, rum, fetched_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(date) DO UPDATE SET zone = COALESCE(excluded.zone, traffic_days.zone), rum = COALESCE(excluded.rum, traffic_days.rum), fetched_at = excluded.fetched_at",
    ).bind(d, zone[d] ? JSON.stringify(zone[d]) : null, rum[d] ? JSON.stringify(rum[d]) : null, status.at),
  );
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  status.days = dates.length;
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('traffic:last', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1")
    .bind(JSON.stringify(status))
    .run();
  return status;
}

/** The archive for the last N days plus summary breakdowns for the window — for the traffic section. */
export async function readTraffic(env, days = 30) {
  const since = ymd(Date.now() - (Math.min(Math.max(days, 1), 3660) - 1) * 86_400_000);
  const rows = (
    await env.DB.prepare("SELECT date, zone, rum, fetched_at FROM traffic_days WHERE date >= ? ORDER BY date")
      .bind(since)
      .all()
  ).results;
  const statusRow = await env.DB.prepare("SELECT v FROM meta WHERE k = 'traffic:last'").first();
  const total = (await env.DB.prepare("SELECT COUNT(*) AS n, MIN(date) AS first FROM traffic_days").first()) || {};
  const list = rows.map((r) => ({
    date: r.date,
    zone: r.zone ? JSON.parse(r.zone) : null,
    rum: r.rum ? JSON.parse(r.rum) : null,
  }));
  const sum = (key, part) => {
    const m = {};
    for (const d of list) for (const it of d[part]?.[key] || []) m[it.k] = (m[it.k] || 0) + it.n;
    return top(m);
  };
  // rumMissing — window days where the network data exists but Web Analytics does not: tells "0 visits" from "no data"
  const totals = {
    requests: 0,
    pageViews: 0,
    uniques: 0,
    bytes: 0,
    threats: 0,
    visits: 0,
    pageviews: 0,
    zoneDays: 0,
    rumDays: 0,
    rumMissing: 0,
  };
  for (const d of list) {
    if (d.zone) {
      totals.zoneDays++;
      totals.requests += d.zone.requests;
      totals.pageViews += d.zone.pageViews;
      totals.uniques += d.zone.uniques;
      totals.bytes += d.zone.bytes;
      totals.threats += d.zone.threats;
    }
    if (d.rum) {
      totals.rumDays++;
      totals.visits += d.rum.visits;
      totals.pageviews += d.rum.pageviews;
    } else if (d.zone) totals.rumMissing++;
  }
  return {
    configured: configured(env),
    status: statusRow ? JSON.parse(statusRow.v) : null,
    archive: { days: total.n || 0, first: total.first || null },
    days: list,
    totals,
    top: {
      paths: sum("paths", "rum"),
      refs: sum("refs", "rum"),
      countries: sum("countries", "rum"),
      devices: sum("devices", "rum"),
      browsers: sum("browsers", "rum"),
      zoneCountries: sum("countries", "zone"),
      statuses: sum("statuses", "zone"),
      zoneBrowsers: sum("browsers", "zone"),
      notFound: sum("notFound", "zone"),
    },
  };
}
