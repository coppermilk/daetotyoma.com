// Вход MCP по роли (functions/_lib/mcp-tokens.mjs) и права команд доски по роли (functions/_lib/commands.mjs). Решения Тёмы 21.11
// и 23.11.2026: один агент не подпишется другим, запись — только роли из команды, принимает работу тимлид. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTokens, whoIs, resolveRole, canReview, OWNER, forgetRoles, bearerOf, refusalOf, REFUSALS } from '../functions/_lib/mcp-tokens.mjs';
import { run } from '../functions/_lib/commands.mjs';

const RAW = 'маркетолог=tok-m:write; директор=tok-d:write\nold-read; old-write:write';

test('parseTokens: имя=токен:право, старая запись без имени, base64 с «=» на конце', () => {
  const t = parseTokens(RAW);
  assert.deepEqual(t.map((x) => [x.name, x.token, x.right]), [['маркетолог', 'tok-m', 'write'], ['директор', 'tok-d', 'write'], [null, 'old-read', 'read'], [null, 'old-write', 'write']]);
  assert.deepEqual(parseTokens('abc==:write')[0], { token: 'abc==', right: 'write', name: null });
  assert.deepEqual(parseTokens(''), []);
});

test('whoIs: имя и право — по самому токену, порядок записей не важен', () => {
  assert.deepEqual(whoIs(RAW, 'Bearer tok-d'), { right: 'write', name: 'директор' });
  assert.deepEqual(whoIs(RAW, 'bearer old-read'), { right: 'read', name: null });
  assert.equal(whoIs(RAW, 'Bearer nope'), null);
  assert.equal(whoIs(RAW, 'Basic xyz'), null);
  // терпимый разбор: хвостовые пробелы и случайное второе «Bearer» из секрета окружения
  assert.deepEqual([bearerOf('Bearer tok-d  '), bearerOf('Bearer Bearer tok-d'), bearerOf('Basic abc'), bearerOf(''), bearerOf('Bearer')], ['tok-d', 'tok-d', null, null, null]);
  assert.equal(whoIs(RAW, 'Bearer Bearer tok-d').name, 'директор');
});

test('причина 401 словами: не Bearer, токен не найден, запись без роли', () => {
  assert.equal(refusalOf({}, 'Basic abc', null), REFUSALS.not_bearer);
  assert.equal(refusalOf({}, '', null), REFUSALS.not_bearer);
  assert.equal(refusalOf({}, 'Bearer dt_x', null), REFUSALS.unknown_token);
  assert.equal(refusalOf({}, 'Bearer tok', { kind: 'unknown', name: 'кто-то' }), REFUSALS.legacy_no_role);
  assert.match(REFUSALS.not_bearer, /Basic/);
  assert.match(REFUSALS.unknown_token, /новый токен/);
});

const ROLES = { ceo: { id: 'ceo', name: 'ceo', kind: 'ceo', state: 'active' }, director: { id: 'director', name: 'директор', kind: 'lead', state: 'active' }, marketer: { id: 'marketer', name: 'маркетолог', kind: 'worker', state: 'paused', pause_note: 'два прогона пусто' } };
const byToken = { 'dt_ceo': ROLES.ceo, 'dt_dir': ROLES.director };
const fakeGo = (log = []) => async (path, init) => {
  const body = JSON.parse(init.body); log.push(body);
  const role = body.token ? byToken[body.token] : Object.values(ROLES).find((r) => r.name === String(body.name).toLowerCase());
  return role ? { ok: true, status: 200, data: { role } } : { ok: false, status: 404, data: { error: 'unknown' } };
};

test('resolveRole: токен роли из D1, именованная запись MCP_TOKENS → роль по имени, пауза → только чтение, неизвестный — null', async () => {
  forgetRoles();
  const env = { MCP_TOKENS: RAW };
  const log = [];
  const ceo = await resolveRole(env, fakeGo(log), 'Bearer dt_ceo');
  assert.deepEqual([ceo.id, ceo.kind, ceo.right, ceo.legacy], ['ceo', 'ceo', 'write', false]);
  const dir = await resolveRole(env, fakeGo(log), 'Bearer tok-d');
  assert.deepEqual([dir.id, dir.kind, dir.right, dir.legacy], ['director', 'lead', 'write', true]);
  assert.equal(log.at(-1).name, 'директор', 'роль старого токена ищется по имени, сам токен воркеру не уходит');
  const paused = await resolveRole(env, fakeGo(log), 'Bearer tok-m');
  assert.deepEqual([paused.id, paused.state, paused.right], ['marketer', 'paused', 'read']);
  const reader = await resolveRole(env, fakeGo(log), 'Bearer old-read');
  assert.deepEqual([reader.id, reader.kind, reader.right], [null, 'reader', 'read']);
  assert.equal(await resolveRole(env, fakeGo(log), 'Bearer dt_unknown'), null);
  assert.equal(await resolveRole(env, fakeGo(log), ''), null);
  const n = log.length;
  await resolveRole(env, fakeGo(log), 'Bearer dt_ceo');
  assert.equal(log.length, n, 'повторный запрос — из кэша');
  assert.deepEqual([canReview(dir), canReview(ceo), canReview(OWNER), canReview(null)], [true, false, true, false]);
});

