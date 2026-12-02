// Стоп запусков по лимиту плана Claude (№345, workers/go/src/limit.mjs): при ≥75 % любого окна или «отключить всех» будильник
// никого не будит и обход не ищет событий; ниже — работают; окно с прошедшим сбросом не считается; отказ роли — без слова «лимит».
// Без сети и базы. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMIT, STOP_REPLY, parseLimit, limitStop, applyLimit, ownerStopTask, nextWeeklyReset } from '../workers/go/src/limit.mjs';
import { dispatch, sweep, memoryStore } from '../workers/go/src/wake.mjs';
import { ROUTINES, TOKENS_VAR } from '../shared/wake.mjs';
import { viennaIso } from '../functions/_lib/commands.mjs';

const NOW = Date.parse('2026-12-01T10:00:00Z'), H = 3_600_000;
const TOK = 'sk-ant-oat01-' + 'l'.repeat(24);
Object.assign(ROUTINES, { dev: 'trig_lllll1' });
const env = { [TOKENS_VAR]: JSON.stringify({ dev: TOK }), WAKE_QUIET: 'off' };
const roles = new Map([['dev', { id: 'dev', name: 'dev', kind: 'worker', state: 'active', mode: 'agent', last_seen_at: null }]]);
const ev = { role: 'dev', event: 'task_assigned', note: 1, from: 'lead', urgent: true };
const fetchOk = () => { const f = async () => { f.n++; return { ok: true, status: 200 }; }; f.n = 0; return f; };

test('limitStop: порог 75 % любого окна; ниже — null; прошедший сброс не считается; «отключить всех» — без срока', () => {
  assert.equal(LIMIT.stopPct, 75);
  const st = (fh, sd, extra = {}) => ({ five_hour: fh, seven_day: sd, ...extra });
  assert.equal(limitStop(st({ pct: 50, resets_at: NOW + H }, null), NOW), null, '50 % — работают');
  assert.equal(limitStop(st({ pct: 74.9, resets_at: NOW + H }, { pct: 10, resets_at: NOW + 48 * H }), NOW), null);
  assert.deepEqual(limitStop(st({ pct: 80, resets_at: NOW + H }, null), NOW), { reason: 'five_hour', resets_at: NOW + H, stop_pct: 75 }, '80 % — стоп');
  assert.deepEqual(limitStop(st({ pct: 75, resets_at: NOW + H }, { pct: 90, resets_at: NOW + 48 * H }), NOW), { reason: 'seven_day', resets_at: NOW + 48 * H, stop_pct: 75 }, 'два окна — до позднего сброса');
  assert.deepEqual(limitStop({ five_hour: { pct: 61, stop_pct: 60, resets_at: NOW + H } }, NOW), { reason: 'five_hour', resets_at: NOW + H, stop_pct: 60 }, 'расход достиг сохранённого порога — стоп');
  assert.equal(limitStop({ five_hour: { pct: 60, stop_pct: 61, resets_at: NOW + H } }, NOW), null, 'расход ниже порога — работаем');
  assert.equal(limitStop(st({ pct: 99, resets_at: NOW - 1 }, null), NOW), null, 'окно сбросилось — работают сами');
  assert.deepEqual(limitStop(st(null, null, { stop_all: true }), NOW), { reason: 'all', resets_at: null });
  assert.equal(limitStop(null, NOW), null);
  assert.equal(limitStop('{битый', NOW), null, 'битое состояние — как пустое');
});

