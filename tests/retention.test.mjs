// Срок хранения 48 месяцев (#254, workers/go/src/retention.mjs): крон сворачивает старые дни переходов и событий в суммы по дням
// и удаляет их строки. Главное правило — сумма за всё время до и после чистки одна и та же (links, ссылка, сводка, поведение).
import { test } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { purgeOld, purgeEventLog, retentionCutoff, dayOf, RETENTION_MONTHS } from "../workers/go/src/retention.mjs";
import { linkRows, linkSummary, stats } from "../workers/go/src/index.mjs";
import { behaviorStats } from "../workers/go/src/behavior.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const NOW = Date.parse("2031-03-15T12:00:00Z");
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

async function fixture() {
  const env = await migratedEnv();
  const db = env.DB.raw;
  globalThis.fetch = async () => new Response("", { status: 404 }); // карта сайта для «битых адресов» — не ходим в сеть
  db.prepare(
    "INSERT INTO links (slug, url, note, created_at) VALUES ('tiktok/a', 'https://example.com/a', '', ?), ('telegram', 'https://t.me/x', '', ?)",
  ).run(iso(NOW - 60 * 30 * DAY), iso(NOW - 60 * 30 * DAY));
  const click = db.prepare(
    "INSERT INTO clicks (ts, slug, bot, visitor, app, country, device) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const event = db.prepare(
    "INSERT INTO events (ts, visitor, host, path, type, session, value) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  // 50 и 49 месяцев назад (под чистку), граница суток Вены (23:30 UTC), и свежие — за последние дни
  const times = [
    NOW - 50 * 30.5 * DAY,
    NOW - 49 * 30.5 * DAY,
    Date.parse("2027-01-10T23:30:00Z"),
    NOW - 3 * DAY,
    NOW - DAY,
  ];
  times.forEach((t, i) => {
    for (let k = 0; k < 3 + i; k++)
      click.run(
        iso(t + k * 60_000),
        k % 2 ? "telegram" : "tiktok/a",
        k === 2 ? 1 : 0,
        `v${i}-${k % 3}`,
        "tiktok",
        "AT",
        "phone",
      );
    for (let k = 0; k < 4 + i; k++) {
      event.run(
        iso(t + k * 60_000),
        `p${i}-${k % 3}`,
        "daetotyoma.com",
        k % 2 ? "/contact/" : "/",
        "view",
        `s${i}-${k}`,
        null,
      );
      event.run(iso(t + k * 60_000 + 1000), `p${i}-${k % 3}`, "daetotyoma.com", "/", "click", `s${i}-${k}`, null);
    }
  });
  return env;
}

const linkTotals = async (env) =>
  Object.fromEntries(
    (await linkRows(env)).map((r) => [r.slug, { clicks: r.clicks, bots: r.bots, uniques: r.uniques }]),
  );
const summary = async (env, slug) => {
  const s = await linkSummary(env, slug);
  return { clicks: s.clicks, bots: s.bots, uniques: s.uniques, first: s.first.slice(0, 10) };
};
const behavior = async (env) => {
  const b = await behaviorStats(env, 3660);
  return {
    totals: { views: b.totals.views, visitors: b.totals.visitors, clicks: b.totals.clicks, loads: b.totals.loads },
    days: b.by_day.reduce((s, d) => s + d.n, 0),
    pages: Object.fromEntries(b.pages.map((p) => [p.page, [p.views, p.clicks]])),
  };
};

test("граница срока: 48 месяцев назад, целыми днями по правилу «по дням» (date(ts, +1 hour))", () => {
  assert.equal(RETENTION_MONTHS, 48);
  const { day, before } = retentionCutoff(NOW);
  assert.equal(day, "2027-03-15");
  assert.equal(before, "2027-03-14T23:00:00.000Z");
  assert.equal(
    dayOf("2027-01-10T23:30:00Z"),
    "2027-01-11",
    "после 23:00 UTC — уже следующий день, как у «по дням» поведения",
  );
});

test("чистка: строки старше 48 месяцев удалены, свежие на месте, суммы по дням записаны", { skip }, async () => {
  const env = await fixture();
  const db = env.DB.raw;
  const { before } = retentionCutoff(NOW);
  const oldClicks = db.prepare("SELECT COUNT(*) AS n FROM clicks WHERE ts < ?").get(before).n;
  const freshClicks = db.prepare("SELECT COUNT(*) AS n FROM clicks WHERE ts >= ?").get(before).n;
  assert.ok(oldClicks > 0 && freshClicks > 0);
  const r = await purgeOld(env, NOW);
  assert.deepEqual([r.clicks, r.events], [3, 3], "три старых дня в каждой таблице");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM clicks WHERE ts < ?").get(before).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE ts < ?").get(before).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM clicks").get().n, freshClicks, "свежие переходы не тронуты");
  assert.equal(
    db.prepare("SELECT SUM(clicks) + SUM(bots) AS n FROM click_days").get().n,
    oldClicks,
    "каждая удалённая строка — в суммах ровно один раз",
  );
  assert.deepEqual(await purgeOld(env, NOW), { before, clicks: 0, events: 0 }, "повторный запуск ничего не делает");
});

test(
  "сумма за всё время до и после чистки равна: links, страница ссылки, сводка за 3660 дней, поведение",
  { skip },
  async () => {
    const env = await fixture();
    const before = {
      links: await linkTotals(env),
      a: await summary(env, "tiktok/a"),
      t: await summary(env, "telegram"),
      stats: (await stats(env, 3660)).totals,
      behavior: await behavior(env),
    };
    await purgeOld(env, NOW);
    const after = {
      links: await linkTotals(env),
      a: await summary(env, "tiktok/a"),
      t: await summary(env, "telegram"),
      stats: (await stats(env, 3660)).totals,
      behavior: await behavior(env),
    };
    assert.ok(before.links["tiktok/a"].clicks > 0);
    assert.deepEqual(after, before);
  },
);

test("чистка батчами: за запуск не больше limit дней, остальное — следующей ночью, итог тот же", { skip }, async () => {
  const env = await fixture();
  const all = (await linkTotals(env))["tiktok/a"];
  assert.equal((await purgeOld(env, NOW, { limit: 1 })).clicks, 1);
  assert.deepEqual((await linkTotals(env))["tiktok/a"], all);
  assert.equal((await purgeOld(env, NOW, { limit: 5 })).clicks, 2);
  assert.deepEqual((await linkTotals(env))["tiktok/a"], all);
});

test("журнал событий: закрытые строки старше 90 дней удалены, woken и свежие на месте", { skip }, async () => {
  const env = await migratedEnv();
  const ins = env.DB.raw.prepare("INSERT INTO event_log (rule, event, key, at, state) VALUES ('r', 'e', ?, ?, ?)");
  const old = NOW - 91 * DAY,
    edge = NOW - 89 * DAY;
  for (const st of ["done", "stale", "capped", "escalated", "woken"]) {
    ins.run(`old-${st}`, old, st);
    ins.run(`new-${st}`, edge, st);
  }
  assert.equal(await purgeEventLog(env, NOW), 4);
  const left = env.DB.raw
    .prepare("SELECT key FROM event_log ORDER BY key")
    .all()
    .map((r) => r.key);
  assert.deepEqual(left, ["new-capped", "new-done", "new-escalated", "new-stale", "new-woken", "old-woken"]);
  assert.equal(await purgeEventLog(env, NOW), 0, "повторный запуск ничего не делает");
});
