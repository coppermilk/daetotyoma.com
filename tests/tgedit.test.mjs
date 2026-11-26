import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFeed, checkPackage, RULES } from '../shared/tgedit.mjs';

const dir = new URL('../data/tgedit/', import.meta.url);
const files = Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
  .map((f) => [f, JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8'))]));

test('фид редактора: каждый пакет в data/tgedit годен, фид собирается', () => {
  const feed = buildFeed(files);
  assert.equal(feed.version, 1);
  assert.equal(feed.packages.length, Object.keys(files).length);
  assert.deepEqual(feed.rules, RULES);
});

const ok = { id: '1-test', author: 'audience-head', why: 'проверка', edits: [{ post: 5, action: 'edit', old: 'а', new: 'б' }] };

test('фид редактора: годный пакет без ошибок', () => {
  assert.deepEqual(checkPackage(ok, '1-test.json'), []);
});

test('фид редактора: ломаное не проходит', () => {
  const bad = (p, f = '1-test.json') => assert.ok(checkPackage(p, f).length, JSON.stringify(p));
  bad(ok, 'other.json');
  bad({ ...ok, extra: 1 });
  bad({ ...ok, id: 'cleanup' });
  bad({ ...ok, edits: [] });
  bad({ ...ok, edits: [{ post: 5, action: 'rewrite', old: 'а' }] });
  bad({ ...ok, edits: [{ post: 5, action: 'edit', new: 'б' }] });
  bad({ ...ok, edits: [{ post: 0, action: 'edit', old: 'а', new: 'б' }] });
  bad({ ...ok, edits: [{ post: 3, action: 'desc', new: 'б' }] });
  bad({ ...ok, edits: [{ post: 5, action: 'edit', old: 'а', new: 'б', by: 'x' }] });
  bad({ ...ok, edits: Array.from({ length: RULES.max_deletes + 1 }, (_, i) => ({ post: i + 1, action: 'delete' })) });
});

test('фид редактора: повтор id роняет сборку', () => {
  assert.throws(() => buildFeed({ '1-test.json': ok, '1-test-copy.json': { ...ok } }));
});
