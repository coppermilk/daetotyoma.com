// Срок хранения (решение Тёмы 25.11.2026, #165/#229, политика /privacy/ «Основание и срок хранения»): отдельные записи
// переходов (clicks) и событий маячка (events) хранятся 48 месяцев, затем удаляются; суммы по дням — без срока.
// Крон в 02:30 UTC (тот же */15, новый не заводится) сворачивает каждый старый день в таблицы сумм и удаляет его строки —
// свёртка и удаление одного дня идут одной транзакцией D1 (batch), так сумма за всё время до и после чистки одна и та же.
// День — как у «по дням» поведения: date(ts, '+1 hour'). Чтения «всего» и долгих периодов складывают сырые строки и суммы.

export const RETENTION_MONTHS = 48;
const DAYS_PER_RUN = 31; // дней за запуск: после 48 месяцев — один новый день за ночь, запас на догон

export const RETENTION_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS click_days (d TEXT NOT NULL, slug TEXT NOT NULL, clicks INTEGER NOT NULL DEFAULT 0, bots INTEGER NOT NULL DEFAULT 0, uniques INTEGER NOT NULL DEFAULT 0, last TEXT, PRIMARY KEY (d, slug))",
  "CREATE INDEX IF NOT EXISTS click_days_slug ON click_days (slug, d)",
  "CREATE TABLE IF NOT EXISTS event_days (d TEXT NOT NULL, host TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '', views INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, loads INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (d, host, path))",
  // итоги дня целиком: «разные люди» за день — не сумма по ссылкам или страницам (один человек нажал две ссылки — это один человек)
  "CREATE TABLE IF NOT EXISTS click_totals (d TEXT PRIMARY KEY, clicks INTEGER NOT NULL DEFAULT 0, bots INTEGER NOT NULL DEFAULT 0, uniques INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS event_totals (d TEXT PRIMARY KEY, views INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, loads INTEGER NOT NULL DEFAULT 0)",
];

const HOUR = 3_600_000;
/** Граница срока: строки с ts < before — старше 48 месяцев целыми днями (день — date(ts, '+1 hour')). */
export function retentionCutoff(now = Date.now(), months = RETENTION_MONTHS) {
  const c = new Date(now);
  c.setUTCMonth(c.getUTCMonth() - months);
  const day = c.toISOString().slice(0, 10);
  return { day, before: new Date(Date.parse(`${day}T00:00:00Z`) - HOUR).toISOString() };
}
/** День ISO-времени по правилу свёртки и полуинтервал его строк [from, to). */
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

/** Свернуть и удалить дни таблицы старше срока, по дню на транзакцию. Возвращает число свёрнутых дней. */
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

/** Чистка по сроку хранения: переходы и события старше 48 месяцев → суммы по дням, строки удаляются. */
export async function purgeOld(env, now = Date.now(), { months = RETENTION_MONTHS, limit = DAYS_PER_RUN } = {}) {
  const { before } = retentionCutoff(now, months);
  return {
    before,
    clicks: await purgeTable(env.DB, "clicks", [CLICK_ROLLUP, CLICK_TOTALS], before, limit),
    events: await purgeTable(env.DB, "events", [EVENT_ROLLUP, EVENT_TOTALS], before, limit),
  };
}

/** Суммы удалённых дней по ссылкам: { slug: { clicks, bots, uniques, last } } (пусто, пока чистка не шла). */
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
/** Суммы удалённых дней одной ссылки. */
export async function clickDaysOf(db, slug) {
  return db
    .prepare(
      "SELECT SUM(clicks) AS clicks, SUM(bots) AS bots, SUM(uniques) AS uniques, MIN(d) AS first, MAX(last) AS last FROM click_days WHERE slug = ?",
    )
    .bind(slug)
    .first();
}
/** Итоги удалённых дней по всем ссылкам с дня since (ISO). */
export async function clickDaysSince(db, since) {
  return db
    .prepare("SELECT SUM(clicks) AS clicks, SUM(bots) AS bots, SUM(uniques) AS uniques FROM click_totals WHERE d >= ?")
    .bind(dayOf(since))
    .first();
}
/** Суммы удалённых дней событий с дня since (ISO): итоги, по дням и по страницам. */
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

// Журнал событий (event_log, docs/EVENTS.md): закрытые строки живут 90 дней. woken не трогаем — их ждёт контроль (tick).
export const EVENT_LOG_DAYS = 90;
const EVENT_LOG_CLOSED = ["done", "stale", "capped", "escalated"];
/** Удалить закрытые строки журнала событий старше 90 дней. Возвращает число удалённых. */
export async function purgeEventLog(env, now = Date.now(), days = EVENT_LOG_DAYS) {
  const marks = EVENT_LOG_CLOSED.map(() => "?").join(", ");
  const res = await env.DB.prepare(`DELETE FROM event_log WHERE at < ? AND state IN (${marks})`)
    .bind(now - days * 24 * HOUR, ...EVENT_LOG_CLOSED)
    .run();
  return res.meta?.changes ?? 0;
}