test('applyLimit: проверяет ввод, пустой процент убирает окно, не переданное остаётся', () => {
  const r = applyLimit(null, { five_hour: '80', five_hour_resets: new Date(NOW + 2 * H).toISOString() }, NOW, 'Тёма');
  assert.deepEqual(r.state.five_hour, { pct: 80, stop_pct: 75, resets_at: NOW + 2 * H });
  assert.equal(r.state.by, 'Тёма');
  assert.equal(applyLimit(null, { five_hour: 65, five_hour_stop_pct: 60, five_hour_resets: NOW + H }, NOW).state.five_hour.stop_pct, 60);
  const kept = applyLimit(r.state, { stop_all: true }, NOW).state;
  assert.deepEqual(kept.five_hour, { pct: 80, stop_pct: 75, resets_at: NOW + 2 * H }, 'флаг не стирает проценты');
  assert.equal(kept.stop_all, true);
  assert.equal(applyLimit(kept, { five_hour: '' }, NOW).state.five_hour, null, 'пусто — окно убрано');
  assert.equal(applyLimit(kept, { stop_all: '0' }, NOW).state.stop_all, false);
  assert.match(applyLimit(null, { five_hour: 120, five_hour_resets: NOW + H }, NOW).error, /0 до 100/);
  assert.match(applyLimit(null, { five_hour: 80 }, NOW).error, /время сброса/);
  assert.match(applyLimit(null, { five_hour: 80, five_hour_resets: NOW - H }, NOW).error, /прошло/);
  assert.match(applyLimit(null, { five_hour: 80, five_hour_resets: NOW + 6 * H }, NOW).error, /дальше/);
  assert.equal(applyLimit(null, { seven_day: '76,5', seven_day_resets: NOW + 6 * 24 * H }, NOW).state.seven_day.pct, 76.5);
  assert.deepEqual(parseLimit(JSON.stringify(r.state), NOW).five_hour, r.state.five_hour);
});

test('еженедельный сброс по Вене учитывает летнее время и обнуляет прошедший процент', () => {
  const beforeDst = Date.parse('2026-03-29T00:00:00Z');
  assert.equal(nextWeeklyReset(beforeDst, { weekday: 2, time: '04:00' }), Date.parse('2026-03-31T02:00:00Z'));
  const expired = parseLimit({ seven_day: { pct: 82, resets_at: beforeDst - 1 }, weekly_rule: { weekday: 2, time: '04:00' } }, beforeDst);
  assert.equal(expired.seven_day.pct, 0);
  assert.equal(expired.seven_day.resets_at, nextWeeklyReset(beforeDst, { weekday: 2, time: '04:00' }));
});

test('dispatch: при 80 % — ни одного запуска, даже срочного; при 50 % — работают; ручной пуск Тёмы проходит', async () => {
  const stop80 = limitStop({ five_hour: { pct: 80, resets_at: NOW + H } }, NOW);
  const f = fetchOk();
  const r = await dispatch(env, [ev], { store: memoryStore(), fetchFn: f, byId: roles, now: NOW, stop: stop80 });
  assert.equal(r[0].state, 'deferred');
  assert.equal(r[0].detail, 'стоп запусков');
  assert.equal(f.n, 0, '80 % → 0 запусков');
  const g = fetchOk();
  const ok = await dispatch(env, [ev], { store: memoryStore(), fetchFn: g, byId: roles, now: NOW, stop: limitStop({ five_hour: { pct: 50, resets_at: NOW + H } }, NOW) });
  assert.equal(ok[0].state, 'sent');
  assert.equal(g.n, 1, '50 % → работают');
  const m = fetchOk();
  const man = await dispatch(env, [{ role: 'dev', event: 'manual', note: null, from: 'admin', urgent: true }], { store: memoryStore(), fetchFn: m, byId: roles, now: NOW, stop: stop80, manual: true });
  assert.equal(man[0].state, 'sent', 'кнопка проверки подключения — решение Тёмы, не стоп');
});

test('sweep при стопе событий не ищет и не будит', async () => {
  const f = fetchOk();
  const tasks = [{ id: 1, kind: 'task', role: 'lead', assignee: 'dev', status: 'open', due: '2026-11-01', level: 'urgent', task_no: 1, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }];
  const r = await sweep(env, { store: memoryStore(), fetchFn: f, now: NOW, roles: [...roles.values()], tasks, stop: { reason: 'all', resets_at: null } });
  assert.deepEqual(r, [{ state: 'stopped', detail: 'all' }]);
  assert.equal(f.n, 0);
});

