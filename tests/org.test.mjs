// Штат как граф: дерево и правила подчинения (shared/org.mjs), разметка графа, карточка роли и найм (functions/_lib/org.mjs).
// Решающие проверки круга и увольнения — в воркере (tests/board-db.test.mjs); здесь чистая логика и то, что видит Тёма.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { descendants, wouldCycle, bossProblem, bossOptions, buildTree } from '../shared/org.mjs';
import { orgSection, orgInner, rolePanel, hirePanel, ORG_CSS } from '../functions/_lib/org.mjs';

const R = (id, kind, reports_to, extra = {}) => ({ id, name: id, kind, reports_to: reports_to ?? null, state: 'active', has_token: kind !== 'human' && kind !== 'owner', stats: {}, ...extra });
const roles = [
  R('admin', 'owner'), R('mail', 'human', 'admin'), R('ceo', 'ceo', 'admin'), R('director', 'lead', 'ceo'),
  R('marketer', 'worker', 'director'), R('seo', 'worker', 'director'), R('security', 'controller', 'admin'),
  R('old', 'worker', 'director', { state: 'fired', pause_note: 'не тянет' }),
];

test('подчинённые и круг: прямые и через цепочку, сама роль — тоже круг', () => {
  assert.deepEqual([...descendants(roles, 'ceo')].sort(), ['director', 'marketer', 'old', 'seo']);
  assert.deepEqual([...descendants(roles, 'marketer')], []);
  assert.ok(wouldCycle(roles, 'ceo', 'marketer') && wouldCycle(roles, 'ceo', 'ceo') && !wouldCycle(roles, 'marketer', 'ceo'));
  // повреждённые данные (круг в базе) не вешают обход
  const loop = [R('a', 'worker', 'b'), R('b', 'worker', 'a')];
  assert.deepEqual([...descendants(loop, 'a')].sort(), ['b']);
});

test('начальник: почему нельзя и кого предлагать', () => {
  assert.equal(bossProblem(roles, 'marketer', 'ceo'), null);
  assert.match(bossProblem(roles, 'marketer', ''), /начальник/);
  assert.match(bossProblem(roles, 'marketer', 'nobody'), /нет в команде/);
  assert.match(bossProblem(roles, 'marketer', 'old'), /расстались/);
  assert.match(bossProblem(roles, 'marketer', 'mail'), /человек/);
  assert.match(bossProblem(roles, 'marketer', 'marketer'), /самой себе/);
  assert.match(bossProblem(roles, 'ceo', 'seo'), /круг/);
  // в списке начальников нет самой роли, её подчинённых, людей и расставшихся
  assert.deepEqual(bossOptions(roles, 'director').map((r) => r.id), ['admin', 'ceo', 'security'].filter((id) => id !== 'x'));
  assert.deepEqual(bossOptions(roles, null).map((r) => r.id).sort(), ['admin', 'ceo', 'director', 'marketer', 'security', 'seo']);
});

test('дерево: от владельца вниз, расставшиеся отдельно, потерянные — на корень', () => {
  const tree = buildTree(roles);
  assert.equal(tree.root.id, 'admin');
  assert.deepEqual(tree.kids.get('admin').map((r) => r.id), ['ceo', 'security', 'mail'], 'порядок братьев: ceo, контролёр, человек');
  assert.deepEqual(tree.kids.get('director').map((r) => r.id), ['marketer', 'seo']);
  assert.deepEqual(tree.fired.map((r) => r.id), ['old']);
  // расставшийся начальник → ближайший живой выше; цепочка в никуда и круг → корень
  const odd = [R('admin', 'owner'), R('boss', 'lead', 'admin', { state: 'fired' }), R('kid', 'worker', 'boss'), R('lost', 'worker', 'nobody'), R('a', 'worker', 'b'), R('b', 'worker', 'a'), R('free', 'worker', null)];
  const t = buildTree(odd);
  // круг a ↔ b: первая роль уходит на корень, вторая остаётся под ней — обе на виду
  assert.deepEqual(['kid', 'lost', 'a', 'b', 'free'].map((id) => t.parent.get(id)), ['admin', 'admin', 'admin', 'a', 'admin']);
  const reach = new Set(); const walk = (r) => { reach.add(r.id); (t.kids.get(r.id) || []).forEach(walk); }; walk(t.root);
  assert.deepEqual([...reach].sort(), ['a', 'admin', 'b', 'free', 'kid', 'lost'], 'в граф попадают все живые');
  assert.equal(buildTree([]).root, null);
});

