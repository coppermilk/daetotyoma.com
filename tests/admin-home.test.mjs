// Вход в админку (слова Тёмы 29.11.2026, №273): «Автопостинг» — первая вкладка, /admin/ ведёт на неё; «Команда» — вторая, «Обзор» — /admin/overview/.
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECTIONS, header, sectionOf } from '../functions/_lib/html.mjs';

const PASSWORD = 'p'.repeat(24);
const auth = { authorization: `Basic ${Buffer.from(`tema:${PASSWORD}`).toString('base64')}` };

async function withRouter(fn) {
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 503 }); // воркеры недоступны: страницы всё равно рисуются
  try {
    const env = { DASHBOARD_PASSWORD: PASSWORD, ADMIN_KV: { get: async () => null, put: async () => {} } }; // счётчик неверных паролей — в памяти
    return await fn((path, headers = auth) => onRequest({ request: new Request(`https://daetotyoma.com${path}`, { headers: { accept: 'text/html', ...headers } }), env }));
  } finally { globalThis.fetch = real; }
}

test('меню: «Автопостинг» первый, за ним «Команда», «Обзор» — на своём адресе; незнакомый адрес — первый раздел', () => {
  assert.deepEqual(SECTIONS.slice(0, 3).map((s) => [s.name, s.href]), [['Автопостинг', '/admin/autopost/'], ['Команда', '/admin/dashboard/'], ['Обзор', '/admin/overview/']]);
  assert.equal(sectionOf('/admin/overview/').section.name, 'Обзор');
  assert.equal(sectionOf('/admin/dashboard/').section.name, 'Команда');
  assert.equal(sectionOf('/admin/').section.name, 'Автопостинг', 'корень и неизвестные адреса — главный раздел');
  assert.equal(sectionOf('/admin/analytics/site/').section.name, 'Аналитика');
  const h = header('/admin/overview/');
  assert.ok(h.includes('<a href="/admin/overview/" class="cur" aria-current="page">Обзор</a>') && h.includes('<a class="brand" href="/admin/autopost/">'), 'логотип ведёт на «Автопостинг»');
});

test('/admin/ после пароля перенаправляет на «Автопостинг» (с запросом), без пароля — 401; «Обзор» открывается на /admin/overview/', async () => {
  await withRouter(async (hit) => {
    assert.equal((await hit('/admin/', {})).status, 401, 'сначала пароль');
    const root = await hit('/admin/');
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/admin/autopost/');
    assert.equal(root.headers.get('cache-control'), 'no-store');
    assert.equal((await hit('/admin/?msg=ok')).headers.get('location'), '/admin/autopost/?msg=ok', 'сообщение доходит до страницы');
    const overview = await hit('/admin/overview/');
    assert.equal(overview.status, 200);
    const html = await overview.text();
    assert.ok(html.includes('<a href="/admin/overview/" class="cur" aria-current="page">Обзор</a>') && html.indexOf('>Автопостинг</a>') < html.indexOf('>Команда</a>') && html.indexOf('>Команда</a>') < html.indexOf('>Обзор</a>'), 'в меню «Обзор» подчёркнут, «Автопостинг» первый');
  });
});

// Скрипты админки (public/admin/*.js) отдаёт роутер после пароля по списку STATIC: новый файл без строки в списке на боевом сайте
// отвечает 404 (так не открывалась подсказка «@», mention.js). Здесь — каждый файл папки: пароль нужен, дальше — отдача из ASSETS.
test('каждый скрипт в public/admin/ отдаётся роутером после пароля, а без пароля — 401', async () => {
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(new URL('../public/admin/', import.meta.url)).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('board.js') && files.includes('mention.js') && files.includes('staff.js'), 'в папке ожидаемые скрипты');
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const asked = [];
  const env = {
    DASHBOARD_PASSWORD: PASSWORD, ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: { fetch: async (req) => { asked.push(new URL(req.url).pathname); return new Response('// скрипт', { status: 200, headers: { 'content-type': 'text/javascript' } }); } },
  };
  for (const f of files) {
    const path = `/admin/${f}`;
    const anon = await onRequest({ request: new Request(`https://daetotyoma.com${path}`), env });
    assert.equal(anon.status, 401, `${f}: без пароля — 401`);
    const res = await onRequest({ request: new Request(`https://daetotyoma.com${path}`, { headers: auth }), env });
    assert.equal(res.status, 200, `${f}: после пароля отдаётся (в списке STATIC роутера есть строка для файла)`);
    assert.equal(res.headers.get('content-type'), 'text/javascript');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(asked.includes(path), `${f}: взят из ASSETS`);
  }
});
