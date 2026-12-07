// Роли — родными инструментами MCP (решение Тёмы 29.11.2026): scripts/routine-setup.mjs пишет сервер сайта в настройки Claude Code
// на уровне пользователя и разрешает его инструменты; строка окружения ROUTINE_SETUP_LINE одна на все роли; catchup называет transport.
// Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setup, withServer, withAllow, withHook, hookCommand, serverConfig, SERVER_NAME, ALLOW_RULE, TOOL_TIMEOUT_MS } from '../scripts/routine-setup.mjs';
import { ROUTINE_SETUP_LINE, tokenPrompt, tokenHtml, transportOf, PROMPT_VERSION } from '../functions/_lib/team.mjs';
import { SITE_URL } from '../shared/site.mjs';
import { routineSetupBundle } from '../scripts/routine-assets.mjs';
import { esc } from '../functions/_lib/html.mjs';
import { run } from '../functions/_lib/commands.mjs';

const home = () => mkdtempSync(join(tmpdir(), 'routine-setup-'));
const HOOK = new URL('../scripts/usage-hook.mjs', import.meta.url).pathname;
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));

test('сервер сайта: HTTP, адрес MCP из shared/site.mjs, вместо токена — заглушка для прокси', () => {
  assert.deepEqual(serverConfig(), { type: 'http', url: `${SITE_URL}/mcp`, headers: { Authorization: 'Bearer dummy' }, timeout: 600_000 });
  assert.ok(TOOL_TIMEOUT_MS / 1000 > 540, 'вызов ask ждёт до 540 с — таймаут клиента больше');
  assert.equal(ALLOW_RULE, `mcp__${SERVER_NAME}`);
  const src = readFileSync(new URL('../scripts/routine-setup.mjs', import.meta.url), 'utf8');
  assert.ok(!/dt_[A-Za-z0-9]{8,}|sk-ant-/.test(src), 'токенов в скрипте нет');
});

test('чужие серверы и настройки остаются; повтор ничего не дублирует', () => {
  const h = home();
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ userID: 'x', mcpServers: { other: { type: 'http', url: 'https://example.com/mcp' }, daetotyoma: { type: 'http', url: 'https://old' } } }));
  mkdirSync(join(h, '.claude'));
  writeFileSync(join(h, '.claude', 'settings.json'), JSON.stringify({ model: 'x', permissions: { allow: ['Bash(ls:*)'], deny: ['Read(/x)'] } }));
  setup({ home: h });
  setup({ home: h });
  const cfg = json(join(h, '.claude.json')), set = json(join(h, '.claude', 'settings.json'));
  assert.equal(cfg.userID, 'x');
  assert.deepEqual(Object.keys(cfg.mcpServers).sort(), ['daetotyoma', 'other']);
  assert.deepEqual(cfg.mcpServers.daetotyoma, serverConfig(), 'старая запись сервера заменена');
  assert.deepEqual(set.permissions.allow, ['Bash(ls:*)', ALLOW_RULE]);
  assert.deepEqual(set.permissions.deny, ['Read(/x)']);
  assert.equal(set.model, 'x');
});

test('пустая домашняя папка: оба файла создаются; битый JSON не перезаписывается', () => {
  const h = home();
  setup({ home: h });
  assert.equal(statSync(join(h, '.claude.json')).mode & 0o777, 0o600, 'новые настройки — только владельцу');
  assert.deepEqual(json(join(h, '.claude.json')), { mcpServers: { daetotyoma: serverConfig() } });
  assert.deepEqual(json(join(h, '.claude', 'settings.json')), withHook({ permissions: { allow: [ALLOW_RULE] } }, HOOK));
  const bad = home();
  writeFileSync(join(bad, '.claude.json'), '{не json');
  assert.throws(() => setup({ home: bad }), /\.claude\.json/);
  assert.equal(readFileSync(join(bad, '.claude.json'), 'utf8'), '{не json');
  assert.deepEqual(withAllow(withAllow({})), { permissions: { allow: [ALLOW_RULE] } });
  assert.deepEqual(withServer({}).mcpServers, { daetotyoma: serverConfig() });
});

