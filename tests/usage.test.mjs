// «Команда» → «Табель» → «Вызовы» (№342, слова Тёмы в №269 п.6): вызовы инструментов MCP, страницы и кнопки без нажатий, функции без
// вызовов — команда usage реестра и страница ?view=usage — два её представления; поиск мёртвого кода — scripts/deadcode.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deadExports, deadcodeReport } from '../scripts/deadcode.mjs';
import { mcpUsage, siteUsage, usageBody } from '../functions/_lib/usage.mjs';
import { ADMIN_CSS } from './setup/admin-css.mjs';
import { COMMANDS, context, run } from '../functions/_lib/commands.mjs';
import { headBar } from '../functions/_lib/kanban.mjs';
import { boardAdmin } from '../functions/_lib/board-http.mjs';

const f = (file, text) => ({ file, text });

test('мёртвый код: экспорт без упоминаний в других файлах и без вызова в своём — кандидат; тесты только отмечаются', () => {
  const files = [
    f('shared/a.mjs', 'export function used() {}\nexport const dead = 1;\nexport function self() {}\nself();\nexport async function onlyTests() {}\n'),
    f('functions/b.mjs', 'import { used } from "../shared/a.mjs";\nused();\n// comment: dead2 не тот\n'),
    f('tests/a.test.mjs', 'import { onlyTests, used } from "../shared/a.mjs";\n'),
    f('src/pages/x.json.ts', 'export const GET = () => 1;\nexport const prerender = true;\n'),
    f('workers/go/src/flow.mjs', 'export class TaskFlow {}\n'),
    f('workers/go/wrangler.toml', 'class_name = "TaskFlow"\n'),
  ];
  assert.deepEqual(deadExports(files), [
    { file: 'shared/a.mjs', name: 'dead', line: 2, tests: 0 },
    { file: 'shared/a.mjs', name: 'onlyTests', line: 5, tests: 1 },
  ]);
  assert.deepEqual(deadExports([f('tests/x.test.mjs', 'export const helper = 1;\n')]), [], 'экспорты тестов не проверяются');
  assert.deepEqual(deadExports([f('a.mjs', 'export const dead2 = 1;\n'), f('b.mjs', '// dead2\n')]), [], 'имя в комментарии — тоже упоминание: поиск осторожный');
});

test('мёртвый код: по репозиторию — файлы и экспорты найдены, кандидатов немного, каждый с файлом и строкой', () => {
  const r = deadcodeReport(process.cwd());
  assert.ok(r.files > 100 && r.exports > 300, `файлов ${r.files}, экспортов ${r.exports}`);
  assert.ok(r.candidates.length < r.exports / 10, `кандидатов ${r.candidates.length}`);
  for (const c of r.candidates) assert.ok(c.file && c.name && c.line > 0 && !c.file.startsWith('tests/'));
  assert.ok(!r.candidates.some((c) => c.name === 'deadExports'), 'используемое — не кандидат');
});

test('MCP: все инструменты реестра, без вызовов — нулями; частые сверху; незнакомое имя помечено', () => {
  const stats = { days: 7, since: '2026-11-25', total: 6, tools: [{ tool: 'start', n: 4, errors: 0, last_at: '2026-12-01T10:00:00Z', actors: [{ actor: 'ceo', n: 4, last_at: '2026-12-01T10:00:00Z' }] }, { tool: 'old', n: 2, errors: 1, last_at: '2026-11-26T10:00:00Z', actors: [] }] };
  const m = mcpUsage(stats, ['board', 'start', 'team']);
  assert.deepEqual(m.tools.map((t) => [t.tool, t.n, t.known]), [['start', 4, true], ['old', 2, false], ['board', 0, true], ['team', 0, true]]);
  assert.deepEqual([m.called, m.total, m.days], [2, 6, 7]);
  assert.deepEqual(m.unused, ['board', 'team']);
  assert.deepEqual(mcpUsage(null, ['a']).tools.map((t) => t.n), [0], 'нет данных — все нули, без падения');
});

test('сайт: страницы меню и знакомые без просмотров за 30 дней; кнопки, нажатые раньше, но не за 30 дней', () => {
  const ever = {
    pages: [{ page: 'daetotyoma.com', views: 100 }, { page: 'daetotyoma.com/events', views: 3 }, { page: 'link.daetotyoma.com', views: 9 }],
    buttons: [{ page: 'daetotyoma.com', target: 'Написать', url: 'mailto:x', clicks: 5 }, { page: 'daetotyoma.com', target: 'Старое', url: '', clicks: 2 }],
  };
  const recent = { pages: [{ page: 'daetotyoma.com', views: 10 }, { page: 'link.daetotyoma.com', views: 0 }], buttons: [{ page: 'daetotyoma.com', target: 'Написать', url: 'mailto:x', clicks: 1 }] };
  const s = siteUsage(recent, ever, { menu: ['/', '/events/', '/acting/', 'https://link.daetotyoma.com/'], host: 'daetotyoma.com' });
  assert.deepEqual(s.pages, [{ page: 'link.daetotyoma.com', views_ever: 9 }, { page: 'daetotyoma.com/events', views_ever: 3 }, { page: 'daetotyoma.com/acting', views_ever: 0 }]);
  assert.deepEqual(s.buttons, [{ page: 'daetotyoma.com', target: 'Старое', url: '', clicks_ever: 2 }]);
  assert.deepEqual([s.pages_known, s.buttons_known, s.days], [4, 2, 30]);
  assert.deepEqual(siteUsage(null, null).pages, []);
});

