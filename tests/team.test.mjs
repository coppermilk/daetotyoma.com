// «Команда» в админке: корзины таймлайна по срокам (Вена), задачи Тёме по уровням, строка «Обзора», секции страницы
// (functions/_lib/team.mjs). Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketize, forOwner, teamLine, dayIn, teamSections, tokenHtml, BUCKETS, STUCK_DAYS } from '../functions/_lib/team.mjs';
import { SECTIONS } from '../functions/_lib/html.mjs';

const NOW = Date.parse('2026-11-23T22:30:00Z'); // в Вене уже 23:30 23.11 — а в UTC ещё 22:30
const task = (id, over) => ({ id, kind: 'task', status: 'open', author: 'директор', role: 'director', assignee: 'marketer', text: `ЧТО: задача ${id}\nЗАЧЕМ: …`, created_at: '2026-11-20T10:00:00Z', updated_at: '2026-11-23T10:00:00Z', archived: false, replies: 0, returns: 0, ...over });

test('dayIn: календарный день в Вене', () => {
  assert.equal(dayIn(NOW), '2026-11-23');
  assert.equal(dayIn(Date.parse('2026-11-23T23:30:00Z')), '2026-11-24', 'после 23:00 UTC в Вене уже завтра');
});

test('bucketize: просрочено, сейчас, сегодня, завтра, неделя, позже, сделано; Тёмины и архивные не входят', () => {
  const tasks = [
    task(1, { due: '2026-11-22' }), task(2, { status: 'doing', due: '2026-11-25' }), task(3, { due: '2026-11-23' }), task(4, { due: '2026-11-24' }),
    task(5, { due: '2026-11-30' }), task(6, { due: '2026-12-15' }), task(7), task(8, { status: 'done', updated_at: '2026-11-20T10:00:00Z' }),
    task(9, { status: 'approved', updated_at: '2026-10-01T10:00:00Z' }), task(10, { status: 'rejected' }), task(11, { assignee: 'admin', level: 'urgent' }),
    task(12, { archived: true }), { ...task(13), kind: 'idea', status: null }, task(14, { status: 'doing', due: '2026-11-01' }),
  ];
  const t = bucketize(tasks, NOW);
  assert.equal(t.today, '2026-11-23');
  assert.deepEqual(Object.fromEntries(Object.entries(t.buckets).map(([k, v]) => [k, v.map((x) => x.id)])), { overdue: [14, 1], now: [2], today: [3], tomorrow: [4], week: [5], later: [6, 7], done: [8] });
  assert.deepEqual(t.counts, { overdue: 2, now: 1, today: 1, tomorrow: 1, week: 1, later: 2, done: 1, stuck: 0 });
  const stuck = bucketize([task(2, { status: 'doing', due: '2026-11-25', updated_at: '2026-11-10T10:00:00Z' })], NOW);
  assert.deepEqual([stuck.counts.stuck, stuck.buckets.now[0].stuck, stuck.buckets.now[0].age_days >= STUCK_DAYS], [1, true, true], 'в работе без движения дольше недели — застряла');
  assert.match(teamLine({ timeline: stuck, owner: { counts: {} }, roles: [] }), /застряло 1/);
  assert.equal(t.buckets.today[0].title, 'задача 3', 'заголовок — первая строка без «ЧТО:»');
  assert.equal(t.buckets.done[0].took_days, 0, 'у сделанных — факт в днях от постановки до сдачи');
  assert.deepEqual(BUCKETS.map(([k]) => k), ['overdue', 'now', 'today', 'tomorrow', 'week', 'later', 'done']);
});

test('forOwner: задачи Тёме по уровням, возраст и «висит» с 14 дней, без уровня — на неделе', () => {
  const o = forOwner([task(1, { assignee: 'admin', level: 'urgent', created_at: '2026-11-01T10:00:00Z' }), task(2, { assignee: 'admin', level: 'someday' }), task(3, { assignee: 'admin' }), task(4, { assignee: 'admin', level: 'week', status: 'done' }), task(5)], NOW);
  assert.deepEqual(o.counts, { urgent: 1, week: 1, someday: 1 });
  assert.deepEqual([o.groups.urgent[0].age_days, o.groups.urgent[0].stale, o.groups.week[0].id, o.groups.week[0].stale], [22, true, 3, false]);
});

