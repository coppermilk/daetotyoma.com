// Воркер social: честные insights Instagram и журнал синхронизаций (просьба Тёмы 23.11.2026: ошибки не глотать, а показывать).
// Чистые функции из workers/social/src/lib.mjs. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInsightsBatch, insightsVerdict, appendLog, filterLog, LOG_MAX } from '../workers/social/src/lib.mjs';

const media = [{ id: '1' }, { id: '2' }, { id: '3' }];
const okBody = (views) => JSON.stringify({ data: [{ name: 'views', values: [{ value: views }] }, { name: 'likes', total_value: { value: 5 } }] });
const errBody = JSON.stringify({ error: { message: '(#4) Application request limit reached', type: 'OAuthException', code: 4 } });

test('insights: удачные ответы пакета → метрики по id, ошибки схлопываются со счётчиком', () => {
  const { out, errors } = parseInsightsBatch(media, [{ code: 200, body: okBody(100) }, { code: 400, body: errBody }, { code: 400, body: errBody }]);
  assert.deepEqual(out, { 1: { views: 100, likes: 5 } });
  assert.deepEqual(errors, ['400 (#4) Application request limit reached ×2']);
});

test('insights: пакет без ответа не плодит ошибок по роликам, кривой JSON — тоже', () => {
  assert.deepEqual(parseInsightsBatch(media, []), { out: {}, errors: [] });
  assert.deepEqual(parseInsightsBatch(media, null), { out: {}, errors: [] });
  const { out, errors } = parseInsightsBatch(media, [{ code: 200, body: 'не json' }, { code: 500, body: '' }]);
  assert.deepEqual(out, { 1: {} });
  assert.deepEqual(errors, ['500 ошибка insights']);
});

test('приговор: просмотров нет ни у одного, а раньше были → fatal (фид не перезаписывать)', () => {
  const prev = { items: [{ id: 'a', views: 10 }] };
  const v = insightsVerdict({ insights: { asked: 100, got: 0, errors: ['400 (#4) Application request limit reached ×100'] } }, prev);
  assert.equal(v.fatal, true);
  assert.match(v.error, /просмотров нет ни у одного из 100 роликов — 400 \(#4\)/);
});

test('приговор: первая синхронизация без просмотров — не fatal, но warning; часть без просмотров — warning; всё есть — ничего', () => {
  const first = insightsVerdict({ insights: { asked: 50, got: 0, errors: [] } }, null);
  assert.equal(first.fatal, false);
  assert.match(first.warning, /просмотров нет ни у одного из 50/);
  const part = insightsVerdict({ insights: { asked: 100, got: 97, errors: ['500 ошибка insights ×3'] } }, { items: [{ views: 1 }] });
  assert.equal(part.fatal, false);
  assert.match(part.warning, /просмотры есть у 97 из 100 роликов — 500/);
  assert.deepEqual(insightsVerdict({ insights: { asked: 100, got: 100, errors: [] } }, { items: [{ views: 1 }] }), { fatal: false, error: null, warning: null });
  assert.deepEqual(insightsVerdict({}, null), { fatal: false, error: null, warning: null }, 'фид без блока insights (старый воркер) — без приговора');
});

test('журнал: кольцо на LOG_MAX записей, выборка по дням и сети, новые сверху', () => {
  let log = [];
  for (let i = 0; i < LOG_MAX + 20; i++) log = appendLog(log, { at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(), platform: i % 2 ? 'tiktok' : 'instagram', ok: i % 7 !== 0 });
  assert.equal(log.length, LOG_MAX, 'старые записи вытесняются');
  assert.equal(log[0].at, new Date(Date.UTC(2026, 10, 1, 0, 20)).toISOString());
  const now = Date.UTC(2026, 10, 1, 12, 0);
  const all = filterLog(log, { days: 1, limit: 300, now });
  assert.equal(all.length, LOG_MAX);
  assert.ok(all[0].at > all[1].at, 'новые сверху');
  const ig = filterLog(log, { days: 1, platform: 'instagram', limit: 5, now });
  assert.equal(ig.length, 5);
  assert.ok(ig.every((e) => e.platform === 'instagram'));
  assert.equal(filterLog(log, { days: 1, limit: 300, now: now + 3 * 86_400_000 }).length, 0, 'старше окна — не попадает');
  assert.deepEqual(filterLog(null, {}), []);
});
