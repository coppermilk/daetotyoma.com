// Маршруты админки, которые нельзя сломать (docs/ADMIN.md, «Не ломать»; этап 0 плана рефакторинга, решение 01.12.2026): на них
// опираются агенты (/admin/api/…), сигнал будильника (/admin/dashboard/N, /admin/dashboard/task/N), отчёты NAS и Windows
// (PUT /admin/versions/<проект>), вход (пароль и Google) и скрипты страниц. Тест идёт с npm test при каждой сборке. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS } from '../functions/_lib/commands.mjs';

const PASSWORD = 'p'.repeat(24);
const auth = { authorization: `Basic ${Buffer.from(`tema:${PASSWORD}`).toString('base64')}` };
const NOTE = { id: 1255, board: 'admin', kind: 'task', status: 'open', parent_id: null, author: 'админ', role: 'admin', human: true, text: 'ЧТО: проверить маршрут', tags: [], created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', ups: 0, downs: 0, score: 0, replies: 0, task_no: 390, assignee: 'admin', due: '2026-12-05', expect: 'маршрут открывается', level: 'week', returns: 0, archived: false, related: [] };

/** Роутер админки с подставным воркером go: тред задачи и заметки находится, остальное — пустой ответ. */
export async function withAdmin(fn, { kv = new Map() } = {}) {
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    calls.push({ method: init.method || 'GET', path: u.pathname, query: u.searchParams });
    if (/^\/api\/board\/(task\/390|1255)$/.test(u.pathname)) return Response.json({ note: NOTE, replies: [], refs: {} });
    if (/^\/api\/board\/(task\/)?\d+$/.test(u.pathname)) return Response.json({ error: 'not found' }, { status: 404 });
    if (u.pathname === '/api/versions' && (init.method === 'PUT' || init.method === 'POST')) return Response.json({ ok: true, id: 1 }, { status: 201 });
    return Response.json({});
  };
  const env = {
    DASHBOARD_PASSWORD: PASSWORD, VERSIONS_KEY: 'k'.repeat(32), GO_URL: 'https://go.test', SOCIAL_URL: 'https://social.test',
    ADMIN_KV: { get: async (k, type) => (kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => { kv.set(k, v); } },
    ASSETS: { fetch: async (req) => new Response(/\.json$/.test(new URL(req.url).pathname) ? '{}' : '// файл сборки', { status: 200, headers: { 'content-type': 'text/plain' } }) },
  };
  const hit = (path, init = {}) => onRequest({ request: new Request(`https://daetotyoma.com${path}`, { ...init, headers: { accept: 'text/html', 'sec-fetch-site': 'same-origin', ...auth, ...(init.headers || {}) } }), env });
  try { return await fn({ hit, calls, env, kv }); } finally { globalThis.fetch = real; }
}

test('не ломать: /admin/api/ — оглавление команд чтения, /admin/api/<команда> отвечает JSON без редиректа', async () => {
  await withAdmin(async ({ hit }) => {
    const index = await hit('/admin/api/');
    assert.equal(index.status, 200);
    const j = await index.json();
    const read = COMMANDS.filter((c) => c.scope === 'read').map((c) => c.name);
    assert.deepEqual(j.commands.map((c) => c.name), read, 'все команды чтения, в порядке реестра');
    assert.ok(j.commands.every((c) => c.url === `https://daetotyoma.com/admin/api/${c.name}`));
    for (const name of ['feeds', 'growth', 'board', 'team', 'links', 'usage']) {
      const r = await hit(`/admin/api/${name}`);
      assert.ok(![301, 302, 303, 307, 308].includes(r.status), `${name}: без редиректа`);
      assert.match(r.headers.get('content-type'), /application\/json/, name);
    }
    assert.equal((await hit('/admin/api/nope')).status, 404);
  });
});

test('не ломать: имена команд реестра, на которые ссылаются промпты ролей и страницы', () => {
  const names = new Set(COMMANDS.map((c) => c.name));
  for (const n of ['start', 'memo', 'team', 'board', 'board_post', 'board_status', 'board_plan', 'board_vote', 'board_archive', 'ask', 'catchup', 'runs', 'overview', 'feeds', 'feeds_log', 'connections', 'growth', 'audience', 'videos', 'video', 'subtitles', 'site', 'traffic', 'links', 'link', 'links_stats', 'create_link', 'versions', 'version_report', 'usage', 'autopost_queue', 'post_drafts', 'post_approve', 'posts_feed', 'tgedit', 'site_pages', 'refresh']) assert.ok(names.has(n), `команда ${n}`);
});

test('не ломать: ссылки будильника /admin/dashboard/task/N и /admin/dashboard/N открывают тред, а не уводят на другой раздел', async () => {
  await withAdmin(async ({ hit }) => {
    const byNo = await hit('/admin/dashboard/task/390');
    assert.equal(byNo.status, 200, 'задача по номеру — страница треда');
    assert.ok((await byNo.text()).includes('№390'));
    const byId = await hit('/admin/dashboard/1255');
    assert.equal(byId.status, 302, 'старый адрес задачи по id — на её номер');
    assert.equal(byId.headers.get('location'), '/admin/dashboard/task/390');
    const json = await hit('/admin/dashboard/task/390.json', { headers: { accept: 'application/json' } });
    assert.equal(json.status, 200);
    assert.equal((await json.json()).note.task_no, 390, 'форматы для машин — на том же адресе');
  });
});

test('не ломать: запись на доску и отчёты версий не перенаправляются (редирект получает только GET страницы)', async () => {
  await withAdmin(async ({ hit, calls, env }) => {
    const post = await hit('/admin/dashboard/1255/status/doing', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: '{}' });
    assert.ok(![301, 302, 307, 308].includes(post.status), 'POST статуса обрабатывается на месте');
    assert.ok(calls.some((c) => c.method !== 'GET' && c.path.startsWith('/api/board')), 'запрос дошёл до воркера');
    const put = await hit('/admin/versions/minion2-nas', { method: 'PUT', headers: { authorization: '', 'x-board-key': env.VERSIONS_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ event: 'heartbeat', ok: true }) });
    assert.ok(![301, 302, 303, 307, 308, 401].includes(put.status), `PUT отчёта принят ключом без пароля и без редиректа (статус ${put.status})`);
    assert.match(put.headers.get('content-type'), /application\/json/);
    const inbox = await hit('/admin/versions/minion2-nas/note', { method: 'PUT', headers: { authorization: '', 'x-board-key': env.VERSIONS_KEY, 'content-type': 'application/json' }, body: '{"body":"x"}' });
    assert.ok(![301, 302, 303, 307, 308, 401].includes(inbox.status), 'сообщение во входящие — тоже');
  });
});

test('не ломать: вход — пароль и адреса Google до пароля; JSON-выдачи и скрипты страниц — после пароля', async () => {
  await withAdmin(async ({ hit }) => {
    assert.equal((await hit('/admin/', { headers: { authorization: '' } })).status, 401, 'без пароля — 401');
    assert.equal((await hit('/admin/')).status, 302, 'с паролем — на первый экран');
    const google = await hit('/admin/auth/google', { headers: { authorization: '' } });
    assert.notEqual(google.status, 401, 'адрес входа Google отвечает до пароля (не настроен — своя страница, а не запрос пароля)');
    const logout = await hit('/admin/auth/logout', { method: 'POST', headers: { authorization: '' } });
    assert.notEqual(logout.status, 404, 'выход на своём адресе');
    for (const f of ['data.json', 'videos.json', 'videos.csv', 'posts.json', 'links.json', 'audience.json', 'docs.json', 'subtitles.json', 'board.js', 'staff.js', 'mention.js', 'autopost.js']) {
      assert.equal((await hit(`/admin/${f}`)).status, 200, `${f}: после пароля`);
      assert.equal((await hit(`/admin/${f}`, { headers: { authorization: '' } })).status, 401, `${f}: без пароля — 401`);
    }
  });
});
