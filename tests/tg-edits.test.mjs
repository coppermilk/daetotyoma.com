// Правки своих вышедших анонсов без тимлида сайта (№499): команда tgedit_edit и воркер go (workers/go/src/tgedits.mjs).
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STYLE } from '../shared/tgpost.mjs';
import { checkPackage } from '../shared/tgedit.mjs';
import { handleTgPosts, tgPostsTick } from '../workers/go/src/tgposts.mjs';
import { handleTgEdits, cellsOf, checkEdit, EDITS_PER_POST } from '../workers/go/src/tgedits.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const skip = sqlite ? false : 'в этой версии Node нет node:sqlite';
const { migratedEnv } = sqlite ? await import('./setup/d1.mjs') : {};

const H = 3_600_000, T0 = Date.parse('2026-12-03T16:30:00Z');
const OLD = { id: 'old1111', title: 'Старый ролик', cover: null, links: { tiktok: 'https://tiktok.daetotyoma.com/staryy' } };
const NEW = { id: 'n23x885', title: 'Кот & пылесос', cover: null, links: { tiktok: 'https://tiktok.daetotyoma.com/kot', youtube: 'https://youtube.daetotyoma.com/kot' } };
const BASIS = 'образец — пост 1170 канала; короче худших по просмотрам; транскрипта нет';
const PREMIUM = '<tg-emoji emoji-id="5413397065008981625">🤭</tg-emoji>';
const LINE = 'новый скетч, смотри где удобно, ну правда';

const run = async (...a) => (await import('../functions/_lib/commands.mjs')).run(...a);
const as = async (pages, role) => {
  const { context } = await import('../functions/_lib/commands.mjs');
  return context(pages, new Request('https://daetotyoma.com/mcp'), { actor: 'mcp', role: { id: role, name: role, kind: role === 'admin' ? 'owner' : 'lead' } });
};

/** Воркер go и сайт понарошку: пост согласован («да»), вышел в канал под номером 1182. */
async function published() {
  const env = await migratedEnv();
  const state = { posts: [OLD], channel: { fetched_at: new Date(T0).toISOString(), posts: [] } };
  const fetchFn = async (url) => (String(url).endsWith('/posts.json') ? new Response(JSON.stringify({ posts: state.posts })) : new Response(JSON.stringify(state.channel)));
  const tick = (now) => tgPostsTick(env, { fetchFn, now, rng: () => 0 });
  const empty = () => new Response(JSON.stringify({ history: [] }));
  const go = async (req) => {
    const url = new URL(req.url);
    if (url.pathname === '/api/tg-posts') return handleTgPosts(req, env, url);
    if (url.pathname === '/api/tg-edits') return handleTgEdits(req, env);
    return url.pathname.startsWith('/api/versions') || url.pathname.startsWith('/api/inbox') ? empty() : new Response('{"error":"not found"}', { status: 404 });
  };
  const built = { version: 1, rules: {}, packages: [] };
  const pages = { DASHBOARD_PASSWORD: 'p'.repeat(24), GO_URL: 'https://go.test', ASSETS: { fetch: async () => new Response(JSON.stringify(built)) } };
  await tick(T0);
  state.posts = [NEW, OLD];
  await tick(T0 + H);
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => go(new Request(input, init));
  const ah = await as(pages, 'audience-head');
  const [draft] = (await run('post_drafts', ah)).data.drafts;
  const text = await run('post_text', ah, { id: NEW.id, rev: draft.rev, text: `${PREMIUM} ${LINE}`, basis: BASIS });
  assert.equal(text.ok, true, text.error);
  assert.equal((await run('post_approve', ah, { id: NEW.id, verdict: 'yes', rev: text.data.draft.rev })).ok, true);
  state.channel.posts.push({ id: 1182, date: '2026-12-03T18:00:00Z', links: [{ href: NEW.links.tiktok }] });
  assert.deepEqual((await tick(T0 + 3 * H)).channel.published, [NEW.id]);
  return { env, pages, ah, built, done: () => { globalThis.fetch = real; } };
}

test('знаки поста: премиум-эмодзи отмечены, ссылки и экранирование сняты', () => {
  const c = cellsOf(`@da_eto_tyoma ${PREMIUM} a &amp; b\n\n<a href="https://x.y">Посмотреть</a>`);
  assert.equal(c.text, '@da_eto_tyoma 🤭 a & b\n\nПосмотреть');
  assert.deepEqual([c.prot[13], c.prot[14], c.prot[15], c.prot[16]], [false, true, true, false]);
});

