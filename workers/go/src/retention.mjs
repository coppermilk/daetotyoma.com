// Retention (/privacy/ policy «Основание и срок хранения»): individual records
// of clicks (clicks) and beacon events (events) are kept 48 months, then deleted; daily sums are kept without a limit.
// The 02:30 UTC cron (the same */15 one, no new cron) folds each old day into the sum tables and deletes its rows —
// folding and deleting one day run in one D1 transaction (batch), so the all-time sum is the same before and after the cleanup.
// A day is as in the behavior "by day": date(ts, '+1 hour'). Reads of "total" and long periods add up raw rows and sums.

export const RETENTION_MONTHS = 48;
const DAYS_PER_RUN = 31; // days per run: after 48 months it is one new day a night, with headroom to catch up

export const RETENTION_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS click_days (d TEXT NOT NULL, slug TEXT NOT NULL, clicks INTEGER NOT NULL DEFAULT 0, bots INTEGER NOT NULL DEFAULT 0, uniques INTEGER NOT NULL DEFAULT 0, last TEXT, PRIMARY KEY (d, slug))",
  "CREATE INDEX IF NOT EXISTS click_days_slug ON click_days (slug, d)",
  "CREATE TABLE IF NOT EXISTS event_days (d TEXT NOT NULL, host TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '', views INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, loads INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (d, host, path))",
  // whole-day totals: "distinct people" per day is not a sum over links or pages (one person who clicked two links is one person)
  "CREATE TABLE IF NOT EXISTS click_totals (d TEXT PRIMARY KEY, clicks INTEGER NOT NULL DEFAULT 0, bots INTEGER NOT NULL DEFAULT 0, uniques INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS event_totals (d TEXT PRIMARY KEY, views INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, loads INTEGER NOT NULL DEFAULT 0)",
];

const HOUR = 3_600_000;
/** The retention boundary: rows with ts < before are older than 48 months in whole days (day — date(ts, '+1 hour')). */
export function retentionCutoff(now = Date.now(), months = RETENTION_MONTHS) {
  const c = new Date(now);
  c.setUTCMonth(c.getUTCMonth() - months);
  const day = c.toISOString().slice(0, 10);
  return { day, before: new Date(Date.parse(`${day}T00:00:00Z`) - HOUR).toISOString() };
}
/** The day of an ISO time by the folding rule and the half-open interval of its rows [from, to). */
export const dayOf = (iso) => new Date(Date.parse(iso) + HOUR).toISOString().slice(0, 10);
const rangeOf = (day) => {
  const start = Date.parse(`${day}T00:00:00Z`) - HOUR;
  return [new Date(start).toISOString(), new Date(start + 24 * HOUR).toISOString()];
};

const CLICK_ROLLUP = `INSERT INTO click_days (d, slug, clicks, bots, uniques, last)
  SELECT ?1, slug, SUM(bot = 0), SUM(bot = 1), COUNT(DISTINCT CASE WHEN bot = 0 THEN visitor END), MAX(CASE WHEN bot = 0 THEN ts END)
  FROM clicks WHERE ts >= ?2 AND ts < ?3 GROUP BY slug
  ON CONFLICT (d, slug) DO UPDATE SET clicks = clicks + excluded.clicks, bots = bots + excluded.bots, uniques = uniques + excluded.uniques, last = MAX(COALESCE(last, ''), COALESCE(excluded.last, '')) `;
const CLICK_TOTALS = `INSERT INTO click_totals (d, clicks, bots, uniques)
  SELECT ?1, SUM(bot = 0), SUM(bot = 1), COUNT(DISTINCT CASE WHEN bot = 0 THEN visitor END) FROM clicks WHERE ts >= ?2 AND ts < ?3
  ON CONFLICT (d) DO UPDATE SET clicks = clicks + excluded.clicks, bots = bots + excluded.bots, uniques = uniques + excluded.uniques`;
const EVENT_TOTALS = `INSERT INTO event_totals (d, views, visitors, clicks, loads)
  SELECT ?1, SUM(type = 'view'), COUNT(DISTINCT CASE WHEN type = 'view' THEN visitor END), SUM(type = 'click'), COUNT(DISTINCT CASE WHEN type = 'view' THEN session END) FROM events WHERE ts >= ?2 AND ts < ?3 AND COALESCE(bot, 0) = 0 AND COALESCE(own, 0) = 0
  ON CONFLICT (d) DO UPDATE SET views = views + excluded.views, visitors = visitors + excluded.visitors, clicks = clicks + excluded.clicks, loads = loads + excluded.loads`;
