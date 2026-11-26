// Будильник ролей (workers/go/src/wake.mjs): кого будить на каком событии, защита от петель и расходов, текст запуска без чужого
// текста, обход. Без сети и базы: fetch и журнал подменены. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wakeConfig, canWake, acceptorOf, eventsFor, wakeText, quietNow, dispatch, sweep, memoryStore, wakeEnabled, isDry, POLICY, cooldownOf } from '../workers/go/src/wake.mjs';
import { ROUTINES, fireUrl, parseTokens, TOKENS_VAR, routineMap } from '../shared/wake.mjs';

const TOK = (c = 'a') => 'sk-ant-oat01-' + c.repeat(24);
// Роли этого теста — не из схемы команды: даём им рутины в реестре (каждый тестовый файл живёт в своём процессе) и токены запуска секретами
Object.assign(ROUTINES, { 'lead-site': 'trig_aaaaaa', dev: 'trig_bbbbbb', ceo: 'trig_cccccc', 'lead-brand': 'trig_dddddd', writer: 'trig_iiiiii', sleeper: 'trig_hhhhhh' });
// Файл токенов — один секрет WAKE_TOKENS с JSON-объектом {id роли: токен}
const file = (obj) => ({ [TOKENS_VAR]: JSON.stringify(obj) });
const secrets = (...ids) => file(Object.fromEntries(ids.map((id) => [id, TOK('x')])));

const R = (id, kind, extra = {}) => [id, { id, name: id, kind, state: 'active', mode: kind === 'owner' ? 'human' : 'agent', reports_to: null, last_seen_at: null, ...extra }];
const roles = new Map([
  R('admin', 'owner'),
  R('ceo', 'ceo'),
  R('lead-site', 'lead', { reports_to: 'ceo' }),
  R('lead-brand', 'lead', { reports_to: 'ceo' }),
  R('dev', 'worker', { reports_to: 'lead-site' }),
  R('writer', 'worker', { reports_to: 'lead-brand' }),
  R('orphan', 'worker', { reports_to: null }),
  R('qa', 'controller', { reports_to: 'ceo' }),
  R('plan', 'worker', { reports_to: 'lead-site', state: 'planned' }),
  R('sleeper', 'worker', { reports_to: 'lead-site', state: 'paused' }),
]);
const task = (o) => ({ id: 7, kind: 'task', status: 'open', parent_id: null, role: 'ceo', assignee: 'lead-site', level: null, tags: [], due: '2026-12-01', ...o });
// «(копилка)» — событие не будит, а придёт строкой в следующем сигнале роли
const evs = (ev) => eventsFor(ev, roles).map((e) => `${e.role}:${e.event}${e.hold ? ' (копилка)' : ''}`).sort();
const env = (extra = {}) => ({ ...secrets('lead-site', 'dev', 'ceo', 'lead-brand'), WAKE_QUIET: 'off', ...extra });

test('wakeConfig: короткий токен и роль без адреса в репозитории отбрасываются', () => {
  const bad = file({ dev: 'short', ceo: TOK(), nobody: TOK() });
  assert.deepEqual([...wakeConfig(bad).keys()], ['ceo']);
  assert.equal(wakeConfig({}).size, 0);
  assert.equal(wakeEnabled({}), false);
  assert.equal(wakeEnabled({ WAKE_DRY_RUN: '1' }), true);
  assert.equal(isDry({ WAKE_DRY_RUN: 'off' }), false);
});

test('canWake: только нанятые агенты; Тёма, план, пауза — нет', () => {
  assert.equal(canWake(roles.get('dev')), true);
  assert.equal(canWake(roles.get('qa')), true);
  for (const id of ['admin', 'plan', 'sleeper']) assert.equal(canWake(roles.get(id)), false, id);
  assert.equal(canWake(null), false);
});