test('правила правки: один раз, первая строка, мимо премиум-эмодзи, new по правилам строки автора', () => {
  const c = cellsOf(`@da_eto_tyoma ${PREMIUM} ку ку, смотри где удобно\n\nПост ку`);
  assert.deepEqual(checkEdit(c, 'смотри где удобно', 'посмотри').ok, true);
  assert.match(checkEdit(c, 'ку', 'я').error, /3 раза/);
  assert.match(checkEdit(c, 'нет такого', 'я').error, /не найден/);
  assert.match(checkEdit(c, 'Пост', 'я').error, /первой строке/);
  assert.match(checkEdit(c, '@da_eto_tyoma', 'я').error, /первой строке/);
  assert.match(checkEdit(c, '🤭', 'я').error, /премиум/);
  assert.match(checkEdit(c, 'смотри где удобно', '🤭 ну').error, /обычный эмодзи/);
  assert.match(checkEdit(c, 'смотри где удобно', 'ну ⬇️').error, /стрелки вниз/);
  assert.match(checkEdit(c, 'смотри где удобно', '<b>ну</b>').error, /< и >/);
  assert.match(checkEdit(c, 'смотри где удобно', 'смотри где удобно').error, /совпадает/);
  assert.match(checkEdit(c, 'смотри где удобно', 'а\nб').error, /одна строка/);
});

test('tgedit_edit: правка вышедшего анонса встаёт пакетом в фид; чужие роли и чужие посты — отказ', { skip }, async () => {
  const { pages, ah, done } = await published();
  try {
    const base = { id: NEW.id, post: 1182, old: 'ну правда', new: 'честно-честно', basis: BASIS };
    assert.match((await run('tgedit_edit', await as(pages, 'site-lead'), base)).error, /только admin или audience-head/);
    assert.match((await run('tgedit_edit', ah, { ...base, id: OLD.id })).error, /нет среди согласованных/);
    assert.match((await run('tgedit_edit', ah, { ...base, post: 5 })).error, /post: номер поста канала/);
    assert.match((await run('tgedit_edit', ah, { ...base, basis: 'коротко' })).error, /basis/);
    assert.match((await run('tgedit_edit', ah, { ...base, old: 'TikTok' })).error, /первой строке/, 'строка ссылок — не её');
    assert.match((await run('tgedit_edit', ah, { ...base, new: '🤭 ну' })).error, /обычный эмодзи/);
    const r = await run('tgedit_edit', ah, base);
    assert.equal(r.ok, true, r.error);
    assert.match(r.data.edit.id, /^\d+-self$/);
    const feed = (await run('tgedit', ah)).data.feed;
    const pkg = feed.packages.find((p) => p.id === r.data.edit.id);
    assert.deepEqual(pkg.edits, [{ post: 1182, action: 'edit', old: 'ну правда', new: 'честно-честно' }]);
    assert.equal(pkg.author, 'audience-head');
    assert.deepEqual(checkPackage(pkg), [], 'пакет по схеме движка');
    // вторая правка идёт на текст с первой; номер поста можно не передавать, когда он один
    const second = await run('tgedit_edit', ah, { id: NEW.id, old: 'честно-честно', new: `${PREMIUM} правда`, basis: BASIS });
    assert.equal(second.ok, true, second.error);
    assert.match((await run('tgedit_edit', ah, { id: NEW.id, old: '🤭 правда', new: 'х', basis: BASIS })).error, /премиум/, 'эмодзи первой правки тоже защищены');
    assert.equal((await run('tgedit', ah)).data.feed.packages.length, 2);
  } finally { done(); }
});

test('tgedit_edit: у поста не больше EDITS_PER_POST правок; пока пост не вышел — отказ', { skip }, async () => {
  const { pages, ah, env, done } = await published();
  try {
    for (let i = 0; i < EDITS_PER_POST; i++) {
      const r = await run('tgedit_edit', ah, { id: NEW.id, old: i ? `слово${i - 1}` : 'ну правда', new: `слово${i}`, basis: BASIS });
      assert.equal(r.ok, true, r.error);
      await env.DB.prepare('UPDATE tg_edits SET id = ?1 || id WHERE id = ?2').bind(`${i}0`, r.data.edit.id).run(); // разные секунды у тестовых правок
    }
    assert.match((await run('tgedit_edit', ah, { id: NEW.id, old: `слово${EDITS_PER_POST - 1}`, new: 'х', basis: BASIS })).error, /уже 10 правок/);
    await env.DB.prepare("UPDATE tg_posts SET published_at = NULL WHERE id = ?1").bind(NEW.id).run();
    assert.match((await run('tgedit_edit', ah, { id: NEW.id, old: 'слово9', new: 'х', basis: BASIS })).error, /ещё не вышел/);
  } finally { done(); }
});
