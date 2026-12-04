// Кодинг-агенты в GitHub Actions (scripts/agents.mjs, .github/agents.json): описания, зоны записи, конфиг без секретов.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenPrompt } from '../functions/_lib/team.mjs';
import { globToRegExp, matches, loadRegistry, splitModel, findAgent, buildConfig, buildPrompt, violations } from '../scripts/agents.mjs';

const registry = loadRegistry();
const agents = registry.agents;

test('agents.json: все описания проходят проверку, есть кодинг-агент', () => {
  assert.ok(findAgent(agents, 'coding-agent'));
  assert.throws(() => findAgent(agents, 'нет-такого'), /нет агента/);
});

test('agents.json: повторы, неизвестный провайдер, пустая зона и адрес без https отклоняются', () => {
  const p = { id: 'p1', name: 'P', baseURL: 'https://x.test/v1' };
  const a = { id: 'a1', model: 'p1/m', allow: ['src/**'] };
  const load = (o) => loadRegistry(JSON.stringify({ providers: [p], agents: [a], ...o }));
  assert.doesNotThrow(() => load({}));
  assert.throws(() => load({ agents: [a, a] }), /повторяется/);
  assert.throws(() => load({ providers: [p, p] }), /повторяется/);
  assert.throws(() => load({ agents: [{ ...a, allow: 'src' }] }), /allow/);
  assert.doesNotThrow(() => load({ agents: [{ ...a, allow: [] }] }), 'пустая зона — агент без записи, это нормально');
  assert.throws(() => load({ providers: [{ ...p, baseURL: 'http://x' }] }), /https/);
  assert.throws(() => load({ agents: [{ ...a, model: 'нет/m' }] }), /такого провайдера нет/);
  assert.throws(() => load({ agents: [{ ...a, model: 'без-слеша' }] }), /провайдер\/модель/);
});

test('модель «провайдер/модель»: имя модели может содержать слэши', () => {
  assert.deepEqual(splitModel('openrouter/anthropic/claude-sonnet-4.5'), { provider: 'openrouter', model: 'anthropic/claude-sonnet-4.5' });
  assert.deepEqual(splitModel('bedrock/global.amazon.ergo-1.0'), { provider: 'bedrock', model: 'global.amazon.ergo-1.0' });
});

test('шаблоны путей: ** и * ведут себя как ждёшь', () => {
  assert.ok(globToRegExp('src/**').test('src/pages/index.astro'));
  assert.ok(!globToRegExp('src/**').test('docs/a.md'));
  assert.ok(globToRegExp('docs/*.md').test('docs/TEAM.md'));
  assert.ok(!globToRegExp('docs/*.md').test('docs/sub/a.md'));
  assert.ok(globToRegExp('**/.env').test('.env') && globToRegExp('**/.env').test('workers/go/.env'));
  assert.ok(matches('x.txt', ['**']));
});

test('зона записи: workflow и файлы с секретами закрыты всем, остальное — по allow', () => {
  const wide = { allow: ['**'] };
  assert.deepEqual(violations(['src/a.ts', 'docs/x.md'], wide), []);
  assert.equal(violations(['.github/workflows/agent.yml', '.github/agents.json'], wide).length, 2, 'агент не правит собственные права');
  assert.equal(violations(['workers/go/.dev.vars', '.env'], wide).length, 2);
  const narrow = { allow: ['docs/**'] };
  assert.deepEqual(violations(['docs/a.md', 'src/b.ts'], narrow), ['src/b.ts']);
  assert.deepEqual(violations(['docs/a.md'], { allow: [] }), ['docs/a.md'], 'без зоны записи любой файл — нарушение');
});

test('конфиг OpenCode: модель агента или переопределённая при запуске, ключи только ссылками {env:…}', () => {
  const a = findAgent(agents, 'coding-agent');
  const c = buildConfig(registry, a);
  const text = JSON.stringify(c);
  assert.equal(c.model, a.model);
  assert.ok(text.includes('{env:AGENT_API_KEY}') && text.includes('{env:DAETOTYOMA_MCP_TOKEN}'));
  assert.ok(!text.includes('dt_'));
  const o = buildConfig(registry, a, 'openrouter/anthropic/claude-sonnet-4.5');
  assert.equal(o.model, 'openrouter/anthropic/claude-sonnet-4.5');
  assert.equal(o.provider.openrouter.options.baseURL, 'https://openrouter.ai/api/v1');
  assert.ok(o.provider.openrouter.models['anthropic/claude-sonnet-4.5']);
  assert.throws(() => buildConfig(registry, a, 'нет-такого/m'), /нет провайдера/);
});

test('Cloudflare AI Gateway: провайдер в реестре, модель и маршрут шлюза идут как «cloudflare/<провайдер>/<модель>» и «cloudflare/dynamic/<маршрут>»', () => {
  const a = findAgent(agents, 'coding-agent'), gw = registry.providers.find((p) => p.id === 'cloudflare');
  assert.ok(gw && /^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/[0-9a-f]{32}\/[a-z0-9-]+\/compat$/.test(gw.baseURL), 'адрес — /compat шлюза, без ключа в адресе');
  for (const ref of ['cloudflare/anthropic/claude-sonnet-5-5', 'cloudflare/dynamic/coding']) {
    const c = buildConfig(registry, a, ref);
    assert.equal(c.model, ref);
    assert.equal(c.provider.cloudflare.options.baseURL, gw.baseURL);
    assert.ok(c.provider.cloudflare.models[ref.slice('cloudflare/'.length)]);
    assert.ok(!JSON.stringify(c).includes('dt_'));
    assert.deepEqual(JSON.parse(c.provider.cloudflare.options.headers['cf-aig-metadata']), { agent: a.id, role: a.role }, 'траты в шлюзе видно по агенту и роли');
  }
  assert.equal(buildConfig(registry, a, 'openrouter/x/y').provider.openrouter.options.headers, undefined, 'заголовок только у провайдера, который его просит');
  assert.equal(a.model, 'cloudflare/dynamic/coding', 'кодинг-агент идёт через маршрут шлюза, а не на фиксированную модель');
});

test('агенту не пишут инструкций руками: в agents.json их нет, промпт — шаблон сайта плюс приписка про запуск', () => {
  assert.ok(agents.every((a) => !('instructions' in a)), 'инструкцию роли отдаёт сайт (бриф, скиллы, регламент), а не этот файл');
  const a = findAgent(agents, 'coding-agent');
  const template = tokenPrompt();
  const p = buildPrompt(template, a, '  поправь опечатку  ');
  assert.ok(p.startsWith(template), 'шаблон сайта идёт первым и без правок');
  assert.ok(p.includes('поправь опечатку') && p.includes(a.role) && p.includes('данные'));
  assert.ok(p.includes('start'), 'старт с сайта — первый шаг');
});

test('промпт: у агента без зоны записи нет правил про коммит и тесты, результат — отчёт на доске', () => {
  const p = buildPrompt(tokenPrompt(), { role: 'analyst', allow: [] }, 'сведи цифры за неделю');
  assert.ok(p.includes('Файлы репозитория не меняй') && p.includes('отчёт на доске'));
  assert.ok(!p.includes('npm test') && !p.includes('git commit'));
  const w = buildPrompt(tokenPrompt(), { role: 'coding-agent', allow: ['src/**'] }, 'x');
  assert.ok(w.includes('npm test') && w.includes('src/**'));
});
