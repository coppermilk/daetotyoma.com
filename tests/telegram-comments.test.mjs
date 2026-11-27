// Комментарии под постами канала (№213, часть Б): публичная страница t.me/s/ счёта комментариев не показывает, его видит юзербот
// minion2 (Telethon: replies у поста) и шлёт файлом outbox/tg-comments.json во входящие (вид tg-comments); команда telegram
// кладёт число в comments каждого поста. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMessage, INBOX_KINDS } from '../workers/go/src/inbox.mjs';
import { command } from '../functions/_lib/commands.mjs';

const BODY = { v: 1, generated_at: '2026-11-27T09:00:00Z', discussion: true, posts: { 1175: 2, 1170: 0 } };
const FEED = { channel: 'da_eto_tyoma', subscribers: 287, posts: [{ id: 1175, links: [] }, { id: 1170, links: [] }, { id: 900, links: [] }] };

test('вход tg-comments: ключ машины, в базу — только discussion и счёт по постам; мусор в счёте — 400 с причиной', () => {
  assert.equal(INBOX_KINDS['tg-comments'].sender, undefined, 'пишет NAS ключом машины');
  const ok = validateMessage({ body: { ...BODY, extra: 'x' } }, 'minion2-nas', 'tg-comments');
  assert.equal(ok.ok, true);
  assert.deepEqual(JSON.parse(ok.message.body), { v: 1, generated_at: '2026-11-27T09:00:00.000Z', discussion: true, posts: { 1175: 2, 1170: 0 } });
  for (const posts of [{ 1175: -1 }, { 1175: 1.5 }, { abc: 1 }, { 1175: '2' }, { 1175: 1e300 }, []]) {
    const r = validateMessage({ body: { ...BODY, posts } }, 'minion2-nas', 'tg-comments');
    assert.equal(r.status, 400, JSON.stringify(posts));
    assert.match(r.error, /posts/);
  }
  assert.match(validateMessage({ body: { ...BODY, discussion: 'yes' } }, 'minion2-nas', 'tg-comments').error, /discussion/);
  assert.equal(validateMessage({ body: BODY }, 'ifttt', 'tg-comments', 'ifttt').status, 422, 'ключом IFTTT вид не пишется');
});

const ctx = (inbox) => ({
  callSocial: async () => ({ ok: true, status: 200, data: structuredClone(FEED) }),
  callGo: async (path) => { assert.equal(path, '/api/inbox/tg-comments?limit=1'); return inbox; },
});

test('telegram: comments у поста — из последнего tg-comments; пост вне счёта — null; откуда и когда счёт последний раз менялся — в comments_source', async () => {
  const inbox = { ok: true, status: 200, data: { kind: 'tg-comments', history: [{ body: BODY, received_at: '2026-11-27T09:05:00.000Z', project: 'minion2-nas' }] } };
  const r = await command('telegram').run(ctx(inbox), {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.posts.map((p) => p.comments), [2, 0, null]);
  assert.equal(r.data.totals.comments, 2);
  assert.deepEqual(r.data.comments_source, { discussion: true, changed_at: '2026-11-27T09:00:00Z', received_at: '2026-11-27T09:05:00.000Z', posts: 2, note: null });
});

test('telegram: нет чата обсуждения — у постов null и причина словами', async () => {
  const body = { ...BODY, discussion: false, posts: {} };
  const r = await command('telegram').run(ctx({ ok: true, status: 200, data: { history: [{ body, received_at: '2026-11-27T09:05:00.000Z' }] } }), {});
  assert.deepEqual(r.data.posts.map((p) => p.comments), [null, null, null]);
  assert.match(r.data.comments_source.note, /обсуждения/);
});

test('telegram: счёт ещё не приходил или входящие недоступны — посты всё равно отдаются, comments null, причина в note', async () => {
  const none = await command('telegram').run(ctx({ ok: true, status: 200, data: { history: [] } }), {});
  assert.equal(none.ok, true);
  assert.deepEqual(none.data.posts.map((p) => p.comments), [null, null, null]);
  assert.match(none.data.comments_source.note, /ещё не приходил/);
  const down = await command('telegram').run(ctx({ ok: false, status: 503, data: null }), {});
  assert.equal(down.ok, true);
  assert.equal(down.data.totals.comments, null);
  assert.match(down.data.comments_source.note, /недоступн/);
});
