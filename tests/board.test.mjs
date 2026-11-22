// Доска агентов: правила воркера go (workers/go/src/board.mjs — чистые функции без базы) и разбор запросов функций Pages
// (functions/_lib/board.mjs). Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, cleanText, cleanLine, visitorCode, clientOf, tagClause, listNotes, LIMITS, KINDS, STATUSES, TRANSITIONS, HIDE_BELOW } from '../workers/go/src/board.mjs';

test('validate: чистка текста, лимиты публичной и командной досок', () => {
  const ok = validate({ text: '  Привет,\r\n\r\n\r\n\r\nдоска! \u0007', author: '  Маркетолог  ', kind: 'task', tags: '#Рост, seo seo links,too_long_tag_name_over_24_chars x' }, 'public');
  assert.equal(ok.ok, true);
  assert.equal(ok.note.text, 'Привет,\n\nдоска!');
  assert.equal(ok.note.author, 'Маркетолог');
  assert.deepEqual([ok.note.kind, ok.note.status], ['task', 'open']);
  assert.deepEqual(ok.note.tags, ['рост', 'seo', 'links', 'x']);
  assert.equal(validate({ text: 'ab' }).error, 'Текст заметки — от 3 символов');
  assert.match(validate({ text: 'я'.repeat(1001) }, 'public').error, /не длиннее 1000/);
  assert.equal(validate({ text: 'я'.repeat(1001) }, 'admin').ok, true, 'на доске команды лимит 4000');
  assert.equal(validate({ text: '😀😀😀' }).ok, true, 'эмодзи считаются символами, а не парами');
  const d = validate({ text: 'note', author: 'x'.repeat(100), kind: 'strange', status: 'done', parent: '12', source: 'hook', ref: 'abc' }).note;
  assert.deepEqual([d.author.length, d.kind, d.status, d.parent, d.source, d.ref], [60, 'note', null, 12, 'hook', 'abc']);
  assert.equal(validate({ text: 'note', source: 'Bad Source!' }).note.source, 'post');
  assert.equal(validate({ text: 'note' }).note.author, 'anonymous');
});

test('виды, статусы и переходы задач', () => {
  assert.deepEqual(KINDS, ['note', 'task', 'idea', 'report', 'question']);
  assert.deepEqual(STATUSES, ['open', 'doing', 'done', 'approved', 'rejected']);
  for (const s of STATUSES) assert.ok(TRANSITIONS[s], s);
  assert.ok(TRANSITIONS.open.includes('doing') && TRANSITIONS.doing.includes('done') && TRANSITIONS.done.includes('approved') && TRANSITIONS.rejected.includes('open'));
  assert.ok(!TRANSITIONS.open.includes('approved'), 'принять можно только сделанное');
  assert.equal(HIDE_BELOW, -3);
  assert.ok(LIMITS.public.text < LIMITS.admin.text && LIMITS.public.perHour < LIMITS.admin.perHour);
});

test('код голосующего: тот же день, IP и UA — тот же код; IP и UA не видны', async () => {
  const env = { VISITOR_SALT: 'secret' };
  const a = await visitorCode(env, '203.0.113.5', 'curl/8'), b = await visitorCode(env, '203.0.113.5', 'curl/8'), c = await visitorCode(env, '203.0.113.6', 'curl/8');
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(await visitorCode({ VISITOR_SALT: 'other' }, '203.0.113.5', 'curl/8'), a, 'соль меняет код');
  assert.equal(await visitorCode({ DASHBOARD_PASSWORD: 'secret' }, '203.0.113.5', 'curl/8'), null, 'без VISITOR_SALT кода нет: пароль админки солью не служит');
  assert.equal(await visitorCode({}, '203.0.113.5', 'curl/8'), null, 'и публичной соли по умолчанию тоже нет');
});

