// Воркер social: честные insights Instagram и журнал синхронизаций (просьба Тёмы 23.11.2026: ошибки не глотать, а показывать).
// Чистые функции из workers/social/src/lib.mjs. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInsightsBatch, insightsVerdict, appendLog, filterLog, LOG_MAX, pinStats, pinMetrics90d, pinEmptyReason, normalizePinterest } from '../workers/social/src/lib.mjs';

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

test('Pinterest: разбор аналитики пина — итоги, дневная сумма, пусто', () => {
  assert.deepEqual(pinStats({ all: { lifetime_metrics: { IMPRESSION: 1200, SAVE: 15, PIN_CLICK: 40, OUTBOUND_CLICK: 3, VIDEO_MRC_VIEW: 800 } } }),
    { impressions: 1200, saves: 15, clicks: 40, outbound_clicks: 3, video_views: 800 });
  assert.deepEqual(pinStats({ all: { daily_metrics: [{ metrics: { IMPRESSION: 10, SAVE: 1 } }, { metrics: { IMPRESSION: 5 } }] } }),
    { impressions: 15, saves: 1, clicks: null, outbound_clicks: null, video_views: null });
  assert.equal(pinStats({ all: {} }), null);
  assert.equal(pinStats(null), null);
  // Схема PinAnalyticsResponse: цифры периода — summary_metrics; lifetime_metrics — только комментарии и реакции (или пуст)
  // и раньше заслонял итоги: так 25.11 вышло «asked 25 · got 0 · errors []»
  assert.deepEqual(pinStats({ all: { lifetime_metrics: {}, summary_metrics: { IMPRESSION: 240, SAVE: 20, PIN_CLICK: 37, OUTBOUND_CLICK: 20, VIDEO_MRC_VIEW: 20, SAVE_RATE: 0.18 }, daily_metrics: [] } }),
    { impressions: 240, saves: 20, clicks: 37, outbound_clicks: 20, video_views: 20 });
  assert.deepEqual(pinStats({ all: { lifetime_metrics: { TOTAL_COMMENTS: 2, TOTAL_REACTIONS: 5 }, daily_metrics: [{ data_status: 'READY', metrics: { IMPRESSION: 7, VIDEO_MRC_VIEW: 3 } }, { data_status: 'PROCESSING', metrics: {} }] } }),
    { impressions: 7, saves: null, clicks: null, outbound_clicks: null, video_views: 3 }, 'без summary — сумма дневных, lifetime не заслоняет');
  assert.equal(pinStats({ all: { lifetime_metrics: { TOTAL_COMMENTS: 2 }, summary_metrics: {}, daily_metrics: [{ data_status: 'BEFORE_PIN_CREATED', metrics: {} }] } }), null, 'пусто — null');
  assert.match(pinEmptyReason({ all: { lifetime_metrics: {}, summary_metrics: {}, daily_metrics: [{ data_status: 'BEFORE_PIN_CREATED' }, { data_status: 'READY' }] } }),
    /^200 без чисел: summary \{\}, lifetime \{\}, дней 2 \(BEFORE_PIN_CREATED,READY\)$/);
  assert.equal(pinEmptyReason({}), '200 без чисел: пустой ответ');
  // pin_metrics списка пинов (boards/{id}/pins?pin_metrics=true) — запасной источник за 90 дней
  assert.deepEqual(pinMetrics90d({ '90d': { pin_click: 7, impression: 2, clickthrough: 3 }, lifetime_metrics: { impression: 9 } }),
    { impressions: 2, saves: null, clicks: 7, outbound_clicks: 3, video_views: null });
  assert.equal(pinMetrics90d({ '90d': {} }), null);
  assert.equal(pinMetrics90d(null), null);
  const feed = normalizePinterest({ username: 'u', follower_count: 1, monthly_views: 2 }, [{ id: 'b', name: 'B' }],
    { b: [{ id: '1', title: 'x', media: { media_type: 'video', images: { '600x': { url: 'https://i/1.jpg', width: 600, height: 900 } } } }] },
    { 1: { impressions: 9, saves: 0, clicks: 0, outbound_clicks: 0, video_views: 4 } });
  const pin = feed.boards[0].pins[0];
  assert.equal(pin.is_video, true);
  assert.deepEqual(pin.stats, { impressions: 9, saves: 0, clicks: 0, outbound_clicks: 0, video_views: 4, days: 90 });
  const fromList = normalizePinterest(null, [{ id: 'b', name: 'B' }],
    { b: [{ id: '2', title: 'y', pin_metrics: { '90d': { impression: 50, save: 1 } }, media: { images: { '600x': { url: 'https://i/2.jpg' } } } }] }, {});
  assert.deepEqual(fromList.boards[0].pins[0].stats, { impressions: 50, saves: 1, clicks: null, outbound_clicks: null, video_views: null, days: 90 }, 'без analytics — pin_metrics списка');
});
