// «Сегодня» (/admin/today/, functions/_lib/today.mjs) — первый экран админки: что ждёт Тёму, что сломалось, цели, что вышло и выйдет.
// Этап 3 плана рефакторинга (решение Тёмы 01.12.2026). Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitingModel, alertsModel, splitAcks, pruneAcks, goalsModel, shippedModel, todayBody, undoForm, setAck, readAcks, median, short, ACKS_KEY, ALERTS_SHOWN, REVIEW_SHOWN } from '../functions/_lib/today.mjs';
import { withAdmin } from './admin-routes.test.mjs';

const NOW = Date.parse('2026-12-01T18:08:00Z');
const ROLES = [
  { id: 'admin', name: 'админ', kind: 'owner', state: 'active' },
  { id: 'strateg', name: 'Стратег-CEO', kind: 'ceo', reports_to: 'admin', state: 'active', dept: 'hq' },
  { id: 'site-lead', name: 'Тимлид сайта', kind: 'lead', reports_to: 'strateg', state: 'active', dept: 'site' },
  { id: 'mail', name: 'почта', kind: 'human', reports_to: 'admin', state: 'active' },
];
let seq = 100;
const task = (over = {}) => ({ id: ++seq, kind: 'task', status: 'open', task_no: seq + 200, assignee: 'admin', author: 'Тимлид сайта', role: 'site-lead', text: `ЧТО: задача ${seq}\n\nподробности`, created_at: '2026-11-30T10:00:00Z', updated_at: '2026-11-30T10:00:00Z', archived: false, replies: 0, ...over });

test('«Ждёт Тёму»: его задачи к действию — срочные сверху; отложенные и чужие не входят; приёмка — сданное прямыми подчинёнными', () => {
  const tasks = [
    task({ level: 'week', estimate: '5 мин', expect: 'письмо отправлено' }),
    task({ level: 'urgent', due: '2026-11-30' }),
    task({ start: '2026-12-05', due: '2026-12-06' }), // отложена до своего дня
    task({ status: 'done' }), // сам сдал — ждать нечего
    task({ assignee: 'site-lead' }), // чужая
    task({ assignee: 'strateg', status: 'done', expect: 'таблица в треде' }), // на приёмке у Тёмы
    task({ assignee: 'site-lead', status: 'done' }), // принимает ceo, не Тёма
    task({ assignee: 'mail', status: 'done' }), // человек — не агент на приёмке
    task({ archived: true, level: 'urgent' }),
  ];
  const w = waitingModel({ tasks, roles: ROLES, drafts: { counts: { pending: 2 } }, now: NOW });
  assert.deepEqual(w.todo.map((c) => c.priority), [1, 2], 'срочная первой');
  assert.deepEqual([w.todo.length, w.snoozed.length, w.review.length, w.drafts, w.count], [2, 1, 1, 2, 5]);
  assert.deepEqual([w.minutes, w.unestimated, w.urgent, w.overdue], [5, 1, 1, 1]);
  assert.equal(w.review[0].assignee, 'strateg');
  assert.equal(w.today, '2026-12-01');
});

test('тревоги: сломанное — раньше «скоро»; у каждой постоянный ключ; что устранено — не тревога', () => {
  const connections = { worker_alive: true, rows: [
    { id: 'tiktok', name: 'TikTok', state: 'expired', reason: 'срок входа прошёл', login_url: 'https://social.test/login/tiktok' },
    { id: 'pinterest', name: 'Pinterest', state: 'soon', days_left: 5, relogin_by: '2026-12-06T12:00:00Z', login_url: 'https://social.test/login/pinterest' },
    { id: 'youtube', name: 'YouTube', state: 'failing', reason: 'синхронизация с ошибкой: <code>quota</code>' },
    { id: 'instagram', name: 'Instagram', state: 'ok' }, { id: 'x', name: 'X', state: 'planned' },
  ] };
  const feeds = { log_summary: { errors: 2, open_errors: 1, open: { platform: 'fresh', at: '2026-12-01T14:00:00Z', error: 'The <code>playlistId</code> not found' } } };
  const versions = { problems: [{ id: 'minion2-windows', name: 'minion2 на Windows', state: 'unknown', note: 'отчётов ещё не было' }, { id: 'site', name: 'Сайт', state: 'failed', note: 'сборка упала' }] };
  const autopost = { items: [{ id: 'a1', status: 'error', name: 'x.mp4', error: 'файл больше 2 ГБ' }, { id: 'a2', status: 'ready', name: 'y.mp4' }] };
  const list = alertsModel({ connections, feeds, versions, autopost, now: NOW });
  assert.deepEqual(list.map((a) => a.key), ['conn:tiktok:expired', 'conn:youtube:failing', 'feed:fresh', 'version:site:failed', 'publish:a1', 'conn:pinterest:soon:2026-12-06', 'version:minion2-windows:unknown']);
  assert.ok(list.slice(0, 5).every((a) => a.tone === 'bad') && list.slice(5).every((a) => a.tone === 'warn'));
  assert.ok(!list.some((a) => /<code>/.test(a.text)), 'разметка из чужих ошибок вычищена');
  assert.deepEqual(alertsModel({ connections: { worker_alive: true, rows: [{ id: 'instagram', name: 'Instagram', state: 'ok' }] }, feeds: { log_summary: { errors: 2, open_errors: 0, open: null } }, versions: { problems: [] }, autopost: { items: [] } }), [], 'ошибка, после которой источник снова синхронизировался, не горит');
  assert.equal(alertsModel({ connections: { worker_alive: false, rows: [] } })[0].key, 'worker:social');
});

