// Плееры только нативные (решение Тёмы #537 по №116: «Никаких кнопок на плееры, плееры только нативные»; docs/DECISIONS.md):
// Player.astro отдаёт оригинальный iframe сети с готовым src и loading="lazy" — без нашей обложки и кнопки play поверх.
// Проверка dist — после сборки.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (p) => fs.readFileSync(p, 'utf8');
const HOSTS = /^https:\/\/www\.(tiktok\.com\/player\/v1|youtube-nocookie\.com\/embed|instagram\.com\/(reels?|p|tv))\//;

test('Player.astro — нативный iframe сети, без обложки, кнопки play и скрипта «плеер по нажатию»', () => {
  const player = read('src/components/Player.astro').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.match(player, /<iframe src=\{frameSrc\}[^>]*loading="lazy"/);
  assert.ok(!/class="play"|data-src=/.test(player), 'поверх плеера ничего нашего');
  assert.ok(!fs.existsSync('public/player.js'), 'скрипт «плеер по нажатию» удалён');
  assert.ok(!/player\.js/.test(read('src/layouts/BaseLayout.astro')));
  assert.ok(!/class="play"/.test(read('src/components/PinCard.astro')), 'и на карточке пина нет кнопки play');
});

const dist = path.resolve('dist');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'admin' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.html') ? [path.join(d, e.name)] : []));
const pages = fs.existsSync(dist) ? walk(dist) : []; // все страницы сайта, кроме админки

test('в собранных страницах: iframe = число плееров, все нативные и ленивые, class="play" нет (только после npm run build)', { skip: pages.length ? false : 'нет dist — сначала npm run build' }, () => {
  const count = {};
  for (const f of pages) {
    const html = read(f);
    const rel = path.relative(dist, f);
    assert.ok(!/class="play"/.test(html), `${rel}: кнопка play поверх плеера`);
    const frames = html.match(/<iframe\b[^>]*>/g) || [];
    const players = (html.match(/<div[^>]*class="player\b/g) || []).length;
    assert.equal(frames.length, players, `${rel}: iframe ${frames.length}, плееров ${players}`);
    for (const fr of frames) {
      const src = (fr.match(/\ssrc="([^"]+)"/) || [])[1] || '';
      assert.match(src, HOSTS, `${rel}: iframe не сети или без src: ${src}`);
      assert.match(fr, /\sloading="lazy"/, `${rel}: iframe без loading="lazy"`);
    }
    count[rel] = frames.length;
  }
  for (const p of ['content/index.html', 'events/index.html', 'collabs/index.html']) {
    assert.ok(count[p] > 0, `${p}: нет ни одного плеера`);
  }
});
