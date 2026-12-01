// Согласование автопоста без доски (№404): черновики юзербота minion2 приходят во входящие (вид post-drafts), решает
// audience-head или Тёма командой post_approve, юзербот читает «да» из публичного /post-approvals.json.
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMessage, handleInbox, DRAFTS_MAX, DRAFT_TEXT_LIMIT } from '../workers/go/src/inbox.mjs';
import { handlePostReviews, POST_APPROVERS } from '../workers/go/src/postreview.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const skip = sqlite ? false : 'в этой версии Node нет node:sqlite';
const { migratedEnv } = sqlite ? await import('./setup/d1.mjs') : {};

const KEY = 'k'.repeat(32);
// текст поста ровно как у юзербота: переносы, отступы и хвостовые пробелы — часть согласованного текста
const TEXT = 'Новый скетч: «Кот и пылесос»  \n\n▶️ TikTok · YouTube\n';
const DRAFT = { id: '5012-1764600000', title: 'Кот и пылесос', text: TEXT, links: { tiktok: 'https://www.tiktok.com/@da_eto_tyoma/video/1', youtube: 'https://youtu.be/abc' }, thumb: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' };
const OTHER = { id: '5020-1764600100', title: 'Второй', text: 'Второй пост', links: {} };
const file = (drafts, published = []) => ({ v: 1, generated_at: '2026-12-01T17:00:00Z', drafts, published });

async function stack() {
  const env = await migratedEnv();
  const go = async (req) => {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[1] === 'inbox') return handleInbox(req, env, url, parts);
    if (parts[1] === 'post-reviews') return handlePostReviews(req, env);
    return new Response('{"error":"not found"}', { status: 404 });
  };
  const kv = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), put: async (k, v) => { m.set(k, v); } }; };
  const pages = { VERSIONS_KEY: KEY, DASHBOARD_PASSWORD: 'p'.repeat(24), ADMIN_KV: kv(), GO_URL: 'https://go.test', ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  return { env, pages, go };
}

async function withGo(go, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => go(new Request(input, init));
  try { return await fn(); } finally { globalThis.fetch = real; }
}

