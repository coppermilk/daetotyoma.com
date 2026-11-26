// Вход в админку (решение Тёмы 26.11.2026): «Команда» — главная вкладка, /admin/ ведёт на неё, «Обзор» — /admin/overview/.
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

test('меню: «Команда» первая, «Обзор» — на своём адресе; незнакомый адрес — «Команда»', () => {
  assert.deepEqual(SECTIONS.slice(0, 2).map((s) => [s.name, s.href]), [['Команда', '/admin/dashboard/'], ['Обзор', '/admin/overview/']]);
  assert.equal(sectionOf('/admin/overview/').section.name, 'Обзор');
  assert.equal(sectionOf('/admin/dashboard/').section.name, 'Команда');
  assert.equal(sectionOf('/admin/').section.name, 'Команда', 'корень и неизвестные адреса — главный раздел');
  assert.equal(sectionOf('/admin/analytics/site/').section.name, 'Аналитика');
  const h = header('/admin/overview/');
  assert.ok(h.includes('<a href="/admin/overview/" class="cur" aria-current="page">Обзор</a>') && h.includes('<a class="brand" href="/admin/dashboard/">'), 'логотип ведёт на «Команду»');
});

test('/admin/ после пароля перенаправляет на «Команду» (с запросом), без пароля — 401; «Обзор» открывается на /admin/overview/', async () => {
  await withRouter(async (hit) => {
    assert.equal((await hit('/admin/', {})).status, 401, 'сначала пароль');
    const root = await hit('/admin/');
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/admin/dashboard/');
    assert.equal(root.headers.get('cache-control'), 'no-store');
    assert.equal((await hit('/admin/?msg=ok')).headers.get('location'), '/admin/dashboard/?msg=ok', 'сообщение доходит до доски');
    const overview = await hit('/admin/overview/');
    assert.equal(overview.status, 200);
    const html = await overview.text();
    assert.ok(html.includes('<a href="/admin/overview/" class="cur" aria-current="page">Обзор</a>') && html.indexOf('>Команда</a>') < html.indexOf('>Обзор</a>'), 'в меню «Обзор» подчёркнут, «Команда» первая');
  });
});