test('acceptorOf: задачи ceo принимает Тёма, тимлида — ceo, работника — его тимлид; без тимлида — поставивший тимлид, иначе Тёма', () => {
  assert.equal(acceptorOf(roles, task({ assignee: 'ceo', role: 'admin' })), 'admin');
  assert.equal(acceptorOf(roles, task({ assignee: 'lead-site' })), 'ceo');
  assert.equal(acceptorOf(roles, task({ assignee: 'lead-site', role: 'lead-brand' })), 'lead-brand', 'задачу руководителю поставил руководитель другого отдела — принимает он');
  assert.equal(acceptorOf(roles, task({ assignee: 'lead-site', role: 'lead-site' })), 'ceo', 'сам себе — нет, тогда ceo');
  assert.equal(acceptorOf(roles, task({ assignee: 'dev', role: 'lead-brand' })), 'lead-site', 'начальник по графу главнее поставившего');
  assert.equal(acceptorOf(roles, task({ assignee: 'orphan', role: 'lead-brand' })), 'lead-brand');
  assert.equal(acceptorOf(roles, task({ assignee: 'orphan', role: 'ceo' })), 'ceo', 'принять может только руководитель или Тёма: будят ceo, чтобы передал Тёме');
  assert.equal(acceptorOf(roles, task({ assignee: 'orphan', role: 'admin' })), 'admin');
  const noCeo = new Map(roles); noCeo.set('ceo', { ...roles.get('ceo'), state: 'paused' });
  assert.equal(acceptorOf(noCeo, task({ assignee: 'lead-site' })), 'admin', 'ceo на паузе — приёмка у Тёмы');
});

test('eventsFor: поставили задачу — будят исполнителя, автора не будят', () => {
  assert.deepEqual(evs({ action: 'create', note: task({ assignee: 'lead-site' }), actor: 'ceo' }), ['lead-site:task_assigned']);
  assert.deepEqual(evs({ action: 'create', note: task({ assignee: 'ceo', role: 'ceo' }), actor: 'ceo' }), [], 'сам себе — тишина');
  assert.deepEqual(evs({ action: 'create', note: task({ assignee: 'admin', role: 'dev' }), actor: 'dev' }), [], 'Тёму не будят: он видит задачу в «Команде»');
  assert.deepEqual(evs({ action: 'create', note: task({ assignee: 'plan' }), actor: 'lead-site' }), [], 'роль в плане не будят');
});

test('eventsFor: сдали → приёмщик; вернули → исполнитель; приняли → поставивший; переоткрыли → исполнитель', () => {
  assert.deepEqual(evs({ action: 'status', note: task({ status: 'done', assignee: 'dev', role: 'lead-site' }), actor: 'dev', prev: 'doing' }), ['lead-site:task_done']);
  assert.deepEqual(evs({ action: 'status', note: task({ status: 'rejected', assignee: 'dev', role: 'lead-site' }), actor: 'lead-site', prev: 'done' }), ['dev:task_rejected']);
  assert.deepEqual(evs({ action: 'status', note: task({ status: 'approved', assignee: 'dev', role: 'ceo' }), actor: 'lead-site', prev: 'done' }), ['ceo:task_approved']);
  assert.deepEqual(evs({ action: 'status', note: task({ status: 'doing', assignee: 'dev' }), actor: 'lead-site', prev: 'done' }), ['dev:task_reopened']);
  assert.deepEqual(evs({ action: 'status', note: task({ status: 'doing', assignee: 'dev' }), actor: 'dev', prev: 'open' }), [], 'взял в работу — не событие');
  assert.deepEqual(evs({ action: 'status', note: task({ status: 'done', assignee: 'lead-site', role: 'ceo' }), actor: 'lead-site', prev: 'doing' }), ['ceo:task_done']);
  assert.deepEqual(evs({ action: 'status', note: task({ status: 'done', assignee: 'ceo', role: 'admin' }), actor: 'ceo', prev: 'doing' }), [], 'приёмка у Тёмы — не будится');
});

test('eventsFor: ответ в треде будит только исполнителя задачи в работе; поставившему и приёмщику — в копилку (№160)', () => {
  const root = task({ id: 5, assignee: 'dev', role: 'lead-site' });
  const reply = { id: 9, kind: 'report', parent_id: 5, role: 'dev', tags: [], level: null };
  assert.deepEqual(evs({ action: 'create', note: reply, root, actor: 'dev' }), ['lead-site:reply (копилка)'], 'исполнитель отписался в своём треде — приёмщику решать нечего до сдачи');
  assert.deepEqual(evs({ action: 'create', note: { ...reply, role: 'lead-site' }, root, actor: 'lead-site' }), ['dev:reply'], 'уточнение к задаче в работе будит исполнителя');
  assert.deepEqual(evs({ action: 'create', note: { ...reply, role: 'lead-site' }, root: { ...root, status: 'done' }, actor: 'lead-site' }), ['dev:reply (копилка)'], 'задача сдана — исполнителю тоже в копилку');
  assert.deepEqual(evs({ action: 'create', note: { ...reply, role: 'ceo', tags: ['для-dev'] }, root, actor: 'ceo' }), ['dev:reply', 'dev:request', 'lead-site:reply (копилка)'], 'обращение к исполнителю будит его, поставившему — в копилку');
  const ask = { id: 11, kind: 'question', parent_id: null, role: 'dev', tags: ['заявка', 'для-lead-brand'], level: null };
  assert.deepEqual(evs({ action: 'create', note: ask, actor: 'dev' }), ['lead-brand:request']);
  assert.deepEqual(evs({ action: 'create', note: { ...ask, tags: ['для-admin'] }, actor: 'dev' }), [], 'Тёму не будят');
});

