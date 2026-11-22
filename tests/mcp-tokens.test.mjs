// Токены MCP с именами (решение Тёмы 21.11.2026): разбор MCP_TOKENS (functions/_lib/mcp-tokens.mjs) и подпись на доске
// (functions/_lib/commands.mjs) — имя берётся из токена, а не из запроса; принимать и отклонять задачи может только директор.
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTokens, whoIs, canReview, REVIEWERS } from '../functions/_lib/mcp-tokens.mjs';
import { run } from '../functions/_lib/commands.mjs';

const M = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2', D = 'ffeeddccbbaa99887766554433221100ffeeddcc', R = '0123456789abcdef0123456789abcdef01234567';
const NAMED = `маркетолог=${M}:write; директор=${D}:write\n${R}`;
const bearer = (t) => `Bearer ${t}`;

test('parseTokens: имя=токен:право, старая запись без имени, base64 с «=» на конце', () => {
  assert.deepEqual(parseTokens(NAMED), [
    { token: M, right: 'write', name: 'маркетолог' },
    { token: D, right: 'write', name: 'директор' },
    { token: R, right: 'read', name: null },
  ]);
  assert.deepEqual(parseTokens(' безопасник = abc123 : write ; '), [{ token: 'abc123', right: 'write', name: 'безопасник' }], 'пробелы вокруг частей не мешают');
  assert.deepEqual(parseTokens('QWxhZGRpbg==:write;QWxh='), [
    { token: 'QWxhZGRpbg==', right: 'write', name: null },
    { token: 'QWxh=', right: 'read', name: null },
  ], 'base64 без имени остаётся безымянным токеном целиком');
  assert.deepEqual(parseTokens('бот=QWxhZGRpbg==:read'), [{ token: 'QWxhZGRpbg==', right: 'read', name: 'бот' }]);
  assert.deepEqual(parseTokens('tok:admin'), [{ token: 'tok', right: 'read', name: null }], 'неизвестное право — read');
  assert.deepEqual(parseTokens(''), []);
  assert.deepEqual(parseTokens(undefined), []);
});

test('whoIs: порядок записей не важен, имя и право — по самому токену', () => {
  const reversed = `${R}\nдиректор=${D}:write;маркетолог=${M}:write`;
  for (const raw of [NAMED, reversed]) {
    assert.deepEqual(whoIs(raw, bearer(M)), { right: 'write', name: 'маркетолог' });
    assert.deepEqual(whoIs(raw, bearer(D)), { right: 'write', name: 'директор' });
    assert.deepEqual(whoIs(raw, bearer(R)), { right: 'read', name: null });
  }
  assert.equal(whoIs(NAMED, bearer('маркетолог')), null, 'имя — не токен');
  assert.equal(whoIs(NAMED, bearer(M.slice(0, -1))), null);
  assert.equal(whoIs(NAMED, `Basic ${M}`), null);
  assert.equal(whoIs(NAMED, ''), null);
  assert.equal(whoIs(`${M}:write`, `bearer ${M}`)?.right, 'write', 'старая запись работает как раньше');
});

test('canReview: директор — да, остальные имена — нет; безымянный — только пока в записи нет имён', () => {
  assert.deepEqual(REVIEWERS, ['директор']);
  assert.equal(canReview(NAMED, whoIs(NAMED, bearer(D))), true);
  assert.equal(canReview(NAMED, whoIs(NAMED, bearer(M))), false);
  assert.equal(canReview(NAMED, whoIs(NAMED, bearer(R))), false, 'забытый безымянный токен рядом с именными не принимает задачи');
  assert.equal(canReview(`${M}:write;${D}:write`, { right: 'write', name: null }), true, 'старая запись без имён — как раньше');
  assert.equal(canReview(`Директор=${D}:write`, whoIs(`Директор=${D}:write`, bearer(D))), true, 'регистр имени не важен');
  assert.equal(canReview(NAMED, null), false);
});

/** Контекст команды без сети: запросы к воркеру go записываются, ответ — заметка #7. */
function fakeCtx(extra) {
  const calls = [];
  const ctx = {
    actor: 'mcp', agent: null, agentVerified: false, canReview: false, client: {}, ...extra,
    callGo: async (path, init) => { calls.push({ path, body: JSON.parse(init.body) }); return { ok: true, status: 201, data: { note: { id: 7, score: 0, status: 'approved' }, from: 'done' } }; },
  };
  return { ctx, calls };
}

