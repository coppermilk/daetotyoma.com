// Подключение ролей к будильнику: реестр адресов задач (shared/wake.mjs) сходится со схемой команды, строки и блок «Подключение» карточки роли
// (functions/_lib/wake.mjs) говорят правду о состоянии и не принимают и не показывают токены, команды wake и wake_test ходят только к воркеру go.
// Без сети и базы. Запуск: npm test.
import { test } from 'node:test';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { ROUTINES, FIRE_RE, ROLE_ID_RE, fireUrl, routinePage, TOKENS_VAR, envName, parseRoutine, routineFor, routineMap } from '../shared/wake.mjs';
import { CHART } from '../shared/org.mjs';
import { wakeRows, nextStep, wakeBlock } from '../functions/_lib/wake.mjs';
import { COMMANDS, command } from '../functions/_lib/commands.mjs';
import { rolePanel } from '../functions/_lib/org.mjs';
import { tokenHtml } from '../functions/_lib/team.mjs';
import { VIEWS } from '../functions/_lib/kanban.mjs';

const agents = CHART.filter((r) => r.mode !== 'human' && r.kind !== 'human');

test('ROUTINES: у каждой роли схемы-агента своя рутина, чужих нет, id уникальны и годятся для адреса запуска', () => {
  for (const r of agents) assert.ok(ROUTINES[r.id], `у роли ${r.id} нет рутины: создайте задачу ${envName(r.id)} с триггером API и добавьте её id в shared/wake.mjs`);
  for (const id of Object.keys(ROUTINES)) assert.ok(CHART.some((r) => r.id === id), `в ROUTINES лишняя роль ${id}: её нет в схеме`);
  const trigs = Object.values(ROUTINES);
  assert.equal(new Set(trigs).size, trigs.length, 'одна рутина у двух ролей');
  for (const [id, trig] of Object.entries(ROUTINES)) {
    assert.match(id, ROLE_ID_RE);
    assert.match(trig, /^trig_[A-Za-z0-9]{20,}$/, id);
    assert.match(fireUrl(trig), FIRE_RE, id);
    assert.equal(routinePage(trig), `https://claude.ai/code/routines/${trig}`);
  }
  assert.equal(TOKENS_VAR, 'WAKE_TOKENS');
  const keys = Object.keys(ROUTINES).map((r) => r.toLowerCase());
  assert.equal(new Set(keys).size, keys.length, 'два id роли дают одну строку в файле токенов');
});

const role = (id, extra = {}) => ({ id, name: `Роль ${id}`, kind: 'worker', mode: 'agent', dept: 'site', phase: 1, state: 'active', has_token: true, last_seen_at: null, ...extra });
const TOKEN = 'sk-ant-oat01-' + 'q'.repeat(30);
const wake = (extra = {}) => ({ dry: false, quiet: '23-7', tokens: { analyst: { shape: 'ok' } }, last_fire: {}, ...extra });
const one = (r, w) => wakeRows({ roles: [r], wake: w })[0];

test('wakeRows: люди, владелец и «расстались» не попадают; адрес, окружение и секрет — по id роли', () => {
  const rows = wakeRows({ roles: [role('analyst'), role('mail', { kind: 'human', mode: 'human' }), role('admin', { kind: 'owner', mode: 'human' }), role('smm', { state: 'fired' })], wake: wake() });
  assert.deepEqual(rows.map((r) => r.id), ['analyst']);
  const r = rows[0];
  assert.equal(r.routine_url, `https://claude.ai/code/routines/${ROUTINES.analyst}`);
  assert.equal(r.env, 'site:analyst');
  assert.equal(r.token_secret, 'WAKE_TOKENS');
  assert.equal(r.token_key, 'analyst');
});