test('граф: узлы, плюс, флаги; владельца не таскают, у людей нет плюса; имена экранированы', () => {
  const html = orgSection({ t: { days: 30, roles: roles.map((r) => (r.id === 'marketer' ? { ...r, name: '<i>маркетолог</i>', state: 'paused', stats: { queue: 3 } } : r.id === 'seo' ? { ...r, has_token: false, state: 'trial' } : r)) } });
  assert.equal((html.match(/class="og-node /g) || []).length, 7, 'живые роли; расставшиеся — в списке');
  assert.ok(html.includes('id="og"') && html.includes('class="og-tree"') && html.includes('data-cfg="{&quot;base&quot;:&quot;/admin/dashboard&quot;}"'));
  assert.ok(!/id="r-admin"[^>]*draggable/.test(html), 'владельца не перетаскивают');
  assert.ok(/id="r-ceo"[^>]*draggable="true"/.test(html) && html.includes('data-boss="director"'));
  assert.ok(html.includes('href="/admin/dashboard?view=staff&amp;add=ceo#og-panel"') && !html.includes('add=mail'), 'у людей «+» нет');
  assert.ok(html.includes('&lt;i&gt;маркетолог&lt;/i&gt;') && !html.includes('<i>маркетолог'), 'имена экранированы');
  assert.ok(html.includes('og-st bad">пауза') && html.includes('og-st warn">испытание') && html.includes('без токена') && html.includes('очередь 3'));
  assert.ok(html.includes('Расстались · 1') && html.includes('не тянет'));
  assert.ok(html.includes('на паузе') && html.includes('без токена: 1'), 'строка состояния');
  assert.ok(html.includes('id="kb-overlay" hidden') && html.includes('id="kb-toast"'));
  assert.ok(orgSection({ t: null }).includes('воркер go ещё не отвечает'), 'без ответа воркера — сообщение, а не пустая страница');
  assert.ok(orgInner([]).includes('никого нет'));
  assert.ok(ORG_CSS.includes('@media(max-width:700px)') && ORG_CSS.includes('.og-tree ul>li::before'), 'на телефоне — вертикальное дерево');
});

test('карточка роли: правка, токен, пауза, увольнение; без скриптов всё — формы', () => {
  const t = { days: 30, roles };
  const html = rolePanel({ t, roles, base: '/admin/dashboard', id: 'director' });
  assert.ok(html.includes('id="og-panel"') && html.includes('data-mode="role"'));
  assert.ok(html.includes('action="/admin/dashboard/team/director/update"') && html.includes('name="reports_to"') && html.includes('name="zone"') && html.includes('name="kind"'));
  // начальник — без самой роли и её подчинённых
  const sel = html.match(/<select name="reports_to">([\s\S]*?)<\/select>/)[1];
  assert.ok(sel.includes('value="ceo" selected') && sel.includes('value="admin"') && !sel.includes('value="marketer"') && !sel.includes('value="director"') && !sel.includes('value="mail"') && !sel.includes('value="old"'));
  assert.ok(html.includes('action="/admin/dashboard/team/director/rotate"') && html.includes('data-confirm="Старый токен') && html.includes('новый токен'));
  assert.ok(html.includes('action="/admin/dashboard/team/director/pause"') && html.includes('action="/admin/dashboard/team/director/fire"') && html.includes('подчинённые (2) перейдут к «ceo»'));
  assert.ok(html.includes('data-add') && html.includes('add=director'));
  // без токена — «выдать токен» без вопроса; на паузе — «снять паузу»; на испытании — «испытание пройдено»
  const noTok = rolePanel({ t, roles: roles.map((r) => (r.id === 'seo' ? { ...r, has_token: false, state: 'trial' } : r)), base: '/admin/dashboard', id: 'seo' });
  assert.ok(noTok.includes('выдать токен') && !/rotate"[^>]*data-confirm/.test(noTok) && noTok.includes('/team/seo/confirm'));
  const paused = rolePanel({ t, roles: roles.map((r) => (r.id === 'seo' ? { ...r, state: 'paused', pause_note: 'два прогона <пусто>' } : r)), base: '/admin/dashboard', id: 'seo' });
  assert.ok(paused.includes('/team/seo/resume') && !paused.includes('/team/seo/pause') && paused.includes('два прогона &lt;пусто&gt;'));
  // человек: токена и паузы нет, плюса нет
  const human = rolePanel({ t, roles, base: '/admin/dashboard', id: 'mail' });
  assert.ok(human.includes('токена нет') && !human.includes('/team/mail/rotate') && !human.includes('/team/mail/pause') && !human.includes('data-add'));
  // владелец: только чтение и «+ подчинённый»; расставшийся — только чтение; несуществующий — сообщение
  const owner = rolePanel({ t, roles, base: '/admin/dashboard', id: 'admin' });
  assert.ok(!owner.includes('<form') && owner.includes('вершина штата') && owner.includes('data-add'));
  const gone = rolePanel({ t, roles, base: '/admin/dashboard', id: 'old' });
  assert.ok(!gone.includes('<form') && gone.includes('наймите роль заново'));
  assert.ok(rolePanel({ t, roles, base: '/admin/dashboard', id: 'zzz' }).includes('Нет такой роли'));
});

test('найм: форма под выбранным узлом, начальник по умолчанию — выбранный; без такого — Тёма', () => {
  const html = hirePanel({ roles, base: '/admin/dashboard', boss: 'director' });
  assert.ok(html.includes('action="/admin/dashboard/hire"') && html.includes('под «director»') && html.includes('value="director" selected'));
  const sel = html.match(/<select name="reports_to">([\s\S]*?)<\/select>/)[1];
  assert.ok(!sel.includes('value="mail"') && !sel.includes('value="old"'), 'ни людей, ни расставшихся');
  assert.ok(hirePanel({ roles, base: '/admin/dashboard', boss: 'mail' }).includes('value="admin" selected'), 'под человека нельзя — предлагается Тёма');
  assert.ok(orgSection({ t: { roles }, add: 'ceo' }).includes('id="og-panel"') && orgSection({ t: { roles }, role: 'ceo' }).includes('data-mode="role"'));
  assert.ok(!orgSection({ t: { roles } }).includes('id="og-panel"'), 'без выбора панели нет');
});
