// Страница скетча (/admin/video/<id>/, functions/_lib/video.mjs) и склейка кнопками (shared/sketch.mjs, команда video_merge,
// открытый /merge-overrides.json, шаг сборки) — этап 5 плана рефакторинга: вопрос о ролике закрывается на одной странице, а
// data/merge_overrides.json больше не правится руками. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sketchId, findSketch, cleanNames, cleanDecisions, changeDecision, mergeOverrides, decisionsFor, SKETCH_ID_ORDER } from '../shared/sketch.mjs';
import { sketchBody, sketchHref, sketchAction, sketchPage, yearMedianOf, TABS } from '../functions/_lib/video.mjs';
import { COMMANDS, run, context, MERGE_KEY } from '../functions/_lib/commands.mjs';
import { onRequestGet as mergeFeed } from '../functions/merge-overrides.json.js';
import { clusterItems } from '../src/lib/cluster.ts';
import { withAdmin } from './admin-routes.test.mjs';

const V = {
  key: 'безопасность хогвартса', title: 'безопасность <хогвартса>', kind: 'short', series: 'Хогвартс', tags: ['скетч', 'хогвартс'], published: '2026-06-08T15:05:19.000Z', duration: 53, best: 'tiktok', platforms: ['tiktok', 'youtube'],
  views: 496607, likes: 73229, comments: 335, shares: 16080,
  by: { tiktok: { id: '7649040867092696342', url: 'https://www.tiktok.com/@da_eto_tyoma/video/7649040867092696342', title: 'безопасность хогвартса', views: 489326, likes: 72983, comments: 325, shares: 16080, published: '2026-06-08T15:05:19.000Z', short: 'https://tiktok.daetotyoma.com/bezopasnost', short_clicks: 4 },
    youtube: { id: 'XAPLiCPiHGQ', url: 'https://www.youtube.com/shorts/XAPLiCPiHGQ', title: 'безопасность хогвартса #скетч', views: 7281, likes: 246, comments: 10, shares: null, published: '2026-06-08T15:56:20Z' } },
  links: { tiktok: 'tiktok/n23x885', youtube: 'youtube/abc1234' }, transcript: { source: 'whisper', quality: 'ok', words: 118, text: 'Дамблдор: <script>', vtt: '/admin/subtitles/x.ru.vtt', srt: '/admin/subtitles/x.ru.srt', other: [] },
  manual: [{ kind: 'merge', names: ['abc1234', 'n23x885'], from: 'site', at: '2026-12-01T10:00:00Z' }, { kind: 'split', names: ['n23x885', 'zzz9999'], from: 'file', at: null }],
};

test('адрес скетча: id копии в первой из сетей по порядку — не зависит от названия; поиск скетча по id любой копии', () => {
  assert.deepEqual(SKETCH_ID_ORDER, ['tiktok', 'youtube', 'instagram', 'pinterest']);
  assert.equal(sketchId(V), '7649040867092696342');
  assert.equal(sketchId({ by: { instagram: { id: 18 }, pinterest: { id: '9' } } }), '18');
  assert.equal(sketchId({ by: {} }), null);
  assert.equal(sketchHref(V), '/admin/video/7649040867092696342/');
  assert.equal(findSketch([{ key: 'a', by: { youtube: { id: 'q' } } }, V], 'XAPLiCPiHGQ'), V);
  assert.equal(findSketch([V], 'нет'), null);
});

test('решения по склейке: имена — коды ссылок; добавить, убрать, сложить с файлом без повторов; чужой мусор не проходит', () => {
  assert.deepEqual(cleanNames(' N23X885, abc1234 abc1234 ../etc <b> '), ['abc1234', 'n23x885']);
  let { decisions, changed } = changeDecision(null, 'merge', ['n23x885', 'abc1234'], true, '2026-12-01T10:00:00Z');
  assert.ok(changed);
  assert.deepEqual(decisions, { merge: [{ names: ['abc1234', 'n23x885'], at: '2026-12-01T10:00:00Z' }], split: [] });
  assert.equal(changeDecision(decisions, 'merge', ['abc1234', 'n23x885'], true).changed, false, 'то же решение второй раз не пишется');
  assert.equal(changeDecision(decisions, 'merge', ['abc1234'], true).changed, false, 'одной копии мало');
  assert.equal(changeDecision(decisions, 'glue', ['abc1234', 'n23x885'], true).changed, false);
  ({ decisions, changed } = changeDecision(decisions, 'merge', ['n23x885', 'abc1234'], false));
  assert.ok(changed && decisions.merge.length === 0, 'убрать — по тому же набору имён в любом порядке');
  assert.deepEqual(cleanDecisions({ merge: [{ names: ['x'] }, ['abc1234', 'n23x885'], 'мусор'], split: null }), { merge: [{ names: ['abc1234', 'n23x885'], at: null }], split: [] });
  const both = mergeOverrides({ merge: [['n23x885', 'abc1234']], split: [] }, { merge: [{ names: ['abc1234', 'n23x885'] }, { names: ['qqq1111', 'www2222'] }], split: [{ names: ['abc1234', 'zzz9999'] }] });
  assert.deepEqual(both, { merge: [['abc1234', 'n23x885'], ['qqq1111', 'www2222']], split: [['abc1234', 'zzz9999']] }, 'файл и сайт — одним списком, одинаковые решения один раз');
  assert.deepEqual(decisionsFor(['n23x885'], { merge: [['n23x885', 'abc1234']] }, { split: [{ names: ['n23x885', 'zzz9999'], at: 't' }, { names: ['aaa1111', 'bbb2222'] }] }), [{ kind: 'merge', names: ['abc1234', 'n23x885'], from: 'file', at: null }, { kind: 'split', names: ['n23x885', 'zzz9999'], from: 'site', at: 't' }]);
});