const DATA = {
  mcp: mcpUsage({ days: 7, since: '2026-11-25', total: 3, tools: [{ tool: 'start', n: 3, errors: 1, last_at: '2026-12-01T10:05:00Z', actors: [{ actor: 'site-lead', n: 3 }] }] }, ['start', 'board']),
  site: { days: 30, pages: [{ page: 'daetotyoma.com/events', views_ever: 3 }], buttons: [{ page: 'daetotyoma.com', target: '<b>x</b>', url: '', clicks_ever: 2 }], pages_known: 5, buttons_known: 4 },
  code: { generated_at: '2026-12-01T09:00:00Z', files: 300, exports: 1000, candidates: [{ file: 'shared/org.mjs', name: 'wouldCycle', line: 99, tests: 1 }] },
};

test('страница: итоги, инструменты с ролями по имени, страницы, кнопки, код; текст экранирован; без скриптов; на телефоне — карточки', () => {
  const html = usageBody({ d: DATA, roles: [{ id: 'site-lead', name: 'Тимлид сайта' }] });
  assert.ok(html.includes('1 из 2') && /<span class="us-a"><a class="tc" data-role="[a-z-]+" href="\/admin\/team\/staff\/[a-z-]+\/"[^>]*>[^]*?<span class="tc-n">Тимлид сайта<\/span><\/a><b>3<\/b><\/span>/.test(html) && html.includes('ошибок 1') && html.includes('01.12 10:05'));
  assert.ok(/class="us-zero"><code>board<\/code>/.test(html) && !html.includes('<td><code>board</code>'), 'инструменты без вызовов — одной строкой под таблицей, не строками с нулём');
  assert.ok(html.includes('daetotyoma.com/events') && html.includes('wouldCycle') && html.includes('только в тестах (1)'));
  assert.ok(!html.includes('<b>x</b>') && html.includes('&lt;b&gt;x&lt;/b&gt;'), 'подпись кнопки — чужой текст, только экранированным');
  assert.ok(!/<script|\son[a-z]+=/i.test(html), 'без скриптов и обработчиков');
  assert.ok(html.includes('href="/admin/system/usage/?days=30"'), 'период — ссылками');
  assert.ok(usageBody({ d: { ...DATA, site: null, site_error: 'нет маячка', code: null } }).includes('нет маячка'));
  assert.ok(usageBody({ d: null, error: 'Вызовы не получены: нет' }).includes('Вызовы не получены'));
  assert.ok(/\.us-[^{]*\{[^}]*overflow-wrap:anywhere/.test(ADMIN_CSS), 'длинные адреса переносятся: без прокрутки вбок на 390px');
});

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const GO_ROUTES = (asked) => async (u) => {
  const url = new URL(String(u));
  asked.push(`${url.pathname}${url.search}`);
  if (url.pathname === '/api/mcp-calls') return json({ days: Number(url.searchParams.get('days')), since: '2026-11-25', total: 2, tools: [{ tool: 'team', n: 2, errors: 0, last_at: '2026-12-01T10:00:00Z', actors: [{ actor: 'ceo', n: 2 }] }] });
  if (url.pathname === '/api/behavior') return json(url.searchParams.get('days') === '30' ? { pages: [], buttons: [] } : { pages: [{ page: 'daetotyoma.com/old', views: 4 }], buttons: [] });
  if (url.pathname === '/api/team') return json({ roles: [{ id: 'ceo', name: 'Директор', kind: 'ceo' }] });
  return json({ error: 'not found' }, 404);
};
const ENV = { DASHBOARD_PASSWORD: 'x', GO_URL: 'https://go.test', ASSETS: { fetch: async () => json({ generated_at: '2026-12-01T09:00:00Z', files: 3, exports: 5, candidates: [{ file: 'a.mjs', name: 'dead', line: 1, tests: 0 }] }) } };

test('команда usage: в реестре (чтение); вызовы за период, 30 дней и всё время маячка, код из сборки', async () => {
  const c = COMMANDS.find((x) => x.name === 'usage');
  assert.ok(c && c.scope === 'read' && c.description.includes('«Использование»'));
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = GO_ROUTES(asked);
  try {
    const ctx = context(ENV, new Request('https://daetotyoma.com/admin/api/usage'));
    const r = await run('usage', ctx, { days: 30 });
    assert.ok(r.ok, r.error);
    assert.ok(asked.includes('/api/mcp-calls?days=30') && asked.includes('/api/behavior?days=30') && asked.includes('/api/behavior?days=3660'));
    assert.equal(r.data.mcp.tools.length, COMMANDS.length, 'каждый инструмент реестра — строкой');
    assert.ok(r.data.mcp.unused.includes('usage') && !r.data.mcp.unused.includes('team'));
    assert.ok(r.data.site.pages.some((p) => p.page === 'daetotyoma.com/old'));
    assert.equal(r.data.code.candidates[0].name, 'dead');
    assert.match(r.summary, /вызывали 1 из \d+ инструментов, вызовов 2/);
    assert.equal((await run('usage', ctx, { days: 999 })).data.mcp.days, 7, 'период не из списка — 7 дней');
    globalThis.fetch = async (u) => (new URL(String(u)).pathname === '/api/mcp-calls' ? json({ error: 'not found' }, 404) : json({ pages: [], buttons: [] }));
    assert.match((await run('usage', ctx, {})).error, /дождитесь деплоя воркера/);
  } finally { globalThis.fetch = real; }
});

test('«Табель» → «Вызовы»: вкладка и страница ?view=usage из команды usage', async () => {
  const h = headBar('/admin/dashboard', 'usage');
  assert.ok(h.includes('<h1>Использование</h1>') && !h.includes('Архив'), '«Использование» — страница «Системы», вкладок доски на ней нет');
  const real = globalThis.fetch;
  globalThis.fetch = GO_ROUTES([]);
  try {
    const url = new URL('https://daetotyoma.com/admin/system/usage/?days=7');
    const res = await boardAdmin(new Request(url, { headers: { accept: 'text/html' } }), ENV, url, '', { view: 'usage' });
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(html.includes('<title>Использование — админка daetotyoma.com</title>') && /<span class="tc-n">Директор<\/span><\/a><b>2<\/b>/.test(html) && html.includes('daetotyoma.com/old'));
    globalThis.fetch = async () => new Response('x', { status: 503 });
    const down = await (await boardAdmin(new Request(url, { headers: { accept: 'text/html' } }), ENV, url, '', { view: 'usage' })).text();
    assert.ok(down.includes('Вызовы не получены'), 'воркер не ответил — сказано на самой странице');
  } finally { globalThis.fetch = real; }
});

test('вызовы по ролям (для «Активности»): кто сколько и чем чаще всего; команда usage умеет «сегодня» и часть «только MCP»', async () => {
  const { callsByRole, CALL_DAYS, USAGE_DAYS } = await import('../functions/_lib/usage.mjs');
  const mcp = { tools: [
    { tool: 'board', n: 9, actors: [{ actor: 'lead', n: 6 }, { actor: 'ceo', n: 3 }] },
    { tool: 'start', n: 4, actors: [{ actor: 'ceo', n: 4 }] },
    { tool: 'memo', n: 2, actors: [{ actor: 'lead', n: 2 }, { actor: 'ghost', n: 0 }] },
    { tool: 'growth', n: 0, actors: [] }] };
  assert.deepEqual(callsByRole(mcp), [
    { actor: 'lead', n: 8, tools: [{ tool: 'board', n: 6 }, { tool: 'memo', n: 2 }] },
    { actor: 'ceo', n: 7, tools: [{ tool: 'start', n: 4 }, { tool: 'board', n: 3 }] }], 'самые активные сверху; нулевых нет');
  assert.deepEqual(callsByRole(null), []);
  assert.deepEqual([CALL_DAYS, USAGE_DAYS], [[1, 7, 30, 90], [7, 30, 90]], '«сегодня» — только для «Активности»; у «Использования» переключатель прежний');
  const { COMMANDS } = await import('../functions/_lib/commands.mjs');
  const cmd = COMMANDS.find((c) => c.name === 'usage');
  assert.deepEqual(cmd.input.properties.days.enum, [1, 7, 30, 90]);
  const asked = [];
  const ctx = { env: {}, assets: async () => null, callGo: async (path) => { asked.push(path); return { ok: true, status: 200, data: { days: 1, since: '2026-12-01', total: 3, tools: [{ tool: 'board', n: 3, errors: 0, last_at: null, actors: [{ actor: 'ceo', n: 3 }] }] } }; } };
  const r = await cmd.run(ctx, { days: 1, part: 'mcp' });
  assert.deepEqual(asked, ['/api/mcp-calls?days=1'], 'только счётчик: без поведения сайта и поиска по коду');
  assert.ok(r.ok && r.data.mcp.total === 3 && r.data.site === undefined && r.data.code === undefined);
  assert.equal((await cmd.run(ctx, { days: 5, part: 'mcp' })).ok && asked[1], '/api/mcp-calls?days=7', 'чужой период — 7 дней');
});