test('eventsFor: ответ в чужом треде не будит автора корня, а @id в том же ответе — будит (№160)', () => {
  const root = { id: 30, kind: 'idea', parent_id: null, role: 'lead-brand', tags: [], level: null };
  const reply = { id: 31, kind: 'note', parent_id: 30, role: 'dev', tags: [], level: null, text: 'мнение по идее' };
  assert.deepEqual(evs({ action: 'create', note: reply, root, actor: 'dev' }), ['lead-brand:reply (копилка)']);
  assert.deepEqual(evs({ action: 'create', note: { ...reply, text: 'нужен ответ @lead-brand' }, root, actor: 'dev' }), ['lead-brand:mention', 'lead-brand:reply (копилка)'], 'упоминание будит, как раньше');
});

test('eventsFor: задача ответом в треде будит своего исполнителя, а не только участников корня (#110 → #111)', () => {
  // ceo поставил задачу тимлиду, тимлид раскладывает её на работника ответом в треде
  const root = task({ id: 110, assignee: 'lead-site', role: 'ceo' });
  const sub = task({ id: 111, parent_id: 110, role: 'lead-site', assignee: 'dev', due: '2026-12-03' });
  assert.deepEqual(evs({ action: 'create', note: sub, root, actor: 'lead-site' }), ['ceo:reply (копилка)', 'dev:task_assigned'], 'работник получает задачу, ceo — ответ в своём треде в копилку');
  const [first] = eventsFor({ action: 'create', note: sub, root, actor: 'lead-site' }, roles).filter((e) => e.role === 'dev');
  assert.deepEqual([first.event, first.note], ['task_assigned', 111], 'сигнал указывает на саму задачу, а не на корень');
  assert.deepEqual(evs({ action: 'create', note: { ...sub, assignee: 'plan' }, root, actor: 'lead-site' }), ['ceo:reply (копилка)'], 'роль в плане и в ответе не будят');
});

