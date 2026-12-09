// Плееры: обложка + плеер по нажатию (решение Тёмы 09.12.2026, №576, «делай как у Микаэллы»; прежнее «только нативные плееры» —
// решение #537 — отменено, docs/DECISIONS.md). Player.astro отдаёт кнопку-обложку `.facade`, если при сборке скачана обложка
// (public/images/covers, scripts/fetch-feeds.mjs), иначе прежний родной iframe; настоящий iframe создаёт public/player.js.
// Проверка dist — после сборки.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(p, 'utf8');
const HOSTS = /^https:\/\/(www\.(tiktok\.com\/player\/v1|youtube-nocookie\.com\/embed|instagram\.com\/(reels?|p|tv))\/|assets\.pinterest\.com\/ext\/embed\.html\?id=\d+$)/;

test('Player.astro — обложка-кнопка с data-src и запасной родной iframe; скрипт внешний и подключён в BaseLayout', () => {
  const player = read('src/components/Player.astro').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.match(player, /<button type="button" class="facade" aria-label=\{`Смотреть: \$\{title\}`\} data-src=\{frameSrc\}/);
  assert.match(player, /<img src=\{cover\} alt=""[^>]*loading="lazy"/);
  assert.match(player, /<iframe src=\{frameSrc\}[^>]*loading="lazy"/, 'без обложки — родной ленивый iframe');
  assert.match(player, /!pin && fs\.existsSync/, 'пин Pinterest — всегда виджет, без обложки');
  assert.ok(!/\son[a-z]+=/.test(player), 'обработчиков в атрибутах нет (CSP script-src self)');
  assert.ok(fs.existsSync('public/player.js'));
  assert.match(read('src/layouts/BaseLayout.astro'), /<script is:inline defer src="\/player\.js"><\/script>/);
  assert.match(read('public/t.js'), /'player:open'/, 'маячок подписывает плеер, созданный по нажатию');
  assert.match(read('.gitignore'), /^public\/images\/covers\/$/m, 'обложки пишет сборка, в git их нет');
});

// player.js без браузера: подменённые document и CustomEvent; нажатие на кнопку-обложку → iframe на месте кнопки
function click(src, extra = {}) {
  let handler;
  const attrs = { 'data-src': src, 'data-allow': 'autoplay; fullscreen', 'data-title': 'TikTok: тест', 'data-video': 'tiktok:1', ...extra };
  const frame = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, focus() {} };
  const box = { replaced: null, replaceChild(n, o) { this.replaced = [n, o]; } };
  const btn = { parentNode: box, getAttribute: (k) => attrs[k] ?? null };
  const events = [];
  const document = {
    addEventListener: (t, h) => { if (t === 'click') handler = h; },
    createElement: () => frame,
    dispatchEvent: (e) => events.push(e),
  };
  vm.runInNewContext(read('public/player.js'), { document, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o.detail; } } });
  handler({ target: { closest: (sel) => (sel === 'button.facade' ? btn : null) } });
  return { frame, box, btn, events };
}

