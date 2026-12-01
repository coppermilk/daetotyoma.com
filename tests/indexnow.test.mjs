// IndexNow (№377): ключ в public/ совпадает с ключом скрипта, тело запроса — только адреса своего хоста из карты сайта.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { INDEXNOW_KEY, indexNowBody, sitemapLocs, liveUrls, waitForCommit } from '../scripts/indexnow.mjs';

test('файл ключа IndexNow лежит в public/ и содержит ключ', () => {
  assert.match(INDEXNOW_KEY, /^[0-9a-f]{32}$/);
  assert.equal(fs.readFileSync(`public/${INDEXNOW_KEY}.txt`, 'utf8').trim(), INDEXNOW_KEY);
});

test('тело запроса: свой хост, keyLocation, без чужих и повторов', () => {
  const body = indexNowBody('https://daetotyoma.com', ['https://daetotyoma.com/', 'https://daetotyoma.com/', 'https://evil.example/', 'https://daetotyoma.com/media-kit/']);
  assert.deepEqual(body, {
    host: 'daetotyoma.com',
    key: INDEXNOW_KEY,
    keyLocation: `https://daetotyoma.com/${INDEXNOW_KEY}.txt`,
    urlList: ['https://daetotyoma.com/', 'https://daetotyoma.com/media-kit/'],
  });
});

test('карта сайта: индекс → карты → адреса', async () => {
  const files = {
    'https://daetotyoma.com/sitemap-index.xml': '<sitemapindex><sitemap><loc>https://daetotyoma.com/sitemap-0.xml</loc></sitemap></sitemapindex>',
    'https://daetotyoma.com/sitemap-0.xml': '<urlset><url><loc>https://daetotyoma.com/</loc></url><url><loc>https://daetotyoma.com/a?x=1&amp;y=2</loc></url></urlset>',
  };
  const fetchFn = async (u) => ({ text: async () => files[String(u)] });
  assert.deepEqual(sitemapLocs(files['https://daetotyoma.com/sitemap-0.xml']), ['https://daetotyoma.com/', 'https://daetotyoma.com/a?x=1&y=2']);
  assert.deepEqual(await liveUrls('https://daetotyoma.com', fetchFn), ['https://daetotyoma.com/', 'https://daetotyoma.com/a?x=1&y=2']);
});

test('ждёт коммит в /version.json и сдаётся по таймауту', async () => {
  let n = 0;
  const fetchFn = async () => ({ json: async () => ({ commit: ++n >= 3 ? 'abc1234' : 'old0000' }) });
  const quiet = console.log; console.log = () => {};
  try {
    assert.equal(await waitForCommit('abc1234', { fetchFn, sleep: async () => {}, timeoutMs: 60_000 }), true);
    assert.equal(await waitForCommit('zzz9999', { fetchFn, sleep: async () => {}, timeoutMs: 0 }), false);
  } finally { console.log = quiet; }
});

test('/media-kit/: английский title для поиска (№377)', () => {
  const src = fs.readFileSync('src/pages/media-kit.astro', 'utf8');
  assert.match(src, /fullTitle=\{`Tyoma \(\$\{kit\.handle\.replace\(\/\^@\/, ""\)\}\) — comedian & sketch actor in Vienna · Media kit`\}/);
});
