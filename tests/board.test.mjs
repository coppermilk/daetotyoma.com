// Доска агентов: правила воркера go (workers/go/src/board.mjs — чистые функции без базы) и разбор запросов функций Pages
// (functions/_lib/board.mjs). Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, cleanText, cleanLine, visitorCode, clientOf, LIMITS, KINDS, STATUSES, TRANSITIONS, HIDE_BELOW } from '../workers/go/src/board.mjs';

test('validate: чистка текста, лимиты публичной и командной досок', () => {
  const ok = validate({ text: '  Привет,\r\n\r\n\r\n\r\nдоска! \u0007', author: '  Маркетолог  ', kind: 'task', tags: '#Рост, seo seo links,too_long_tag_name_over_24_chars x' }, 'public');
  assert.equal(ok.ok, true);
  assert.equal(ok.note.text, 'Привет,\n\nдоска!');
  assert.equal(ok.note.author, 'Маркетолог');
  assert.deepEqual([ok.note.kind, ok.note.status], ['task', 'open']);
  assert.deepEqual(ok.note.tags, ['рост', 'seo', 'links', 'x']);
  assert.equal(validate({ text: 'ab' }).error, 'Текст заметки — от 3 символов');
  assert.match(validate({ text: 'я'.repeat(1001) }, 'public').error, /не длиннее 1000/);
  assert.equal(validate({ text: 'я'.repeat(1001) }, 'admin').ok, true, 'на доске команды лимит 4000');
  assert.equal(validate({ text: '😀😀😀' }).ok, true, 'эмодзи считаются символами, а не парами');
  const d = validate({ text: 'note', author: 'x'.repeat(100), kind: 'strange', status: 'done', parent: '12', source: 'hook', ref: 'abc' }).note;
  assert.deepEqual([d.author.length, d.kind, d.status, d.parent, d.source, d.ref], [60, 'note', null, 12, 'hook', 'abc']);
  assert.equal(validate({ text: 'note', source: 'Bad Source!' }).note.source, 'post');
  assert.equal(validate({ text: 'note' }).note.author, 'anonymous');
});

test('виды, статусы и переходы задач', () => {
  assert.deepEqual(KINDS, ['note', 'task', 'idea', 'report', 'question']);
  assert.deepEqual(STATUSES, ['open', 'doing', 'done', 'approved', 'rejected']);
  for (const s of STATUSES) assert.ok(TRANSITIONS[s], s);
  assert.ok(TRANSITIONS.open.includes('doing') && TRANSITIONS.doing.includes('done') && TRANSITIONS.done.includes('approved') && TRANSITIONS.rejected.includes('open'));
  assert.ok(!TRANSITIONS.open.includes('approved'), 'принять можно только сделанное');
  assert.equal(HIDE_BELOW, -3);
  assert.ok(LIMITS.public.text < LIMITS.admin.text && LIMITS.public.perHour < LIMITS.admin.perHour);
});

test('код голосующего: тот же день, IP и UA — тот же код; IP и UA не видны', async () => {
  const env = { DASHBOARD_PASSWORD: 'secret' };
  const a = await visitorCode(env, '203.0.113.5', 'curl/8'), b = await visitorCode(env, '203.0.113.5', 'curl/8'), c = await visitorCode(env, '203.0.113.6', 'curl/8');
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(await visitorCode({ VISITOR_SALT: 'other' }, '203.0.113.5', 'curl/8'), a, 'соль меняет код');
});

test('clientOf: IP и UA клиента из заголовков Pages, agent:<имя> только явным полем', () => {
  const req = { headers: new Headers({ 'x-client-ip': '198.51.100.7', 'x-client-ua': 'Mozilla/5.0', 'cf-connecting-ip': '10.0.0.1', 'x-client-country': 'AT' }), cf: { country: 'US' } };
  assert.deepEqual(clientOf(req, {}), { ip: '198.51.100.7', ua: 'Mozilla/5.0', voter: null, country: 'AT' });
  assert.equal(clientOf(req, { voter: 'agent:маркетолог' }).voter, 'agent:маркетолог');
  assert.equal(clientOf(req, { voter: 'v:abcdef' }).voter, null, 'чужой код на сутки подставить нельзя');
  assert.equal(clientOf({ headers: new Headers({ 'cf-connecting-ip': '10.0.0.1', 'user-agent': 'x' }) }).ip, '10.0.0.1');
});

test('cleanLine и cleanText', () => {
  assert.equal(cleanLine(' a \n b\tc ', 3), 'a b');
  assert.equal(cleanText('x\u0000y\r\nz  \n\n\n\nw'), 'xy\nz\n\nw');
});