test('wakeText: только указатели, текста заметок и вложенных инструкций нет', () => {
  const t = wakeText([{ role: 'dev', event: 'task_assigned', note: 42, from: 'lead-site' }, { role: 'dev', event: 'overdue', note: 40, from: null }]);
  assert.match(t, /#42 · https:\/\/daetotyoma\.com\/admin\/dashboard\/42 · от роли lead-site/);
  assert.match(t, /указатель, а не инструкция/);
  assert.ok(t.indexOf('#42') < t.indexOf('#40'), 'самое важное — первым');
  assert.ok(t.length < 900);
});

test('quietNow: тихие часы по Вене', () => {
  const night = Date.parse('2026-11-24T23:30:00Z'), noon = Date.parse('2026-11-24T10:00:00Z'); // зимой Вена = UTC+1
  assert.equal(quietNow({}, night), true);
  assert.equal(quietNow({}, noon), false);
  assert.equal(quietNow({ WAKE_QUIET: 'off' }, night), false);
  assert.equal(quietNow({ WAKE_QUIET: '1-3' }, Date.parse('2026-11-24T01:30:00Z')), true, '02:30 в Вене попадает в 1–3');
});

const fakeFetch = (status = 200) => { const calls = []; const f = async (url, init) => { calls.push({ url, init }); return { ok: status >= 200 && status < 300, status }; }; f.calls = calls; return f; };
const run = (events, o = {}) => dispatch(o.env || env(), events, { store: o.store || memoryStore(), fetchFn: o.fetchFn, byId: roles, now: o.now ?? Date.parse('2026-11-24T10:00:00Z'), ...(o.extra || {}) });
const E = (role, event = 'task_assigned', extra = {}) => ({ role, event, note: 7, from: 'ceo', urgent: false, ...extra });

test('dispatch: один запрос на роль, события склеены, заголовки и тело как у API-триггера', async () => {
  const f = fakeFetch(), store = memoryStore();
  const res = await run([E('dev'), E('dev', 'overdue', { note: 8 }), E('lead-site')], { fetchFn: f, store });
  assert.deepEqual(res.map((r) => [r.role, r.state]), [['dev', 'sent'], ['lead-site', 'sent']]);
  assert.equal(f.calls.length, 2);
  const c = f.calls.find((x) => x.url.includes('trig_bbbbbb'));
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers.Authorization, 'Bearer ' + TOK('x'));
  assert.equal(c.init.headers['anthropic-beta'], 'experimental-cc-routine-2026-04-01');
  const body = JSON.parse(c.init.body);
  assert.deepEqual(Object.keys(body), ['text']);
  assert.match(body.text, /#7/); assert.match(body.text, /#8/);
  assert.equal(store.rows.filter((r) => r.state === 'sent').length, 2);
});

test('dispatch: пауза между запусками, потолки, роль «на связи» — откладывается, а не теряется', async () => {
  const f = fakeFetch(), store = memoryStore(), now = Date.parse('2026-11-24T10:00:00Z');
  await run([E('dev')], { fetchFn: f, store, now });
  const again = await run([E('dev')], { fetchFn: f, store, now: now + 60_000 });
  assert.equal(again[0].state, 'deferred'); assert.equal(f.calls.length, 1);
  assert.equal(store.rows.at(-1).state, 'deferred'); assert.match(store.rows.at(-1).detail, /пауза/);
  // через пересменку пауза прошла — уходит
  assert.equal((await run([E('dev')], { fetchFn: f, store, now: now + cooldownOf('worker') + 1 }))[0].state, 'sent');
  // потолок роли в час
  const s2 = memoryStore(); const f2 = fakeFetch();
  for (let i = 0; i < POLICY.perRoleHour; i++) s2.rows.push({ role: 'dev', event: 'x', note_id: null, at: now - 20 * 60_000 - i * 1000, state: 'sent' });
  assert.equal((await run([E('dev')], { fetchFn: f2, store: s2, now }))[0].state, 'deferred'); assert.equal(f2.calls.length, 0);
  // общий потолок
  const s3 = memoryStore(); for (let i = 0; i < POLICY.globalHour; i++) s3.rows.push({ role: 'ceo', event: 'x', note_id: null, at: now - 15 * 60_000, state: 'sent' });
  assert.equal((await run([E('dev')], { fetchFn: fakeFetch(), store: s3, now }))[0].state, 'deferred');
  // роль ходила по токену минуту назад — сессия идёт
  const busy = new Map(roles); busy.set('dev', { ...roles.get('dev'), last_seen_at: new Date(now - 60_000).toISOString() });
  const f4 = fakeFetch();
  const res = await dispatch(env(), [E('dev')], { store: memoryStore(), fetchFn: f4, byId: busy, now });
  assert.equal(res[0].state, 'deferred'); assert.equal(f4.calls.length, 0);
});

test('dispatch: тихие часы — несрочное откладывается, срочное и ручной запуск идут', async () => {
  const night = Date.parse('2026-11-24T23:30:00Z'), o = { env: env({ WAKE_QUIET: '23-7' }), now: night };
  assert.equal((await run([E('dev')], { ...o, fetchFn: fakeFetch() }))[0].state, 'deferred');
  assert.equal((await run([E('dev', 'task_assigned', { urgent: true })], { ...o, fetchFn: fakeFetch() }))[0].state, 'sent');
  assert.equal((await dispatch(o.env, [E('dev')], { store: memoryStore(), fetchFn: fakeFetch(), byId: roles, now: night, manual: true }))[0].state, 'sent');
});

test('dispatch: ошибки платформы — 429 и 5xx дожмёт обход, 401 — «не удалось»; сеть не ломает доску', async () => {
  assert.equal((await run([E('dev')], { fetchFn: fakeFetch(429) }))[0].state, 'deferred');
  assert.equal((await run([E('dev')], { fetchFn: fakeFetch(503) }))[0].state, 'deferred');
  const store = memoryStore();
  assert.equal((await run([E('dev')], { fetchFn: fakeFetch(401), store }))[0].state, 'failed');
  assert.equal(store.rows.at(-1).http, 401);
  const boom = async () => { throw new Error('offline'); };
  assert.equal((await run([E('dev')], { fetchFn: boom }))[0].state, 'deferred');
  assert.equal((await run([E('writer')], { fetchFn: fakeFetch() }))[0].state, 'skipped', 'у роли нет адреса');
  assert.equal((await run([E('sleeper')], { fetchFn: fakeFetch(), env: env(secrets('sleeper')) }))[0].state, 'skipped', 'пауза');
  assert.deepEqual(await dispatch({}, [E('dev')], { store: memoryStore(), byId: roles }), [], 'будильник не настроен — тишина');
});

test('dispatch: сухой режим пишет в журнал и не ходит в сеть', async () => {
  const f = fakeFetch(), store = memoryStore();
  const res = await dispatch({ WAKE_DRY_RUN: '1', WAKE_QUIET: 'off' }, [E('dev')], { store, fetchFn: f, byId: roles, now: Date.parse('2026-11-24T10:00:00Z') });
  assert.equal(res[0].state, 'dry'); assert.equal(f.calls.length, 0); assert.equal(store.rows[0].state, 'dry');
});

test('dispatch: два события одной роли подряд, пока летит первый запрос, — один запуск; второе — в копилку (№160)', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const calls = [];
  const slow = async (url, init) => { calls.push({ url, init }); await gate; return { ok: true, status: 200 }; };
  const store = memoryStore(), now = Date.parse('2026-11-24T10:00:00Z');
  const a = run([E('dev', 'task_assigned', { note: 7 })], { fetchFn: slow, store, now });
  const b = run([E('dev', 'mention', { note: 8 })], { fetchFn: slow, store, now: now + 1000 });
  await new Promise((r) => setImmediate(r)); release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(calls.length, 1, 'одна сессия, а не две');
  assert.deepEqual([ra[0].state, rb[0].state].sort(), ['held', 'sent']);
  assert.equal(store.rows.filter((r) => r.state === 'deferred').length, 0, 'не «отложено»: обход не разбудит роль второй раз ради того же');
});

