// Общий канал NAS → сайт (№170): входящие воркера go (workers/go/src/inbox.mjs), вход по ключу на Pages
// (PUT /admin/versions/<project>/<вид>, команда inbox_report) и итог редактора канала из входящих (команда tgedit).
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMessage, handleInbox, INBOX_KINDS, BODY_LIMIT } from '../workers/go/src/inbox.mjs';
import { mergeReportHistory, readReports, REPORT_KIND } from '../shared/tgedit.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const skip = sqlite ? false : 'в этой версии Node нет node:sqlite';
const { migratedEnv } = sqlite ? await import('./setup/d1.mjs') : {};

const KEY = 'k'.repeat(32);
const REPORT = { v: 1, generated_at: '2026-11-26T14:25:00Z', packages: [{ id: '576-viewer-pin', mode: 'on', at: '2026-11-26T11:46:00Z', items: [[0, 'pin_new', 'applied']] }] };

/** Pages и воркер go в одном процессе: fetch функций уходит прямо в handleInbox / versions на тестовой базе. */
async function stack() {
  const env = await migratedEnv();
  const { handleVersions } = await import('../workers/go/src/versions.mjs');
  const go = async (req) => {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[1] === 'inbox') return handleInbox(req, env, url, parts);
    if (parts[1] === 'versions') return handleVersions(req, env, url, parts);
    return new Response('{"error":"not found"}', { status: 404 });
  };
  const kv = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), put: async (k, v) => { m.set(k, v); } }; };
  const assets = { fetch: async (u) => (new URL(u).pathname === '/tgedit.json'
    ? Response.json({ version: 1, rules: {}, packages: [{ id: '576-viewer-pin', author: 'site-lead', why: 'закреп', edits: [{ post: 0, action: 'pin_new', new: 'привет' }] }] })
    : new Response('', { status: 404 })) };
  const pages = { VERSIONS_KEY: KEY, DASHBOARD_PASSWORD: 'p'.repeat(24), ADMIN_KV: kv(), GO_URL: 'https://go.test', ASSETS: assets };
  return { env, pages, go };
}

async function withGo(go, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => go(new Request(input, init));
  try { return await fn(); } finally { globalThis.fetch = real; }
}

