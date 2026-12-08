// Правило Тёмы 08.12.2026: короткая ссылка не начинается с go. — хост go. не выдаётся и не показывается, но старые адреса работают.
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../workers/go/src/index.mjs';
import { shownAddress, isGoAddress, SHORT_URL } from '../shared/site.mjs';
import { STYLE } from '../shared/tgpost.mjs';
import { migratedEnv } from './setup/d1.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const skip = sqlite ? false : 'в этой версии Node нет node:sqlite';
const AUTH = { authorization: `Basic ${Buffer.from('admin:secret').toString('base64')}`, 'content-type': 'application/json' };
const api = async (env, path, init = {}) => worker.fetch(new Request(`https://go.daetotyoma.com${path}`, { headers: AUTH, ...init }), env, { waitUntil: () => {} });
const makeEnv = async () => Object.assign(await migratedEnv(), { DASHBOARD_PASSWORD: 'secret' });

test('create_link на адрес с хостом go. — отказ с причиной, ничего не создано', { skip }, async () => {
  const env = await makeEnv();
  const res = await api(env, '/api/links', { method: 'POST', body: JSON.stringify({ url: 'https://go.daetotyoma.com/tg-collabs' }) });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /go\./);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM links').get().n, 0);
});

test('своё имя без сети показывается на telegram., а не на go.', { skip }, async () => {
  const env = await makeEnv();
  const res = await api(env, '/api/links', { method: 'POST', body: JSON.stringify({ url: 'https://example.com/shop', slug: 'moy-mikrofon' }) });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).short, `${SHORT_URL}/moy-mikrofon`);
  const list = await (await api(env, '/api/links')).json();
  assert.ok(list.links.every((l) => !/\/\/go\./.test(l.short)), 'в списке нет адресов с go.');
});

test('старый go.-адрес и новый telegram.-адрес ведут в одно место (одна запись ссылки, счётчик общий)', { skip }, async () => {
  const env = await makeEnv();
  env.DB.raw.prepare('INSERT INTO links (slug, url, note, created_at) VALUES (?,?,?,?)').run('tg-collabs', 'https://daetotyoma.com/collabs/', '', '2026-11-01T10:00:00.000Z');
  for (const host of ['go.daetotyoma.com', 'telegram.daetotyoma.com']) {
    const res = await worker.fetch(new Request(`https://${host}/tg-collabs?s=tg-post`), env, { waitUntil: () => {} });
    assert.equal(res.status, 302, host);
    assert.match(res.headers.get('location'), /^https:\/\/daetotyoma\.com\/collabs\//, host);
  }
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM links').get().n, 1, 'новой строки не появилось');
});

test('shownAddress заменяет хост go. и сохраняет путь и метку; чужие адреса не трогает', () => {
  assert.ok(isGoAddress('https://go.daetotyoma.com/x'));
  assert.equal(shownAddress('https://go.daetotyoma.com/tg-collabs?s=tg-post'), `${SHORT_URL}/tg-collabs?s=tg-post`);
  assert.equal(shownAddress('https://tiktok.daetotyoma.com/abc'), 'https://tiktok.daetotyoma.com/abc');
});

test('футер постов берёт адрес без go.', () => {
  assert.equal(STYLE.footer.url, `${SHORT_URL}/tg-collabs?s=tg-post`);
  assert.ok(!/go\./.test(STYLE.footer.label));
});