function fakeCtx(role) {
  const calls = [];
  const ctx = {
    actor: role?.kind === 'owner' ? 'admin' : 'mcp', agent: role?.name || null, agentVerified: !!role?.id, role, client: {},
    callGo: async (path, init) => { calls.push({ path, body: JSON.parse(init.body) }); return { ok: true, status: 201, data: { note: { id: 7, score: 0, status: 'approved' }, from: 'done' } }; },
  };
  return { ctx, calls };
}

test('board_post: роль уходит воркеру как actor_id, author из запроса не действует, план задачи передаётся', async () => {
  const { ctx, calls } = fakeCtx(ROLES.director);
  const r = await run('board_post', ctx, { text: 'ЧТО: пост', author: 'ceo', kind: 'task', assignee: 'marketer', due: '2026-11-30', expect: 'вышел', metric: 'м', board: 'public' });
  assert.equal(r.ok, true);
  const b = calls[0].body;
  assert.deepEqual([b.actor_id, b.voter, b.board, b.assignee, b.due, b.expect, b.metric], ['director', 'agent:director', 'admin', 'marketer', '2026-11-30', 'вышел', 'м']);
  assert.equal(b.author, 'ceo', 'author доезжает до воркера только как подсказка — подпись ставит воркер по роли');
  const none = await run('board_post', fakeCtx(null).ctx, { text: 'без роли' });
  assert.match(none.error, /Нужна роль/);
});

test('board_status и board_archive: approved/rejected и архив — только тимлид, ceo, Тёма; работник до воркера не доходит', async () => {
  const worker = fakeCtx({ ...ROLES.marketer, state: 'active' });
  assert.equal((await run('board_status', worker.ctx, { id: 7, status: 'done' })).ok, true);
  assert.deepEqual([worker.calls[0].body.status, worker.calls[0].body.actor_id], ['done', 'marketer']);
  for (const status of ['approved', 'rejected']) {
    const r = await run('board_status', worker.ctx, { id: 7, status });
    assert.equal(r.ok, false, `работник не ставит ${status}`);
    assert.match(r.error, /тимлид/);
  }
  assert.equal(worker.calls.length, 1, 'запрещённое до воркера не доходит');
  const no = await run('board_archive', worker.ctx, { id: 7, reason: 'не нужна' });
  assert.match(no.error, /тимлид или Тёма/);

  const director = fakeCtx(ROLES.director);
  assert.equal((await run('board_status', director.ctx, { id: 7, status: 'approved' })).ok, true);
  assert.equal((await run('board_archive', director.ctx, { id: 7, reason: 'заменена → #9' })).ok, true);
  assert.deepEqual([director.calls[1].path, director.calls[1].body.archived, director.calls[1].body.reason, director.calls[1].body.actor_id], ['/api/board/7/archive', true, 'заменена → #9', 'director']);
  const admin = fakeCtx(OWNER);
  assert.equal((await run('board_status', admin.ctx, { id: 7, status: 'rejected' })).ok, true, 'Тёма в админке может всё');
  assert.equal(admin.calls[0].body.actor_id, 'admin');
  const ceo = fakeCtx(ROLES.ceo);
  assert.equal((await run('board_status', ceo.ctx, { id: 7, status: 'approved' })).ok, true, 'ceo доходит до воркера: тот решит, чья это задача');
  assert.equal((await run('board_plan', ceo.ctx, { id: 7, due: '2026-12-01', expect: '' })).ok, true);
  assert.deepEqual([ceo.calls[1].path, ceo.calls[1].body.due, ceo.calls[1].body.expect], ['/api/board/7/plan', '2026-12-01', '']);
});

test('team_hire и team_update — только владелец; team_state уходит воркеру с ролью', async () => {
  const dir = fakeCtx(ROLES.director);
  dir.ctx.callGo = async (path, init) => { dir.calls.push({ path, body: JSON.parse(init.body) }); return { ok: true, status: 200, data: { role: { id: 'marketer', name: 'маркетолог', state: 'paused' } } }; };
  assert.match((await run('team_hire', dir.ctx, { id: 'seo', name: 'сеошник' })).error, /только Тёма/);
  assert.match((await run('team_update', dir.ctx, { id: 'seo', zone: 'x' })).error, /только Тёма/);
  assert.equal((await run('team_state', dir.ctx, { id: 'marketer', action: 'pause', note: 'пусто два прогона' })).ok, true);
  assert.deepEqual([dir.calls[0].path, dir.calls[0].body.actor_id, dir.calls[0].body.note], ['/api/team/marketer/pause', 'director', 'пусто два прогона']);
  assert.match((await run('team_state', dir.ctx, { id: 'Bad Id', action: 'pause' })).error, /латиница/);
});
