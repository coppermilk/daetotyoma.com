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
    for (const f of ['data.json', 'videos.json', 'videos.csv', 'posts.json', 'links.json', 'audience.json', 'docs.json', 'subtitles.json', 'docs-index.json', 'board.js', 'staff.js', 'mention.js', 'autopost.js', 'access.js', 'docs.js']) {
      assert.equal((await hit(`/admin/${f}`)).status, 200, `${f}: после пароля`);
      assert.equal((await hit(`/admin/${f}`, { headers: { authorization: '' } })).status, 401, `${f}: без пароля — 401`);
    }
  });
});

// ---------- этап 2: переезд страниц на /admin/<раздел>/… ----------
import { PAGES, MOVED_PAGES, MOVED_VIEWS, MOVED_PERMANENT, moved, href, viewHref } from '../functions/_lib/nav.mjs';

/** Все 24 прежних адреса страниц для людей (карта переезда плана) → новый адрес. */
const OLD = [
  ['/admin/overview/', '/admin/today/'],
  ['/admin/autopost/', '/admin/publish/queue/'],
  ['/admin/feeds/posts/', '/admin/publish/telegram/'],
  ['/admin/tgedit/', '/admin/publish/channel-edits/'],
  ['/admin/analytics/videos/', '/admin/video/'],
  ['/admin/analytics/', '/admin/analytics/growth/'],
  ['/admin/dashboard/', '/admin/team/board/'],
  ['/admin/dashboard', '/admin/team/board/'],
  ['/admin/dashboard?view=archive', '/admin/team/board/?view=archive'],
  ['/admin/dashboard?view=tools', '/admin/team/board/?view=tools'],
  ['/admin/dashboard?view=staff', '/admin/team/staff/'],
  ['/admin/dashboard?view=staff&role=strateg', '/admin/team/staff/strateg/'],
  ['/admin/dashboard?view=time', '/admin/team/activity/'],
  ['/admin/dashboard?view=access', '/admin/team/access/'],
  ['/admin/dashboard?view=usage', '/admin/system/usage/'],
  ['/admin/dashboard?view=rules', '/admin/team/rules/'],
  ['/admin/rules/', '/admin/team/rules/'],
  ['/admin/feeds/', '/admin/system/data/'],
  ['/admin/feeds/log/', '/admin/system/data/log/'],
  ['/admin/feeds/connections/', '/admin/system/connections/'],
  ['/admin/versions/', '/admin/system/versions/'],
  ['/admin/versions/minion2-nas/', '/admin/system/versions/minion2-nas/'],
  ['/admin/pages/', '/admin/system/site-pages/'],
  ['/admin/docs/', '/admin/system/docs/'],
];

test('переезд: каждый прежний адрес страницы отвечает редиректом на новый, запрос сохраняется; редирект временный до приёмки', async () => {
  assert.equal(MOVED_PERMANENT, false, 'до приёмки этапа 2 — 302: браузеры запоминают 301 надолго, откат стал бы невозможен');
  await withAdmin(async ({ hit }) => {
    for (const [from, to] of OLD) {
      const r = await hit(from);
      assert.equal(r.status, 302, `${from}: редирект`);
      assert.equal(r.headers.get('location'), to, from);
      assert.equal(r.headers.get('cache-control'), 'no-store', `${from}: редирект не кэшируется`);
    }
    assert.equal((await hit('/admin/feeds/log/?days=30&platform=tiktok')).headers.get('location'), '/admin/system/data/log/?days=30&platform=tiktok');
    assert.equal((await hit('/admin/dashboard?who=analyst&msg=ok')).headers.get('location'), '/admin/team/board/?who=analyst&msg=ok');
    assert.equal((await hit('/admin/dashboard?archived=1&kind=task')).headers.get('location'), '/admin/team/board/?view=archive&kind=task', 'старый адрес архива ленты');
  });
});

