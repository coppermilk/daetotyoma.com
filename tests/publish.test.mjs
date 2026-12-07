// «Публикации» → «Очередь» (functions/_lib/publish.mjs): одна модель «скетч × сеть × время × статус» для четырёх прежних
// «автопостингов», недельный календарь со слотами, время по Вене (этап 4 плана рефакторинга). Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publications, countByStatus, weekModel, weekHtml, listHtml, formHtml, queueView, parseVienna, viennaMs, nextSlot, todayAt, publishAt, ownCaptions, STATUSES, STATUS_ORDER, SLOTS, PUBLISHED_SHOWN } from '../functions/_lib/publish.mjs';
import { withAdmin } from './admin-routes.test.mjs';

const NOW = Date.parse('2026-12-01T18:08:00Z'); // вторник, 19:08 по Вене
const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };

test('время по Вене: ДД.ММ.ГГГГ ЧЧ:ММ разбирается с учётом зимнего и летнего времени; мусор — null', () => {
  assert.equal(parseVienna('03.12.2026 17:00'), '2026-12-03T16:00:00.000Z', 'зима: UTC+1');
  assert.equal(parseVienna('3.7.2026, 9:05'), '2026-07-03T07:05:00.000Z', 'лето: UTC+2');
  assert.equal(new Date(viennaMs(2026, 3, 29, 12)).toISOString(), '2026-03-29T10:00:00.000Z', 'день перехода на летнее время');
  for (const bad of ['', '12/02/2026 05:00 PM', '31.02.2026 10:00', '03.12.2026', '03.12.2026 25:00', '2026-12-03T17:00']) assert.equal(parseVienna(bad), null, bad);
});

test('слоты: ближайший — понедельник или четверг 17:00, идущий слот тоже (как при подхвате с Диска); «сегодня в 17:00» после 17 — завтра', () => {
  assert.deepEqual(SLOTS.days, [1, 4]);
  assert.equal(nextSlot(NOW), '2026-12-03T16:00:00.000Z', 'вторник вечером → четверг 17:00');
  assert.equal(nextSlot(Date.parse('2026-12-03T16:00:00Z')), '2026-12-03T16:00:00.000Z', 'ровно в слот — он идёт');
  assert.equal(nextSlot(Date.parse('2026-12-03T18:00:00Z')), '2026-12-07T16:00:00.000Z', 'слот кончился — следующий');
  assert.equal(nextSlot(Date.parse('2026-12-03T10:00:00Z')), '2026-12-03T16:00:00.000Z', 'утром в четверг — сегодня');
  assert.deepEqual(todayAt(NOW), { iso: '2026-12-02T16:00:00.000Z', label: 'завтра в 17:00' });
  assert.deepEqual(todayAt(Date.parse('2026-12-01T09:00:00Z')), { iso: '2026-12-01T16:00:00.000Z', label: 'сегодня в 17:00' });
  assert.equal(publishAt(form({ when: 'slot' }), NOW), '2026-12-03T16:00:00.000Z');
  assert.equal(publishAt(form({ when: 'today' }), NOW), '2026-12-02T16:00:00.000Z');
  assert.equal(publishAt(form({ when: 'custom', at_text: '10.12.2026 18:30' }), NOW), '2026-12-10T17:30:00.000Z');
  assert.equal(publishAt(form({ when: 'custom', at_text: 'завтра' }), NOW), '', 'не разобралось — пусто: воркер ответит, что время нужно');
  assert.equal(publishAt(form({ at_iso: '2026-12-04T16:00:00.000Z' }), NOW), '2026-12-04T16:00:00.000Z', 'прежнее поле формы — как было');
  assert.deepEqual(ownCaptions(form({ caption_x: ' коротко ', caption_youtube: '', caption_myspace: 'нет такой' })), { x: 'коротко' });
});

