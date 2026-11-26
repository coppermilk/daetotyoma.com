// Страница треда (просьба Тёмы 26.11.2026: «читать очень неудобно, нужно навести порядок»): аватарка автора, абзацы и подписи полей,
// правка плана под раскрывашкой, подзадача свёрнутой строкой, «Ход треда», кнопки словами. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardHtml } from '../functions/_lib/board.mjs';
import { roleColor } from '../functions/_lib/kanban.mjs';

const ROLES = [
  { id: 'admin', name: 'Тёма', kind: 'owner', state: 'active' },
  { id: 'director', name: 'директор', kind: 'lead', state: 'active' },
  { id: 'marketer', name: 'маркетолог', kind: 'worker', state: 'active' },
];
const ROOT = { id: 5, board: 'admin', kind: 'task', status: 'doing', parent_id: null, author: 'директор', role: 'director', human: false, assignee: 'marketer', due: '2026-11-30', level: null, expect: 'пост вышел', metric: null, estimate: null, returns: 0, score: 0, created_at: '2026-11-23T10:00:00Z', text: 'ЧТО: выложить пост\nЗАЧЕМ: охват <b>x</b>\n\nВторой абзац, ПРИМЕЧАНИЕ: не метка\nГОТОВО, КОГДА: вышел', tags: [] };
const reply = (id, o = {}) => ({ ...ROOT, id, kind: 'note', status: null, parent_id: 5, assignee: null, expect: null, due: null, author: 'маркетолог', role: 'marketer', created_at: `2026-11-23T1${id % 10}:00:00Z`, text: `ответ номер ${id}\nвторая строка`, ...o });
const page = (replies = [], extra = {}) => boardHtml({ thread: { note: ROOT, replies, refs: {} }, roles: ROLES, canArchive: true, today: '2026-11-23', ...extra });

test('аватарка автора: цвет роли, человек без роли — цвет Тёмы, неизвестный — серый; первая буква подписи', () => {
  const html = page([reply(50, { role: 'director', author: 'директор' }), reply(51, { role: null, human: true, author: 'админ' }), reply(52, { role: null, human: false, author: 'письмо' })]);
  assert.ok(html.includes(`<span class="note-av" style="--c:${roleColor('director')}" aria-hidden="true">Д</span>`), 'у роли — её цвет и буква');
  assert.ok(html.includes(`<span class="note-av" style="--c:${roleColor('admin')}" aria-hidden="true">А</span>`), 'человек без роли — цвет Тёмы');
  assert.ok(html.includes('<span class="note-av" style="--c:#8b949e" aria-hidden="true">П</span>'), 'без роли и не человек — серый');
});

test('текст: абзацы по пустым строкам, подписи полей («ЧТО:», «ГОТОВО, КОГДА:») выделены, чужая разметка экранирована', () => {
  const html = page();
  assert.ok(html.includes('<p class="note-text"><b class="fld">ЧТО:</b> выложить пост<br><b class="fld">ЗАЧЕМ:</b> охват &lt;b&gt;x&lt;/b&gt;</p>'), 'первый абзац — строки через <br>, подписи полей жирным');
  assert.ok(html.includes('<p class="note-text">Второй абзац, ПРИМЕЧАНИЕ: не метка<br><b class="fld">ГОТОВО, КОГДА:</b> вышел</p>'), 'подпись — только в начале строки; второй абзац — отдельный <p>');
  const table = boardHtml({ thread: { note: { ...ROOT, text: 'Итоги\n\n| а | б |\n|---|---|\n| 1 | 2 |\n\nконец' }, replies: [] }, roles: ROLES });
  assert.ok(table.includes('<div class="note-text"><div class="scroll"><table class="md">') && table.includes('<p class="note-text">конец</p>'), 'таблица — блоком, абзацы вокруг — как раньше');
});

test('правка плана и архива — под раскрывашкой, «вернуть из архива» — на виду, у ответов формы нет', () => {
  const html = page([reply(50)]);
  const edit = html.match(/<details class="note-edit">.*?<\/details>/s)?.[0] || '';
  assert.ok(edit.includes('action="/admin/dashboard/5/plan"') && edit.includes('action="/admin/dashboard/5/archive"') && edit.includes('<summary>Править: кому, срок, план, архив</summary>'), 'план и архив внутри раскрывашки');
  assert.equal(html.split('class="note-edit"').length - 1, 1, 'раскрывашка одна — у самой задачи');
  const arch = boardHtml({ thread: { note: { ...ROOT, status: 'open', archived: true, archive_note: 'не нужна', archived_by: 'админ' }, replies: [] }, canArchive: true, roles: ROLES });
  assert.ok(arch.includes('action="/admin/dashboard/5/unarchive"') && !arch.includes('class="note-edit"'), 'у архивной — «вернуть из архива» без раскрывашки');
  assert.ok(!boardHtml({ thread: { note: ROOT, replies: [] }, canArchive: false, roles: ROLES }).includes('/archive"'), 'без права архива формы нет, правка плана остаётся');
});

