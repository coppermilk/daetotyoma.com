#!/usr/bin/env node
/**
 * Снимки собранного сайта (dist/) и эталона (design/preview/*.html) плюс автопроверки.
 *
 *   npm run build && npm run shots            все страницы
 *   npm run shots -- Main Sketches            только указанные
 *   SHOTS_DIR=/куда/сложить npm run shots     папка для снимков (по умолчанию .shots/)
 *
 * Для каждой страницы: снимок сайта на 1440 и 390, снимок эталона на 1440 (Links — на 390),
 * и проверки: нет горизонтальной прокрутки на 390, у всех <img> есть alt, внутренние ссылки
 * ведут на существующие файлы, на странице есть title, description и og:image.
 */
import { loadPlaywright } from './lib/browser.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { chromium } = await loadPlaywright();
const dist = path.join(root, 'dist');
const outDir = process.env.SHOTS_DIR || path.join(root, '.shots');
fs.mkdirSync(outDir, { recursive: true });

const PAGES = [
  { route: '/', etalon: 'Main' },
  { route: '/sketches/', etalon: 'Sketches' },
  { route: '/backstage/', etalon: 'Backstage' },
  { route: '/collabs/', etalon: 'Collabs' },
  { route: '/premieres/', etalon: 'Premieres' },
  { route: '/events/', etalon: 'Events' },
  { route: '/links/', etalon: 'Links', phoneOnly: true },
  { route: '/acting/', etalon: 'Acting' },
  { route: '/contact/', etalon: 'Contact' },
  { route: '/404.html', etalon: 'NotFound', noEtalon: true },
  { route: '/privacy/', etalon: 'Privacy', noEtalon: true },
  { route: '/terms/', etalon: 'Terms', noEtalon: true },
];
const only = process.argv.slice(2);
const pages = PAGES.filter((p) => !only.length || only.includes(p.etalon)).filter((p) =>
  fs.existsSync(p.route.endsWith('.html') ? path.join(dist, p.route) : path.join(dist, p.route, 'index.html')),
);

const VIEWPORTS = [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
];

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.xml': 'application/xml', '.txt': 'text/plain', '.json': 'application/json',
};
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(dist, p);
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const exists = (href) => {
  const clean = href.split('#')[0].split('?')[0];
  if (!clean) return true;
  const rel = clean.replace(/^\//, '');
  const candidates = [
    path.join(dist, rel, 'index.html'),
    path.join(dist, rel),
    path.join(dist, rel.replace(/\/$/, '') + '.html'),
  ];
  return candidates.some((c) => fs.existsSync(c) && fs.statSync(c).isFile());
};

const browser = await chromium.launch();
const problems = [];
const seen = new Set();
const report = (msg) => { if (!seen.has(msg)) { seen.add(msg); problems.push(msg); } };
const rows = [];

for (const pg of pages) {
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(base + pg.route, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const info = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      noAlt: [...document.images].filter((i) => !i.hasAttribute('alt')).length,
      links: [...document.querySelectorAll('a[href^="/"]')].map((a) => a.getAttribute('href')),
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.content ?? '',
      ogImage: document.querySelector('meta[property="og:image"]')?.content ?? '',
      brackets: ((document.querySelector('main')?.innerText ?? '').match(/\[[^\]]+\]/g) || []).length,
    }));
    const shot = path.join(outDir, `${pg.etalon}-site-${vp.name}.png`);
    await page.screenshot({ path: shot, fullPage: true });
    const broken = [...new Set(info.links)].filter((h) => !exists(h));
    if (info.scrollWidth > vp.width) report(`${pg.etalon} @${vp.name}: горизонтальная прокрутка, scrollWidth=${info.scrollWidth}`);
    if (info.noAlt) report(`${pg.etalon} @${vp.name}: ${info.noAlt} <img> без alt`);
    if (broken.length) report(`${pg.etalon}: битые ссылки ${broken.join(', ')}`);
    if (!info.title || !info.description || !info.ogImage) report(`${pg.etalon}: нет title/description/og:image`);
    rows.push({ page: pg.etalon, vp: vp.name, scrollWidth: info.scrollWidth, brackets: info.brackets, shot: path.basename(shot) });
    await ctx.close();
  }

  // Эталон: на 1440 (Links — страница шириной 390, снимаем на 390); у 404 эталона нет
  if (pg.noEtalon) continue;
  const vp = pg.phoneOnly ? VIEWPORTS[1] : VIEWPORTS[0];
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto('file://' + path.join(root, 'design/preview', `${pg.etalon}.html`), { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready).catch(() => {});
  await page.screenshot({ path: path.join(outDir, `${pg.etalon}-etalon-${vp.name}.png`), fullPage: true });
  await ctx.close();
}

await browser.close();
server.close();

// Сверка с docs/TODO.md: сумма скобок на страницах (на 1440) должна совпадать с числом в файле
const todoFile = path.join(root, 'docs', 'TODO.md');
const totalBrackets = rows.filter((r) => r.vp === '1440').reduce((n, r) => n + r.brackets, 0);
if (!only.length) {
  const m = fs.existsSync(todoFile) && fs.readFileSync(todoFile, 'utf8').match(/Всего мест в скобках: (\d+)/);
  if (!m) report('docs/TODO.md не найден или без итога — запустите npm run todo');
  else if (Number(m[1]) !== totalBrackets) report(`docs/TODO.md устарел: в нём ${m[1]} мест в скобках, на страницах ${totalBrackets} — запустите npm run todo`);
}

// Шрифты: в dist должны быть woff2 и кириллические диапазоны в CSS
const astroDir = path.join(dist, '_astro');
const files = fs.existsSync(astroDir) ? fs.readdirSync(astroDir) : [];
const css = files.filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(astroDir, f), 'utf8')).join('');
if (!files.some((f) => f.endsWith('.woff2'))) report('в dist/_astro нет woff2 — шрифты не собрались');
if (!/U\+0?400-/i.test(css)) report('в CSS нет кириллических диапазонов шрифтов');

console.table(rows);
if (problems.length) {
  console.log('\nПроблемы:');
  for (const p of problems) console.log(' - ' + p);
  process.exitCode = 1;
} else {
  console.log('\nПроверки пройдены: прокрутки нет, alt на месте, ссылки целы, meta заполнены.');
}
console.log(`Снимки: ${outDir}`);