test('wakeRows: что говорят признаки и что делать дальше — по порядку цепочки', () => {
  const planned = one(role('analyst', { state: 'planned', has_token: false }), wake());
  assert.equal(planned.hired, false); assert.match(planned.next, /Не нанята/);
  assert.match(one(role('analyst', { state: 'paused' }), wake()).next, /пауз/);
  assert.match(one(role('analyst', { has_token: false }), wake()).next, /токена для сайта/);
  const noToken = one(role('designer'), wake());
  assert.equal(noToken.lamps.token, 'none'); assert.match(noToken.next, /WAKE_TOKENS/); assert.match(noToken.next, /"designer"/);
  const odd = one(role('analyst'), wake({ tokens: { analyst: { shape: 'odd' } } }));
  assert.equal(odd.lamps.token, 'odd'); assert.match(odd.next, /sk-ant-oat01-/);
  const noFire = one(role('analyst'), wake());
  assert.equal(noFire.lamps.fire, 'none'); assert.match(noFire.next, /проверить пуск/i);
  const bad = one(role('analyst'), wake({ last_fire: { analyst: { at: 5, state: 'failed', http: 401, event: 'manual' } } }));
  assert.equal(bad.lamps.fire, 'bad'); assert.match(bad.next, /HTTP 401/);
  const noSeen = one(role('analyst'), wake({ last_fire: { analyst: { at: 5, state: 'sent', http: 200, event: 'manual' } } }));
  assert.equal(noSeen.lamps.mcp, 'none'); assert.match(noSeen.next, /ни разу не вошла/);
  const ready = one(role('analyst', { last_seen_at: '2026-11-24T10:00:00Z' }), wake({ last_fire: { analyst: { at: 5, state: 'sent', http: 200, event: 'manual' } } }));
  assert.equal(ready.ready, true); assert.match(ready.next, /Подключена/);
});

test('wakeRows: файл токенов не разобрался — у ролей «файл токенов: ошибка» с причиной, а не «токена нет»', () => {
  const r = one(role('analyst'), wake({ file: { present: true, error: 'не JSON: нужен объект', roles: [], unknown: [], bad: [] } }));
  assert.equal(r.lamps.token, 'broken'); assert.equal(r.ready, false);
  assert.match(r.next, /не разобран.*не JSON/); assert.match(r.next, /WAKE_TOKENS/);
  assert.match(wakeBlock({ row: r, id: 'analyst' }), /файл токенов: ошибка/);
});

test('wakeRows: воркер не ответил — токен и пуск «неизвестно», готовой роль не считается; роль вне реестра — адреса нет', () => {
  const dead = one(role('analyst'), null);
  assert.equal(dead.lamps.token, 'unknown'); assert.equal(dead.lamps.fire, 'unknown'); assert.equal(dead.ready, false);
  const custom = one(role('custom-role'), wake());
  assert.equal(custom.routine_url, null); assert.equal(custom.lamps.address, 'none'); assert.match(custom.next, /Адрес рутины/);
  // старый воркер без поля tokens: признаки токена и пуска «неизвестно», а не «есть»
  assert.equal(one(role('analyst'), { dry: false }).lamps.token, 'unknown');
});

test('блок «Подключение»: ссылка на рутину наружу, имена, проверка пуска только у нанятых, чужой текст экранирован, токенов нет', () => {
  const rows = wakeRows({ roles: [role('analyst', { name: 'Ана<script>', last_seen_at: '2026-11-24T10:00:00Z' }), role('designer', { state: 'paused' })], wake: wake({ last_fire: { analyst: { at: Date.now(), state: 'sent', http: 200, event: 'manual' } } }) });
  const html = wakeBlock({ row: rows[0], id: 'analyst', base: '/admin/dashboard', dry: true });
  assert.ok(html.includes(`href="https://claude.ai/code/routines/${ROUTINES.analyst}" target="_blank" rel="noopener noreferrer"`), 'ссылка на рутину');
  assert.ok(html.includes('site:analyst') && html.includes('WAKE_TOKENS') && html.includes('wake-tokens.example.json'));
  assert.ok(html.includes('action="/admin/dashboard/wake/analyst/test" data-og data-confirm='), 'проверка пуска — форма карточки с подтверждением вторым нажатием');
  assert.match(html, /сухом режиме/);
  assert.match(html, /Выше в этой карточке/, 'шаги говорят про эту карточку, а не про отдельную страницу');
  assert.ok(!html.includes('<script') && !/\son[a-z]+=/.test(html), 'без скриптов и обработчиков в атрибутах (CSP)');
  assert.ok(!html.includes(TOKEN) && !html.includes('sk-ant-oat01-' + 'q'), 'токенов нет');
  const paused = wakeBlock({ row: rows[1], id: 'designer', base: '/admin/dashboard' });
  assert.ok(!paused.includes('/wake/designer/test'), 'на паузе проверки пуска нет');
  const none = wakeBlock({ row: null, id: 'analyst' });
  assert.ok(none.includes(`routines/${ROUTINES.analyst}`) && /воркер go не ответил/.test(none), 'состояния нет — только ссылка и честная пометка');
  assert.ok(!wakeBlock({ row: null, id: 'custom-role' }).includes('routines/'), 'роли вне реестра ссылки нет');
});