test('teamLine: числа для «Обзора», пауза красным', () => {
  const t = { timeline: { counts: { now: 3, overdue: 1, today: 0, tomorrow: 2 } }, owner: { counts: { urgent: 1, week: 2 } }, roles: [{ name: 'маркетолог', state: 'paused' }, { name: 'директор', state: 'active' }] };
  const line = teamLine(t);
  assert.ok(line.startsWith('команда: <span class="down">для Тёмы срочно 1</span> · для Тёмы на неделе 2 · в работе 3 · <span class="down">просрочено 1</span> · завтра 2 · <span class="down">пауза: маркетолог</span>'), line);
  assert.ok(teamLine({ timeline: { counts: {} }, owner: { counts: {} }, roles: [] }).endsWith('пауза: нет'));
  assert.equal(teamLine(null), '');
});

test('секции страницы: роли с числами и кнопками, задачи Тёме, таймлайн; токен показывается с промптом; меню без «Публичной»', () => {
  const roles = [
    { id: 'admin', name: 'админ', kind: 'owner', state: 'active', stats: {} },
    { id: 'director', name: 'директор', kind: 'lead', reports_to: 'ceo', state: 'active', schedule: 'вт и пт', zone: 'операционка', metric: 'до main', has_token: true, last_seen_at: '2026-11-23T20:00:00Z', stats: { done: 3, approved: 2, returned: 1, returned_twice: 0, queue: 2, queue_runs: 5, last_report: '2026-11-23T08:00:00Z', tasks_for_owner: 1 } },
    { id: 'marketer', name: '<b>маркетолог</b>', kind: 'worker', reports_to: 'director', state: 'paused', paused_at: '2026-11-22T10:00:00Z', paused_by: 'ceo', pause_note: 'два прогона <пусто>', has_token: true, stats: { done: 0, returned_twice: 1 } },
    { id: 'mail', name: 'почта', kind: 'human', state: 'active', has_token: false, stats: {} },
  ];
  const tasks = [task(1, { assignee: 'admin', level: 'urgent', text: 'BOARD_KEY в Pages', expect: 'карточка NAS в «Версиях»' }), task(2, { due: '2026-11-24', expect: 'пост вышел' })];
  const t = { days: 30, roles, timeline: bucketize(tasks, NOW), owner: forOwner(tasks, NOW) };
  const html = teamSections({ t, canManage: true });
  assert.ok(html.includes('<h2 class="first">Для Тёмы</h2>') && html.includes('Срочно · 1') && html.includes('BOARD_KEY в Pages') && html.includes('готово, когда: карточка NAS в «Версиях»'));
  assert.ok(html.includes('Завтра · 1') && html.includes('→ маркетолог') === false && html.includes('&lt;b&gt;маркетолог&lt;/b&gt; ← директор'), 'исполнитель и автор, имена экранированы');
  assert.ok(html.includes('очередь 2 (≈ 5 прогонов)'), 'очередь в прогонах');
  assert.ok(html.includes('вход по токену:') && html.includes('после выдачи токена входа не было'), 'у директора вход по токену виден, у маркетолога без входа — пометка');
  assert.ok(html.includes('сдано 3 · принято 2 · возвращено 1') && html.includes('повторно 1') && html.includes('пауза с') && html.includes('два прогона &lt;пусто&gt;'));
  assert.ok(html.includes('action="/admin/dashboard/team/marketer/resume"') && html.includes('action="/admin/dashboard/team/director/pause"') && html.includes('action="/admin/dashboard/team/director/rotate"') && html.includes('action="/admin/dashboard/hire"'));
  assert.ok(!html.includes('team/admin/'), 'владельцу кнопок нет');
  assert.ok(!html.includes('team/mail/rotate'), 'у человека токена нет');
  assert.ok(!teamSections({ t, canManage: false }).includes('/hire"'), 'без права — без найма');
  assert.ok(teamSections({ t: null }).includes('воркер go ещё не отвечает'));
  const tok = tokenHtml({ role: roles[1], token: 'dt_secret' });
  assert.ok(tok.includes('dt_secret') && tok.includes('team://rules') && tok.includes('assignee=director') && tok.includes('один раз'));
  const team = SECTIONS.find((s) => s.href === '/admin/dashboard/');
  assert.deepEqual([team.name, team.sub], ['Команда', undefined]);
});