const put = (onRequest, pages, path, body, headers = { 'X-Board-Key': KEY }) =>
  onRequest({ request: new Request(`https://daetotyoma.com/admin/versions/${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }), env: pages });

test('разбор: разрешённый вид проходит, неизвестный — 422, тело без v:1 или длиннее предела — отказ с причиной', () => {
  const okMsg = validateMessage({ host: 'nas-ds', sent_at: '2026-11-26T15:00:00+01:00', body: REPORT }, 'Minion2-NAS', REPORT_KIND);
  assert.equal(okMsg.ok, true);
  assert.deepEqual([okMsg.message.project, okMsg.message.sent_at, JSON.parse(okMsg.message.body)], ['minion2-nas', '2026-11-26T14:00:00.000Z', REPORT]);
  assert.equal(validateMessage({ body: REPORT }, 'minion2-nas', 'emoji-catalog').status, 422);
  assert.equal(validateMessage({ body: REPORT }, 'minion2-nas', 'Плохой вид').status, 400);
  assert.match(validateMessage({ body: { generated_at: 'x' } }, 'minion2-nas', REPORT_KIND).error, /body\.v/);
  assert.match(validateMessage({ body: [REPORT] }, 'minion2-nas', REPORT_KIND).error, /объект/);
  assert.equal(validateMessage({ body: { v: 1, pad: 'x'.repeat(BODY_LIMIT) } }, 'minion2-nas', REPORT_KIND).status, 413);
  assert.ok(INBOX_KINDS[REPORT_KIND], 'итог редактора канала — разрешённый вид');
});

test('вход снаружи: без ключа 401, неизвестный вид — 422 отправителю и строка в журнал воркера', { skip }, async () => {
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const { pages, go } = await stack();
  const warned = [];
  const warn = console.warn;
  console.warn = (m) => warned.push(String(m));
  try {
    await withGo(go, async () => {
      assert.equal((await put(onRequest, pages, `minion2-nas/${REPORT_KIND}`, { body: REPORT }, {})).status, 401);
      assert.equal((await put(onRequest, pages, `minion2-nas/${REPORT_KIND}`, { body: REPORT }, { 'X-Board-Key': 'wrong' })).status, 401);
      const res = await put(onRequest, pages, 'minion2-nas/emoji-catalog', { body: { v: 1 } });
      assert.equal(res.status, 422);
      assert.match((await res.json()).error, /emoji-catalog/);
    });
  } finally { console.warn = warn; }
  assert.ok(warned.some((m) => /inbox: отвергнут неизвестный вид emoji-catalog/.test(m)), warned.join('\n'));
});

test('новый вид сообщения проходит NAS → сайт строкой в INBOX_KINDS — без правки маршрутов, команд и conf', { skip }, async () => {
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const { pages, go } = await stack();
  INBOX_KINDS['emoji-catalog'] = { about: 'каталог премиум-эмодзи', history: 3 };
  try {
    await withGo(go, async () => {
      for (let n = 1; n <= 5; n++) assert.equal((await put(onRequest, pages, 'minion2-nas/emoji-catalog', { host: 'nas-ds', body: { v: 1, n } })).status, 201);
      const { run, context } = await import('../functions/_lib/commands.mjs');
      const ctx = context(pages, new Request('https://daetotyoma.com/admin/api/inbox'));
      const hist = await run('inbox', ctx, { kind: 'emoji-catalog', limit: 50 });
      assert.deepEqual(hist.data.history.map((m) => m.body.n), [5, 4, 3], 'хранится history последних, новые сверху');
      assert.equal(hist.data.history[0].host, 'nas-ds');
      const all = await run('inbox', ctx);
      assert.equal(all.data.kinds.find((k) => k.kind === 'emoji-catalog').latest.body.n, 5);
      assert.equal(all.data.kinds.find((k) => k.kind === REPORT_KIND).latest, null);
    });
  } finally { delete INBOX_KINDS['emoji-catalog']; }
});

test('tgedit: итог из входящих убирает выполненный пакет из фида, как раньше итог из отчётов версий', { skip }, async () => {
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const { pages, go } = await stack();
  await withGo(go, async () => {
    const { run, context } = await import('../functions/_lib/commands.mjs');
    const ctx = context(pages, new Request('https://daetotyoma.com/admin/api/tgedit'));
    assert.equal((await run('tgedit', ctx)).data.feed.packages.length, 1, 'итога ещё нет — пакет в фиде');
    assert.equal((await put(onRequest, pages, `minion2-nas/${REPORT_KIND}`, { body: REPORT })).status, 201);
    const t = (await run('tgedit', ctx)).data;
    assert.equal(t.feed.packages.length, 0);
    assert.deepEqual(t.archive.map((a) => [a.package, a.action]), [['576-viewer-pin', 'pin_new']]);
    assert.ok(t.reported_at);
  });
});

test('две истории итога сливаются по времени: свежий итог из любого канала главнее', () => {
  const older = { reported_at: '2026-11-26T10:00:00Z', details: { v: 1, packages: [{ id: '1-a', mode: 'dry', items: [] }] } };
  const newer = { received_at: '2026-11-26T12:00:00Z', body: { v: 1, packages: [{ id: '1-a', mode: 'on', items: [] }] } };
  const merged = mergeReportHistory([older], [newer]);
  assert.deepEqual(merged.map((r) => r.reported_at), ['2026-11-26T12:00:00Z', '2026-11-26T10:00:00Z']);
  assert.equal(readReports(merged).packages.get('1-a').mode, 'on');
  assert.equal(readReports(mergeReportHistory([], [])).reported_at, null);
});

test('tgedit: воркер без /api/inbox (окно между деплоями) не роняет команду — итог берётся из отчётов версий', { skip }, async () => {
  const { pages, go } = await stack();
  const noInbox = async (req) => (new URL(req.url).pathname.startsWith('/api/inbox') ? new Response('{"error":"not found"}', { status: 404 }) : go(req));
  await withGo(noInbox, async () => {
    const { run, context } = await import('../functions/_lib/commands.mjs');
    const t = await run('tgedit', context(pages, new Request('https://daetotyoma.com/admin/api/tgedit')));
    assert.equal(t.ok, true, t.error);
    assert.equal(t.data.feed.packages.length, 1);
  });
});
