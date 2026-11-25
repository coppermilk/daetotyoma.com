// Канбан-доска страницы «Команда»: раскладка по колонкам и приоритет, короткое и длинное описание, рендер без скриптов в разметке,
// HTTP-вход (виды, возврат на доску, массовый архив, ошибка воркера на самой странице), внешний скрипт public/admin/board.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { kanban, kanbanInner, resolveAssignee, kanbanBody, archiveBody, newTaskForm, titleOf, detailsOf, priorityOf, dueInfo, roleColor, boardConfig, COLUMNS, MOVES, PRIORITY_LEVELS } from '../functions/_lib/kanban.mjs';
import { LEVELS } from '../functions/_lib/team.mjs';
import { NEXT, noteFromRequest } from '../functions/_lib/board.mjs';
import { boardAdmin } from '../functions/_lib/board-http.mjs';

const NOW = Date.parse('2026-11-23T12:00:00Z');
const ROLES = [
  { id: 'admin', name: 'Тёма', kind: 'owner', state: 'active' },
  { id: 'director', name: 'директор', kind: 'lead', state: 'active' },
  { id: 'marketer', name: 'маркетолог', kind: 'worker', state: 'active' },
  { id: 'old', name: 'бывший', kind: 'worker', state: 'fired' },
  { id: 'mail', name: 'почта', kind: 'human', state: 'active' },
];
let seq = 0;
const task = (o = {}) => ({ id: ++seq, board: 'admin', kind: 'task', status: 'open', parent_id: null, author: 'директор', role: 'director', human: false, assignee: 'marketer', due: null, level: null, expect: null, metric: null, estimate: null, returns: 0, text: `ЧТО: задача ${seq}`, tags: [], created_at: '2026-11-20T10:00:00Z', updated_at: '2026-11-22T10:00:00Z', replies: 0, archived: false, archive_note: null, ...o });
const ids = (col) => col.cards.map((c) => c.id);

test('короткое описание — первая строка без «ЧТО:», длинное — остальное; длинный заголовок режется, текст целиком уходит в длинное', () => {
  assert.equal(titleOf('ЧТО: выложить пост\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел'), 'выложить пост');
  assert.equal(detailsOf('ЧТО: выложить пост\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел'), 'ЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел');
  assert.equal(detailsOf('просто заголовок'), '', 'длинное описание необязательно');
  const long = 'я'.repeat(200);
  assert.equal([...titleOf(long)].length, 141);
  assert.equal(detailsOf(long), long, 'обрезанный заголовок не теряет текст');
  assert.equal(titleOf(null), '');
});

test('приоритет — это уровень задачи: срочно → P1, на неделе → P2, обычная → P3, когда-нибудь → P4; без уровня P3, у задач Тёме P2', () => {
  assert.deepEqual(['urgent', 'week', 'normal', 'someday'].map((level) => priorityOf({ level })), [1, 2, 3, 4]);
  assert.deepEqual(Object.values(PRIORITY_LEVELS), LEVELS, 'уровни доски и воркера — одни и те же');
  assert.equal(priorityOf({ level: 'urgent', due: '2026-12-30' }), 1, 'срок на приоритет не влияет');
  assert.equal(priorityOf({ due: '2026-11-01' }), 3, 'просрочка без уровня — не срочность');
  assert.equal(priorityOf({}, 'owner'), 2, 'задача Тёме без уровня — «на неделе», как в его списке');
  assert.equal(priorityOf({ level: 'someday' }, 'owner'), 4);
  assert.equal(priorityOf({ level: 'мусор' }), 3, 'негодный уровень не считается');
});

test('срок словами: просрочено, сегодня, завтра, дата; у принятых подсветки нет', () => {
  const today = '2026-11-23';
  assert.deepEqual([null, '2026-11-20', today, '2026-11-24', '2026-11-26', '2026-12-01'].map((d) => dueInfo(d, today)?.txt ?? null), [null, 'просрочено на 3 дн.', 'сегодня', 'завтра', 'до 26.11', 'до 01.12']);
  assert.deepEqual(['2026-11-20', today, '2026-11-26', '2026-12-01'].map((d) => dueInfo(d, today).cls), ['late', 'soon', 'soon', '']);
  assert.equal(dueInfo('2026-11-20', today, 'approved').cls, '');
});

test('колонки: бэклог, в процессе, ревью, сделано; отклонённая — в бэклоге; архив и не задачи не показываются', () => {
  const t = [
    task({ status: 'open' }), task({ status: 'rejected', returns: 1 }), task({ status: 'doing' }), task({ status: 'done' }),
    task({ status: 'approved', updated_at: '2026-11-22T10:00:00Z' }), task({ status: 'open', archived: true }), task({ kind: 'idea', status: null }),
  ];
  const k = kanban(t, { now: NOW, roles: ROLES });
  assert.deepEqual(k.columns.map((c) => [c.id, c.cards.length]), [['backlog', 2], ['doing', 1], ['review', 1], ['done', 1]]);
  assert.deepEqual(k.counts, { backlog: 2, doing: 1, review: 1, done: 1, open: 4, overdue: 0 });
  assert.equal(k.columns[0].cards.find((c) => c.status === 'rejected').returns, 1);
});