/** Как шлёт nas-update: PUT /admin/versions/<project>/<вид> с ключом машины. */
async function send(pages, body) {
  const { onRequest } = await import('../functions/admin/[[path]].js');
  const r = await onRequest({ request: new Request('https://daetotyoma.com/admin/versions/minion2-nas/post-drafts', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Board-Key': KEY }, body: JSON.stringify({ host: 'nas', body }) }), env: pages });
  assert.equal(r.status, 201, await r.clone().text());
}

const as = async (pages, role) => {
  const { context } = await import('../functions/_lib/commands.mjs');
  return context(pages, new Request('https://daetotyoma.com/mcp'), { actor: 'mcp', role: { id: role, name: role, kind: role === 'admin' ? 'owner' : 'lead' } });
};
const run = async (...a) => (await import('../functions/_lib/commands.mjs')).run(...a);
const feed = async (pages) => {
  const { onRequestGet } = await import('../functions/post-approvals.json.js');
  const r = await onRequestGet({ request: new Request('https://daetotyoma.com/post-approvals.json'), env: pages });
  return { status: r.status, body: await r.json() };
};

test('разбор post-drafts: текст не чистится, лишние поля и чужие адреса не проходят, пределы с причиной', () => {
  const ok = validateMessage({ body: file([{ ...DRAFT, extra: 'x' }, OTHER], [{ id: '4000-1', posts: [812] }]) }, 'minion2-nas', 'post-drafts');
  assert.equal(ok.ok, true, ok.error);
  const body = JSON.parse(ok.message.body);
  assert.equal(body.drafts[0].text, TEXT, 'текст — знак в знак');
  assert.equal('extra' in body.drafts[0], false);
  assert.equal(body.drafts[1].thumb, null);
  assert.deepEqual(body.published, [{ id: '4000-1', posts: [812], at: null }]);
  const bad = (drafts, published) => validateMessage({ body: file(drafts, published) }, 'minion2-nas', 'post-drafts').error;
  assert.match(bad([{ ...DRAFT, id: 'board-77' }]), /id/);
  assert.match(bad([DRAFT, DRAFT]), /повторяется/);
  assert.match(bad([{ ...DRAFT, text: '  ' }]), /text/);
  assert.match(bad([{ ...DRAFT, text: 'x'.repeat(DRAFT_TEXT_LIMIT + 1) }]), /text/);
  assert.match(bad([{ ...DRAFT, links: { tiktok: 'javascript:alert(1)' } }]), /links/);
  assert.match(bad(Array.from({ length: DRAFTS_MAX + 1 }, (_, i) => ({ ...OTHER, id: `1-${i}` }))), /drafts/);
  assert.match(bad([DRAFT], [{ id: DRAFT.id, posts: ['812'] }]), /published/);
  assert.equal(validateMessage({ body: file([DRAFT]) }, 'ifttt', 'post-drafts', 'ifttt').status, 422, 'ключ IFTTT черновики не пишет');
});

test('черновик → post_approve «да» → фид отдаёт ровно согласованный текст; без «да» поста в фиде нет', { skip }, async () => {
  const { pages, go } = await stack();
  await withGo(go, async () => {
    assert.equal((await feed(pages)).body.approved.length, 0, 'решений нет — фид пуст');
    await send(pages, file([DRAFT, OTHER]));
    const drafts = await run('post_drafts', await as(pages, 'marketer'));
    assert.equal(drafts.ok, true, drafts.error);
    assert.deepEqual(drafts.data.drafts.map((d) => [d.id, d.status]), [[DRAFT.id, 'pending'], [OTHER.id, 'pending']]);
    assert.equal((await feed(pages)).body.approved.length, 0, 'ждёт решения — в фиде нет');

    const yes = await run('post_approve', await as(pages, 'audience-head'), { id: DRAFT.id, verdict: 'yes' });
    assert.equal(yes.ok, true, yes.error);
    const f = await feed(pages);
    assert.equal(f.status, 200);
    assert.deepEqual(f.body.approved.map((a) => [a.id, a.text]), [[DRAFT.id, TEXT]]);
    assert.deepEqual(f.body.declined, []);
    assert.equal(JSON.stringify(f.body).includes(OTHER.text), false, 'ждущий черновик в публичный фид не попадает');

    // юзербот прислал файл заново с другим текстом под тем же id — в фиде остаётся согласованный
    await send(pages, file([{ ...DRAFT, text: 'подменённый текст' }, OTHER]));
    assert.equal((await feed(pages)).body.approved[0].text, TEXT);
  });
});

test('решает только audience-head или Тёма, один раз; «нет» — с причиной, в фиде без причины', { skip }, async () => {
  const { pages, go } = await stack();
  assert.deepEqual(POST_APPROVERS, ['admin', 'audience-head']);
  await withGo(go, async () => {
    await send(pages, file([DRAFT, OTHER]));
    const stranger = await run('post_approve', await as(pages, 'marketer'), { id: DRAFT.id, verdict: 'yes' });
    assert.match(stranger.error, /только admin или audience-head/);
    assert.match((await run('post_approve', await as(pages, 'admin'), { id: OTHER.id, verdict: 'no' })).error, /reason/);
    assert.match((await run('post_approve', await as(pages, 'admin'), { id: '1-1', verdict: 'yes' })).error, /нет среди ждущих/);
    assert.match((await run('post_approve', await as(pages, 'admin'), { id: DRAFT.id, verdict: 'maybe' })).error, /verdict/);

    const no = await run('post_approve', await as(pages, 'admin'), { id: OTHER.id, verdict: 'no', reason: 'опечатка в названии' });
    assert.equal(no.ok, true, no.error);
    const again = await run('post_approve', await as(pages, 'audience-head'), { id: OTHER.id, verdict: 'yes' });
    assert.match(again.error, /уже решено: no/, 'решение окончательное');
    const f = (await feed(pages)).body;
    assert.deepEqual([f.approved, f.declined], [[], [OTHER.id]]);
    assert.equal(JSON.stringify(f).includes('опечатка'), false, 'причина — не для публичного фида');
    const d = (await run('post_drafts', await as(pages, 'audience-head'))).data;
    assert.deepEqual(d.drafts.map((x) => [x.id, x.status, x.reason ?? null]), [[DRAFT.id, 'pending', null], [OTHER.id, 'no', 'опечатка в названии']]);
  });
});

test('вышедший пост: юзербот сообщает published — статус published с id постов, решение остаётся в decided', { skip }, async () => {
  const { pages, go } = await stack();
  await withGo(go, async () => {
    await send(pages, file([DRAFT]));
    await run('post_approve', await as(pages, 'audience-head'), { id: DRAFT.id, verdict: 'yes' });
    await send(pages, file([], [{ id: DRAFT.id, posts: [901], at: '2026-12-01T17:05:00Z' }]));
    const d = (await run('post_drafts', await as(pages, 'audience-head'))).data;
    assert.deepEqual(d.drafts, []);
    assert.deepEqual(d.decided.map((x) => [x.id, x.status, x.posts]), [[DRAFT.id, 'published', [901]]]);
    assert.deepEqual(d.counts, { pending: 0, waiting: 0 });
  });
});

test('решения не прочитаны — фид 503, а не пустой: юзербот не примет это за «нет»', async () => {
  const { onRequestGet } = await import('../functions/post-approvals.json.js');
  const r = await withGo(async () => new Response('down', { status: 502 }), () => onRequestGet({ request: new Request('https://daetotyoma.com/post-approvals.json'), env: { DASHBOARD_PASSWORD: 'p'.repeat(24), GO_URL: 'https://go.test' } }));
  assert.equal(r.status, 503);
});