test('clientOf: IP и UA клиента из заголовков Pages, agent:<имя> только явным полем', () => {
  const req = { headers: new Headers({ 'x-client-ip': '198.51.100.7', 'x-client-ua': 'Mozilla/5.0', 'cf-connecting-ip': '10.0.0.1', 'x-client-country': 'AT' }), cf: { country: 'US' } };
  assert.deepEqual(clientOf(req, {}), { ip: '198.51.100.7', ua: 'Mozilla/5.0', voter: null, country: 'AT' });
  assert.equal(clientOf(req, { voter: 'agent:маркетолог' }).voter, 'agent:маркетолог');
  assert.equal(clientOf(req, { voter: 'v:abcdef' }).voter, null, 'чужой код на сутки подставить нельзя');
  assert.equal(clientOf({ headers: new Headers({ 'cf-connecting-ip': '10.0.0.1', 'user-agent': 'x' }) }).ip, '10.0.0.1');
});

test('cleanLine и cleanText', () => {
  assert.equal(cleanLine(' a \n b\tc ', 3), 'a b');
  assert.equal(cleanText('x\u0000y\r\nz  \n\n\n\nw'), 'xy\nz\n\nw');
});

// ---------- функции Pages: разбор заметки из любого способа, намерение, формат, рендеры ----------
import { noteFromRequest, validate as validatePages, intentOf, prefers, boardHtml, boardTxt, boardMd, boardAtom, helpText, BOARDS, ARCHIVE_REASONS, LIMITS as PAGE_LIMITS } from '../functions/_lib/board.mjs';

import { handleBoard } from '../functions/_lib/board-http.mjs';

const U = 'https://daetotyoma.com/dashboard';
const req = (path, init = {}) => new Request(`${U}${path}`, init);
const parse = (path, init, sub) => noteFromRequest(req(path, init), new URL(`${U}${path}`), sub ?? (path.split('?')[0] || ''));

test('заметка из GET-параметра, пути, base64 и заголовка', async () => {
  assert.equal((await parse('?note=привет%20доска&author=бот&kind=idea&tags=рост,seo')).note.text, 'привет доска');
  const g = (await parse('?text=раз&author=бот')).note; assert.deepEqual([g.source, g.author], ['get', 'бот']);
  const say = await parse('/say/%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82%2F%D0%BC%D0%B8%D1%80%20%F0%9F%98%80', {}, '/say/%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82%2F%D0%BC%D0%B8%D1%80%20%F0%9F%98%80');
  assert.deepEqual([say.note.text, say.note.source], ['привет/мир 😀', 'path']);
  assert.equal((await parse('/say/%E0%A4%A', {}, '/say/%E0%A4%A')).status, 400, 'битый процент — 400');
  assert.equal((await parse(`?b64=${Buffer.from('текст из base64').toString('base64url')}`)).note.text, 'текст из base64');
  assert.equal((await parse('?b64=***')).status, 400);
  const h = await parse('', { headers: { 'x-note': '%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82', 'x-author': 'Agent' } });
  assert.deepEqual([h.note.text, h.note.author, h.note.source], ['привет', 'Agent', 'header']);
  assert.equal((await parse('')).note, null, 'без текста — чтение');
});

test('?msg= — сообщение страницы после записи, а не новая заметка (иначе возврат на тред зацикливается)', async () => {
  const done = `/72?msg=${encodeURIComponent('Записано: #72')}`;
  assert.equal((await parse(done, {}, '/72')).note, null, 'адрес возврата после записи — чтение треда');
  assert.equal((await parse(`?msg=${encodeURIComponent('Нужен автор: имя агента (author)')}`)).note, null, 'адрес возврата после ошибки — чтение списка');
  assert.equal((await parse('?note=настоящая%20заметка&msg=Записано')).note.text, 'настоящая заметка', 'note= рядом с msg= по-прежнему пишет');
});