test('сортировка: приоритет, потом срок (без срока — в конец), потом номер; сделанные — свежие сверху', () => {
  const a = task({ level: 'normal', due: '2026-12-20' }), b = task({ level: 'urgent', due: '2026-11-22' }), c = task({ level: 'urgent', assignee: 'admin' }), d = task({}),
    e = task({ level: 'week', due: '2026-11-25' }), f = task({ level: 'someday' }), g = task({ assignee: 'admin' });
  const k = kanban([a, b, c, d, e, f, g], { now: NOW, roles: ROLES });
  assert.deepEqual(ids(k.columns[0]), [b.id, c.id, e.id, g.id, a.id, d.id, f.id], 'P1 со сроком, P1 без срока; P2 со сроком, P2 без; P3; P4');
  assert.deepEqual(k.columns[0].cards.map((x) => x.priority), [1, 1, 2, 2, 3, 3, 4]);
  assert.equal(k.urgent, 2, 'срочных — по всей доске');
  const old = task({ status: 'approved', updated_at: '2026-11-20T10:00:00Z' }), fresh = task({ status: 'approved', updated_at: '2026-11-22T10:00:00Z' });
  assert.deepEqual(ids(kanban([old, fresh], { now: NOW }).columns[3]), [fresh.id, old.id]);
});

test('«Сделано» — принятые за 14 дней; остальные скрыты, но посчитаны для массового архива', () => {
  const t = [task({ status: 'approved', updated_at: '2026-11-22T10:00:00Z' }), task({ status: 'approved', updated_at: '2026-10-01T10:00:00Z' })];
  const k = kanban(t, { now: NOW });
  assert.deepEqual([k.columns[3].cards.length, k.hidden_done, k.approved_all], [1, 1, 2]);
});

test('исполнитель: фильтр по роли и «без исполнителя», счётчики по людям, у карточки всегда видно, кто ответственный', () => {
  const t = [task({ assignee: 'marketer' }), task({ assignee: 'marketer', status: 'doing' }), task({ assignee: 'admin' }), task({ assignee: null }), task({ assignee: 'admin', status: 'approved', updated_at: '2026-11-22T10:00:00Z' })];
  const all = kanban(t, { now: NOW, roles: ROLES });
  assert.deepEqual(all.people, [{ id: 'marketer', name: 'маркетолог', count: 2, dept: null }, { id: 'admin', name: 'Тёма', count: 1, dept: null }], 'принятые в нагрузку не входят');
  assert.equal(all.unassigned, 1);
  const shown = (k) => k.columns.flatMap((c) => c.cards).length;
  assert.deepEqual([shown(kanban(t, { now: NOW, roles: ROLES, who: 'marketer' })), shown(kanban(t, { now: NOW, roles: ROLES, who: 'none' }))], [2, 1]);
  assert.equal(kanban(t, { now: NOW, roles: ROLES, who: 'marketer' }).counts.open, 4, 'число у «Все» от фильтра не зависит');
  assert.equal(kanban(t, { now: NOW, roles: ROLES, who: 'admin' }).columns[3].cards.length, 1, 'фильтр действует и на «Сделано»');
});

test('старые исполнители словом: «админ» и «Admin» узнаются как роль, незнакомое слово — без исполнителя, без списка ролей — как есть', () => {
  const R = ROLES.map((r) => (r.id === 'admin' ? { ...r, name: 'админ' } : r)); // как на проде: роль admin называется «админ»
  assert.deepEqual(['admin', 'админ', 'Admin', ' Директор ', 'qwerty', '', null].map((v) => resolveAssignee(v, R).id), ['admin', 'admin', 'admin', 'director', null, null, null]);
  assert.equal(resolveAssignee('qwerty', R).legacy, 'qwerty');
  assert.deepEqual(resolveAssignee('админ', []), { id: 'админ', legacy: '' }, 'воркер не ответил — не гадаем');
  const k = kanban([task({ assignee: 'админ' }), task({ assignee: 'admin' }), task({ assignee: 'qwerty' })], { now: NOW, roles: R });
  assert.deepEqual(k.people, [{ id: 'admin', name: 'админ', count: 2, dept: null }], 'одна роль — один тег, а не два «админ»');
  assert.equal(k.unassigned, 1);
  assert.equal(kanban([task({ assignee: 'админ' })], { now: NOW, roles: R, who: 'admin' }).columns[0].cards.length, 1);
  const html = kanbanInner({ k, roles: R });
  assert.ok(html.includes('В задаче записано: qwerty') && html.includes('>кому?</summary>') && html.includes('>назначить</button>'));
});