const SOURCES = {
  autopost: { publishing: false, items: [
    { id: 'a1', status: 'error', name: 'snape.mp4', error: 'Файл больше <b>1 ГБ</b>', at: '2026-12-03T16:00:00Z', networks: ['youtube'] },
    { id: 'a2', status: 'ready', name: 'hogwarts.mp4', at: '2026-12-03T16:00:00Z', networks: ['youtube', 'tiktok'], caption: 'подпись', captions: { youtube: 'своя' } },
    { id: 'a3', status: 'copying', name: 'draco.mp4', at: '2026-12-07T16:00:00Z', networks: ['tiktok'] },
    { id: 'a4', status: 'cancelled', name: 'old.mp4', at: '2026-11-01T16:00:00Z', updated_at: '2026-11-01T10:00:00Z', networks: ['x'] },
  ] },
  drafts: { drafts: [{ id: 'd1', rev: 'abc12345', title: 'Пиджак', text: '<a href="https://x">Новый</a>', plain: 'Новый <скетч>', status: 'pending', at: '2026-12-01T16:54:37Z' }],
    decided: [{ id: 'd2', title: 'Согласован', plain: 't', status: 'yes', by: 'админ', at: '2026-12-01T10:00:00Z' }, { id: 'd0', title: 'Вышел', status: 'published', posts: [1150], at: '2026-11-24T10:00:00Z', published_at: '2026-11-24T17:00:00Z' }, { id: 'dx', title: 'Отклонён', status: 'no', reason: 'длинно', at: '2026-11-30T10:00:00Z' }, { id: 'ds', title: 'Застрял', status: 'stuck', by: 'audience-head', at: '2026-11-29T10:00:00Z' }] },
  autocomment: { networks: {
    youtube: { connected: true, enabled: true, can_comment: true, commented: 1, used: { 1: '2026-11-26T21:01:49Z' }, preview: { action: 'skip', reason: 'уже был комментарий 2026-11-26T21:01:49.127Z (один на ролик)', video: { url: 'https://www.youtube.com/shorts/x' } } },
    instagram: { connected: true, enabled: true, can_comment: false, commented: 0, used: {} },
    tiktok: { connected: true, enabled: false, can_comment: true },
  } },
  tgedit: { feed: { packages: [{ package: '990-fix' }] }, skipped: [{ package: '475-cleanup', at: '2026-11-26T11:46:22Z', post: 1086, action: 'edit', status: 'skipped', reason: 'formatting' }, { package: 'old', at: '2026-10-01T10:00:00Z', post: 1, action: 'edit', status: 'skipped', reason: 'x' }],
    archive: [{ package: '475-cleanup', at: '2026-11-26T11:46:22Z', post: 1142, action: 'delete', status: 'applied' }, { package: '1175-v3', at: '2026-11-27T12:24:00Z', post: 1175, action: 'edit', status: 'applied' }] },
};

test('одна модель для четырёх каналов: статусы одни, сначала то, что требует действия; старое и снятое не шумят', () => {
  const rows = publications({ ...SOURCES, now: NOW });
  assert.deepEqual(Object.keys(STATUSES), ['approval', 'error', 'queued', 'draft', 'published', 'closed']);
  assert.ok(rows.every((r) => STATUSES[r.status] && r.channel && r.title && Array.isArray(r.networks)), 'у каждой строки канал, название, сети и статус из общего набора');
  const by = (s) => rows.filter((r) => r.status === s).map((r) => r.id);
  assert.deepEqual(by('approval'), ['telegram:d1']);
  assert.deepEqual(by('error').sort(), ['comment:instagram', 'edit:error', 'telegram:ds', 'video:a1'], 'согласованный пост, которого нет в канале, — ошибка, а не тихая очередь');
  assert.equal(rows.find((r) => r.id === 'telegram:d1').text, 'Новый <скетч>', 'согласующий видит текст глазами читателя, без разметки');
  assert.deepEqual(rows.find((r) => r.id === 'telegram:d1').actions, [['approve', 'd1', 'abc12345']]);
  assert.deepEqual(by('queued').sort(), ['edit:queued', 'telegram:d2', 'video:a2', 'video:a3'], 'согласованный пост ждёт выхода');
  assert.deepEqual(by('draft'), ['comment:tiktok']);
  assert.deepEqual(by('published').sort(), ['comment:youtube', 'edit:published', 'telegram:d0']);
  assert.deepEqual(by('closed'), ['telegram:dx'], 'снятое больше двух недель назад в список не попадает');
  assert.deepEqual(rows.map((r) => STATUS_ORDER.indexOf(r.status)).filter((i) => i >= 0), [...rows.map((r) => STATUS_ORDER.indexOf(r.status)).filter((i) => i >= 0)].sort((a, b) => a - b), 'порядок статусов');
  assert.equal(rows.find((r) => r.id === 'video:a1').note, 'Файл больше 1 ГБ', 'причина ошибки — без чужой разметки');
  assert.match(rows.find((r) => r.id === 'edit:error').title, /пропущено — 1/, 'правки канала — строкой на статус; старше двух недель не считаются');
  assert.match(rows.find((r) => r.id === 'edit:published').title, /выполнено — 2/);
  assert.deepEqual(countByStatus(rows), { approval: 1, error: 4, queued: 4, draft: 1, published: 3 });
  assert.deepEqual(publications({}), [], 'источники не ответили — пустой список, а не падение');
});

test('неделя: с понедельника, слоты понедельника и четверга, публикации — по дням Вены; соседние недели — ссылками', () => {
  const rows = publications({ ...SOURCES, now: NOW });
  const w = weekModel(rows, { now: NOW });
  assert.deepEqual([w.monday, w.prev, w.next, w.current], ['2026-11-30', '2026-11-23', '2026-12-07', '2026-11-30']);
  assert.deepEqual(w.days.map((d) => d.label), ['пн 30.11', 'вт 01.12', 'ср 02.12', 'чт 03.12', 'пт 04.12', 'сб 05.12', 'вс 06.12']);
  assert.deepEqual(w.days.filter((d) => d.slot).map((d) => d.day), ['2026-11-30', '2026-12-03']);
  assert.deepEqual(w.days.map((d) => d.items.length), [0, 2, 0, 2, 0, 0, 0], 'два поста юзербота — во вторник (день, когда пришли), два ролика — в четверг; снятое в календарь не идёт');
  assert.ok(w.days[1].today && w.days[0].past && !w.days[3].past);
  assert.equal(weekModel(rows, { now: NOW, from: '2026-12-09' }).monday, '2026-12-07');
  assert.equal(weekModel(rows, { now: NOW, from: '<script>' }).monday, '2026-11-30', 'чужое значение недели — текущая неделя');
  const html = weekHtml(w, '/admin/publish/queue/');
  assert.ok(html.includes('слот 17:00–19:00') && html.includes('href="/admin/publish/queue/?week=2026-12-07#week"') && html.includes('слот свободен') === false);
  assert.ok(weekHtml(weekModel([], { now: NOW }), '/x/').includes('слот свободен'), 'будущий слот без публикаций назван свободным');
});

