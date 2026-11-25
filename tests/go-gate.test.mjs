// Замок перебора воркера go (workers/go/src/gate.mjs) на настоящем SQLite: ключ счётчика — IP у людей и зона сайта
// у его подзапросов (CF-Worker), чтобы чужие воркеры с общего адреса Cloudflare не запирали админку и MCP (#188, #189).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gate, failKey, FAIL_LIMIT, LOCK_SECONDS, AUTH_FAIL_SCHEMA } from '../workers/go/src/gate.mjs';
import { LINK_DOMAIN } from '../shared/site.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const skip = sqlite ? false : 'в этой версии Node нет node:sqlite';

function d1() {
  const db = new sqlite.DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql) };
}
async function freshEnv() { const env = { DB: d1() }; await env.DB.prepare(AUTH_FAIL_SCHEMA).run(); return env; }

const POOL_IP = '104.28.0.1'; // общий исходящий адрес Cloudflare (пример)
const GOOD = 'Basic ' + btoa('admin:right'), BAD = 'Basic ' + btoa('admin:wrong');
const req = (auth, worker) => new Request('https://go.example/api/links', { headers: { 'cf-connecting-ip': POOL_IP, ...(auth ? { authorization: auth } : {}), ...(worker ? { 'cf-worker': worker } : {}) } });
const check = (_env, r) => r.headers.get('authorization') === GOOD;
const NOW = 1_800_000_000_000;

test('ключ: IP у людей, w:<зона> у подзапросов сайта, чужая зона в CF-Worker ключ не меняет', () => {
  assert.equal(failKey(req(BAD)), POOL_IP);
  assert.equal(failKey(req(BAD, LINK_DOMAIN)), `w:${LINK_DOMAIN}`);
  assert.equal(failKey(req(BAD, LINK_DOMAIN.toUpperCase())), `w:${LINK_DOMAIN}`);
  assert.equal(failKey(req(BAD, 'someone-else.dev')), POOL_IP);
  assert.equal(failKey(new Request('https://go.example/')), 'unknown');
});

test('вызов сайт→воркер не блокируется: 10 неверных с того же IP без CF-Worker → запрос сайта с верным паролем = ok', { skip }, async () => {
  const env = await freshEnv();
  for (let i = 0; i < FAIL_LIMIT; i++) await gate(env, req(BAD), check, { now: NOW });
  assert.deepEqual(await gate(env, req(BAD), check, { now: NOW + 1 }), { locked: true }, 'адрес пула заперт');
  assert.deepEqual(await gate(env, req(GOOD, LINK_DOMAIN), check, { now: NOW + 2 }), { ok: true }, 'сайт проходит');
  // чужой воркер с того же адреса (своя зона в CF-Worker) — по-прежнему под замком IP
  assert.deepEqual(await gate(env, req(GOOD, 'someone-else.dev'), check, { now: NOW + 3 }), { locked: true });
});

test('10 неверных с CF-Worker сайта → 429 этому же ключу, IP и люди не задеты; через час замок снят', { skip }, async () => {
  const env = await freshEnv();
  const results = [];
  for (let i = 0; i < FAIL_LIMIT; i++) results.push(await gate(env, req(BAD, LINK_DOMAIN), check, { now: NOW }));
  assert.deepEqual(results.at(-1), { locked: true }, 'десятая неверная запирает');
  assert.deepEqual(results.slice(0, -1).filter((r) => r.locked), [], 'первые девять — просто 401');
  assert.deepEqual(await gate(env, req(GOOD, LINK_DOMAIN), check, { now: NOW + 1 }), { locked: true }, 'даже верный пароль ждёт');
  assert.deepEqual(await gate(env, req(GOOD), check, { now: NOW + 1 }), { ok: true }, 'IP без CF-Worker не заперт');
  assert.deepEqual(await gate(env, req(GOOD, LINK_DOMAIN), check, { now: NOW + LOCK_SECONDS * 1000 + 1 }), { ok: true });
});

test('без Authorization попытка не считается; лимиты не ослаблены', { skip }, async () => {
  const env = await freshEnv();
  for (let i = 0; i < FAIL_LIMIT * 2; i++) assert.deepEqual(await gate(env, req(null), check, { now: NOW }), { ok: false });
  assert.equal(FAIL_LIMIT, 10);
  assert.equal(LOCK_SECONDS, 3600);
});
