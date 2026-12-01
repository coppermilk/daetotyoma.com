// Раздел «Версии» (просьба Тёмы 23.11.2026): разбор отчёта скрипта деплоя (воркер go) и оценка проектов (функции Pages).
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validateReport, EVENTS, HISTORY_PER_PROJECT } from '../workers/go/src/versions.mjs';
import { assess, summarize, versionsLine, keyNote, versionsPage } from '../functions/_lib/versions.mjs';

const PROJECTS = JSON.parse(fs.readFileSync(new URL('../data/projects.json', import.meta.url), 'utf8')).projects;
const NOW = Date.parse('2026-11-23T12:00:00Z');
const nas = PROJECTS.find((p) => p.id === 'minion2-nas');
const site = PROJECTS.find((p) => p.id === 'daetotyoma-site');

test('отчёт: project из пути, sha в нижнем регистре, event по умолчанию heartbeat, ok по событию, details → строка JSON', () => {
  const v = validateReport({ commit: '2209F142FBFA021B8A8A9FF4924AC7786736CD10', message: 'ок', details: { unhealthy: ['props'] } }, 'Minion2-NAS');
  assert.equal(v.ok, true);
  assert.equal(v.report.project, 'minion2-nas');
  assert.equal(v.report.event, 'heartbeat');
  assert.equal(v.report.ok, true);
  assert.equal(v.report.commit, '2209f142fbfa021b8a8a9ff4924ac7786736cd10');
  assert.equal(v.report.details, '{"unhealthy":["props"]}');
  assert.equal(validateReport({ event: 'rollback' }, 'x').report.ok, false, 'откат без ok — не удался');
  assert.equal(validateReport({ event: 'deploy', ok: '0' }, 'x').report.ok, false);
  assert.equal(validateReport({ event: 'deploy', ok: 'true', started_at: '2026-11-22T09:40:01+01:00' }, 'x').report.started_at, '2026-11-22T08:40:01.000Z');
});

test('отчёт: кривые project и event отклоняются, длинные поля режутся', () => {
  assert.match(validateReport({}, 'плохой проект').error, /project/);
  assert.match(validateReport({ event: 'reboot' }, 'ok').error, /event/);
  assert.ok(EVENTS.includes('heartbeat') && HISTORY_PER_PROJECT === 50);
  assert.equal(validateReport({ message: 'x'.repeat(2000) }, 'p').report.message.length, 500);
});

test('оценка: откат — failed, молчание дольше heartbeat_hours — stale, свежий heartbeat — ok', () => {
  const rollback = { project: 'minion2-nas', event: 'heartbeat', ok: true, commit: '2209f14', reported_at: '2026-11-23T03:00:00Z', last_deploy: { event: 'rollback', ok: false, commit: '2209f14', prev_commit: 'abc1234', reported_at: '2026-11-22T09:44:00Z', message: 'НЕЗДОРОВ: props' } };
  assert.equal(assess(nas, rollback, null, NOW).state, 'failed');
  const old = { project: 'minion2-nas', event: 'heartbeat', ok: true, commit: '2209f14', reported_at: '2026-11-20T03:00:00Z', last_deploy: null };
  assert.equal(assess(nas, old, null, NOW).state, 'stale');
  const fresh = { ...old, reported_at: '2026-11-23T03:00:00Z', last_deploy: { event: 'deploy', ok: true, commit: '2209f14', reported_at: '2026-11-22T09:44:00Z' } };
  assert.equal(assess(nas, fresh, null, NOW).state, 'ok');
  assert.equal(assess(nas, null, null, NOW).state, 'unknown');
});

test('оценка: живой опрос — ok, расхождение с отчётом — mismatch, нет ответа — unknown', () => {
  assert.equal(assess(site, null, { commit: 'b9b06b5', built_at: '2026-11-23T08:53:00Z' }, NOW).state, 'ok');
  assert.equal(assess(site, { commit: 'aaaaaaa', reported_at: '2026-11-23T08:00:00Z' }, { commit: 'b9b06b5' }, NOW).state, 'mismatch');
  assert.equal(assess(site, null, null, NOW).state, 'unknown');
});

test('сводка: все проекты из списка плюс неизвестные из отчётов, строка для «Обзора»', () => {
  const v = summarize(PROJECTS, [{ project: 'kindle-script', event: 'heartbeat', ok: true, commit: null, reported_at: '2026-11-23T10:00:00Z', last_deploy: null }], { 'daetotyoma-site': { commit: 'b9b06b5' } }, NOW);
  assert.equal(v.total, PROJECTS.length + 1);
  assert.ok(v.projects.some((p) => p.id === 'kindle-script' && p.state === 'ok'));
  assert.match(versionsLine(v), /версии:/);
  const allOk = summarize([{ id: 'a', name: 'A', heartbeat_hours: 24 }], [{ project: 'a', event: 'heartbeat', ok: true, reported_at: '2026-11-23T11:00:00Z' }], {}, NOW);
  assert.equal(versionsLine(allOk), 'версии: 1 проектов в порядке');
});