test('карточка роли: подключение внутри неё (ссылка, лампочки, проверка пуска); у роли в плане и человека блока нет; окно выдачи токена ведёт на рутину', () => {
  const roles = [role('admin', { kind: 'owner', mode: 'human', has_token: false }), role('analyst', { reports_to: 'admin', name: 'Ана<b>' }), role('designer', { state: 'planned', has_token: false, reports_to: 'admin' }), role('mail', { kind: 'human', mode: 'human', has_token: false, reports_to: 'admin' })];
  const t = { roles, departments: [], days: 30 };
  const row = one(roles[1], wake());
  const card = rolePanel({ t, roles, base: '/admin/dashboard', id: 'analyst', wake: { row, dry: false } });
  assert.ok(card.includes('<h3>Подключение</h3>') && card.includes(`https://claude.ai/code/routines/${ROUTINES.analyst}`));
  assert.ok(card.includes('class="wk-l ') && card.includes('/admin/dashboard/wake/analyst/test'));
  assert.ok(!card.includes('view=wake'), 'отдельной страницы подключения нет');
  assert.ok(card.indexOf('<h3>Токен</h3>') < card.indexOf('<h3>Подключение</h3>'), 'сначала токен роли, потом подключение: так идут шаги');
  assert.match(rolePanel({ t, roles, base: '/admin/dashboard', id: 'analyst' }), /воркер go не ответил/, 'без состояния — ссылка и пометка, карточка не падает');
  assert.ok(!rolePanel({ t, roles, base: '/admin/dashboard', id: 'designer' }).includes('Подключение'), 'в плане — подключать рано');
  assert.ok(!rolePanel({ t, roles, base: '/admin/dashboard', id: 'mail' }).includes('Подключение'), 'у человека рутины нет');
  const page = tokenHtml({ role: { id: 'analyst', name: 'Аналитик', kind: 'worker' }, token: 'dt_x', base: '/admin/dashboard' });
  assert.ok(page.includes(`https://claude.ai/code/routines/${ROUTINES.analyst}`) && page.includes('site:analyst'));
  assert.ok(!tokenHtml({ role: { id: 'custom-role', name: 'Новая', kind: 'worker' }, token: 'dt_x' }).includes('routines/'), 'у роли вне реестра — прежний текст');
  assert.deepEqual(VIEWS.map(([id]) => id), ['board', 'staff', 'rules'], 'подключение — не вкладка; «Регламент» — зеркало документа');
});

test('команды wake и wake_test: только Тёма, только воркер go, токенов в ответе нет', async () => {
  const calls = [];
  const ctx = (kind, wakeData, teamRoles) => ({
    role: { kind, id: kind, name: kind },
    callGo: async (path, init = {}) => { calls.push(`${init.method || 'GET'} ${path}`); return path.startsWith('/api/team') ? { ok: true, status: 200, data: { roles: teamRoles, departments: [] } } : path === '/api/wake' ? { ok: !!wakeData, status: wakeData ? 200 : 503, data: wakeData } : { ok: true, status: 200, data: { result: { role: 'analyst', state: 'sent', http: 200 } } }; },
  });
  for (const name of ['wake', 'wake_test']) assert.equal(command(name).scope, 'admin', `${name}: агентам недоступна`);
  assert.ok(COMMANDS.some((c) => c.name === 'wake') && COMMANDS.some((c) => c.name === 'wake_test'));
  const w = await command('wake').run(ctx('owner', wake({ tokens: { analyst: { shape: 'ok' } } }), [role('analyst')]));
  assert.ok(w.ok); assert.equal(w.data.hired, 1); assert.equal(w.data.rows[0].id, 'analyst'); assert.ok(w.data.worker_known);
  assert.ok(!JSON.stringify(w.data).includes('sk-ant-'), 'токенов в ответе нет');
  assert.match(command('wake').summary(w.data), /подключено 0 из 1/);
  const down = await command('wake').run(ctx('owner', null, [role('analyst')]));
  assert.ok(down.ok && !down.data.worker_known, 'воркер не ответил на /api/wake — карточка всё равно строится');
  const only = await command('wake').run(ctx('owner', wake(), [role('analyst'), role('designer')]), { id: 'Analyst' });
  assert.deepEqual(only.data.rows.map((r) => r.id), ['analyst'], 'id — только строка этой роли'); assert.equal(only.data.hired, 2, 'счётчики — по всему штату');
  assert.equal((await command('wake_test').run(ctx('lead', null, []), { id: 'analyst' })).ok, false, 'не владелец');
  assert.equal((await command('wake_test').run(ctx('owner', null, []), { id: 'Bad Id' })).ok, false, 'кривой id');
  calls.length = 0;
  const t = await command('wake_test').run(ctx('owner', null, []), { id: 'analyst' });
  assert.ok(t.ok); assert.deepEqual(calls, ['POST /api/wake/analyst']);
  assert.match(command('wake_test').summary(t.data), /запуск принят/);
});

