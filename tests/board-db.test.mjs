// Доска на настоящем SQLite (D1 — тоже SQLite): схема с поздними колонками, список, фильтр по тегу и архив
// (workers/go/src/board.mjs). База — в памяти, через node:sqlite; если его нет в этой версии Node, тесты пропускаются. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_SCHEMA, BOARD_EXTRA, createNote, listNotes, thread, archive } from '../workers/go/src/board.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const skip = sqlite ? false : 'в этой версии Node нет node:sqlite';

/** D1 понарошку поверх node:sqlite: prepare().bind().first() | all() | run() и batch(). */
function d1() {
  const db = new sqlite.DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; },
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); } };
}
/** Та же последовательность, что ensureSchema воркера: таблицы, потом ALTER на каждую позднюю колонку (повтор молча пропускается). */
async function freshEnv() {
  const env = { DB: d1() };
  await env.DB.batch(BOARD_SCHEMA.map((s) => env.DB.prepare(s)));
  for (let pass = 0; pass < 2; pass++) for (const col of BOARD_EXTRA) await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`).run().catch(() => {});
  return env;
}
const AGENT = { ip: '', ua: '', country: null, voter: 'agent:маркетолог' };
const DIRECTOR = { ip: '', ua: '', country: null, voter: 'agent:директор' };
const post = async (env, fields) => (await createNote(env, { board: 'admin', author: 'маркетолог', ...fields }, AGENT)).body.note;
const ids = async (env, params) => (await listNotes(env, new URLSearchParams({ board: 'admin', ...params }))).notes.map((n) => n.id).sort((a, b) => a - b);

test('схема: поздние колонки архива добавляются к старой таблице, повторный ALTER не мешает', { skip }, async () => {
  const env = await freshEnv();
  const cols = (await env.DB.prepare('PRAGMA table_info(board_notes)').all()).results.map((c) => c.name);
  for (const c of ['archived_at', 'archived_by', 'archive_note']) assert.ok(cols.includes(c), c);
});

test('список: фильтр по целому тегу на настоящем SQL', { skip }, async () => {
  const env = await freshEnv();
  const a = await post(env, { text: 'ссылки в профиле', kind: 'task', tags: 'seo, рост' });
  const b = await post(env, { text: 'другая задача', kind: 'task', tags: 'seo2' });
  const c = await post(env, { text: 'для Тёмы', kind: 'task', tags: 'для_тёмы' });
  await post(env, { text: 'похожий тег', kind: 'task', tags: 'дляхтёмы' });
  assert.deepEqual(await ids(env, { tag: 'seo' }), [a.id]);
  assert.deepEqual(await ids(env, { tag: 'SEO2' }), [b.id]);
  assert.deepEqual(await ids(env, { tag: 'для_тёмы' }), [c.id], '«_» в теге — буква, а не маска');
});

test('архив: с причиной уходит из списка, тред открыт, обратно возвращается', { skip }, async () => {
  const env = await freshEnv();
  const old = await post(env, { text: 'старая формулировка задачи', kind: 'task' });
  const fresh = await post(env, { text: 'новая формулировка задачи', kind: 'task' });
  const reply = await post(env, { text: 'отчёт по старой задаче', kind: 'report', parent: old.id });
  assert.deepEqual([old.archived, old.archive_note], [false, null]);

  assert.equal((await archive(env, old.id, { board: 'admin' }, DIRECTOR)).status, 400, 'без причины в архив нельзя');
  assert.equal((await archive(env, reply.id, { reason: 'дубль', board: 'admin' }, DIRECTOR)).status, 400, 'ответ отдельно не архивируется');
  assert.equal((await archive(env, old.id, { reason: 'сделано', board: 'public' }, DIRECTOR)).status, 404, 'с чужой доски заметку не тронуть');
  assert.equal((await archive(env, 9999, { reason: 'сделано' }, DIRECTOR)).status, 404);

  const done = await archive(env, old.id, { reason: `  заменена → #${fresh.id}  `, board: 'admin' }, DIRECTOR);
  assert.equal(done.status, 200);
  assert.deepEqual([done.body.note.archived, done.body.note.archive_note, done.body.note.archived_by], [true, `заменена → #${fresh.id}`, 'директор']);
  assert.ok(done.body.note.archived_at);

  assert.deepEqual(await ids(env, {}), [fresh.id], 'по умолчанию архива в списке нет');
  assert.deepEqual(await ids(env, { kind: 'task', status: 'open' }), [fresh.id], 'и в списке открытых задач тоже');
  assert.deepEqual(await ids(env, { archived: '1' }), [old.id], 'archived=1 — только архив');
  assert.deepEqual(await ids(env, { archived: 'all' }), [old.id, fresh.id], 'archived=all — всё вместе');
  const t = await thread(env, old.id, new URLSearchParams({ board: 'admin' }));
  assert.deepEqual([t.note.archived, t.replies.length], [true, 1], 'тред архивной заметки открывается с ответами');
  assert.deepEqual((await listNotes(env, new URLSearchParams({ board: 'admin', parent: String(old.id) }))).notes.map((n) => n.id), [reply.id], 'ответы архивной заметки читаются');

  const back = await archive(env, old.id, { archived: false, board: 'admin' }, DIRECTOR);
  assert.deepEqual([back.body.note.archived, back.body.note.archive_note, back.body.note.archived_by, back.body.note.archived_at], [false, null, null, null]);
  assert.deepEqual(await ids(env, {}), [old.id, fresh.id]);
});
