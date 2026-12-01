// Читаемые имена коротких ссылок на ролики (№321, решение Тёмы 01.12.2026): tiktok.daetotyoma.com/chernyy-pidzhak.
// Правило имени (shared/linknames.mjs), одинаковый результат у воркера go и сборки, разбор адреса воркером и общий счёт со старым кодом.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameCandidates, assignNames, namesIndex, translit, NAME_RE } from '../shared/linknames.mjs';
import worker from '../workers/go/src/index.mjs';
import { LINK_DOMAIN } from '../shared/site.mjs';
import { migratedEnv } from './setup/d1.mjs';
import feeds from './fixtures/feeds.json' with { type: 'json' };

const sqlite = await import('node:sqlite').catch(() => null);
const skip = sqlite ? false : 'в этой версии Node нет node:sqlite';

test('имя: транслит первой фразы без служебных слов и глаголов-зачинов', () => {
  assert.deepEqual(nameCandidates('Продаю чёрный пиджак. Почти не ношенный'), ['chernyy-pidzhak', 'chernyy-pidzhak-noshennyy']);
  assert.equal(nameCandidates('Драко всё ещё ходит на кружок #волдеморт #скетч')[0], 'drako-khodit-kruzhok');
  assert.equal(translit('щука'), 'shchuka');
  assert.equal(translit('ёжик'), 'ezhik');
  assert.equal(translit('123'), null);
});

test('имя: не длиннее 24 знаков у основы и 40 у продолжения, без цифр', () => {
  const c = nameCandidates('Невероятные приключения итальянцев в России 2 серия');
  assert.ok(c[0].length <= 24, c[0]);
  for (const n of c) { assert.ok(n.length <= 40, n); assert.match(n, NAME_RE); assert.doesNotMatch(n, /\d/); }
});

test('имя: подпись из одних тегов — берётся следующее название; нечего взять — имени нет', () => {
  assert.deepEqual(nameCandidates('#skit #fyp', 'Маньяк ждёт галочку'), ['manyak-zhdet-galochku']);
  assert.deepEqual(nameCandidates('#skit #fyp @da_eto_tyoma https://t.me/x'), []);
});

test('занятое имя: раньше вышедший ролик берёт короткое, следующий — со следующим словом; цифр нет; сети не мешают друг другу', () => {
  const names = assignNames([
    { source: 'tiktok:2', titles: ['Чёрный пиджак опять'], published: '2026-11-02' },
    { source: 'tiktok:1', titles: ['Продаю чёрный пиджак. Почти'], published: '2026-11-01' },
    { source: 'youtube:a', titles: ['Продаю чёрный пиджак'], published: '2026-11-03' },
    { source: 'tiktok:3', titles: ['Чёрный пиджак'], published: '2026-11-04' },
  ]);
  assert.equal(names.get('tiktok:1'), 'chernyy-pidzhak');
  assert.equal(names.get('tiktok:2'), 'chernyy-pidzhak-opyat');
  assert.equal(names.get('youtube:a'), 'chernyy-pidzhak');
  assert.equal(names.has('tiktok:3'), false, 'слов на новое имя нет — остаётся хешевый код');
  assert.equal(namesIndex(names).get('youtube/chernyy-pidzhak'), 'youtube:a');
});

test('сборка и воркер дают одинаковые имена: сырой фид TikTok (воркер) и фид после prebuild (сборка)', () => {
  const raw = feeds.tiktok_raw.videos.map((v) => ({ source: `tiktok:${v.id}`, titles: [v.title, v.video_description], published: new Date(v.create_time * 1000).toISOString() }));
  const built = feeds.tiktok.videos.map((v) => ({ source: `tiktok:${v.id}`, titles: [v.title, v.description], published: v.created_at }));
  const a = assignNames(raw), b = assignNames(built);
  assert.ok(a.size > 0);
  assert.deepEqual([...a], [...b]);
});

// ---------- воркер go: разбор адреса ----------
function stubFeeds() {
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const m = String(input.url ?? input).match(/\/(tiktok|youtube|instagram|pinterest)\/feed\.json$/);
    if (!m) return new Response('{}', { status: 404 });
    const body = m[1] === 'tiktok' ? feeds.tiktok_raw : m[1] === 'instagram' ? { ...feeds.instagram, items: feeds.instagram.items.map((i) => ({ type: 'REELS', ...i })) } : feeds[m[1]];
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  };
  return () => { globalThis.fetch = real; };
}
async function visit(env, href) {
  const pending = [];
  const res = await worker.fetch(new Request(href, { headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' } }), env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending.map((p) => p.catch(() => null)));
  return res;
}
const first = feeds.tiktok_raw.videos[0];
const firstName = () => assignNames(feeds.tiktok_raw.videos.map((v) => ({ source: `tiktok:${v.id}`, titles: [v.title, v.video_description], published: new Date(v.create_time * 1000).toISOString() }))).get(`tiktok:${first.id}`);

test('tiktok.daetotyoma.com/<имя> и старый хешевый адрес ведут на один ролик и одну запись в базе', { skip }, async () => {
  const restore = stubFeeds();
  try {
    const env = await migratedEnv();
    env.DASHBOARD_PASSWORD = 'pw';
    const name = firstName();
    assert.ok(name, 'у первого ролика фикстуры есть имя');
    const byName = await visit(env, `https://tiktok.${LINK_DOMAIN}/${name}`);
    assert.equal(byName.status, 302);
    assert.match(byName.headers.get('location'), new RegExp(`/video/${first.id}`));
    const rows = env.DB.raw.prepare('SELECT slug, source FROM links').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, `tiktok:${first.id}`);
    const code = rows[0].slug.split('/')[1];
    const byCode = await visit(env, `https://tiktok.${LINK_DOMAIN}/${code}`);
    assert.equal(byCode.headers.get('location'), byName.headers.get('location'));
    const viaGo = await visit(env, `https://go.${LINK_DOMAIN}/tiktok/${name}`);
    assert.equal(viaGo.headers.get('location'), byName.headers.get('location'));
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM links').get().n, 1, 'имя не заводит вторую строку: переходы пишутся на хешевое имя, счёт общий');
    assert.equal((await visit(env, `https://tiktok.${LINK_DOMAIN}/takogo-imeni-net`)).status, 404);

    const auth = { Authorization: `Basic ${btoa('admin:pw')}`, 'Content-Type': 'application/json' };
    const created = await worker.fetch(new Request(`https://go.${LINK_DOMAIN}/api/links`, { method: 'POST', headers: auth, body: JSON.stringify({ url: `https://www.tiktok.com/@da_eto_tyoma/video/${first.id}` }) }), env, { waitUntil() {} });
    assert.equal((await created.json()).short, `https://tiktok.${LINK_DOMAIN}/${name}`, 'create_link отдаёт читаемый адрес');
  } finally { restore(); }
});