const EVENT_ROLLUP = `INSERT INTO event_days (d, host, path, views, visitors, clicks, loads)
  SELECT ?1, COALESCE(host, ''), COALESCE(path, ''), SUM(type = 'view'), COUNT(DISTINCT CASE WHEN type = 'view' THEN visitor END), SUM(type = 'click'), COUNT(DISTINCT CASE WHEN type = 'view' THEN session END)
  FROM events WHERE ts >= ?2 AND ts < ?3 AND COALESCE(bot, 0) = 0 AND COALESCE(own, 0) = 0 GROUP BY COALESCE(host, ''), COALESCE(path, '')
  ON CONFLICT (d, host, path) DO UPDATE SET views = views + excluded.views, visitors = visitors + excluded.visitors, clicks = clicks + excluded.clicks, loads = loads + excluded.loads`;

/** Fold and delete a table's days older than the limit, one day per transaction. Returns the number of folded days. */
async function purgeTable(db, table, rollups, before, limit) {
  let days = 0;
  while (days < limit) {
    const oldest = (await db.prepare(`SELECT MIN(ts) AS t FROM ${table} WHERE ts < ?`).bind(before).first())?.t;
    if (!oldest) break;
    const day = dayOf(oldest);
    const [from, to] = rangeOf(day);
    const until = to < before ? to : before;
    await db.batch([
      ...rollups.map((sql) => db.prepare(sql).bind(day, from, until)),
      db.prepare(`DELETE FROM ${table} WHERE ts >= ? AND ts < ?`).bind(from, until),
    ]);
    days++;
  }
  return days;
}

/** Retention cleanup: clicks and events older than 48 months → daily sums, the rows are deleted. */
export async function purgeOld(env, now = Date.now(), { months = RETENTION_MONTHS, limit = DAYS_PER_RUN } = {}) {
  const { before } = retentionCutoff(now, months);
  return {
    before,
    clicks: await purgeTable(env.DB, "clicks", [CLICK_ROLLUP, CLICK_TOTALS], before, limit),
    events: await purgeTable(env.DB, "events", [EVENT_ROLLUP, EVENT_TOTALS], before, limit),
  };
}

/** Sums of deleted days per link: { slug: { clicks, bots, uniques, last } } (empty until the cleanup has run). */
export async function clickDaysBySlug(db) {
  const rows = (
    await db
      .prepare(
        "SELECT slug, SUM(clicks) AS clicks, SUM(bots) AS bots, SUM(uniques) AS uniques, MAX(last) AS last FROM click_days /* scan: суммы только дней старше 48 месяцев, строка на ссылку в день */ GROUP BY slug",
      )
      .all()
  ).results;
  return Object.fromEntries(rows.map((r) => [r.slug, r]));
}
/** Sums of deleted days of one link. */
export async function clickDaysOf(db, slug) {
  return db
    .prepare(
      "SELECT SUM(clicks) AS clicks, SUM(bots) AS bots, SUM(uniques) AS uniques, MIN(d) AS first, MAX(last) AS last FROM click_days WHERE slug = ?",
    )
    .bind(slug)
    .first();
}
/** Totals of deleted days across all links from day since (ISO). */
export async function clickDaysSince(db, since) {
  return db
    .prepare("SELECT SUM(clicks) AS clicks, SUM(bots) AS bots, SUM(uniques) AS uniques FROM click_totals WHERE d >= ?")
    .bind(dayOf(since))
    .first();
}
/** Sums of deleted event days from day since (ISO): totals, by day and by page. */
export async function eventDaysSince(db, since) {
  const d = dayOf(since);
  const totals = await db
    .prepare(
      "SELECT SUM(views) AS views, SUM(visitors) AS visitors, SUM(clicks) AS clicks, SUM(loads) AS loads FROM event_totals WHERE d >= ?",
    )
    .bind(d)
    .first();
  const by_day = (
    await db.prepare("SELECT d, views AS n, visitors AS u FROM event_totals WHERE d >= ? ORDER BY d").bind(d).all()
  ).results;
  const pages = (
    await db
      .prepare(
        "SELECT host, path, SUM(views) AS views, SUM(visitors) AS visitors, SUM(clicks) AS clicks FROM event_days WHERE d >= ? GROUP BY host, path",
      )
      .bind(d)
      .all()
  ).results;
  return { totals, by_day, pages };
}

// Event journal (event_log, docs/EVENTS.md): closed rows live 90 days. woken rows are not touched — the follow-up (tick) waits for them.
export const EVENT_LOG_DAYS = 90;
const EVENT_LOG_CLOSED = ["done", "stale", "capped", "escalated"];
/** Delete closed event journal rows older than 90 days. Returns the number deleted. */
export async function purgeEventLog(env, now = Date.now(), days = EVENT_LOG_DAYS) {
  const marks = EVENT_LOG_CLOSED.map(() => "?").join(", ");
  const res = await env.DB.prepare(`DELETE FROM event_log WHERE at < ? AND state IN (${marks})`)
    .bind(now - days * 24 * HOUR, ...EVENT_LOG_CLOSED)
    .run();
  return res.meta?.changes ?? 0;
}