test('смена исполнителя просит недостающий план: у старой задачи нет «готово, когда» — поле обязательно, есть — не спрашиваем', () => {
  const bare = kanbanInner({ k: kanban([task({ assignee: null })], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(/name="expect" maxlength="300" required/.test(bare) && bare.includes('name="due"') && bare.includes('name="metric"') && bare.includes('name="estimate"'), 'не хватает всего — просим всё');
  const full = kanbanInner({ k: kanban([task({ expect: 'вышел', due: '2026-12-01', metric: 'м', estimate: '2 прогона' })], { now: NOW, roles: ROLES }), roles: ROLES });
  const form = full.match(/<form[^>]*\/plan\?back=board"[^>]*>.*?<\/form>/s)[0];
  assert.ok(!form.includes('name="expect"') && !form.includes('name="due"') && !form.includes('name="metric"') && form.includes('>сменить</button>'));
});

test('кнопки перехода — подмножество машины переходов воркера; в любую колонку из любой есть цепочка без «отклонена» (её ходит скрипт)', () => {
  for (const [from, list] of Object.entries(MOVES)) for (const to of list) assert.ok(NEXT[from].includes(to), `${from} → ${to}`);
  const cfg = boardConfig({ roles: ROLES });
  assert.deepEqual(cfg.next, NEXT, 'скрипт получает машину переходов воркера как есть');
  const route = (from, to) => { // тот же поиск в ширину, что в public/admin/board.js
    if (from === to) return [];
    const seen = new Set([from]), queue = [[from]];
    while (queue.length) { const way = queue.shift(); for (const nx of cfg.next[way.at(-1)] || []) { if (seen.has(nx) || nx === 'rejected') continue; const next = [...way, nx]; if (nx === to) return next.slice(1); seen.add(nx); queue.push(next); } }
    return null;
  };
  for (const from of Object.keys(NEXT)) for (const col of COLUMNS) assert.ok(route(from, col.drop), `${from} → «${col.name}»`);
  assert.deepEqual(route('open', 'approved'), ['done', 'approved'], 'из бэклога в «Сделано» — через ревью и приёмку');
  assert.deepEqual(route('approved', 'doing'), ['open', 'doing']);
  assert.deepEqual(route('rejected', 'done'), ['open', 'done']);
});

test('карточка задачи, поставленной в треде: от кого, кому и ссылка на тред (#110 → #111)', () => {
  const sub = task({ parent_id: 110, author: 'директор', role: 'director', assignee: 'marketer' });
  const k = kanban([sub, task({ author: '', role: 'admin' })], { now: NOW, roles: ROLES });
  assert.deepEqual([k.columns[0].cards[0].from, k.columns[0].cards[0].parent], ['директор', 110]);
  assert.equal(k.columns[0].cards[1].from, 'Тёма', 'без подписи — имя роли автора');
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(html.includes('от директор →') && html.includes('<a class="kb-badge" href="/admin/dashboard/110" title="Поставлена в треде #110">по #110</a>'));
  assert.equal(html.split('>по #').length - 1, 1, 'у корневой задачи ссылки на тред нет');
});

test('рендер: заголовок и подробности раздельно, чужой текст экранирован, нет скриптов и обработчиков, формы возвращают на доску', () => {
  const t = task({ text: 'ЧТО: <b>пост</b>\nЗАЧЕМ: см. #7 <script>alert(1)</script>', expect: 'вышел', due: '2026-11-22', returns: 2, replies: 3 });
  const bare = task({ text: 'ЧТО: без подробностей' });
  const html = kanbanInner({ k: kanban([t, bare, task({ assignee: null }), task({ status: 'done' })], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(html.includes('<h3 class="kb-title">&lt;b&gt;пост&lt;/b&gt;</h3>'), 'короткое описание — заголовок карточки');
  assert.ok(html.includes('<details class="kb-long"><summary>подробнее</summary>') && html.includes('ЗАЧЕМ: см. <a href="/admin/dashboard/7">#7</a> &lt;script&gt;'), 'длинное — под «подробнее», номера — ссылки');
  assert.ok(html.includes('готово, когда: вышел'));
  assert.equal(html.split('class="kb-long"').length - 1, 1, 'у карточки без подробностей раскрывашки нет');
  assert.ok(!/<script/i.test(html) && !/\son[a-z]+=/i.test(html), 'нет скриптов и обработчиков в атрибутах (CSP)');
  assert.ok(html.includes('data-who="marketer"') && html.includes('kb-dot'), 'чипы исполнителей с цветной меткой');
  assert.ok(/<summary class="kb-chip"[^>]*title="Кому: маркетолог \(агент[^"]*">[^<]*<[^>]*>[^<]*<\/[^>]*>маркетолог<\/summary>/.test(html) && !html.includes('class="k"') && html.includes('>кому?</summary>'), 'адресат на каждой карточке: тег с цветом, только имя (кто делает — в подсказке)');
  assert.ok(html.includes('style="--c:#3fb950"'), 'маркетолог — зелёный, как в образце');
  assert.ok(html.includes('<span class="kb-from" title="Поставил: директор">от директор →</span><details class="kb-who">'), 'на карточке — от кого и кому, подряд');
  assert.ok(html.includes('kb-f warn') && html.includes('?who=none') && html.includes('⚠ проверить исполнителя'), 'пустой исполнитель — в панели фильтров отдельным чипом');
  assert.ok(html.includes('<span class="kb-due late" title="срок проверки 2026-11-22">просрочено на 1 дн.</span>') && html.includes('возвратов 2') && html.includes('ответов 3'));
  assert.ok(html.includes('>P3 · обычная</button>') && html.includes('class="kb-card p3 '), 'приоритет — кнопка с названием, цвет — по классу');
  assert.ok(html.includes(`action="/admin/dashboard/${t.id}/status/doing?back=board"`) && html.includes(`action="/admin/dashboard/${t.id}/archive?back=board"`) && html.includes(`action="/admin/dashboard/${t.id}/plan?back=board"`));
  assert.ok(html.includes('>в процесс →</button>') && html.includes('>← в процесс</button>'), 'стрелка — по направлению колонок: из бэклога вперёд, с ревью назад');
  assert.ok(kanbanInner({ k: kanban([task({ status: 'rejected' })], { now: NOW }), roles: ROLES }).includes('>в бэклог</button>'), 'возврат отклонённой остаётся в той же колонке — без стрелки');
  assert.ok(html.includes('draggable="true"') && html.includes(`data-task="{&quot;id&quot;:${t.id},`), 'данные карточки для окна правки — в атрибуте, а не в скрипте');
  assert.ok(html.includes('>принять →</button>') && html.includes('>отклонить</button>'), 'на ревью — принять и отклонить');
  for (const r of ['сделано', 'не нужна', 'заменена', 'дубль']) assert.ok(html.includes(`<option>${r}</option>`), r);
  assert.ok(html.includes('срочных: <span class="pr">0</span>') && html.includes('просрочено 1') && html.includes('<b>3</b> бэклог') && html.includes('<b>1</b> ревью'), 'строка состояния: числа по колонкам, срочные, просрочено');
});

test('страница доски отдаёт скрипту настройки: исполнители с цветом без людей-почты и уволенных, переходы, колонки, приоритеты, причины архива', () => {
  const html = kanbanBody({ k: kanban([task({})], { now: NOW, roles: ROLES, archived: 3 }), roles: ROLES });
  const cfg = JSON.parse(html.match(/id="kb" data-base="[^"]*" data-cfg="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  assert.deepEqual(cfg.roles.map((r) => [r.id, r.kind, r.color]), [['admin', 'человек', '#d97236'], ['director', 'агент', '#58a6ff'], ['marketer', 'агент', '#3fb950']]);
  assert.equal(cfg.roles[0].owner, true);
  assert.deepEqual(cfg.cols.map((c) => c.id), ['backlog', 'doing', 'review', 'done']);
  assert.deepEqual(Object.entries(cfg.prio).map(([n, p]) => [n, p.level]), [['1', 'urgent'], ['2', 'week'], ['3', 'normal'], ['4', 'someday']]);
  assert.deepEqual(cfg.reasons, ['сделано', 'не нужна', 'заменена', 'дубль']);
  assert.ok(html.includes('Архив (3)') && html.includes('<b>3</b> в архиве'), 'число архива — во вкладке и в строке состояния');
  assert.ok(html.includes('class="kb-new-btn" hidden') && html.includes('id="kb-overlay" hidden') && html.includes('id="kb-toast"'));
  assert.ok(!/<script/i.test(html) && !/\son[a-z]+=/i.test(html));
  assert.equal(roleColor('security'), '#f778ba');
  assert.equal(roleColor('новый'), roleColor('новый'), 'у новой роли цвет стабильный');
});

test('форма новой задачи: коротко обязательно, подробно нет, исполнитель обязателен и без пустого выбора, уволенные и люди не предлагаются', () => {
  const f = newTaskForm({ roles: ROLES });
  assert.ok(/name="title" required minlength="3" maxlength="140"/.test(f) && /<textarea name="details" rows="4"/.test(f) && !/name="details"[^>]*required/.test(f));
  assert.ok(/<select name="assignee" required><option value="" selected disabled>/.test(f));
  assert.ok(f.includes('<option value="admin">Тёма</option>') && f.includes('<option value="marketer">') && !f.includes('value="old"') && !f.includes('value="mail"'));
  assert.ok(f.includes('name="kind" value="task"') && f.includes('action="/admin/dashboard?back=board"'));
});

test('страницы: архив с «вернуть», доска показывает ошибку воркера словами', () => {
  const a = archiveBody({ tasks: [task({ archived: true, archive_note: 'заменена → #9', archived_by: 'Тёма', status: 'done' })], roles: ROLES });
  assert.ok(a.includes('/unarchive?back=archive') && a.includes('в архиве: заменена → <a href="/admin/dashboard/9">#9</a> — Тёма'));
  assert.ok(archiveBody({ tasks: [], roles: ROLES }).includes('В архиве пусто.'));
  const ext = 'target="_blank" rel="noopener noreferrer"';
  assert.ok(archiveBody({ tasks: [task({ archived: true, archive_note: 'не нужна, см. https://x.example/a.', status: 'done' })], roles: ROLES }).includes(`см. <a href="https://x.example/a" ${ext}>https://x.example/a</a>.`), 'адрес в причине архива — ссылка');
  const d = kanbanBody({ k: kanban([task({ text: 'ЧТО: памятка\nГДЕ: (https://wko.at/p.pdf). и #7' })], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(d.includes(`(<a href="https://wko.at/p.pdf" ${ext}>https://wko.at/p.pdf</a>). и <a href="/admin/dashboard/7">#7</a>`), '«подробнее» карточки: адрес и номер — ссылки');
  const b = kanbanBody({ k: kanban([], { now: NOW }), roles: ROLES, error: 'Доска не получена: воркер не ответил' });
  assert.ok(b.includes('Доска не получена') && b.includes('id="kb"'));
});

test('разбор формы: title и details склеиваются в один текст — заголовок, пустая строка, подробности', async () => {
  const A = 'https://daetotyoma.com/admin/dashboard';
  const post = (fields) => noteFromRequest(new Request(A, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }), new URL(A));
  const both = await post({ title: '  Выложить\nпост ', details: 'ЗАЧЕМ: охват\r\nГОТОВО, КОГДА: вышел', kind: 'task', assignee: 'marketer' });
  assert.equal(both.note.text, 'Выложить пост\n\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел');
  assert.equal((await post({ title: 'Только коротко', kind: 'task' })).note.text, 'Только коротко');
  assert.equal((await post({ title: ' ', details: 'без заголовка' })).note, null, 'длинное без короткого задачей не становится');
  assert.equal((await post({ title: 'заголовок', text: 'text главнее' })).note.text, 'text главнее', 'прежнее поле text не сломано');
});

// ---------- HTTP-вход ----------

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
function fakeGo(notes) {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const u = new URL(String(input)), method = (init.method || 'GET').toUpperCase(), body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path: u.pathname, query: u.searchParams, body });
    if (u.pathname === '/api/team') return json({ days: 30, roles: ROLES.map((r) => ({ ...r, stats: {} })), timeline: { today: '2026-11-23', buckets: {}, counts: {} }, owner: { groups: {}, counts: {} } });
    if (method === 'GET' && u.pathname === '/api/board') {
      const arch = u.searchParams.get('archived') === '1', status = u.searchParams.get('status');
      return json({ board: 'admin', notes: notes.filter((n) => n.archived === arch && (!status || n.status === status)), next: null });
    }
    if (method === 'POST' && u.pathname === '/api/board') { const n = task({ text: body.text, assignee: body.assignee, ...(body.kind && body.kind !== 'task' ? { kind: body.kind, status: null } : {}), parent_id: body.parent || null }); notes.push(n); return json({ note: n }, 201); }
    const m = u.pathname.match(/^\/api\/board\/(\d+)\/(status|archive|plan)$/);
    if (m && method === 'POST') {
      const n = notes.find((x) => x.id === Number(m[1]));
      if (!n) return json({ error: 'Нет такой заметки' }, 404);
      if (m[2] === 'status') { if (!NEXT[n.status].includes(body.status)) return json({ error: `Из «${n.status}» в «${body.status}» не переводят` }, 400); n.status = body.status; }
      if (m[2] === 'archive') { n.archived = body.archived !== false; n.archive_note = body.reason || null; }
      if (m[2] === 'plan' && body.assignee) n.assignee = body.assignee;
      return json({ note: n, from: 'open' });
    }
    return json({ error: 'нет такого' }, 404);
  };
  return { calls, fetch };
}
async function withBoard(notes, fn) {
  const go = fakeGo(notes), real = globalThis.fetch;
  globalThis.fetch = go.fetch;
  try {
    const env = { DASHBOARD_PASSWORD: 'x', GO_URL: 'https://go.test' };
    const browser = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-site': 'same-origin' };
    const hit = (path, init = {}) => { const url = new URL(`https://daetotyoma.com/admin/dashboard${path}`); return boardAdmin(new Request(url, { ...init, headers: { ...browser, ...(init.headers || {}) } }), env, url, url.pathname.slice('/admin/dashboard'.length)); };
    const post = (path, fields = {}, headers = {}) => hit(path, { method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });
    return await fn({ hit, post, calls: go.calls });
  } finally { globalThis.fetch = real; }
}

test('страница «Команда»: доска по умолчанию, свой CSP со скриптом только с этого адреса, фильтр who, виды без ленты и старые адреса фильтров', async () => {
  const notes = [task({ status: 'open', assignee: 'marketer' }), task({ status: 'doing', assignee: 'admin' }), task({ status: 'open', assignee: null })];
  await withBoard(notes, async ({ hit, calls }) => {
    const res = await hit('');
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy');
    assert.ok(csp.includes("script-src 'self'") && csp.includes("connect-src 'self'") && csp.includes("default-src 'none'"));
    assert.ok(!/script-src[^;]*unsafe/.test(csp), 'inline-скриптов нет');
    const html = await res.text();
    assert.ok(html.includes('<script src="/admin/board.js" defer></script>') && html.includes('class="views"') && html.includes('data-col="backlog"') && !html.includes('<h2 id="feed">'));
    assert.ok(!/<script>/.test(html), 'ни одного инлайн-скрипта');
    const q = calls.find((c) => c.method === 'GET' && c.path === '/api/board' && c.query.get('limit') === '500' && c.query.has('all')).query; // свою выборку, не запросы команды team
    assert.deepEqual([q.get('kind'), q.get('limit'), q.get('all')], ['task', '500', '1'], 'задачи одной выборкой, оценённые вниз тоже');
    const mine = await (await hit('?who=admin')).text();
    assert.ok(mine.includes('class="kb-f cur"') && mine.includes('data-who="admin"') && mine.split('class="kb-card ').length - 1 === 1, 'у активного чипа ссылка снимает фильтр');
    assert.ok(mine.includes('Архив (0)') && calls.some((c) => c.query?.get('archived') === '1'), 'число архива — отдельной выборкой');
    const legacy = await (await hit('?kind=task&assignee=marketer')).text();
    assert.ok(legacy.includes('id="kb"') && legacy.includes('data-who="marketer"') && legacy.includes('class="kb-f cur"') && !legacy.includes('id="feed"'), 'ленты нет: старые адреса фильтров открывают доску, исполнитель — фильтром');
    assert.ok((await (await hit('?view=feed')).text()).includes('id="kb"') && !html.includes('>Лента<') && !html.includes('view=feed'), 'вкладки «Лента» нет, ?view=feed открывает доску');
    assert.ok((await (await hit('?archived=1&kind=task')).text()).includes('Задачи, убранные с доски'), 'старый адрес архива ведёт в архив');
    assert.ok((await (await hit('?view=archive')).text()).includes('Задачи, убранные с доски'));
    assert.ok((await (await hit('?view=staff')).text()).includes('class="og-tree"'), 'вид штата — граф');
    assert.ok(html.includes('<a href="/admin/rules/">Регламент</a>'), 'вкладка «Регламент» — страница сборки с зеркалом документа');
    const rules = await hit('?view=rules');
    assert.equal(rules.status, 303);
    assert.equal(rules.headers.get('location'), '/admin/rules/', '?view=rules ведёт на страницу регламента');
    assert.ok((await (await hit('.json', { headers: { accept: '*/*' } })).text()).includes('"notes"'), 'JSON ленты — как прежде');
  });
});

test('карточки: перевод статуса, архив и смена исполнителя возвращают на доску (формы) или отвечают JSON (скрипт); правила воркера — текстом', async () => {
  const notes = [task({ status: 'open' }), task({ status: 'open' })];
  const [a, b] = notes;
  await withBoard(notes, async ({ hit, post, calls }) => {
    const r1 = await post(`/${a.id}/status/doing?back=board`);
    assert.equal(r1.status, 303);
    assert.ok(decodeURIComponent(r1.headers.get('location')).startsWith('/admin/dashboard?msg='), 'форма без скрипта — обратно на доску, а не в тред');
    assert.equal(a.status, 'doing');
    const j = await post(`/${a.id}/status/done?back=board`, {}, { accept: 'application/json' });
    assert.equal(j.status, 200);
    assert.deepEqual([(await j.json()).ok, a.status], [true, 'done'], 'скрипту — JSON, ответ не зависит от ?back');
    const bad = await post(`/${b.id}/status/approved?back=board`, {}, { accept: 'application/json' });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /не переводят/, 'нельзя из бэклога сразу в «Сделано» — решает воркер');
    const badForm = await post(`/${b.id}/status/approved?back=board`);
    assert.ok(decodeURIComponent(badForm.headers.get('location')).startsWith('/admin/dashboard?msg=') && decodeURIComponent(badForm.headers.get('location')).includes('не переводят'));
    const arch = await post(`/${b.id}/archive?back=board`, { reason: 'не нужна', detail: 'дубль #1' });
    assert.ok(decodeURIComponent(arch.headers.get('location')).startsWith('/admin/dashboard?msg='));
    assert.deepEqual([b.archived, b.archive_note], [true, 'не нужна дубль #1']);
    const back = await post(`/${b.id}/unarchive?back=archive`);
    assert.ok(back.headers.get('location').startsWith('/admin/dashboard?view=archive&msg='), 'из архива — обратно в архив');
    await post(`/${a.id}/plan?back=board`, { assignee: 'director' });
    assert.equal(a.assignee, 'director');
    const evil = await post(`/${a.id}/status/open?back=https://evil.test/`);
    assert.ok(evil.headers.get('location').startsWith('/admin/dashboard/'), 'чужой back игнорируется — возврат только на свои страницы');
    assert.ok(!calls.some((c) => c.path.startsWith('/evil')));
    const foreign = await post(`/${a.id}/status/open?back=board`, {}, { 'sec-fetch-site': 'cross-site' });
    assert.equal(foreign.status, 403, 'чужая форма не принята');
  });
});

test('новая задача: коротко + подробно уходят воркеру одним текстом; без исполнителя — ошибка на доске', async () => {
  await withBoard([], async ({ post, calls }) => {
    const r = await post('?back=board', { title: 'Выложить пост', details: 'ЗАЧЕМ: охват', kind: 'task', assignee: 'marketer', due: '2026-11-30', level: '', expect: 'вышел', metric: '', estimate: '' });
    assert.equal(r.status, 303);
    assert.ok(decodeURIComponent(r.headers.get('location')).startsWith('/admin/dashboard?msg=Записано: #'));
    const sent = calls.find((c) => c.method === 'POST' && c.path === '/api/board').body;
    assert.deepEqual([sent.text, sent.kind, sent.assignee, sent.due, sent.expect, sent.level, sent.actor_id], ['Выложить пост\n\nЗАЧЕМ: охват', 'task', 'marketer', '2026-11-30', 'вышел', undefined, 'admin']);
    const j = await post('?back=board', { title: 'ещё', kind: 'task', assignee: 'admin' }, { accept: 'application/json' });
    assert.deepEqual([j.status, (await j.json()).ok], [201, true]);
  });
});

test('всё принятое — в архив: только принятые, причина «сделано», итог числом; остановка на первой ошибке', async () => {
  const notes = [task({ status: 'approved' }), task({ status: 'approved' }), task({ status: 'open' }), task({ status: 'done' })];
  await withBoard(notes, async ({ post, calls }) => {
    const r = await post('/archive-done?back=board', {}, { accept: 'application/json' });
    assert.deepEqual(await r.json(), { ok: true, archived: 2, total: 2, ids: [notes[0].id, notes[1].id] }, 'номера — чтобы скрипт мог вернуть их кнопкой «Отменить»');
    assert.deepEqual(notes.map((n) => n.archived), [true, true, false, false]);
    assert.ok(calls.filter((c) => c.path.endsWith('/archive')).every((c) => c.body.reason === 'сделано' && c.body.archived === true));
    const html = await post('/archive-done?back=board');
    assert.ok(decodeURIComponent(html.headers.get('location')).includes('В архив: 0 из 0'));
  });
});

test('тред несуществующей заметки: в браузере — на доску с сообщением (не петля на тот же адрес), машине — 404', async () => {
  await withBoard([task({})], async ({ hit }) => {
    const res = await hit('/999');
    assert.equal(res.status, 303);
    const to = new URL(res.headers.get('location'), 'https://daetotyoma.com');
    assert.deepEqual([to.pathname, to.searchParams.get('msg')], ['/admin/dashboard', 'Нет такой заметки']);
    assert.equal((await hit('/999.json', { headers: { accept: '*/*' } })).status, 404);
  });
});

test('воркер недоступен: страница доски открывается с сообщением, а не уходит в бесконечный редирект', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('x', { status: 503 });
  try {
    const env = { DASHBOARD_PASSWORD: 'x', GO_URL: 'https://go.test' };
    const url = new URL('https://daetotyoma.com/admin/dashboard');
    const res = await boardAdmin(new Request(url, { headers: { accept: 'text/html', 'sec-fetch-site': 'same-origin' } }), env, url, '');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('Доска не получена') && html.includes('id="kb"'));
  } finally { globalThis.fetch = real; }
});

test('ответы в задаче: из окна задачи и со страницы треда — в тред, назад к ответу; у задачи из треда — тред, где её поставили', async () => {
  const root = task({ status: 'open' }), sub = task({ parent_id: root.id });
  const html = kanbanInner({ k: kanban([root, sub], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(html.includes(`&quot;thread&quot;:${root.id},&quot;replies&quot;:0,&quot;no&quot;:null,&quot;thread_no&quot;:null}" draggable`), 'окно задачи знает свой тред');
  assert.equal(html.split(`&quot;thread&quot;:${root.id},`).length - 1, 2, 'и у задачи из треда это тред, где её поставили');
  const cfg = boardConfig({ roles: ROLES });
  assert.deepEqual(cfg.replyKinds, ['note', 'idea', 'report', 'question'], 'ответом задачу не поставить: без исполнителя она не записалась бы');
  const js = readFileSync(new URL('../public/admin/board.js', import.meta.url), 'utf8');
  assert.ok(js.includes('reply: (id) => `${base}/${id}/reply`') && js.includes('.json`') && js.includes('"Ответить"'), 'окно читает тред тем же адресом и пишет туда же, что форма');
  assert.ok(!/innerHTML\s*=\s*[^n]/.test(js.replace('root.innerHTML = next.innerHTML', '')), 'чужой текст ответов — не через innerHTML');

  const notes = [root];
  await withBoard(notes, async ({ post, calls }) => {
    const r = await post(`/${root.id}/reply`, { text: 'уточнение от Тёмы', kind: 'note' });
    const id = notes.at(-1).id;
    assert.equal(r.status, 303);
    assert.equal(r.headers.get('location'), `/admin/dashboard/${root.id}?msg=${encodeURIComponent(`Записано: #${id}`)}#r${id}`, 'назад в тред, к якорю ответа, а не на страницу самого ответа');
    const sent = calls.find((c) => c.method === 'POST' && c.path === '/api/board');
    assert.deepEqual([sent.body.parent, sent.body.kind, sent.body.actor_id], [root.id, 'note', 'admin']);
    const fromJs = await post(`/${root.id}/reply`, { text: 'из окна задачи', kind: 'report' }, { accept: 'application/json' });
    const data = await fromJs.json();
    assert.deepEqual([fromJs.status, data.ok, data.note.parent_id, data.note.kind], [201, true, root.id, 'report'], 'окно задачи получает JSON с номером ответа');
  });
});

test('скрипт доски: внешний файл, роутер отдаёт его после пароля, на чужие адреса не ходит, ничего не исполняет из строк', () => {
  const js = readFileSync(new URL('../public/admin/board.js', import.meta.url), 'utf8');
  assert.ok(!/\beval\s*\(|new Function|document\.write|https?:\/\//.test(js), 'ни eval, ни чужих адресов');
  assert.ok(js.includes('/status/') && js.includes('hasAttribute("data-kb")'));
  assert.ok(js.includes('Accept: "application/json"'), 'ходит за JSON, как MCP и админка');
  const router = readFileSync(new URL('../functions/admin/[[path]].js', import.meta.url), 'utf8');
  assert.ok(/STATIC = [^\n]*board\\\.js/.test(router), 'файл отдаётся роутером после пароля');
  assert.ok(/STATIC = [^\n]*\|rules\|/.test(router), '«Регламент» (/admin/rules/) отдаётся роутером только после пароля');
  assert.deepEqual(COLUMNS.map((c) => c.drop), ['open', 'doing', 'done', 'approved']);
});

test('канбан по отделам: чипы отделов, фильтр ?dept=, роли в плане не назначаются', () => {
  const R2 = [...ROLES, { id: 'analyst', name: 'Аналитик', kind: 'worker', state: 'active', dept: 'audience', dept_name: 'Аудитория', mode: 'agent', reports_to: 'admin' }, { id: 'strateg', name: 'Стратег', kind: 'ceo', state: 'planned', dept: 'hq', mode: 'agent', reports_to: 'admin' }];
  const t = [task({ assignee: 'analyst' }), task({ assignee: 'analyst' }), task({ assignee: 'marketer' })];
  const departments = [{ id: 'audience', name: 'Аудитория' }, { id: 'sales', name: 'Продажи' }]; // отделы — из базы (team → departments), в коде их нет
  const k = kanban(t, { now: NOW, roles: R2, departments });
  assert.deepEqual(k.depts, [{ id: 'audience', name: 'Аудитория', count: 2 }], 'чипы — только отделы с задачами');
  assert.deepEqual(kanban(t, { now: NOW, roles: R2 }).depts, [], 'без списка отделов чипов нет: своего списка у доски нет');
  assert.equal(kanban(t, { now: NOW, roles: R2, departments, dept: 'audience' }).columns.flatMap((c) => c.cards).length, 2);
  assert.equal(kanban(t, { now: NOW, roles: R2, departments, dept: 'none' }).columns.flatMap((c) => c.cards).length, 1, 'без отдела — маркетолог');
  const html = kanbanInner({ k, roles: R2 });
  assert.ok(html.includes('class="kb-f kb-dept"') && html.includes('href="/admin/dashboard?dept=audience"') && html.includes('Аудитория <span class="n">2</span>'));
  const cfg = boardConfig({ roles: R2 });
  assert.ok(cfg.roles.some((r) => r.id === 'analyst' && r.kind === 'агент' && r.role === 'Аудитория') && !cfg.roles.some((r) => r.id === 'strateg'), 'роль в плане не предлагается, подпись чипа — отдел');
});