test('склейка учитывает решения сайта так же, как файл: merge клеит разные названия, split разводит одинаковые', () => {
  const item = (id, net, text, published) => ({ id, net, text, tags: [], published, duration: 50 });
  const items = [item('aaa1111', 'tiktok', 'поттер как ты посмел', '2026-09-24T14:00:00Z'), item('bbb2222', 'youtube', 'совсем другое название', '2026-09-24T15:00:00Z'), item('ccc3333', 'tiktok', 'одинаковый ролик', '2026-10-01T10:00:00Z'), item('ddd4444', 'youtube', 'одинаковый ролик', '2026-10-01T11:00:00Z')];
  const plain = clusterItems(items, {}, {}).groups.map((g) => [...g.ids].sort());
  assert.ok(plain.some((g) => g.join() === 'ccc3333,ddd4444') && !plain.some((g) => g.includes('aaa1111') && g.includes('bbb2222')), 'без правок: одинаковые склеены, разные — нет');
  const fixed = clusterItems(items, {}, mergeOverrides({}, { merge: [{ names: ['aaa1111', 'bbb2222'] }], split: [{ names: ['ccc3333', 'ddd4444'] }] })).groups.map((g) => [...g.ids].sort());
  assert.ok(fixed.some((g) => g.join() === 'aaa1111,bbb2222'), 'решение сайта «склеить» работает');
  assert.ok(!fixed.some((g) => g.includes('ccc3333') && g.includes('ddd4444')), 'решение сайта «разделить» работает');
  const src = fs.readFileSync(new URL('../src/lib/shorts.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('mergeOverrides(overridesJson, loadSiteOverrides())'), 'сборка складывает файл репозитория и решения сайта');
  assert.ok(fs.readFileSync(new URL('../scripts/fetch-feeds.mjs', import.meta.url), 'utf8').includes('/merge-overrides.json'), 'шаг сборки забирает решения с сайта');
});

const kvOf = (store = new Map()) => ({ store, get: async (k, type) => (store.has(k) ? (type === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null), put: async (k, v) => { store.set(k, v); } });

test('команда video_merge: только Тёма; пишет решение в хранилище сайта; открытый фид отдаёт его сборке', async () => {
  const c = COMMANDS.find((x) => x.name === 'video_merge');
  assert.ok(c && c.scope === 'admin', 'запись — только админке и владельцу');
  const env = { DASHBOARD_PASSWORD: 'x', ADMIN_KV: kvOf() }, req = new Request('https://daetotyoma.com/admin/');
  const owner = context(env, req), agent = context(env, req, { actor: 'mcp', role: { id: 'analyst', kind: 'worker' } });
  assert.equal((await run('video_merge', agent, { action: 'merge', names: ['abc1234', 'n23x885'] })).ok, false, 'роль не правит склейку');
  const r = await run('video_merge', owner, { action: 'merge', names: ['n23x885', 'abc1234'] });
  assert.ok(r.ok && r.data.changed && /применится при следующей сборке/.test(r.summary));
  assert.deepEqual(JSON.parse(env.ADMIN_KV.store.get(MERGE_KEY)).merge[0].names, ['abc1234', 'n23x885']);
  assert.equal((await run('video_merge', owner, { action: 'merge', names: ['n23x885'] })).ok, false, 'одной копии мало');
  assert.equal((await run('video_merge', owner, { action: 'split', names: ['abc1234', 'zzz9999'] })).data.split.length, 1);
  const feed = await (await mergeFeed({ env })).json();
  assert.deepEqual([feed.merge, feed.split, feed.storage], [[['abc1234', 'n23x885']], [['abc1234', 'zzz9999']], true], 'фид — в формате файла репозитория');
  const gone = await run('video_merge', owner, { action: 'remove', kind: 'merge', names: ['abc1234', 'n23x885'] });
  assert.ok(gone.ok && gone.data.changed && gone.data.merge.length === 0);
  assert.equal((await run('video_merge', context({ DASHBOARD_PASSWORD: 'x' }, req), { action: 'merge', names: ['abc1234', 'n23x885'] })).ok, false, 'без хранилища — отказ словами');
  assert.deepEqual((await (await mergeFeed({ env: {} })).json()).merge, [], 'без хранилища фид пуст, а не падает');
});

test('страница скетча: шапка, пять вкладок с состоянием в адресе, действия, склейка; чужой текст экранирован', () => {
  assert.deepEqual(TABS.map(([, name]) => name), ['Сети', 'Ссылки', 'Telegram', 'Текст', 'Очередь']);
  const nets = sketchBody({ v: V, yearMedian: 25400 });
  assert.ok(nets.includes('безопасность &lt;хогвартса&gt;') && !nets.includes('<хогвартса>'));
  assert.ok(nets.includes('← Видео') && nets.includes('08.06.2026') && nets.includes('0:53') && nets.includes('рубрика «Хогвартс»') && nets.includes('#хогвартс'));
  assert.ok(nets.includes('×19,6 медианы года'), 'просмотры против медианы года');
  assert.ok(nets.includes('>Поставить в очередь</a>') && nets.includes('>Создать ссылку</a>') && nets.includes('Склеить с…') && nets.includes('>Разделить</summary>'));
  assert.ok(nets.includes('href="/admin/video/7649040867092696342/?tab=links"') && /class="cur" aria-current="page">Сети</.test(nets), 'вкладка — в адресе');
  assert.ok(nets.includes('оригинал') && nets.includes('копии нет'), 'по каждой сети: есть ли копия, цифры, ссылка на оригинал');
  assert.ok(nets.includes('action="/admin/video/7649040867092696342/merge"') && nets.includes('action="/admin/video/7649040867092696342/split"') && nets.includes('action="/admin/video/7649040867092696342/unmerge"'));
  assert.ok(nets.includes('из файла репозитория') && nets.includes('решено на сайте 01.12.2026') && nets.split('убрать решение').length - 1 === 1, 'решение файла видно, но убрать можно только решение сайта');
  const links = sketchBody({ v: V, tab: 'links', links: [{ slug: 'tiktok/n23x885', short: 'https://tiktok.daetotyoma.com/bezopasnost', source: 'tiktok:7649040867092696342', clicks: 12, week: 3, today: 1, last: '2026-12-01T10:00:00Z' }] });
  assert.ok(links.includes('href="/admin/analytics/links/tiktok/n23x885"') && links.includes('<b>12</b>') && links.includes('ещё не заведена'), 'живые переходы; ссылка, которой ещё нет в базе, так и названа');
  const tg = sketchBody({ v: V, tab: 'telegram', posts: [{ id: 'p1', title: 'Безопасность <Хогвартса>', links: { tiktok: 'https://tiktok.daetotyoma.com/bezopasnost' } }], drafts: { drafts: [{ id: 'd1', title: 'безопасность <хогвартса>', text: 't', status: 'pending' }], decided: [] } });
  assert.ok(tg.includes('Готовый пост для канала') && tg.includes('ждёт согласования'));
  assert.ok(sketchBody({ v: V, tab: 'telegram', posts: [] }).includes('Готового поста для канала пока нет'));
  const text = sketchBody({ v: V, tab: 'text' });
  assert.ok(text.includes('Дамблдор: &lt;script&gt;') && !text.includes('<script>') && text.includes('.vtt') && text.includes('118 слов'));
  assert.ok(sketchBody({ v: { ...V, transcript: null }, tab: 'text' }).includes('Текста у ролика нет'));
  const queue = sketchBody({ v: V, tab: 'queue', autopost: { items: [{ id: 'a1', status: 'ready', name: 'Безопасность хогвартса.mp4', at: '2026-12-03T16:00:00Z', networks: ['youtube'] }, { id: 'a2', status: 'ready', name: 'другое.mp4', at: '2026-12-03T16:00:00Z', networks: ['x'] }] } });
  assert.ok(queue.includes('Безопасность хогвартса.mp4') && !queue.includes('другое.mp4'), 'в очереди — только публикации этого скетча');
  assert.ok(sketchBody({ v: V, tab: 'queue', autopost: { items: [] } }).includes('В очереди нет публикаций этого скетча'));
  assert.ok(sketchBody({ v: V, tab: '<x>' }).includes('оригинал'), 'незнакомая вкладка — «Сети»');
  assert.equal(yearMedianOf([{ published: '2026-11-01T00:00:00Z', views: 10 }, { published: '2026-10-01T00:00:00Z', views: 30 }, { published: '2020-01-01T00:00:00Z', views: 999 }], Date.parse('2026-12-01T00:00:00Z')), 20);
});

test('действия склейки: «Склеить с…» находит другой скетч, «Разделить» разводит копию с каждой из остальных, ошибки — словами', async () => {
  const other = { key: 'другой', title: 'Другой скетч', links: { tiktok: 'tiktok/qqq1111' }, by: {} };
  const calls = [];
  const fakeRun = async (name, ctx, input) => {
    calls.push([name, input]);
    if (name === 'video') return input.id === 'другой' ? { ok: true, data: other } : input.id === V.by.tiktok.id ? { ok: true, data: V } : input.id === 'тот же' ? { ok: true, data: V } : { ok: false, error: 'Нет такого ролика' };
    return { ok: true, data: { changed: true }, summary: 'Склеено: abc — применится при следующей сборке сайта' };
  };
  const f = (o) => { const x = new FormData(); for (const [k, v] of Object.entries(o)) x.set(k, v); return x; };
  const id = V.by.tiktok.id;
  assert.match(await sketchAction({ id, what: 'merge', form: f({ other: 'другой' }), ctx: {}, run: fakeRun }), /«безопасность <хогвартса>» и «Другой скетч»: Склеено/);
  assert.deepEqual(calls.at(-1), ['video_merge', { action: 'merge', names: ['n23x885', 'qqq1111'] }]);
  assert.match(await sketchAction({ id, what: 'merge', form: f({ other: 'тот же' }), ctx: {}, run: fakeRun }), /тот же скетч/);
  assert.match(await sketchAction({ id, what: 'merge', form: f({ other: 'нет такого' }), ctx: {}, run: fakeRun }), /не нашёлся/);
  assert.match(await sketchAction({ id, what: 'merge', form: f({ other: '' }), ctx: {}, run: fakeRun }), /Укажите другой скетч/);
  calls.length = 0;
  assert.match(await sketchAction({ id, what: 'split', form: f({ copy: 'youtube' }), ctx: {}, run: fakeRun }), /Копия YouTube отделена/);
  assert.deepEqual(calls.filter(([n]) => n === 'video_merge').map(([, i]) => i), [{ action: 'split', names: ['abc1234', 'n23x885'] }]);
  assert.match(await sketchAction({ id, what: 'split', form: f({ copy: 'x' }), ctx: {}, run: fakeRun }), /Разделять нечего/);
  await sketchAction({ id, what: 'unmerge', form: f({ kind: 'merge', names: 'abc1234,n23x885' }), ctx: {}, run: fakeRun });
  assert.deepEqual(calls.at(-1), ['video_merge', { action: 'remove', kind: 'merge', names: ['abc1234', 'n23x885'] }]);
  assert.equal(await sketchAction({ id: 'zzz', what: 'merge', form: f({ other: 'x' }), ctx: {}, run: fakeRun }), 'Такого скетча нет');
});

test('маршруты: /admin/video/<id>/ — живая страница (нет такого — 404 с выходом в библиотеку), библиотека — статика; запись — формой', async () => {
  await withAdmin(async ({ hit }) => {
    const none = await hit('/admin/video/7649040867092696342/');
    assert.equal(none.status, 404, 'в подставной сборке скетчей нет');
    const html = await none.text();
    assert.ok(html.includes('Такого скетча нет') && html.includes('href="/admin/video/"'));
    assert.equal((await hit('/admin/video/')).status, 200, 'библиотека — статика сборки');
    const merge = await hit('/admin/video/7649040867092696342/merge', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'other=x' });
    assert.equal(merge.status, 303);
    assert.ok(merge.headers.get('location').startsWith('/admin/video/7649040867092696342/?msg='));
    assert.equal((await hit('/admin/video/7649040867092696342/merge', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' }, body: 'other=x' })).status, 403);
  });
});

test('страница скетча собирается целиком, когда скетч найден: каждая вкладка отвечает 200 (08.12.2026 лишняя переменная в sketchPage роняла все страницы)', async () => {
  const run = async (name) => (name === 'video' ? { ok: true, data: V } : name === 'links' ? { ok: true, data: { links: [] } } : name === 'post_drafts' ? { ok: true, data: { drafts: [], decided: [] } } : { ok: true, data: { items: [] } });
  const ctx = { assets: async (path) => (path === '/admin/videos.json' ? { videos: [V] } : { posts: [] }) };
  for (const [tab] of TABS) {
    const res = await sketchPage({ id: '7649040867092696342', ctx, run, url: new URL(`https://daetotyoma.com/admin/video/7649040867092696342/?tab=${tab}`) });
    assert.equal(res.status, 200, `вкладка ${tab}`);
    assert.ok((await res.text()).includes('безопасность &lt;хогвартса&gt;'), `вкладка ${tab}: заголовок скетча на месте`);
  }
});