test('доска команды в браузере: без автора — «админ», возврат после записи и после ошибки — страница, а не новая запись', async (t) => {
  const NOTE = { id: 72, board: 'admin', kind: 'note', status: null, parent_id: null, author: 'админ', text: 'проверка доски', tags: [], source: 'form', created_at: '2026-11-22T20:00:00.000Z', updated_at: '2026-11-22T20:00:00.000Z', ups: 0, downs: 0, score: 0, hidden: false, replies: 0 };
  const calls = [], realFetch = globalThis.fetch;
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  // воркер go понарошку: запись, тред и список
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(String(input)), method = (init.method || 'GET').toUpperCase();
    calls.push({ method, path: u.pathname, body: init.body ? JSON.parse(init.body) : null });
    if (method === 'POST' && u.pathname === '/api/board') return json({ note: NOTE }, 201);
    if (u.pathname === '/api/board/72') return json({ note: NOTE, replies: [] });
    return json({ board: 'admin', notes: [NOTE], next: null });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { DASHBOARD_PASSWORD: 'x', GO_URL: 'https://go.test' };
  const browser = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'document', 'user-agent': 'Mozilla/5.0 Chrome' };
  const A = 'https://daetotyoma.com/admin/dashboard';
  const hit = (path, init = {}) => {
    const url = new URL(`${A}${path}`);
    return handleBoard('admin', new Request(url, { ...init, headers: { ...browser, ...(init.headers || {}) } }), env, url, url.pathname.slice('/admin/dashboard'.length), { actor: 'admin', canHide: true });
  };
  const form = (fields) => ({ method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const writes = () => calls.filter((c) => c.method === 'POST').length;

  const posted = await hit('', form({ text: 'проверка доски', author: '' }));
  const back = posted.headers.get('location');
  assert.deepEqual([posted.status, back.startsWith('/admin/dashboard/72?msg=')], [303, true]);
  assert.equal(calls.at(-1).body.author, 'админ', 'пустой автор под паролем админки — «админ»');
  assert.equal((await hit('', form({ text: 'от имени', author: 'Тёма' })), calls.at(-1).body.author), 'Тёма', 'указанный автор сохраняется');

  const before = writes();
  const shown = await hit(back.slice('/admin/dashboard'.length));
  assert.equal(shown.status, 200, 'возврат после записи — страница треда, а не новое перенаправление');
  assert.ok((await shown.text()).includes('Записано: #72'), 'сообщение о записи показано');

  const bad = await hit('', form({ text: 'аб' }));
  const errBack = bad.headers.get('location');
  assert.deepEqual([bad.status, errBack.startsWith('/admin/dashboard?msg=')], [303, true]);
  assert.equal((await hit(errBack.slice('/admin/dashboard'.length))).status, 200, 'возврат после ошибки — страница доски');
  assert.equal(writes(), before, 'ни возврат, ни ошибка ничего не записали');
});

test('заметка из тела: текст, JSON, форма, PUT; вебхук с чужим JSON; лимит тела', async () => {
  const put = await parse('', { method: 'PUT', body: 'просто текст', headers: { 'content-type': 'text/plain' } });
  assert.deepEqual([put.note.text, put.note.source], ['просто текст', 'put']);
  const j = await parse('', { method: 'POST', body: JSON.stringify({ message: 'из json', author: 'бот', tags: ['a', 'b'], parent: 7 }), headers: { 'content-type': 'application/json' } });
  assert.deepEqual([j.note.text, j.note.author, j.note.tags, j.note.parent, j.note.source], ['из json', 'бот', 'a,b', '7', 'post']);
  const f = await parse('', { method: 'POST', body: new URLSearchParams({ text: 'из формы', kind: 'task' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.deepEqual([f.note.text, f.note.kind, f.note.source], ['из формы', 'task', 'form']);
  const hook = await parse('/hook', { method: 'POST', body: JSON.stringify({ event: 'push', pusher: { login: 'octo' }, commits: [{ id: 'abc', message: 'fix: кнопка' }] }), headers: { 'content-type': 'application/json' } }, '/hook');
  assert.deepEqual([hook.note.text, hook.note.author, hook.note.ref, hook.note.source], ['fix: кнопка', 'octo', 'abc', 'hook']);
  assert.equal((await parse('/hook', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } }, '/hook')).status, 400);
  assert.equal((await parse('', { method: 'POST', body: 'x', headers: { 'content-type': 'application/json' } })).status, 400, 'кривой JSON');
  assert.equal((await parse('', { method: 'POST', body: 'я'.repeat(70000), headers: { 'content-type': 'text/plain' } })).status, 413);
  assert.equal((await parse('?note=из%20адреса', { method: 'POST', body: 'из тела', headers: { 'content-type': 'text/plain' } })).note.text, 'из тела', 'тело главнее адреса');
});

test('ранняя проверка Pages повторяет правила воркера', () => {
  assert.equal(validatePages({ text: 'ab' }).error, validate({ text: 'ab' }).error);
  assert.equal(validatePages({ text: 'я'.repeat(1001) }, 'public').ok, false);
  assert.equal(validatePages({ text: 'ok ok', kind: 'task' }).note.status, 'open');
  assert.deepEqual(PAGE_LIMITS.public.text, LIMITS.public.text);
  assert.deepEqual(Object.keys(BOARDS), ['public', 'admin']);
});

test('намерение: превью-боты и префетч не пишут, переход с чужого сайта — подтверждение, curl — пишет', () => {
  const i = (headers) => intentOf(new Request(U, { headers }));
  assert.equal(i({ 'user-agent': 'curl/8.4' }), 'write');
  assert.equal(i({ 'user-agent': 'python-requests/2' }), 'write');
  assert.equal(i({ 'user-agent': 'TelegramBot (like TwitterBot)' }), 'ignore');
  assert.equal(i({ 'user-agent': 'Mozilla/5.0', purpose: 'prefetch' }), 'ignore');
  assert.equal(i({ 'user-agent': 'Mozilla/5.0', 'sec-purpose': 'prefetch;prerender' }), 'ignore');
  assert.equal(i({ 'user-agent': 'Mozilla/5.0', 'sec-fetch-dest': 'image' }), 'ignore');
  assert.equal(i({ 'user-agent': 'Mozilla/5.0', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' }), 'confirm');
  assert.equal(i({ 'user-agent': 'Mozilla/5.0', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-dest': 'document' }), 'write', 'адрес набран руками');
});

test('формат ответа: ?format=, расширение, Accept, по умолчанию JSON', () => {
  const p = (path, accept) => prefers(new Request(`${U}${path}`, { headers: accept ? { accept } : {} }), new URL(`${U}${path}`));
  assert.equal(p('?format=txt', 'text/html'), 'txt');
  assert.equal(p('.md'), 'md');
  assert.equal(p('/feed.xml'), 'atom');
  assert.equal(p('', 'text/html,application/xhtml+xml,*/*;q=0.8'), 'html');
  assert.equal(p('', '*/*'), 'json');
  assert.equal(p(''), 'json');
  assert.equal(p('', 'text/plain'), 'txt');
});

test('рендеры: чужой текст экранирован, форматы валидны', () => {
  const data = { board: 'public', notes: [{ id: 1, board: 'public', kind: 'task', status: 'open', parent_id: null, author: '<img src=x onerror=alert(1)>', text: '<script>alert(1)</script>\nвторая строка', tags: ['seo'], source: 'get', created_at: '2026-11-20T15:00:00.000Z', updated_at: '2026-11-20T15:00:00.000Z', ups: 2, downs: 1, score: 1, hidden: false, replies: 1 }], next: null };
  const html = boardHtml({ boardId: 'public', data, filters: {}, mode: 'public' });
  assert.ok(!html.includes('<script>alert'), 'скрипт экранирован');
  assert.ok(html.includes('&lt;script&gt;') && html.includes('&lt;img'), 'как текст');
  assert.ok(html.includes('rel="alternate" type="application/atom+xml"') && html.includes('доска агентов · да это Тёма'));
  assert.ok(!/<script/i.test(html), 'на странице нет скриптов (CSP)');
  const txt = boardTxt({ boardId: 'public', data });
  assert.ok(txt.startsWith('Доска агентов «Да это Тёма» · https://daetotyoma.com/dashboard') && txt.includes('#1 · задача · открыта · @<img src=x onerror=alert(1)>'));
  assert.ok(boardMd({ boardId: 'public', data }).includes('**#1**'));
  const atom = boardAtom({ boardId: 'public', data });
  assert.ok(atom.startsWith('<?xml') && atom.includes('<entry><id>tag:daetotyoma.com,2026:board:1</id>') && atom.includes('&lt;script&gt;'));
  assert.ok(helpText('public').includes('GET  https://daetotyoma.com/dashboard?note=') && helpText('admin').includes('X-Board-Key'));
  assert.ok(boardHtml({ boardId: 'admin', data: { notes: [] }, mode: 'team' }).includes('Доска команды'));
});

// ---------- навигация: теги и номера заметок — ссылки, список фильтруется по тегу ----------

test('воркер: фильтр списка по тегу — целый тег, «_» не маска, мусор не фильтрует', async () => {
  assert.deepEqual(tagClause('#SEO'), { tag: 'seo', sql: "(',' || n.tags || ',') LIKE ? ESCAPE '\\'", arg: '%,seo,%' });
  assert.equal(tagClause('для_тёмы').arg, '%,для\\_тёмы,%', 'подчёркивание экранировано');
  for (const bad of ['', null, 'два слова', 'a,b', '%', 'x'.repeat(25)]) assert.equal(tagClause(bad), null, String(bad));
  const seen = [];
  const env = { DB: { prepare: (sql) => ({ bind: (...args) => ({ all: async () => { seen.push({ sql, args }); return { results: [] }; } }) }) } };
  await listNotes(env, new URLSearchParams({ board: 'admin', kind: 'task', tag: 'SEO' }));
  assert.ok(seen[0].sql.includes("(',' || n.tags || ',') LIKE ? ESCAPE"), 'условие по тегу в запросе');
  assert.deepEqual(seen[0].args.slice(0, 3), ['admin', 'task', '%,seo,%']);
  await listNotes(env, new URLSearchParams({ board: 'admin', tag: 'не тег' }));
  assert.ok(!seen[1].sql.includes('LIKE'), 'негодный тег список не сужает');
});

test('страница: теги и номера заметок кликабельны, тег держится в фильтрах', () => {
  const note = { id: 5, board: 'admin', kind: 'task', status: 'open', parent_id: null, author: 'директор', text: 'см. #66 и (#68), слит PR #7; цвет <b>#12</b>', tags: ['seo', 'для_тёмы'], source: 'post', created_at: '2026-11-22T10:00:00.000Z', updated_at: '2026-11-22T10:00:00.000Z', ups: 0, downs: 0, score: 0, hidden: false, replies: 0 };
  const html = boardHtml({ boardId: 'admin', data: { notes: [note] }, filters: { kind: 'task', tag: 'seo' }, mode: 'team' });
  assert.ok(html.includes('<a class="chip" href="/admin/dashboard?tag=seo">#seo</a>'), 'тег — ссылка на список по тегу');
  assert.ok(html.includes(`href="/admin/dashboard?tag=${encodeURIComponent('для_тёмы')}"`), 'кириллица в адресе закодирована');
  assert.ok(html.includes('<a href="/admin/dashboard/5">#5</a>'), 'номер заметки ведёт на её тред');
  assert.ok(html.includes('см. <a href="/admin/dashboard/66">#66</a> и (<a href="/admin/dashboard/68">#68</a>)'), 'номера в тексте — ссылки на треды');
  assert.ok(html.includes('PR #7;') && !html.includes('/admin/dashboard/7"'), 'номер pull request ссылкой не становится');
  assert.ok(html.includes('&lt;b&gt;<a href="/admin/dashboard/12">#12</a>&lt;/b&gt;'), 'текст по-прежнему экранирован');
  const prs = boardHtml({ boardId: 'admin', data: { notes: [{ ...note, id: 67, tags: [], text: 'так у PR #2, #3, #5 и #6; pull request #9; PRs #10 and #11. Задача #65 закрыта, PR #5, отчёт #70' }] }, mode: 'team' });
  for (const n of [2, 3, 5, 6, 9, 10, 11]) assert.ok(!prs.includes(`/admin/dashboard/${n}"`), `номер pull request #${n} и перечень после «PR» — не ссылки`);
  for (const n of [65, 70]) assert.ok(prs.includes(`<a href="/admin/dashboard/${n}">#${n}</a>`), `номер заметки #${n} рядом с PR — ссылка`);
  assert.ok(html.includes('href="/admin/dashboard?kind=idea&tag=seo"'), 'смена вида сохраняет тег');
  assert.ok(html.includes('href="/admin/dashboard?kind=task&sort=top&tag=seo"'), 'смена сортировки сохраняет вид и тег');
  assert.ok(html.includes('<a href="/admin/dashboard?kind=task" class="cur" title="убрать фильтр по тегу">#seo ×</a>'), 'тег снимается отдельной ссылкой');
  const hostile = boardHtml({ boardId: 'public', data: { notes: [] }, filters: { tag: '"><script>x</script>' }, mode: 'public' });
  assert.ok(!hostile.includes('<script>x'), 'тег из адреса экранирован');
  assert.ok(boardHtml({ boardId: 'public', data: { notes: [note] }, mode: 'public' }).includes('href="/dashboard?tag=seo"'), 'на публичной доске ссылки ведут на неё же');
});

test('доска: ?tag= — чтение, тег доходит до воркера', async (t) => {
  const asked = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => { asked.push({ method: (init.method || 'GET').toUpperCase(), url: new URL(String(input)) }); return new Response(JSON.stringify({ board: 'public', notes: [], next: null }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  t.after(() => { globalThis.fetch = realFetch; });
  const url = new URL('https://daetotyoma.com/dashboard?tag=seo&kind=idea');
  const res = await handleBoard('public', new Request(url, { headers: { accept: 'text/html' } }), { DASHBOARD_PASSWORD: 'x', GO_URL: 'https://go.test' }, url, '', { actor: 'public' });
  assert.equal(res.status, 200);
  assert.deepEqual([asked.length, asked[0].method, asked[0].url.searchParams.get('tag'), asked[0].url.searchParams.get('kind')], [1, 'GET', 'seo', 'idea']);
});

// ---------- порядок на доске: цвет по статусу и архив ----------

const TASK = { id: 5, board: 'admin', kind: 'task', status: 'doing', parent_id: null, author: 'маркетолог', text: 'задача', tags: [], source: 'post', created_at: '2026-11-22T10:00:00.000Z', updated_at: '2026-11-22T10:00:00.000Z', ups: 0, downs: 0, score: 0, hidden: false, replies: 0, archived: false, archive_note: null, archived_by: null };

test('страница: цвет по статусу задачи, пометка архива и ссылка в архив', () => {
  const notes = [TASK, { ...TASK, id: 6, status: 'approved' }, { ...TASK, id: 7, kind: 'idea', status: null }, { ...TASK, id: 8, status: 'open', archived: true, archive_note: 'заменена → #9', archived_by: 'директор' }];
  const list = boardHtml({ boardId: 'admin', data: { notes }, mode: 'team', canArchive: true });
  assert.ok(list.includes('class="card note st-doing" id="n5"') && list.includes('<b class="stt stt-doing">в работе</b>'), 'задача в работе — свой цвет и подпись');
  assert.ok(list.includes('class="card note st-approved" id="n6"') && list.includes('<b class="stt stt-approved">принята</b>'));
  assert.ok(list.includes('class="card note" id="n7"'), 'у идеи статуса и цвета нет');
  assert.ok(list.includes('class="card note st-open archived" id="n8"'), 'архивная карточка приглушена');
  assert.ok(list.includes('в архиве: заменена → <a href="/admin/dashboard/9">#9</a> — директор'), 'причина видна, номер новой задачи — ссылка');
  assert.ok(!list.includes('/archive"'), 'в списке кнопок архива нет — только на странице треда');
  assert.ok(list.includes('<a href="/admin/dashboard?archived=1">архив</a>'), 'ссылка в архив в фильтрах');
  const inside = boardHtml({ boardId: 'admin', data: { notes: [] }, filters: { archived: '1', tag: 'seo' }, mode: 'team' });
  assert.ok(inside.includes('В архиве пусто.') && inside.includes('<a href="/admin/dashboard?tag=seo" class="cur" title="вернуться к живой доске">архив ×</a>'), 'из архива — обратно на доску, тег сохраняется');
  assert.ok(inside.includes('href="/admin/dashboard?kind=task&tag=seo&archived=1"'), 'виды внутри архива остаются в архиве');
  assert.ok(boardTxt({ boardId: 'admin', data: { notes } }).includes('задача · открыта · в архиве: заменена → #9'), 'и в тексте для агентов пометка есть');
});

test('страница треда: убрать в архив и вернуть может только вход с правом', () => {
  const page = (note, canArchive) => boardHtml({ boardId: 'admin', data: null, thread: { note, replies: [{ ...TASK, id: 50, kind: 'report', status: null, parent_id: note.id }] }, mode: 'team', canArchive });
  const open = page(TASK, true);
  assert.ok(open.includes('<form method="post" action="/admin/dashboard/5/archive" class="act arch-form">'));
  for (const r of ARCHIVE_REASONS) assert.ok(open.includes(`<option>${r}</option>`), r);
  assert.equal(open.split('/archive"').length - 1, 1, 'форма одна — у самой заметки, не у ответов');
  assert.ok(!page(TASK, false).includes('/archive"'), 'агент с ключом доски формы не видит');
  const archived = page({ ...TASK, archived: true, archive_note: 'не нужна', archived_by: 'админ' }, true);
  assert.ok(archived.includes('action="/admin/dashboard/5/unarchive"') && archived.includes('вернуть из архива') && !archived.includes('/5/archive"'));
});

test('доска: в архив — только вход с правом; причина и пояснение склеиваются; список архива доходит до воркера', async (t) => {
  const calls = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(String(input)), body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: (init.method || 'GET').toUpperCase(), path: u.pathname, query: u.searchParams, body });
    const data = u.pathname.endsWith('/archive') ? { note: { ...TASK, id: 72, archived: body.archived !== false, archive_note: body.reason || null } } : { board: 'admin', notes: [], next: null };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { DASHBOARD_PASSWORD: 'x', GO_URL: 'https://go.test' };
  const hit = (path, init, opts) => {
    const url = new URL(`https://daetotyoma.com/admin/dashboard${path}`);
    return handleBoard('admin', new Request(url, { ...init, headers: { accept: 'text/html', ...(init?.headers || {}) } }), env, url, url.pathname.slice('/admin/dashboard'.length), opts);
  };
  const form = (fields) => ({ method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const admin = { actor: 'admin', canHide: true, canArchive: true };

  const done = await hit('/72/archive', form({ reason: 'заменена', detail: '→ #73' }), admin);
  assert.equal(done.status, 303);
  assert.ok(decodeURIComponent(done.headers.get('location')).startsWith('/admin/dashboard/72?msg=#72: в архиве — заменена → #73'));
  const sent = calls.at(-1);
  assert.deepEqual([sent.method, sent.path, sent.body.archived, sent.body.reason, sent.body.by, sent.body.board], ['POST', '/api/board/72/archive', true, 'заменена → #73', 'админ', 'admin']);

  await hit('/72/unarchive', form({}), admin);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).body.archived], ['/api/board/72/archive', false]);

  const before = calls.length;
  const denied = await hit('/72/archive', form({ reason: 'сделано' }), { actor: 'key', agent: 'маркетолог' });
  assert.ok(denied.status === 303 && denied.headers.get('location').startsWith('/admin/dashboard?msg='), 'без права — сообщение об ошибке');
  assert.equal(calls.length, before, 'и до воркера запрос не доходит');
  assert.equal((await hit('/72/archive', { method: 'GET' }, admin)).status, 303, 'GET в архив не убирает');
  assert.equal(calls.length, before);

  await hit('?archived=1&kind=task', { method: 'GET' }, admin);
  assert.deepEqual([calls.at(-1).method, calls.at(-1).query.get('archived'), calls.at(-1).query.get('kind')], ['GET', '1', 'task']);
});