test('список и форма: действия по статусу, текст экранирован, сети — из справочника, неподключённую выбрать нельзя', () => {
  const rows = publications({ ...SOURCES, now: NOW });
  const html = listHtml(rows.filter((r) => r.status !== 'closed'), { connections: { instagram: { login_url: 'https://social.test/login/instagram' } } });
  assert.ok(html.includes('action="/admin/publish/approve"') && html.includes('name="verdict" value="yes"') && html.includes('name="reason" required'), 'согласование: одобрить или отклонить с причиной');
  assert.ok(html.includes('action="/admin/autopost/cancel"') && html.includes('>Повторить</a>') && html.includes('>Снять</button>'), 'ошибка предлагает «повторить» или «снять»');
  assert.ok(html.includes('href="https://social.test/login/instagram">Подключить</a>'));
  assert.ok(html.includes('Новый &lt;скетч&gt;') && !html.includes('<скетч>'));
  assert.ok(html.includes('подпись · своя для: YouTube'));
  const many = Array.from({ length: PUBLISHED_SHOWN + 3 }, (_, i) => ({ id: `p${i}`, channel: 'telegram', title: `пост ${i}`, networks: ['telegram'], at: '2026-11-30T10:00:00Z', status: 'published' }));
  assert.ok(listHtml(many).includes('<summary>ещё 3</summary>') && !listHtml(many, { full: true }).includes('<summary>ещё'), 'опубликованное свёрнуто, пока статус не выбран фильтром');
  const conn = { tiktok: { connected: true }, youtube: { connected: true }, instagram: { connected: false, login_url: 'https://social.test/login/instagram' } };
  const f = formHtml({ q: { storage: true, picker: { configured: true, key: 'k' } }, conn, now: NOW });
  assert.ok(/name="networks" value="tiktok"> /.test(f) && /name="networks" value="instagram" disabled>/.test(f) && /name="networks" value="x" disabled>/.test(f), 'подключённые активны, остальные серые');
  assert.ok(f.includes('href="https://social.test/login/instagram">подключить</a>'));
  assert.ok(f.includes('name="caption_tiktok"') && f.includes('maxlength="2200"') && !f.includes('name="caption_instagram"'), 'своя подпись — только подключённым сетям, с пределом сети');
  assert.ok(f.includes('value="slot" checked') && f.includes('чт 03.12.2026 17:00') && f.includes('завтра в 17:00') && f.includes('name="at_text"'));
  assert.ok(/name="trial" value="1" disabled>/.test(f), 'место под пробный режим: выключен');
  assert.ok(f.includes('data-guard'), 'уход с несохранённой формой спрашивает');
});

test('страница: каналы в одном списке, фильтр по статусу, источник не ответил — сказано; запись — формами', async () => {
  const html = queueView({ q: SOURCES.autopost, drafts: SOURCES.drafts, autocomment: SOURCES.autocomment, tgedit: SOURCES.tgedit, connections: { rows: [] }, errors: ['автокомментарий: не успел ответить'], now: NOW });
  for (const word of ['ролик в сети', 'пост в Telegram', 'автокомментарий', 'правка канала']) assert.ok(html.includes(word), word);
  assert.ok(html.includes('автокомментарий: не успел ответить') && html.includes('Повторить'));
  assert.ok(html.includes('?status=error') && html.includes('Публикация роликов в сети выключена'));
  const only = queueView({ q: SOURCES.autopost, drafts: SOURCES.drafts, status: 'approval', now: NOW });
  assert.ok(only.includes('Пиджак') && !only.includes('hogwarts.mp4</b>'), 'фильтр оставляет один статус');
  await withAdmin(async ({ hit, calls }) => {
    const page = await hit('/admin/publish/queue/?week=2026-12-07');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /apis\.google\.com/);
    const approve = await hit('/admin/publish/approve', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'id=d1&rev=abc12345&verdict=yes' });
    assert.equal(approve.status, 303);
    assert.ok(approve.headers.get('location').startsWith('/admin/publish/queue/?msg='));
    assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/api/tg-posts' && JSON.parse(c.body || '{}').rev === 'abc12345'), 'решение и rev ушли воркеру командой post_approve');
    const add = await hit('/admin/autopost', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'file_id=1AbCdEfGhIjKlMnOp&access_token=t&networks=youtube&when=slot&caption_youtube=x' });
    assert.equal(add.status, 303, 'постановка в очередь — на прежнем адресе формы, без редиректа на другой путь');
    assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/autopost/add'));
  });
});
