// Журнал использования админки (functions/_lib/admin-usage.mjs): счётчик переходов по страницам в KV — этап 0 плана рефакторинга.
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viennaDay, deviceOf, pageKey, addVisit, noteVisit, readUsage, summarize, USAGE_PREFIX } from '../functions/_lib/admin-usage.mjs';
import { adminBlock } from '../functions/_lib/usage.mjs';

const kvOf = (store = new Map()) => ({ store, get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => { store.set(k, v); } });
const req = (path, headers = {}) => new Request(`https://daetotyoma.com${path}`, { headers });
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1';

test('день и минута — по Вене; телефон — по User-Agent; ключ страницы — id из карты разделов', () => {
  assert.deepEqual(viennaDay(Date.parse('2026-12-01T23:30:00Z')), { day: '2026-12-02', minute: 30 }, '23:30 UTC — уже следующий день в Вене');
  assert.equal(deviceOf(PHONE), 'm');
  assert.equal(deviceOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15'), 'd');
  assert.equal(pageKey('/admin/dashboard/task/390'), 'task');
  assert.equal(pageKey('/admin/dashboard/1255'), 'task');
  assert.equal(pageKey('/admin/search'), 'search');
  assert.equal(pageKey('/admin/analytics/links/tg'), 'analytics.links', 'детальная страница — в счёт своего списка');
});

test('переход пишется в запись дня: счётчик страницы по устройству и минута активности; фоновые запросы не считаются', async () => {
  const kv = kvOf(), env = { ADMIN_KV: kv }, at = Date.parse('2026-12-01T10:00:20Z');
  assert.equal(await noteVisit(env, req('/admin/analytics/audience/', { 'user-agent': PHONE }), '/admin/analytics/audience', at), true);
  assert.equal(await noteVisit(env, req('/admin/analytics/audience/', { 'user-agent': PHONE }), '/admin/analytics/audience', at + 10_000), true, 'та же минута');
  assert.equal(await noteVisit(env, req('/admin/analytics/audience/'), '/admin/analytics/audience', at + 120_000), true);
  assert.equal(await noteVisit(env, req('/admin/data.json', { 'sec-fetch-dest': 'empty' }), '/admin/data.json', at), false, 'fetch скрипта — не переход');
  assert.equal(await noteVisit(env, new Request('https://daetotyoma.com/admin/refresh', { method: 'POST' }), '/admin/refresh', at), false, 'действие — не просмотр страницы');
  assert.equal(await noteVisit({}, req('/admin/'), '/admin', at), false, 'без хранилища — тихо ничего');
  const rec = JSON.parse(kv.store.get(`${USAGE_PREFIX}2026-12-01`));
  assert.deepEqual(rec.pages['analytics.audience'], { d: 1, m: 2 });
  assert.equal(rec.minutes.length, 2, 'две разные минуты');
  const u = await readUsage(env, 7, at + 3_600_000);
  assert.deepEqual([u.views, u.phone, u.phone_share, u.minutes_per_day, u.days_with_data], [3, 2, 67, 2, 1]);
  assert.deepEqual(u.pages[0], { page: 'analytics.audience', d: 1, m: 2, n: 3 });
});

test('сводка и блок страницы «Использование»: пусто — честно, нет хранилища — сказано словами', () => {
  assert.deepEqual(addVisit(null, { key: 'today', device: 'd', minute: 5 }), { pages: { today: { d: 1, m: 0 } }, minutes: [5] });
  const s = summarize([{ day: '2026-12-01', rec: { pages: { today: { d: 3, m: 1 }, 'team.board': { d: 2, m: 0 } }, minutes: [1, 2, 3] } }], 30);
  assert.equal(s.pages[0].page, 'today');
  const html = adminBlock(s);
  assert.ok(html.includes('Сегодня') && html.includes('Команда → Доска') && html.includes('с телефона 17%'));
  assert.ok(adminBlock(null).includes('не подключено') && adminBlock({ days: 7, views: 0 }).includes('переходов пока нет') && adminBlock(undefined) === '');
});