test('«принять к сведению»: на сутки тревога уходит в «Принято» и возвращается, когда срок вышел; отметки чистятся', async () => {
  const alerts = [{ key: 'conn:tiktok:expired', tone: 'bad', title: 'TikTok' }, { key: 'feed:fresh', tone: 'bad', title: 'Свежие' }];
  const { live, acked } = splitAcks(alerts, { 'feed:fresh': NOW + 1000, 'conn:tiktok:expired': NOW - 1 }, NOW);
  assert.deepEqual([live.map((a) => a.key), acked.map((a) => a.key)], [['conn:tiktok:expired'], ['feed:fresh']], 'просроченная отметка не действует');
  assert.deepEqual(pruneAcks({ 'feed:fresh': NOW + 1, old: NOW - 1, '<x>': NOW + 1 }, NOW), { 'feed:fresh': NOW + 1 });
  const store = new Map(), env = { ADMIN_KV: { get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => { store.set(k, v); } } };
  assert.match(await setAck(env, 'feed:fresh', true, Date.now()), /на сутки/);
  assert.ok((await readAcks(env))['feed:fresh'] > Date.now());
  await setAck(env, 'feed:fresh', false);
  assert.deepEqual(JSON.parse(store.get(ACKS_KEY)), {});
  assert.match(await setAck(env, '<script>', true), /Нет такой тревоги/);
  assert.match(await setAck({}, 'feed:fresh', true), /не подключено/);
});

test('цели: письма и переходы в Telegram — результат; ссылки рядом; подписчики и просмотры — «дорога»', () => {
  const g = goalsModel({
    site: { days: 30, behavior: { goals: [{ key: 'contact', clicks: 4, visitors: 3 }, { key: 'telegram', clicks: 7, visitors: 6 }] }, mail: { letters: 3, counted_since: '2026-11-27T10:51:25Z' } },
    links: { totals: { clicks: 865, uniques: 492, links: 26 } },
    growth: { totals: { followers: 32514, views: 11673125, as_of: '2026-12-01T03:00:25Z', growth: { 7: { followers: 98 }, 30: null } } },
  });
  assert.deepEqual([g.letters, g.telegram, g.telegram_clicks, g.link_clicks, g.followers, g.followers_30, g.followers_7], [3, 6, 7, 865, 32514, null, 98]);
  assert.deepEqual(goalsModel({}).letters, null, 'нет данных — прочерк, а не ноль');
});