test('player.js: TikTok и YouTube стартуют сразу (autoplay=1), Instagram — без параметра; события и атрибуты iframe на месте', () => {
  const tt = click('https://www.tiktok.com/player/v1/7300000000000000001?rel=0');
  assert.equal(tt.frame.src, 'https://www.tiktok.com/player/v1/7300000000000000001?rel=0&autoplay=1');
  assert.equal(tt.frame.title, 'TikTok: тест');
  assert.equal(tt.frame.attrs['data-video'], 'tiktok:1');
  assert.equal(tt.frame.attrs.allow, 'autoplay; fullscreen');
  assert.ok('allowfullscreen' in tt.frame.attrs);
  assert.deepEqual(tt.box.replaced, [tt.frame, tt.btn], 'iframe встал на место кнопки');
  assert.equal(tt.events[0].type, 'player:open');
  assert.equal(tt.events[0].detail, tt.frame);
  assert.equal(click('https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&enablejsapi=1').frame.src, 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&enablejsapi=1&autoplay=1');
  assert.equal(click('https://www.instagram.com/reel/CODE123/embed/').frame.src, 'https://www.instagram.com/reel/CODE123/embed/');
});

test('player.js: чужой адрес в data-src плеером не становится', () => {
  for (const bad of ['https://evil.example/embed/x', 'javascript:alert(1)', 'https://www.tiktok.com.evil.example/player/v1/1', '']) {
    assert.equal(click(bad).box.replaced, null, bad);
  }
});

const dist = path.resolve('dist');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'admin' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.html') ? [path.join(d, e.name)] : []));
const pages = fs.existsSync(dist) ? walk(dist) : []; // все страницы сайта, кроме админки

test('в собранных страницах: у каждого плеера либо ленивый iframe сети, либо обложка с кнопкой и файлом обложки (только после npm run build)', { skip: pages.length ? false : 'нет dist — сначала npm run build' }, () => {
  const count = {};
  for (const f of pages) {
    const html = read(f);
    const rel = path.relative(dist, f);
    const frames = html.match(/<iframe\b[^>]*>/g) || [];
    const facades = html.match(/<button\b[^>]*class="facade"[^>]*>/g) || [];
    const players = (html.match(/<div[^>]*class="player\b/g) || []).length;
    assert.equal(frames.length + facades.length, players, `${rel}: iframe ${frames.length} + обложек ${facades.length}, плееров ${players}`);
    for (const fr of frames) {
      const src = (fr.match(/\ssrc="([^"]+)"/) || [])[1] || '';
      assert.match(src, HOSTS, `${rel}: iframe не сети или без src: ${src}`);
      assert.match(fr, /\sloading="lazy"/, `${rel}: iframe без loading="lazy"`);
    }
    for (const b of facades) {
      const src = (b.match(/\sdata-src="([^"]+)"/) || [])[1] || '';
      assert.match(src, HOSTS, `${rel}: обложка ведёт не на плеер сети: ${src}`);
      assert.match(b, /\saria-label="Смотреть: [^"]+"/, `${rel}: у кнопки нет подписи`);
    }
    for (const m of html.matchAll(/<button\b[^>]*class="facade"[\s\S]*?<img src="([^"]+)" alt=""/g)) {
      assert.ok(fs.existsSync(path.join(dist, m[1])), `${rel}: файла обложки нет в dist: ${m[1]}`);
    }
    count[rel] = frames.length + facades.length;
  }
  // «События» — свои видеофайлы (VideoFile, решение Тёмы 06.12), iframe-плееров там нет
  for (const p of ['content/index.html', 'collabs/index.html']) {
    assert.ok(count[p] > 0, `${p}: нет ни одного плеера`);
  }
});

// Видео Pinterest (решение Тёмы 26.11, №157): официальный виджет пина только iframe'ом — в CSP один новый домен в frame-src,
// script-src не расширен (без pinit.js), scrolling="no" — без полос прокрутки.
test('Player.astro рисует виджет пина Pinterest; в CSP assets.pinterest.com только в frame-src, ровно один раз', () => {
  const player = read('src/components/Player.astro');
  assert.match(player, /assets\\\.pinterest\\\.com\\\/ext\\\/embed\\\.html/);
  assert.match(player, /scrolling=\{pin \? 'no'/);
  assert.match(read('src/lib/feeds.ts'), /pinEmbedUrl = \(id: string\) => `https:\/\/assets\.pinterest\.com\/ext\/embed\.html\?id=/);
  const csp = (read('public/_headers').match(/Content-Security-Policy: (.+)/) || [])[1] || '';
  const dirs = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dirs['frame-src'], ['https://www.tiktok.com', 'https://www.youtube-nocookie.com', 'https://www.instagram.com', 'https://assets.pinterest.com']);
  assert.equal((csp.match(/pinterest/g) || []).length, 1, 'Pinterest в CSP — один раз, только frame-src');
  assert.ok(!/pinit\.js/.test(read('src/pages/content.astro')) && !dirs['script-src'].some((h) => /pinterest/.test(h)), 'без pinit.js');
});

test('на собранном «Контенте» пин-видео — виджет Pinterest (только после npm run build)', { skip: fs.existsSync(path.join(dist, 'content/index.html')) ? false : 'нет dist' }, () => {
  const html = read(path.join(dist, 'content/index.html'));
  const pins = html.match(/<iframe\b[^>]*src="https:\/\/assets\.pinterest\.com\/ext\/embed\.html\?id=\d+"[^>]*>/g) || [];
  // пин подклеен к скетчу из топа (top.ts) — тогда он ссылкой под плеером скетча, а не вторым видео того же скетча
  const hosted = /<figcaption><a href="[^"]*pinterest[^"]*"/.test(html);
  assert.ok(pins.length >= 1 || hosted, 'нет ни виджета пина Pinterest, ни ссылки на пин под скетчем');
  for (const fr of pins) assert.match(fr, /scrolling="no"/);
});

// Пин в сетке «Контента» — тот же прямоугольник, что соседние плееры (№244): кадр 9:16 шириной width, как у всех, а виджет
// родного размера PIN_W × PIN_H уменьшен до высоты кадра; литерал в atan2 обязан совпадать с PIN_H.
test('Player.astro: кадр пина 9:16 той же ширины, виджет уменьшен по высоте кадра на PIN_H', () => {
  const player = read('src/components/Player.astro');
  const pinH = (player.match(/const PIN_H = (\d+);/) || [])[1];
  assert.ok(pinH, 'PIN_H объявлен');
  assert.match(player, new RegExp(`scale\\(tan\\(atan2\\(100cqh, ${pinH}px\\)\\)\\)`), 'scale = высота кадра / PIN_H');
  assert.match(player, /\.player\.pinterest \{ container-type: size;/);
  assert.ok(!/aspect-ratio: auto|height: var\(--h\)/.test(player), 'у пина нет своего размера кадра');
  assert.match(player, /style=\{`--w: \$\{width\}px; --ratio: \$\{ratio\}/, 'ширина и пропорция кадра — общие для всех плееров');
  assert.match(read('src/pages/content.astro'), /<Player src=\{pinEmbedUrl\(s\.id\)\}[^>]*width=\{367\}/, 'пин той же ширины 367, что соседние плееры');
});