test('переезд: записи (POST, PUT) и форматы для машин не перенаправляются; адреса вне карты переезда не трогаются', async () => {
  await withAdmin(async ({ hit, env }) => {
    for (const [path, body] of [['/admin/refresh', 'platform=all'], ['/admin/pages', 'path=/acting/&show=1'], ['/admin/autopost/cancel', 'id=x'], ['/admin/feeds/traffic-sync', ''], ['/admin/dashboard', 'kind=note&text=привет']]) {
      const r = await hit(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
      assert.ok(![301, 302, 307, 308].includes(r.status), `POST ${path}: обрабатывается на месте (статус ${r.status})`);
    }
    const json = await hit('/admin/dashboard', { headers: { accept: 'application/json' } });
    assert.notEqual(json.status, 302, 'список заметок для машин — на прежнем адресе');
    assert.match(json.headers.get('content-type'), /application\/json/);
    assert.notEqual((await hit('/admin/dashboard.json')).status, 302);
    const put = await hit('/admin/versions/minion2-nas', { method: 'PUT', headers: { authorization: '', 'x-board-key': env.VERSIONS_KEY, 'content-type': 'application/json' }, body: '{"event":"heartbeat","ok":true}' });
    assert.ok(![301, 302, 303, 307, 308].includes(put.status), 'PUT отчёта версии — без редиректа');
    assert.equal(moved('/analytics/site'), null);
    assert.equal(moved('/analytics/links/tg'), null);
    assert.equal(moved('/api/feeds'), null);
    assert.equal(moved('/dashboard/task/390'), null, 'треды остаются на своих адресах');
  });
});

test('новые адреса: каждая страница меню открывается (200), вида /admin/<раздел>/…, без вида в запросе', async () => {
  for (const p of PAGES) assert.match(p.href, /^\/admin\/(today|video|publish|analytics|team|system)\/([a-z-]+\/){0,2}$/, p.id);
  assert.equal(new Set(Object.values(MOVED_PAGES)).size, Object.keys(MOVED_PAGES).length, 'у каждого старого адреса своя страница');
  for (const id of [...Object.values(MOVED_PAGES), ...Object.values(MOVED_VIEWS)]) assert.ok(href(id), id);
  assert.equal(viewHref('staff', { role: 'ceo' }), '/admin/team/staff/?role=ceo');
  assert.equal(viewHref('archive'), '/admin/team/board/?view=archive');
  await withAdmin(async ({ hit }) => {
    for (const p of PAGES) {
      const r = await hit(p.href);
      assert.equal(r.status, 200, `${p.id} ${p.href}`);
      if (/text\/html/.test(r.headers.get('content-type') || '')) {
        const html = await r.text();
        if (html.includes('<header class="top">')) assert.ok(new RegExp(`aria-current="page">${p.name}</a>`).test(html), `${p.id}: страница отмечена в меню`);
      }
    }
    assert.equal((await hit('/admin/system/versions/minion2-nas/')).status, 200, 'история проекта');
    assert.equal((await hit('/admin/team/board/?view=archive')).status, 200);
    assert.equal((await hit('/admin/nope/')).status, 404);
  });
});

test('ссылки в разметке страниц ведут сразу на новые адреса, а не через редирект', async () => {
  const fs = await import('node:fs');
  const dir = new URL('../functions/_lib/', import.meta.url);
  const OLD_HREF = /href="\/admin\/(overview|autopost|feeds|versions|pages|tgedit|rules|docs)\/|href="\/admin\/analytics\/(videos\/|")|href="\/admin\/dashboard(\/"|\?view=|")/;
  const bad = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== 'nav.mjs').filter((f) => OLD_HREF.test(fs.readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(bad, [], 'старые адреса страниц в ссылках: берите href(id) или viewHref() из nav.mjs');
});

test('страница роли: /admin/team/staff/<id>/ — своя страница с вкладками; старый адрес карточки (?role=) ведёт на неё; роли нет — 404', async () => {
  const { roleHref } = await import('../functions/_lib/nav.mjs');
  assert.equal(roleHref('ceo'), '/admin/team/staff/ceo/');
  assert.equal(roleHref('ceo', { tab: 'launch' }), '/admin/team/staff/ceo/?tab=launch');
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const real = globalThis.fetch;
  const roles = [{ id: 'admin', name: 'админ', kind: 'owner', mode: 'human', state: 'active' }, { id: 'ceo', name: 'Стратег', kind: 'ceo', mode: 'agent', state: 'active', reports_to: 'admin', has_token: true, skills: [] }];
  globalThis.fetch = async (input) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    if (u.pathname === '/api/team') return Response.json({ roles, departments: [], days: 30 });
    return Response.json({});
  };
  const env = { DASHBOARD_PASSWORD: PASSWORD, GO_URL: 'https://go.test', SOCIAL_URL: 'https://social.test', ADMIN_KV: { get: async () => null, put: async () => {} }, ASSETS: { fetch: async () => new Response('{}', { status: 200 }) } };
  const hit = (path) => onRequest({ request: new Request(`https://daetotyoma.com${path}`, { headers: { accept: 'text/html', 'sec-fetch-site': 'same-origin', ...auth } }), env });
  try {
    const page = await hit('/admin/team/staff/ceo/');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('Стратег') && html.includes('role="tablist"') || html.includes('class="tabs"'), 'страница роли с вкладками');
    for (const tab of ['Сейчас', 'Инструкции', 'Запуск и доступ', 'Отдел и права']) assert.ok(html.includes(tab), tab);
    assert.ok(/aria-current="page">Штат<\/a>/.test(html), 'в меню отмечен «Штат»');
    for (const tab of ['instructions', 'launch', 'org']) assert.equal((await hit(`/admin/team/staff/ceo/?tab=${tab}`)).status, 200, tab);
    const old = await hit('/admin/team/staff/?role=ceo');
    assert.deepEqual([old.status, old.headers.get('location')], [303, '/admin/team/staff/ceo/']);
    assert.equal((await hit('/admin/team/staff/nobody/')).status, 404, 'роли нет — 404, а не пустая страница');
  } finally { globalThis.fetch = real; }
});

test('прежние названия страниц: две недели видны в меню в скобках, потом исчезают; в поиске остаются подсказками', async () => {
  const { header } = await import('../functions/_lib/html.mjs');
  const { RENAMED, WAS_UNTIL, wasName, PAGES: pages } = await import('../functions/_lib/nav.mjs');
  const { findPages } = await import('../functions/_lib/search.mjs');
  for (const [id, old] of Object.entries(RENAMED)) { const p = pages.find((x) => x.id === id); assert.ok(p && p.was.includes(old) && p.name !== old, `${id}: прежнее название есть и в подсказках поиска`); }
  const before = Date.parse('2026-12-02T12:00:00Z'), after = Date.parse(`${WAS_UNTIL}T00:00:01Z`);
  const team = header('team.activity', before);
  assert.ok(team.includes('data-was="Табель" title="раньше: Табель" class="cur" aria-current="page">Активность</a>') && team.includes('data-was="Регламент"'), 'страницы раздела — в чипах');
  assert.ok(team.includes('data-was="Обзор" title="раньше: Обзор">Сегодня</a>') && team.includes('data-was="Ролики"'), 'раздел из одной страницы — в строке разделов');
  assert.ok(!/data-was="(Архив|Заявки|tgedit)"/.test(header('team.board', before) + header('publish.queue', before)), 'страница, собранная из нескольких, прежним названием не подписана');
  assert.ok(!header('team.activity', after).includes('data-was'), 'через две недели скобок нет');
  assert.equal(wasName(pages.find((x) => x.id === 'team.staff'), before), '');
  assert.ok(findPages('табель').some((p) => p.id === 'team.activity') && findPages('регламент').some((p) => p.id === 'team.rules'), 'поиск по прежнему названию работает и дальше');
  const { ADMIN_CSS } = await import('./setup/admin-css.mjs');
  assert.ok(/nav a\[data-was\]::after\{content:" \(" attr\(data-was\) "\)"/.test(ADMIN_CSS), 'скобки рисует общий файл стилей');
});