test('что вышло: пять последних скетчей против медианы года; что выйдет — три ближайшие публикации из очереди', () => {
  const v = (title, published, views) => ({ key: title, title, published, views, platforms: ['tiktok', 'youtube'] });
  const videos = [v('старый', '2024-01-01T10:00:00Z', 900000), v('a', '2026-11-26T10:00:00Z', 4735), v('b', '2026-11-23T10:00:00Z', 2607), v('c', '2026-11-19T10:00:00Z', 52300), v('d', '2026-11-16T10:00:00Z', 7470), v('e', '2026-11-12T10:00:00Z', 70500), v('f', '2026-10-01T10:00:00Z', 24700), { key: 'без даты', title: 'x', published: null, views: 1 }];
  const autopost = { items: [{ id: '1', status: 'ready', name: 'поздний', at: '2026-12-10T16:00:00Z', networks: ['youtube'] }, { id: '2', status: 'ready', name: 'ближний', at: '2026-12-03T16:00:00Z', networks: ['tiktok', 'instagram'] }, { id: '3', status: 'cancelled', at: '2026-12-02T16:00:00Z' }, { id: '4', status: 'ready', at: '2026-11-30T16:00:00Z' }] };
  const s = shippedModel({ videos, autopost, now: NOW });
  assert.deepEqual(s.recent.map((x) => x.title), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(s.median, 16085, 'медиана — по скетчам за 365 дней (шесть: 2607, 4735, 7470, 24700, 52300, 70500), старый не входит');
  assert.equal(s.year_count, 6);
  assert.ok(s.recent[2].ratio > 3 && s.recent[1].ratio < 0.2);
  assert.deepEqual(s.upcoming.map((x) => x.name), ['ближний', 'поздний'], 'только будущие и не отменённые, ближайшая первой');
  assert.equal(median([]), null);
  assert.deepEqual([short(25400), short(1200000), short(950), short(null)], ['25,4 тыс.', '1,2 млн', '950', '—']);
});

test('разметка: блоки независимы, чужой текст экранирован, длинные списки свёрнуты, «Отменить» — только для своих значений', () => {
  const tasks = [task({ level: 'urgent', text: 'ЧТО: <img src=x onerror=alert(1)>', expect: 'готово <b>' }), ...Array.from({ length: 6 }, () => task({ assignee: 'strateg', status: 'done' }))];
  const waiting = waitingModel({ tasks, roles: ROLES, now: NOW }), id = tasks[0].id;
  const alerts = splitAcks(Array.from({ length: 5 }, (_, i) => ({ key: `feed:n${i}`, tone: 'bad', title: `Сбой ${i}`, text: '', to: ['/admin/system/data/log/', 'Журнал'] })), { 'feed:n4': NOW + 1000 }, NOW);
  const html = todayBody({ waiting, alerts, goals: null, shipped: null, roles: ROLES, errors: { goals: ['сайт: не успел ответить'], shipped: 'снимок сборки не открылся' }, now: NOW, msg: '№379: открыта → сделана', undo: `${id}:status:doing` });
  assert.ok(!html.includes('<img src=x') && html.includes('&lt;img src=x onerror=alert(1)&gt;') && html.includes('готово &lt;b&gt;'), 'текст задач экранирован');
  assert.ok(html.indexOf('id="wait"') < html.indexOf('id="broken"') && html.indexOf('id="broken"') < html.indexOf('id="goals"') && html.indexOf('id="goals"') < html.indexOf('id="shipped"'), 'порядок: что требует действия → что происходит → справка');
  assert.ok(html.includes(`action="/admin/dashboard/${id}/status/done?back=today"`) && html.includes('/reply?back=today') && html.includes('/plan?back=today') && html.includes('name="start" value="2026-12-02"'), 'действия в строке: сделано, ответить, отложить до завтра');
  assert.equal(html.split('status/approved?back=today').length - 1, 6, 'у каждой сданной работы — «Принять»');
  assert.ok(html.includes(`<summary>ещё ${6 - REVIEW_SHOWN}</summary>`), 'приёмка: видно первые, остальные — за «ещё N»');
  assert.ok(html.includes(`<summary>ещё ${4 - ALERTS_SHOWN}</summary>`) && html.includes('<summary>Принято: 1</summary>') && html.includes('action="/admin/today/unack"'), 'тревог видно не больше трёх, принятые — отдельно');
  assert.ok(html.includes('сайт: не успел ответить') && html.includes('снимок сборки не открылся') && html.includes('Повторить'), 'ошибка блока — причина и «Повторить», остальные блоки на месте');
  assert.ok(html.includes('class="msg td-msg" role="status"') && html.includes(`action="/admin/dashboard/${id}/status/doing?back=today"`) && html.includes('>Отменить</button>'));
  assert.equal(undoForm('101:start').includes('name="start" value=""'), true, 'отмена «отложить» — снять начало работы');
  for (const bad of ['', '101:status:approved', '../x', '101:status:done"><script>', 'abc:start']) assert.equal(undoForm(bad), '', `чужое значение undo не принимается: ${bad}`);
  const calm = todayBody({ waiting: waitingModel({ tasks: [], roles: ROLES, now: NOW }), alerts: { live: [], acked: [] }, goals: goalsModel({}), shipped: shippedModel({ videos: [], now: NOW }), roles: ROLES, now: NOW });
  assert.ok(calm.includes('Тебе сейчас ничего не нужно делать') && calm.includes('Всё в порядке') && calm.includes('проверены в 19:08') && calm.includes('В очереди публикаций пусто'), 'спокойный день: одна зелёная строка и пустые состояния с первым действием');
  assert.ok(!/<script/.test(html) && !/\son[a-z]+="/.test(html), 'без скриптов и обработчиков');
});

test('страница: открывается, когда воркеры молчат (каждый блок говорит причину), отметка тревоги пишется формой', async () => {
  await withAdmin(async ({ hit, kv }) => {
    const res = await hit('/admin/today/');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(/class="cur" aria-current="page">Сегодня<\/a>/.test(html) && html.includes('id="wait"') && html.includes('id="broken"') && html.includes('id="goals"') && html.includes('id="shipped"'));
    const ack = await hit('/admin/today/ack', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'key=feed%3Afresh' });
    assert.equal(ack.status, 303);
    assert.ok(decodeURIComponent(ack.headers.get('location')).startsWith('/admin/today/?msg=Принято к сведению'));
    assert.ok(JSON.parse(kv.get(ACKS_KEY))['feed:fresh'] > Date.now());
    const foreign = await hit('/admin/today/ack', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' }, body: 'key=feed%3Afresh' });
    assert.equal(foreign.status, 403, 'чужая форма не принимается');
  });
});
