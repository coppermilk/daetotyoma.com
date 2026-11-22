// Публичный вид имени ссылки в воркере go (workers/go/src/index.mjs → publicUrl): ролик — слово и код на поддомене, профиль и
// своя страница под именем-словом — корень поддомена, остальные свои имена — go.daetotyoma.com/<имя>. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicUrl, ROOT_RESERVED } from '../workers/go/src/index.mjs';

const env = { LINK_DOMAIN: 'daetotyoma.com', PROFILES: 'telegram=https://t.me/da_eto_tyoma;youtube=https://www.youtube.com/@da_eto_tyoma', PASS_HOSTS: 'link,www,social' };
const go = 'https://go.daetotyoma.com';

test('publicUrl: ролик — слово сети и код на поддомене', () => {
  assert.equal(publicUrl(env, 'tiktok/n23x885', go, 'tiktok:7708801898266004758'), 'https://tiktok.daetotyoma.com/n23x885');
  assert.equal(publicUrl(env, 'youtube/jt5ukdv', go), 'https://youtube.daetotyoma.com/jt5ukdv');
});

test('publicUrl: профиль из PROFILES — корень поддомена', () => {
  assert.equal(publicUrl(env, 'telegram', go, 'url:https://t.me/da_eto_tyoma'), 'https://telegram.daetotyoma.com/');
  assert.equal(publicUrl(env, 'youtube', go), 'https://youtube.daetotyoma.com/');
});

test('publicUrl: своя страница под именем-словом — корень поддомена (revolut.daetotyoma.com)', () => {
  assert.equal(publicUrl(env, 'revolut', go, 'url:https://revolut.me/da_eto_tyoma'), 'https://revolut.daetotyoma.com/');
  assert.equal(publicUrl(env, 'amazon', go, 'url:https://www.amazon.com/shop/da_eto_tyoma'), 'https://amazon.daetotyoma.com/');
});

test('publicUrl: чужой адрес бренд-хеш — слово и четыре знака на поддомене', () => {
  assert.equal(publicUrl(env, 'amazon-k7mq', go, 'url:https://www.amazon.com/dp/x'), 'https://amazon.daetotyoma.com/k7mq');
});

test('publicUrl: остальное — go.daetotyoma.com/<имя>', () => {
  assert.equal(publicUrl(env, 'youtube-sub', go, 'url:https://www.youtube.com/@da_eto_tyoma?sub_confirmation=1'), `${go}/youtube-sub`, 'дефис — не слово');
  assert.equal(publicUrl(env, 'revolut', go, null), `${go}/revolut`, 'без источника url: имя не считается своей страницей');
  assert.equal(publicUrl(env, 'www', go, 'url:https://example.com/'), `${go}/www`, 'поддомены сервисов (PASS_HOSTS) не занимаются');
  assert.equal(publicUrl(env, 'social', go, 'url:https://example.com/'), `${go}/social`);
  assert.equal(publicUrl(env, 'go', go, 'url:https://example.com/'), `${go}/go`);
});

test('publicUrl: служебное слово (login, admin, mail…) не становится корнем поддомена — только go.daetotyoma.com/<имя>', () => {
  for (const w of ['login', 'admin', 'mail', 'mcp', 'secure']) assert.equal(publicUrl(env, w, go, 'url:https://example.com/'), `${go}/${w}`, w);
  assert.equal(publicUrl(env, 'revolut', go, 'url:https://revolut.me/da_eto_tyoma'), 'https://revolut.daetotyoma.com/', 'обычное слово — как раньше');
});

test('ROOT_RESERVED: не пересекается с профилями и поддоменами сервисов', () => {
  for (const w of ['tiktok', 'telegram', 'youtube', 'instagram', 'letterboxd', 'revolut', 'link', 'www', 'social']) assert.equal(ROOT_RESERVED.has(w), false, w);
});