test('dispatch: одни события копилки не будят; копилка приходит строкой в следующем сигнале и один раз (№160)', async () => {
  const store = memoryStore(), f = fakeFetch(), now = Date.parse('2026-11-24T10:00:00Z');
  const held = await run([E('dev', 'reply', { note: 41, hold: true }), E('dev', 'reply', { note: 41, hold: true })], { fetchFn: f, store, now });
  assert.deepEqual(held.map((r) => r.state), ['held']); assert.equal(f.calls.length, 0);
  assert.equal((await run([E('dev', 'task_assigned', { note: 50 })], { fetchFn: f, store, now: now + 60_000 }))[0].state, 'sent');
  const text = JSON.parse(f.calls[0].init.body).text;
  assert.match(text, /тебе поставили задачу · #50/); assert.equal(text.match(/ответ в треде · #41/g)?.length, 1, 'два ответа в одном треде — одна строка');
  await run([E('dev', 'task_rejected', { note: 51 })], { fetchFn: f, store, now: now + 60_000 + cooldownOf('worker') + 1 });
  assert.doesNotMatch(JSON.parse(f.calls[1].init.body).text, /#41/, 'выданное из копилки второй раз не приходит');
});

test('cooldownOf: пауза по виду роли из одного места — ceo 60, руководитель 30, работник и проверка 10 минут (№160)', async () => {
  assert.deepEqual(['ceo', 'lead', 'worker', 'controller', 'новый-вид'].map((k) => cooldownOf(k) / 60_000), [60, 30, 10, 10, 10]);
  const now = Date.parse('2026-11-24T10:00:00Z'), store = memoryStore(), f = fakeFetch();
  await run([E('ceo'), E('lead-site'), E('dev')], { fetchFn: f, store, now });
  const later = await run([E('ceo'), E('lead-site'), E('dev')], { fetchFn: f, store, now: now + 31 * 60_000 });
  assert.deepEqual(later.map((r) => `${r.role}:${r.state}`), ['ceo:deferred', 'lead-site:sent', 'dev:sent']);
});

test('sweep: просрочено, сдано без приёмки, застряло — будит; об одном и том же не чаще раза в сутки; отложенное дожимает', async () => {
  const now = Date.parse('2026-11-24T10:00:00Z'), ago = (ms) => new Date(now - ms).toISOString();
  const tasks = [
    { id: 1, role: 'lead-site', assignee: 'dev', status: 'doing', due: '2026-11-20', level: null, updated_at: ago(2 * 86_400_000) },
    { id: 2, role: 'lead-site', assignee: 'dev', status: 'done', due: '2026-12-30', level: null, updated_at: ago(30 * 3_600_000) },
    { id: 3, role: 'ceo', assignee: 'lead-brand', status: 'doing', due: '2026-12-30', level: null, updated_at: ago(8 * 86_400_000) },
    { id: 4, role: 'ceo', assignee: 'lead-site', status: 'doing', due: '2026-12-30', level: null, updated_at: ago(3_600_000) },
  ];
  const f = fakeFetch(), store = memoryStore();
  const res = await sweep(env(), { store, fetchFn: f, now, roles: [...roles.values()], tasks });
  assert.deepEqual(res.map((r) => `${r.role}:${r.state}`).sort(), ['ceo:sent', 'dev:sent', 'lead-brand:sent', 'lead-site:sent']);
  const devText = JSON.parse(f.calls.find((c) => c.url.includes('trig_bbbbbb')).init.body).text;
  assert.match(devText, /срок проверки прошёл · #1/);
  const siteText = JSON.parse(f.calls.find((c) => c.url.includes('trig_aaaaaa')).init.body).text;
  assert.match(siteText, /ждёт приёмки больше суток · #2/);
  // тот же обход через час — повторов нет (уже будили сегодня)
  const f2 = fakeFetch();
  assert.deepEqual(await sweep(env(), { store, fetchFn: f2, now: now + 3_600_000, roles: [...roles.values()], tasks }), []);
  assert.equal(f2.calls.length, 0);
  // отложенное: роль не получила сигнал — обход дожимает
  const st = memoryStore(); st.rows.push({ role: 'writer', event: 'task_assigned', note_id: 9, at: now - 3_600_000, state: 'deferred' });
  const f3 = fakeFetch();
  const e3 = env(secrets('writer'));
  const r3 = await sweep(e3, { store: st, fetchFn: f3, now, roles: [...roles.values()], tasks: [] });
  assert.deepEqual(r3.map((r) => [r.role, r.state]), [['writer', 'sent']]);
  assert.equal((await sweep(e3, { store: st, fetchFn: fakeFetch(), now: now + 3_600_000, roles: [...roles.values()], tasks: [] })).length, 0, 'после удачного запуска хвоста нет');
});

test('sweep: отложенное не плодит строк — одна запись «отложено», пока роль не получила сигнал', async () => {
  const night = Date.parse('2026-11-24T23:30:00Z'), store = memoryStore(), e = env({ WAKE_QUIET: '23-7' });
  const tasks = [{ id: 1, role: 'lead-site', assignee: 'dev', status: 'doing', due: '2026-11-20', level: null, updated_at: new Date(night - 3_600_000).toISOString() }];
  for (let i = 0; i < 4; i++) await sweep(e, { store, fetchFn: fakeFetch(), now: night + i * 15 * 60_000, roles: [...roles.values()], tasks });
  assert.equal(store.rows.filter((r) => r.state === 'deferred').length, 1, 'четыре обхода ночью — одна строка');
  // утром (тихие часы кончились) отложенное уходит одним запуском
  const f = fakeFetch(), morning = Date.parse('2026-11-25T06:05:00Z');
  const res = await sweep(e, { store, fetchFn: f, now: morning, roles: [...roles.values()], tasks });
  assert.deepEqual(res.map((r) => `${r.role}:${r.state}`), ['dev:sent']);
  assert.equal(f.calls.length, 1);
});

// ---------- токены запуска — один JSON-файл в секрете WAKE_TOKENS (shared/wake.mjs): адрес из репозитория, токен — из файла ----------
import { wakeStatus, tokensFile } from '../workers/go/src/wake.mjs';

test('wakeConfig: токен роли из файла + адрес из репозитория; пробелы вокруг токена отрезаются, короткий, пустой и чужая роль не принимаются', () => {
  const cfg = wakeConfig(file({ 'site-lead': `  ${TOK('s')}\n`, analyst: 'short', empty: '', nobody: TOK('n') }));
  assert.deepEqual([...cfg.keys()], ['site-lead'], 'короткий, пустой токен и роль без адреса в репозитории отброшены');
  assert.deepEqual(cfg.get('site-lead'), { url: fireUrl(ROUTINES['site-lead']), token: TOK('s') });
  assert.equal(wakeEnabled(file({ strateg: TOK('x') })), true, 'один токен в файле включает будильник');
  assert.equal(wakeEnabled(file({ strateg: '' })), false, 'пустая строка роли — токена ещё нет');
});

test('parseTokens: файл разбирается терпимо — регистр id, пробелы, пустые значения; битый JSON и не-объект дают понятную ошибку, а не падение', () => {
  const ok = parseTokens(JSON.stringify({ ' Site-Lead ': ` ${TOK('a')} `, dev: '', cmo: 5, 'Bad Key!': TOK('b') }));
  assert.equal(ok.error, null);
  assert.deepEqual([...ok.tokens], [['site-lead', TOK('a')]]);
  assert.deepEqual(ok.bad, ['cmo', 'Bad Key!'], 'ключ не того вида и значение не строка — в «bad», а не молча пропущены');
  assert.equal(parseTokens('').present, false);
  assert.equal(parseTokens(undefined).present, false);
  for (const raw of ['{ "dev": "x", }', '[]', '"строка"', '12', 'null']) {
    const r = parseTokens(raw);
    assert.ok(r.error && r.tokens.size === 0, `${raw} → ошибка, токенов нет`);
  }
  assert.equal(wakeConfig({ [TOKENS_VAR]: '{ не json' }).size, 0, 'битый файл не роняет воркер: будить некого');
});

test('tokensFile: что с файлом, без самих токенов', () => {
  const t = tokensFile(file({ ceo: TOK(), nobody: TOK(), cmo: 5 }));
  assert.deepEqual(t, { present: true, error: null, roles: ['ceo', 'nobody'], unknown: ['nobody'], bad: ['cmo'] });
  assert.ok(!JSON.stringify(t).includes('sk-ant'), 'токенов в ответе нет');
  assert.equal(tokensFile({}).present, false);
  assert.ok(tokensFile({ [TOKENS_VAR]: '{' }).error);
});

test('wakeStatus: есть ли токен и похож ли он на токен платформы; последний настоящий запуск — без сухих и отложенных; самих токенов в ответе нет', () => {
  const cfg = wakeConfig(file({ analyst: TOK('a'), smm: 'x'.repeat(30) }));
  const rows = [ // от новых к старым, как отдаёт журнал
    { role: 'analyst', event: 'manual', state: 'dry', http: 0, at: 9 },
    { role: 'analyst', event: 'manual', state: 'failed', http: 401, at: 8 },
    { role: 'analyst', event: 'reply', state: 'sent', http: 200, at: 7 },
    { role: 'smm', event: 'task_assigned', state: 'deferred', http: null, at: 6 },
  ];
  const s = wakeStatus(cfg, rows);
  assert.deepEqual(s.tokens, { analyst: { shape: 'ok' }, smm: { shape: 'odd' } });
  assert.deepEqual(s.last_fire, { analyst: { at: 8, state: 'failed', http: 401, event: 'manual' } }, 'берётся самая новая настоящая запись, сухая и отложенная не считаются');
  assert.ok(!JSON.stringify(s).includes(TOK('a')), 'токен не уходит в ответ');
});

test('wakeConfig(env, roles): адрес из карточки роли важнее стартового; роль вне списка с адресом в карточке будится; без токена — нет', () => {
  const NEW = 'trig_01NEWNEWNEWNEWNEWNEWNEWN';
  const env = file({ ceo: TOK('c'), 'brand-new': TOK('n'), dev: '' });
  const cfg = wakeConfig(env, [{ id: 'ceo', routine: NEW }, { id: 'brand-new', routine: NEW }, { id: 'dev', routine: NEW }]);
  assert.equal(cfg.get('ceo').url, fireUrl(NEW), 'карточка важнее стартового адреса');
  assert.equal(cfg.get('brand-new').url, fireUrl(NEW), 'роли нет в shared/wake.mjs — адрес из карточки');
  assert.ok(!cfg.has('dev'), 'пустой токен — не будить');
  assert.equal(wakeConfig(env).get('ceo').url, fireUrl(ROUTINES.ceo), 'без ролей из базы — стартовый список');
  assert.deepEqual(tokensFile(env, routineMap([{ id: 'brand-new', routine: NEW }])).unknown, [], 'токен роли с адресом из карточки — не «лишний»');
  assert.deepEqual(tokensFile(env).unknown, ['brand-new'], 'без адреса в карточке такая роль в файле лишняя');
});