// ---------- файл токенов: образец и проверка ----------
const ROOT = new URL('../', import.meta.url).pathname;

test('wake-tokens.example.json: по строке на каждую роль из ROUTINES, значения пустые, настоящий файл в git не попадает', () => {
  const ex = JSON.parse(fs.readFileSync(ROOT + 'wake-tokens.example.json', 'utf8'));
  assert.deepEqual(Object.keys(ex).sort(), Object.keys(ROUTINES).sort(), 'образец и реестр рутин расходятся: роль добавили в одно место, а не в другое');
  assert.ok(Object.values(ex).every((v) => v === ''), 'в образце нет токенов — только пустые строки');
  assert.match(fs.readFileSync(ROOT + '.gitignore', 'utf8'), /^wake-tokens\.json$/m);
  assert.ok(!fs.existsSync(ROOT + 'wake-tokens.json') || !/\bwake-tokens\.json\b/.test(execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })), 'настоящий файл токенов не закоммичен');
});

test('npm run wake:tokens: образец проходит (ничего не вписано — не ошибка), токены в вывод не попадают, битый файл — код 1', () => {
  const tmp = fs.mkdtempSync(ROOT.replace(/\/$/, '') + '/.wt-');
  try {
    const run = (name, body) => {
      const f = `${tmp}/${name}`; fs.writeFileSync(f, body);
      try { return { code: 0, out: execFileSync('node', ['scripts/wake-tokens.mjs', f], { cwd: ROOT, encoding: 'utf8' }) }; }
      catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; }
    };
    const SECRET = 'sk-ant-oat01-' + 'Z'.repeat(30);
    const good = run('good.json', JSON.stringify({ strateg: SECRET, lawyer: '' }));
    assert.equal(good.code, 0); assert.match(good.out, /токенов принято: 1 из/); assert.ok(!good.out.includes(SECRET), 'токен не печатается');
    const odd = run('odd.json', JSON.stringify({ strateg: 'x'.repeat(30), nobody: SECRET }));
    assert.equal(odd.code, 1); assert.match(odd.out, /странный/); assert.match(odd.out, /нет стартового адреса/); assert.ok(!odd.out.includes(SECRET));
    const broken = run('broken.json', '{ "strateg": "x", }');
    assert.equal(broken.code, 1); assert.match(broken.out, /не принят/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---------- адрес рутины правится в админке (решение 24.11.2026): карточка в базе важнее стартового списка ----------
const NEW = 'trig_01NEWNEWNEWNEWNEWNEWNEWN';

test('parseRoutine: id или ссылка на рутину; пусто — вернуть стартовый; чужие сайты и мусор не принимаются', () => {
  assert.deepEqual(parseRoutine(NEW), { trig: NEW });
  assert.deepEqual(parseRoutine(`  https://claude.ai/code/routines/${NEW}?x=1 `), { trig: NEW });
  assert.deepEqual(parseRoutine(`https://api.anthropic.com/v1/claude_code/routines/${NEW}/fire`), { trig: NEW });
  assert.deepEqual(parseRoutine(''), { trig: null }); assert.deepEqual(parseRoutine(undefined), { trig: null });
  for (const bad of ['https://evil.example/routines/' + NEW, `http://claude.ai/code/routines/${NEW}`, 'trig_x', 'routine 123', `${NEW} && curl`, `https://claude.ai/code/routines/${NEW}/../x`]) {
    assert.ok(parseRoutine(bad).error, `${bad} → ошибка`);
  }
  assert.match(fireUrl(parseRoutine(NEW).trig), FIRE_RE, 'принятый адрес всегда укладывается в то, что примет воркер');
});

test('routineFor и routineMap: адрес из карточки важнее стартового, пусто — стартовый, роль вне списка с адресом в карточке — тоже есть', () => {
  assert.deepEqual(routineFor({ id: 'analyst' }), { trig: ROUTINES.analyst, source: 'start' });
  assert.deepEqual(routineFor({ id: 'analyst', routine: NEW }), { trig: NEW, source: 'card' });
  assert.deepEqual(routineFor({ id: 'brand-new', routine: NEW }), { trig: NEW, source: 'card' });
  assert.deepEqual(routineFor({ id: 'brand-new' }), { trig: null, source: null });
  const m = routineMap([{ id: 'analyst', routine: NEW }, { id: 'brand-new', routine: NEW }, { id: 'smm', routine: null }]);
  assert.equal(m.get('analyst'), NEW); assert.equal(m.get('brand-new'), NEW); assert.equal(m.get('smm'), ROUTINES.smm);
  assert.equal(ROUTINES.analyst === NEW, false, 'карта не портит стартовый список');
});

test('wakeRows и блок «Подключение»: источник адреса виден, поле «Адрес рутины» ведёт на сохранение и без токенов', () => {
  const start = one(role('analyst'), wake());
  assert.equal(start.routine, ROUTINES.analyst); assert.equal(start.routine_source, 'start'); assert.equal(start.routine_card, null);
  const card = one(role('analyst', { routine: NEW }), wake());
  assert.equal(card.routine, NEW); assert.equal(card.routine_source, 'card'); assert.equal(card.routine_url, `https://claude.ai/code/routines/${NEW}`);
  const fresh = one(role('brand-new', { routine: NEW }), wake());
  assert.equal(fresh.lamps.address, 'ok', 'роль вне схемы с адресом из карточки — адрес есть');
  const html = wakeBlock({ row: card, id: 'analyst', base: '/admin/dashboard' });
  assert.ok(html.includes('action="/admin/dashboard/wake/analyst/routine"') && html.includes('name="routine"') && html.includes(`value="${NEW}"`), 'форма и текущий адрес');
  assert.match(html, /задан в этой карточке/); assert.match(html, /Пустое поле — вернуть стартовый/);
  const html2 = wakeBlock({ row: start, id: 'analyst', base: '/admin/dashboard' });
  assert.match(html2, /стартовый, из репозитория/); assert.ok(html2.includes(`placeholder="${ROUTINES.analyst}"`) && html2.includes('value=""'));
  assert.ok(!html.includes('<script') && !/\son[a-z]+=/.test(html), 'без скриптов и обработчиков в атрибутах (CSP)');
  assert.ok(!html.includes('sk-ant-'), 'токенов в форме нет');
  assert.match(wakeBlock({ row: null, id: 'brand-new', routine: NEW }), new RegExp(`routines/${NEW}`), 'без состояния ссылка берётся из карточки');
  const evil = one(role('analyst', { routine: 'trig_"><img src=x>' }), wake());
  assert.ok(!wakeBlock({ row: evil, id: 'analyst' }).includes('<img'), 'чужое значение экранируется');
});

test('карточка роли и окно токена берут адрес из карточки; команда team_update знает поле routine', () => {
  const roles = [role('admin', { kind: 'owner', mode: 'human', has_token: false }), role('analyst', { reports_to: 'admin', routine: NEW })];
  const html = rolePanel({ t: { roles, departments: [], days: 30 }, roles, base: '/admin/dashboard', id: 'analyst', wake: { row: one(roles[1], wake()), dry: false } });
  assert.ok(html.includes(`routines/${NEW}`) && html.includes('/admin/dashboard/wake/analyst/routine'));
  assert.ok(tokenHtml({ role: { id: 'brand-new', name: 'Новая', kind: 'worker', routine: NEW }, token: 'dt_x' }).includes(`routines/${NEW}`));
  assert.ok('routine' in command('team_update').input.properties);
  assert.match(command('team_update').description, /routine/);
});