test('board_post: у именованного токена подпись из токена, author из запроса не действует', async () => {
  const { ctx, calls } = fakeCtx({ agent: 'маркетолог', agentVerified: true });
  const r = await run('board_post', ctx, { text: 'Отчёт за неделю', author: 'директор', kind: 'report' });
  assert.equal(r.ok, true);
  assert.equal(calls[0].body.author, 'маркетолог');
  assert.equal(calls[0].body.voter, 'agent:маркетолог');
  const again = await run('board_post', ctx, { text: 'Без автора' });
  assert.equal(again.ok, true, 'author не нужен');
  assert.equal(calls[1].body.author, 'маркетолог');
});

test('board_post: безымянный токен подписывается как раньше и без author не пишет', async () => {
  const { ctx, calls } = fakeCtx({});
  assert.equal((await run('board_post', ctx, { text: 'Привет', author: 'маркетолог' })).ok, true);
  assert.equal(calls[0].body.author, 'маркетолог');
  assert.match((await run('board_post', ctx, { text: 'Привет' })).error, /Нужен автор/);
});

test('board_vote и board_status: by из токена; approved и rejected — только директор', async () => {
  const marketer = fakeCtx({ agent: 'маркетолог', agentVerified: true });
  assert.equal((await run('board_vote', marketer.ctx, { id: 7, dir: 'up', by: 'директор' })).ok, true);
  assert.equal(marketer.calls[0].body.voter, 'agent:маркетолог');
  assert.equal((await run('board_status', marketer.ctx, { id: 7, status: 'done', by: 'директор' })).ok, true);
  assert.deepEqual([marketer.calls[1].body.by, marketer.calls[1].body.voter], ['маркетолог', 'agent:маркетолог']);
  for (const status of ['approved', 'rejected']) {
    const r = await run('board_status', marketer.ctx, { id: 7, status, by: 'директор' });
    assert.equal(r.ok, false, `маркетолог не ставит ${status}`);
    assert.match(r.error, /можно только директору/);
  }
  assert.equal((await run('board_post', marketer.ctx, { text: 'Сразу принятая задача', kind: 'task', status: 'approved' })).ok, false, 'и не создаёт задачу сразу принятой');
  assert.equal(marketer.calls.length, 2, 'запрещённое до воркера не доходит');

  const director = fakeCtx({ agent: 'директор', agentVerified: true, canReview: true });
  assert.equal((await run('board_status', director.ctx, { id: 7, status: 'approved' })).ok, true);
  assert.equal(director.calls[0].body.by, 'директор');

  const key = fakeCtx({ actor: 'key', agent: 'директор' });
  assert.equal((await run('board_status', key.ctx, { id: 7, status: 'approved', by: 'директор' })).ok, false, 'общий ключ доски имени не доказывает');
  const admin = fakeCtx({ actor: 'admin' });
  assert.equal((await run('board_status', admin.ctx, { id: 7, status: 'rejected', by: 'админ' })).ok, true, 'Тёма в админке может всё');
  const legacy = fakeCtx({ canReview: true });
  assert.equal((await run('board_status', legacy.ctx, { id: 7, status: 'approved', by: 'директор' })).ok, true, 'старая запись без имён — как раньше');
  assert.equal(legacy.calls[0].body.by, 'директор');
});

test('board_archive: в архив убирают и возвращают только директор и Тёма в админке', async () => {
  const marketer = fakeCtx({ agent: 'маркетолог', agentVerified: true });
  const no = await run('board_archive', marketer.ctx, { id: 7, reason: 'не нужна' });
  assert.equal(no.ok, false);
  assert.match(no.error, /только директор/);
  assert.equal(marketer.calls.length, 0, 'запрещённое до воркера не доходит');

  const director = fakeCtx({ agent: 'директор', agentVerified: true, canReview: true });
  assert.equal((await run('board_archive', director.ctx, { id: 7, reason: 'заменена → #9', by: 'маркетолог' })).ok, true);
  assert.deepEqual([director.calls[0].path, director.calls[0].body.archived, director.calls[0].body.reason, director.calls[0].body.by], ['/api/board/7/archive', true, 'заменена → #9', 'директор']);
  await run('board_archive', director.ctx, { id: 7, archived: false });
  assert.equal(director.calls[1].body.archived, false, 'archived=false возвращает из архива');

  assert.equal((await run('board_archive', fakeCtx({ actor: 'key', agent: 'директор' }).ctx, { id: 7, reason: 'дубль', by: 'директор' })).ok, false, 'общий ключ доски имени не доказывает');
  assert.equal((await run('board_archive', fakeCtx({ actor: 'public' }).ctx, { id: 7, reason: 'дубль' })).ok, false, 'с открытой доски в архив не убрать');
  assert.equal((await run('board_archive', fakeCtx({ actor: 'admin' }).ctx, { id: 7, reason: 'сделано', by: 'админ' })).ok, true, 'Тёма в админке может');
});