test('кнопки перехода — словами действия, статус — в подсказке', () => {
  const html = page();
  for (const [to, label] of [['open', 'Вернуть в бэклог'], ['done', 'Готово — на проверку'], ['rejected', 'Отклонить']]) assert.ok(html.includes(`action="/admin/dashboard/5/status/${to}"><button type="submit" class="light" title="Статус станет «`) && html.includes(`>${label}</button>`), label);
  assert.ok(!html.includes('→ открыта') && !html.includes('→ в работе'), 'стрелок с названием статуса нет');
});

test('подзадача в треде — свёрнутой карточкой: заголовок и факты, текст по нажатию; ответ — обычной', () => {
  const sub = { ...ROOT, id: 60, task_no: 9, parent_id: 5, status: 'approved', author: 'директор', text: 'ЧТО: сделать блок на /collabs/\nЗАЧЕМ: письма' };
  const html = page([sub, reply(61)]);
  const card = html.match(/<article class="card note st-approved" id="n60">.*?<\/article>/s)?.[0] || '';
  assert.ok(card.includes('<div class="note-title">сделать блок на /collabs/</div>') && card.includes('<details class="note-more"><summary>текст и план задачи</summary>'), 'заголовок виден, текст свёрнут');
  assert.ok(card.includes('<b class="fld">ЗАЧЕМ:</b> письма'), 'текст внутри раскрывашки на месте');
  const rep = html.match(/<article class="card note reply" id="r61">.*?<\/article>/s)?.[0] || '';
  assert.ok(rep && !rep.includes('note-more') && rep.includes('ответ номер 61'), 'ответ не сворачивается');
});

test('«Ход треда»: от четырёх сообщений, строка на сообщение со ссылкой; короткий тред — без него; к форме — «ответить ↓»', () => {
  const four = [reply(50), reply(51, { kind: 'report' }), { ...ROOT, id: 60, task_no: 9, parent_id: 5, text: 'ЧТО: подзадача' }, reply(52)];
  const html = page(four);
  const outline = html.match(/<details class="outline" open>.*?<\/details>/s)?.[0] || '';
  assert.ok(outline.includes('<summary>Ход треда: 4 сообщения</summary>') && outline.includes('href="#r50"') && outline.includes('href="#r51"') && outline.includes('href="#n60"') && outline.includes('href="#r52"'), 'ссылки на ответы и на подзадачу');
  assert.ok(outline.includes('<b>маркетолог</b> · отчёт') && outline.includes('№9 задача') && outline.includes('ответ номер 50'), 'кто, вид и начало текста');
  assert.ok(outline.includes('href="#r52">к последнему ↓</a>') && outline.includes('href="#reply">ответить ↓</a>'), 'к последнему и к форме');
  assert.ok(html.includes('class="card write" id="reply"') && html.includes('<a href="#reply">ответить ↓</a>'), 'у формы якорь, под заголовком — ссылка на неё');
  assert.ok(!page([reply(50), reply(51), reply(52)]).includes('class="outline"'), 'у трёх сообщений оглавления нет');
  assert.ok(!page().includes('class="outline"') && !page().includes('<h2>'), 'у задачи без ответов — тоже');
});

test('шапка: первая строка — кто и когда, вторая — факты (кому, срок, возвраты, теги, сделал, решил); счёт без значения — 0', () => {
  const html = boardHtml({ thread: { note: { ...ROOT, score: undefined, returns: 2, tags: ['seo'], done_by: 'маркетолог', approved_by: 'директор' }, replies: [] }, roles: ROLES, today: '2026-11-23' });
  assert.ok(html.includes('<span class="muted note-facts">кому → маркетолог · срок 2026-11-30 · <span class="down">возвратов 2</span> · <span class="chip">#seo</span> · сделал маркетолог · решил директор</span>'), 'факты — отдельной строкой');
  assert.ok(html.includes('<b class="score">0</b>') && !html.includes('undefined'), 'нет счёта — нуль, а не «undefined»');
  assert.ok(html.includes('<div class="thread">') && html.includes('<div class="note-foot">'), 'колонка треда и подвал карточки с голосами');
});