test('агент о лимите не знает: отказ роли без процента и слова «лимит»; задача Тёме — одна на окно и сброс', () => {
  assert.doesNotMatch(STOP_REPLY, /лимит|%|процент|токен/i);
  const t = ownerStopTask({ reason: 'five_hour', resets_at: NOW + H });
  assert.equal(t.assignee, 'admin');
  assert.equal(t.ref, `limit-stop:five_hour:${NOW + H}`);
  assert.match(t.text, /сброс 01\.12, 12:00 по Вене/);
  assert.match(ownerStopTask({ reason: 'all', resets_at: null }).text, /до снятия в админке/);
});

test('viennaIso: поле datetime-local — время по Вене (зима +1, лето +2), ISO с зоной — как есть', () => {
  assert.equal(viennaIso('2026-12-01T15:30'), '2026-12-01T14:30:00.000Z');
  assert.equal(viennaIso('2026-07-01T15:30'), '2026-07-01T13:30:00.000Z');
  assert.equal(viennaIso('2026-12-01T15:30:00Z'), '2026-12-01T15:30:00Z');
});

test('лимит живёт только в коде: в инструкции рутины, сигнале будильника, регламенте и скиллах его нет', async () => {
  const { readFileSync, readdirSync, existsSync } = await import('node:fs');
  const { tokenPrompt } = await import('../functions/_lib/team.mjs');
  const { wakeText } = await import('../shared/wake.mjs');
  const LIM = /лимит[а-я]* (плана|токен)|75 ?%|стоп запусков|rate_limits/i;
  assert.doesNotMatch(tokenPrompt(), LIM, 'инструкция рутины');
  assert.doesNotMatch(wakeText([{ event: 'task_assigned', note: 1, no: 1, from: 'lead' }]), LIM, 'сигнал будильника');
  assert.doesNotMatch(readFileSync(new URL('../docs/TEAM.md', import.meta.url), 'utf8'), LIM, 'регламент');
  const skills = new URL('../skills/', import.meta.url);
  for (const d of readdirSync(skills)) {
    const f = new URL(`${d}/SKILL.md`, skills);
    if (existsSync(f)) assert.doesNotMatch(readFileSync(f, 'utf8'), LIM, `скилл ${d}`);
  }
});

test('страница «Стоп запусков»: раздел «Команда», формы пишут в /admin/limit, стилей и скриптов в разметке нет', async () => {
  const { limitPage, limitInput } = await import('../functions/_lib/limit.mjs');
  const { href, pageOf } = await import('../functions/_lib/nav.mjs');
  assert.equal(href('team.limit'), '/admin/team/limit/');
  assert.equal(pageOf('/admin/team/limit/').section, 'team');
  const stopped = await limitPage({ d: { five_hour: { pct: 80, resets_at: NOW + H }, seven_day: null, stop_all: false, stop: { reason: 'five_hour', resets_at: NOW + H }, stop_pct: 75 }, msg: '', now: NOW }).text();
  assert.match(stopped, /Запуски стоят/);
  assert.match(stopped, /Окно 5 часов, до 01\.12, 12:00 по Вене/);
  assert.equal(stopped.match(/<form method="post" action="\/admin\/limit"/g).length, 2, 'проценты и «отключить всех»');
  assert.match(stopped, /type="range" name="five_hour_stop_pct"/);
  assert.match(stopped, /стоп: 75 %/);
  assert.match(stopped, /Сейчас использовано, %/);
  assert.match(stopped, /Разовое, до 01\.12, 12:00 по Вене/);
  assert.match(stopped, /Повторяется каждую неделю/);
  const main = stopped.slice(stopped.indexOf('<main'));
  assert.doesNotMatch(main, /<style|<script(?![^>]*\ssrc=)|\sstyle=/, 'стили — только admin.css (CSP)');
  const idle = await limitPage({ d: { five_hour: null, seven_day: null, stop_all: false, stop: null, stop_pct: 75 }, msg: '' }).text();
  assert.match(idle, /Запуски идут/);
  assert.deepEqual(limitInput(new Map([['only', 'stop_all'], ['stop_all', '1']])), { stop_all: true });
});
