// Плееры по нажатию (правка Тёмы «/content/ подгружается медленно», №110): в HTML страниц нет ни одного iframe сетей —
// только обложка-ссылка a.player[data-src]; iframe ставит public/player.js по нажатию. Проверка dist — после сборки.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (p) => fs.readFileSync(p, 'utf8');

test('Player.astro не отдаёт iframe в HTML, а public/player.js ставит его по нажатию', () => {
  const player = read('src/components/Player.astro').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/<iframe/i.test(player), 'в разметке Player.astro не должно быть <iframe>');
  assert.match(player, /data-src=\{frameSrc\}/);
  const js = read('public/player.js');
  assert.match(js, /createElement\('iframe'\)/);
  assert.match(js, /a\.player\[data-src\]/);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[^<]+<\/script>/.test(read('src/layouts/BaseLayout.astro')), 'скрипты — только внешними файлами');
  assert.match(read('src/layouts/BaseLayout.astro'), /src="\/player\.js"/);
});

const dist = path.resolve('dist');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'admin' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.html') ? [path.join(d, e.name)] : []));
const pages = fs.existsSync(dist) ? walk(dist) : []; // все страницы сайта, кроме админки

test('в собранных страницах сайта нет <iframe> (только после npm run build)', { skip: pages.length ? false : 'нет dist — сначала npm run build' }, () => {
  let players = 0;
  for (const f of pages) {
    const html = read(f);
    assert.ok(!/<iframe/i.test(html), `${path.relative(dist, f)}: в HTML есть <iframe>`);
    players += (html.match(/<a[^>]*class="player[^"]*"[^>]*data-src="https:\/\/www\.(tiktok|youtube-nocookie|instagram)\.com\//g) || []).length;
  }
  assert.ok(players > 0, 'на страницах с плеерами нет ни одной обложки-плеера');
});