test('строка окружения работает без репозитория: сборка с сайта пишет то же, что скрипт, и кладёт хук; повтор и чужие настройки целы', () => {
  const dir = home(), bin = join(dir, 'bin'), cwd = join(dir, 'cwd'); // cwd — пустая папка: клона репозитория нет, как у рутины
  mkdirSync(bin); mkdirSync(cwd);
  writeFileSync(join(dir, 'bundle.mjs'), routineSetupBundle());
  writeFileSync(join(bin, 'curl'), `#!/bin/sh\ncat "${join(dir, 'bundle.mjs')}"\n`, { mode: 0o755 }); // сайта в тесте нет: curl отдаёт сборку из файла
  assert.match(ROUTINE_SETUP_LINE, new RegExp(`^curl -fsS ${SITE_URL.replaceAll('.', '\\.')}/routine-setup\\.mjs \\| node --input-type=module \\|\\| true$`));
  const run = (h) => execFileSync('bash', ['-c', ROUTINE_SETUP_LINE], { cwd, env: { ...process.env, HOME: h, PATH: `${bin}:${process.env.PATH}` }, stdio: 'pipe' });
  const a = home(), b = home();
  setup({ home: a, hookScript: join(b, '.claude', 'usage-hook.mjs') });
  run(b);
  assert.deepEqual(json(join(b, '.claude.json')), json(join(a, '.claude.json')));
  assert.deepEqual(json(join(b, '.claude', 'settings.json')), json(join(a, '.claude', 'settings.json')));
  assert.ok(statSync(join(b, '.claude', 'usage-hook.mjs')).size > 1000, 'хук токенов вшит в сборку и записан');
  execFileSync('node', [join(b, '.claude', 'usage-hook.mjs')], { input: '{}', stdio: 'pipe' }); // хук самодостаточен и молча выходит без стенограммы
  run(b); // повтор — без дублей
  const st = json(join(b, '.claude', 'settings.json'));
  assert.deepEqual(st.permissions.allow, [ALLOW_RULE]); assert.equal(st.hooks.Stop.length, 1);
  const c = home();
  writeFileSync(join(c, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { type: 'http', url: 'https://x.test' } } }));
  run(c);
  const cfg = json(join(c, '.claude.json'));
  assert.equal(cfg.theme, 'dark'); assert.ok(cfg.mcpServers.other); assert.deepEqual(cfg.mcpServers.daetotyoma, serverConfig());
  const broken = home(); writeFileSync(join(broken, '.claude.json'), '{oops');
  run(broken); // битый файл — сессия стартует (|| true), файл не тронут
  assert.equal(readFileSync(join(broken, '.claude.json'), 'utf8'), '{oops');
  const noSite = home(); // сайт не отдал скрипт — тоже не падаем
  writeFileSync(join(bin, 'curl'), '#!/bin/sh\nexit 22\n', { mode: 0o755 });
  run(noSite);
});

test('строка окружения одна: та же в docs/MCP.md и на странице токена после найма', () => {
  const doc = readFileSync(new URL('../docs/MCP.md', import.meta.url), 'utf8');
  assert.ok(doc.includes(ROUTINE_SETUP_LINE), 'docs/MCP.md, «Рутины ролей»');
  const html = tokenHtml({ role: { id: 'analyst', name: 'Аналитик', kind: 'worker' }, token: 'dt_test' });
  assert.ok(html.includes(esc(ROUTINE_SETUP_LINE)), 'страница токена показывает строку');
});

test('инструкция v3: родные инструменты mcp__daetotyoma__, curl — только запасной путь', () => {
  const p = tokenPrompt();
  assert.ok(PROMPT_VERSION >= 3);
  assert.match(p, /mcp__daetotyoma__<команда>/);
  assert.match(p, /без curl/);
  assert.match(p, /в сессии нет — тот же сервер https:\/\/daetotyoma\.com\/mcp curl'ом/);
  assert.match(p, /«сайт через curl»/);
  assert.ok(!/resources\/read/.test(p), 'ресурсы — с сервера, а не руками JSON-RPC');
});

test('transport по User-Agent; catchup отдаёт его и при curl называет причину', async () => {
  assert.equal(transportOf('claude-code/2.1.332 (remote)'), 'mcp');
  assert.equal(transportOf('curl/8.5.0'), 'curl');
  assert.equal(transportOf(''), 'other');
  assert.equal(transportOf(undefined), 'other');
  const go = { counts: { queue: 0, overdue: 0, review: 0, replies: 0, events: 0 }, since: '2026-11-29T00:00:00.000Z', memo: 'm', brief: { text: 'b' } };
  const ctx = (ua) => ({ role: { id: 'analyst', kind: 'worker', skills: [] }, client: { ua }, callGo: async () => ({ ok: true, status: 200, data: go }) });
  const native = await run('catchup', ctx('claude-code/2.1.332 (remote)'), { prompt_version: String(PROMPT_VERSION) });
  assert.equal(native.data.transport, 'mcp');
  assert.ok(!/curl/.test(native.summary));
  const viaCurl = await run('catchup', ctx('curl/8.5.0'), { prompt_version: String(PROMPT_VERSION) });
  assert.equal(viaCurl.data.transport, 'curl');
  assert.match(viaCurl.summary, /^сайт через curl: в сессии нет сервера daetotyoma/);
});

test('хук токенов в настройках пользователя: рутина стартует над репозиторием, проектный .claude/settings.json ей не виден', () => {
  const cmd = hookCommand('/home/user/daetotyoma.com/scripts/usage-hook.mjs');
  assert.match(cmd, /^NODE_USE_ENV_PROXY=1 node /, 'без прокси окружения токен роли не подставится — сайт ответит 401');
  const h = home();
  mkdirSync(join(h, '.claude'));
  const other = { hooks: [{ type: 'command', command: 'echo stop' }] };
  writeFileSync(join(h, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [other], PreToolUse: [{ hooks: [{ type: 'command', command: 'x' }] }] } }));
  setup({ home: h, hookScript: '/old/place/usage-hook.mjs' });
  setup({ home: h });
  const stop = json(join(h, '.claude', 'settings.json')).hooks.Stop;
  assert.equal(stop.length, 2, 'чужой хук остался, хук токенов один — старый путь заменён, не продублирован');
  assert.deepEqual(stop[0], other);
  assert.equal(stop[1].hooks[0].command, hookCommand(HOOK));
  assert.ok(json(join(h, '.claude', 'settings.json')).hooks.PreToolUse, 'другие события не тронуты');
  const project = json(new URL('../.claude/settings.json', import.meta.url).pathname).hooks.Stop[0].hooks[0].command;
  assert.match(project, /^NODE_USE_ENV_PROXY=1 node .*usage-hook\.mjs/, 'тот же префикс у проектного хука');
});
