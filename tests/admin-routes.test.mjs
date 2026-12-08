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
    calls.push({ method: init.method || 'GET', path: u.pathname, query: u.searchParams, body: typeof init.body === 'string' ? init.body : null });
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
  for (const n of ['start', 'memo', 'team', 'board', 'board_post', 'board_status', 'board_plan', 'board_vote', 'board_archive', 'ask', 'catchup', 'runs', 'overview', 'feeds', 'feeds_log', 'connections', 'growth', 'audience', 'videos', 'video', 'subtitles', 'site', 'traffic', 'links', 'link', 'links_stats', 'create_link', 'versions', 'version_report', 'usage', 'autopost_queue', 'post_drafts', 'post_approve', 'post_text', 'post_archive', 'posts_feed', 'tgedit', 'site_pages', 'refresh']) assert.ok(names.has(n), `команда ${n}`);
});

test('не ломать: ссылки будильника /admin/dashboard/task/N и /admin/dashboard/N открывают тред, а не уводят на другой раздел', async () => {
  await withAdmin(async ({ hit }) => {
    const old = await hit('/admin/dashboard/task/390');
    assert.deepEqual([old.status, old.headers.get('location')], [302, '/admin/team/board/task/390'], 'ссылка будильника на задачу — под доску (шаг 8 плана 08.12.2026)');
    const byNo = await hit('/admin/team/board/task/390');
    assert.equal(byNo.status, 200, 'задача по номеру — страница треда под доской');
    assert.ok((await byNo.text()).includes('№390'));
    const byId = await hit('/admin/dashboard/1255');
    assert.equal(byId.status, 302, 'старый адрес задачи по id — на её номер');
    assert.equal(byId.headers.get('location'), '/admin/team/board/task/390');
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
import { SECTIONS, PAGES, SUBPAGES, MOVED_PAGES, MOVED_VIEWS, MOVED_PERMANENT, moved, href, viewHref } from '../functions/_lib/nav.mjs';

/** Прежние адреса страниц для людей (два поколения: до шести разделов и шесть разделов 01.12.2026) → сегодняшние 14 страниц. */
const OLD = [
  ['/admin/overview/', '/admin/today/'],
  ['/admin/autopost/', '/admin/content/queue/'],
  ['/admin/feeds/posts/', '/admin/content/video/posts/'],
  ['/admin/tgedit/', '/admin/settings/status/?log=edits#log'],
  ['/admin/analytics/videos/', '/admin/content/video/'],
  ['/admin/analytics/', '/admin/analytics/growth/'],
  ['/admin/dashboard/', '/admin/team/board/'],
  ['/admin/dashboard', '/admin/team/board/'],
  ['/admin/dashboard?view=archive', '/admin/team/board/?view=archive'],
  ['/admin/dashboard?view=tools', '/admin/team/board/?view=tools'],
  ['/admin/dashboard?view=staff', '/admin/team/staff/'],
  ['/admin/dashboard?view=staff&role=strateg', '/admin/team/staff/strateg/'],
  ['/admin/dashboard?view=time', '/admin/team/spend/'],
  ['/admin/dashboard?view=access', '/admin/team/commands/access/'],
  ['/admin/dashboard?view=usage', '/admin/team/commands/'],
  ['/admin/dashboard?view=rules', '/admin/team/docs/start/'],
  ['/admin/rules/', '/admin/team/docs/start/'],
  ['/admin/feeds/', '/admin/settings/connections/sources/'],
  ['/admin/feeds/log/', '/admin/settings/status/#log'],
  ['/admin/feeds/connections/', '/admin/settings/connections/'],
  ['/admin/versions/', '/admin/settings/status/'],
  ['/admin/versions/minion2-nas/', '/admin/settings/status/minion2-nas/'],
  ['/admin/pages/', '/admin/settings/site-pages/'],
  ['/admin/docs/', '/admin/team/docs/'],
  // шесть разделов (01.12.2026) → пять (08.12.2026)
  ['/admin/video/', '/admin/content/video/'],
  ['/admin/video/abc123/', '/admin/content/video/abc123/'],
  ['/admin/publish/queue/', '/admin/content/queue/'],
  ['/admin/publish/telegram/', '/admin/content/video/posts/'],
  ['/admin/publish/channel-edits/', '/admin/settings/status/?log=edits#log'],
  ['/admin/analytics/audience/', '/admin/analytics/growth/#audience'],
  ['/admin/analytics/competitors/', '/admin/team/docs/competitors/'],
  ['/admin/team/activity/', '/admin/team/spend/#activity'],
  ['/admin/team/limit/', '/admin/team/spend/#limit'],
  ['/admin/team/access/', '/admin/team/commands/access/'],
  ['/admin/team/rules/', '/admin/team/docs/start/'],
  ['/admin/system/connections/', '/admin/settings/connections/'],
  ['/admin/system/data/', '/admin/settings/connections/sources/'],
  ['/admin/system/data/log/', '/admin/settings/status/#log'],
  ['/admin/system/versions/', '/admin/settings/status/'],
  ['/admin/system/versions/minion2-nas/', '/admin/settings/status/minion2-nas/'],
  ['/admin/system/site-pages/', '/admin/settings/site-pages/'],
  ['/admin/system/commands/', '/admin/team/commands/'],
  ['/admin/system/commands/overview/', '/admin/team/commands/overview/'],
  ['/admin/system/usage/', '/admin/settings/status/#usage'],
  ['/admin/system/tokens/', '/admin/team/spend/#tokens'],
  ['/admin/system/docs/', '/admin/team/docs/'],
  ['/admin/system/docs/admin/', '/admin/team/docs/admin/'],
  ['/admin/dashboard/task/390', '/admin/team/board/task/390'],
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
    assert.equal((await hit('/admin/feeds/log/?days=30&platform=tiktok')).headers.get('location'), '/admin/settings/status/?days=30&platform=tiktok#log', 'запрос сохраняется, якорь блока — в конце');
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
    assert.equal(moved('/dashboard/390'), null, 'тред заметки по id остаётся на своём адресе');
    assert.equal((await hit('/admin/dashboard/task/390.json', { headers: { accept: 'application/json' } })).status, 200, 'форматы для машин у задачи — на прежнем адресе');
  });
});

test('новые адреса: каждая страница меню открывается (200), вида /admin/<раздел>/…, без вида в запросе', async () => {
  for (const p of PAGES) assert.match(p.href, /^\/admin\/(today|team|content|analytics|settings)\/([a-z-]+\/){0,1}$/, p.id);
  assert.deepEqual([SECTIONS.length, PAGES.length], [5, 14], 'пять разделов и 14 страниц (план упрощения 08.12.2026)');
  for (const spec of Object.values(MOVED_PAGES)) assert.ok(href(spec.split(/[?#]/)[0]), spec);
  for (const id of Object.values(MOVED_VIEWS)) assert.ok(href(id), id);
  for (const [id, to] of Object.entries(SUBPAGES)) assert.ok(PAGES.some((p) => to.startsWith(p.href) && to !== p.href), `${id}: страница внутри пункта меню`);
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
    assert.equal((await hit('/admin/settings/status/minion2-nas/')).status, 200, 'история проекта');
    assert.equal((await hit('/admin/team/board/?view=archive')).status, 200);
    assert.equal((await hit('/admin/nope/')).status, 404);
  });
});

test('ссылки в разметке страниц ведут сразу на новые адреса, а не через редирект', async () => {
  const fs = await import('node:fs');
  const dir = new URL('../functions/_lib/', import.meta.url);
  const OLD_HREF = /href="\/admin\/(overview|autopost|feeds|versions|pages|tgedit|rules|docs|video|publish|system)\/|href="\/admin\/analytics\/(videos\/|audience\/|competitors\/|")|href="\/admin\/team\/(activity|limit|access|rules)\/|href="\/admin\/dashboard(\/"|\/task\/|\?view=|")/;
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
    for (const tab of ['Сейчас', 'Инструкции', 'Запуск', 'Отдел и права']) assert.ok(html.includes(tab), tab);
    assert.ok(/aria-current="page">Штат<\/a>/.test(html), 'в меню отмечен «Штат»');
    for (const tab of ['instructions', 'launch', 'org']) assert.equal((await hit(`/admin/team/staff/ceo/?tab=${tab}`)).status, 200, tab);
    const old = await hit('/admin/team/staff/?role=ceo');
    assert.deepEqual([old.status, old.headers.get('location')], [303, '/admin/team/staff/ceo/']);
    assert.equal((await hit('/admin/team/staff/nobody/')).status, 404, 'роли нет — 404, а не пустая страница');
  } finally { globalThis.fetch = real; }
});

test('прежние названия страниц: в меню их нет (неоновый редизайн 01.12.2026), в поиске остаются подсказками', async () => {
  const { header, bottomNav } = await import('../functions/_lib/html.mjs');
  const { PAGES: pages } = await import('../functions/_lib/nav.mjs');
  const { findPages } = await import('../functions/_lib/search.mjs');
  const renamed = { today: 'Обзор', 'content.video': 'Ролики', 'content.queue': 'Автопостинг', 'team.spend': 'Табель', 'team.docs': 'Регламент', 'settings.connections': 'Фиды', 'team.commands': 'Вызовы', 'settings.status': 'Версии' };
  for (const [id, old] of Object.entries(renamed)) { const p = pages.find((x) => x.id === id); assert.ok(p && p.was.includes(old) && p.name !== old, `${id}: прежнее название есть в подсказках поиска`); }
  const menus = header('team.spend') + header('today') + header('settings.connections.sources') + bottomNav('team.docs.start');
  assert.ok(!menus.includes('data-was') && !/раньше:|\((Табель|Регламент|Обзор|Ролики|Фиды)\)/.test(menus), 'приписок в шапке и нижней панели нет');
  assert.ok(menus.includes('class="cur" aria-current="page">Расход</a>') && menus.includes('data-i="today" class="cur" aria-current="page">Сегодня</a>'), 'разделы — со значком, текущая страница отмечена');
  assert.ok(findPages('табель').some((p) => p.id === 'team.spend') && findPages('регламент').some((p) => p.id === 'team.docs'), 'поиск по прежнему названию работает');
  const { ADMIN_CSS } = await import('./setup/admin-css.mjs');
  assert.ok(!ADMIN_CSS.includes('data-was') && /\[data-i\]::before\{[^}]*mask:var\(--i\)/.test(ADMIN_CSS) && ADMIN_CSS.includes('[data-i=today]{--i:url("data:image/svg+xml,') && !/^html\{--i-/m.test(ADMIN_CSS), 'значки разделов рисует общий файл стилей');
});