test('оценка: отставание от main на GitHub — behind, тот же коммит коротким sha — ok', () => {
  const up = { sha: 'b73724a0000000000000000000000000000000000', date: '2026-11-23T13:00:00Z' };
  assert.equal(assess(site, null, { commit: 'c5445ae' }, NOW, up).state, 'behind');
  assert.equal(assess(site, null, { commit: 'b73724a' }, NOW, up).state, 'ok');
  const fresh = { project: 'minion2-nas', event: 'heartbeat', ok: true, commit: 'c5445ae', reported_at: '2026-11-23T11:00:00Z', last_deploy: null };
  assert.equal(assess(nas, fresh, null, NOW, up).state, 'behind');
  assert.equal(assess(nas, { ...fresh, commit: up.sha }, null, NOW, up).state, 'ok');
  const v = summarize(PROJECTS, [], { 'daetotyoma-site': { commit: 'c5445ae' } }, NOW, { 'coppermilk/daetotyoma.com': up });
  assert.equal(v.projects.find((p) => p.id === 'daetotyoma-site').state, 'behind');
});

test('ретранслятор (relay: true) не деплоится — вершина main ему не указ: не behind, и карточка не пугает непрочитанным main', async () => {
  const tgedit = PROJECTS.find((p) => p.id === 'minion2-tgedit');
  assert.equal(tgedit.relay, true, 'minion2-tgedit в data/projects.json — ретранслятор');
  const up = { sha: '16584b70000000000000000000000000000000000', date: '2026-11-27T11:00:00Z' };
  const report = { project: 'minion2-tgedit', event: 'heartbeat', ok: true, commit: '2575ea9', reported_at: '2026-11-27T11:25:00Z', last_deploy: null };
  const v = summarize(PROJECTS, [report], {}, NOW, { 'coppermilk/minion2': up });
  const row = v.projects.find((p) => p.id === 'minion2-tgedit');
  assert.equal(row.state, 'ok');
  assert.equal(row.upstream, null);
  assert.ok(!v.problems.some((p) => p.id === 'minion2-tgedit'));
  assert.equal(v.projects.find((p) => p.id === 'minion2-nas').upstream, up, 'тот же repo без relay сверяется с main');
  const html = await versionsPage({ v }).text();
  const card = html.slice(html.indexOf(row.name), html.indexOf('История', html.indexOf(row.name)));
  assert.doesNotMatch(card, /main на GitHub не прочитан/);
  assert.match(card, /не деплоится — с main не сверяется/);
});

test('ключ отчётов: без VERSIONS_KEY страница и «Обзор» говорят об этом, с ключом молчат', () => {
  const v = summarize(PROJECTS, [], {}, NOW);
  assert.equal(keyNote({ ...v, report_key: true }), '');
  assert.equal(keyNote(v), ''); // старые сводки без поля — без пометки
  assert.match(keyNote({ ...v, report_key: false }), /VERSIONS_KEY в Pages не задан/);
  assert.match(versionsLine({ ...v, report_key: false }), /ключ отчётов VERSIONS_KEY не задан/);
  assert.doesNotMatch(versionsLine({ ...v, report_key: true }), /VERSIONS_KEY/);
});

test('отчёт о версии снаружи: ключ только в заголовке, отказ не называет секретов и настроек сайта', async () => {
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const kv = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), put: async (k, v) => { m.set(k, v); } }; };
  const env = { VERSIONS_KEY: 'k'.repeat(32), DASHBOARD_PASSWORD: 'p'.repeat(24), ADMIN_KV: kv() };
  const put = (url, headers = {}) => onRequest({ request: new Request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' }), env });
  for (const res of [
    await put(`https://daetotyoma.com/admin/versions/minion2-nas?key=${env.VERSIONS_KEY}`),
    await put('https://daetotyoma.com/admin/versions/minion2-nas', { 'X-Board-Key': 'wrong' }),
    await onRequest({ request: new Request('https://daetotyoma.com/admin/versions/minion2-nas', { method: 'PUT', body: '{}' }), env: { ADMIN_KV: kv() } }),
  ]) {
    assert.equal(res.status, 401);
    assert.doesNotMatch(await res.text(), /VERSIONS_KEY|BOARD_KEY|DASHBOARD_PASSWORD|Cloudflare|Settings|Variables/);
  }
  // тот же ключ в заголовке проходит проверку (дальше — воркер go, которого в тесте нет)
  assert.notEqual((await put('https://daetotyoma.com/admin/versions/minion2-nas', { 'X-Board-Key': env.VERSIONS_KEY })).status, 401);
});

test('оценка: heartbeat_hours 0 — отчёты только по событию, молчание не stale', () => {
  const last = { project: 'ev', event: 'heartbeat', ok: true, reported_at: '2026-01-01T00:00:00Z' };
  assert.equal(assess({ id: 'ev', heartbeat_hours: 0 }, last, null, Date.parse('2026-11-26T00:00:00Z')).state, 'ok');
  assert.equal(assess({ id: 'ev' }, last, null, Date.parse('2026-11-26T00:00:00Z')).state, 'stale');
});
