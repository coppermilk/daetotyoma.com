// Кодинг-агенты в GitHub Actions (scripts/coding-agents.mjs, .github/agents.json): описания, зоны записи, конфиг без секретов.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globToRegExp, matches, loadAgents, findAgent, buildConfig, buildPrompt, violations } from '../scripts/coding-agents.mjs';

const agents = loadAgents();

test('agents.json: все описания проходят проверку, есть кодинг-агент', () => {
  assert.ok(findAgent(agents, 'coding-agent'));
  assert.throws(() => findAgent(agents, 'нет-такого'), /нет агента/);
});

test('agents.json: повтор id, пустая зона и адрес без https отклоняются', () => {
  const a = { id: 'a1', provider: { id: 'p', model: 'm', baseURL: 'https://x.test/v1' }, instructions: 'i', allow: ['src/**'] };
  assert.doesNotThrow(() => loadAgents(JSON.stringify({ agents: [a] })));
  assert.throws(() => loadAgents(JSON.stringify({ agents: [a, a] })), /повторяется/);
  assert.throws(() => loadAgents(JSON.stringify({ agents: [{ ...a, allow: [] }] })), /allow/);
  assert.throws(() => loadAgents(JSON.stringify({ agents: [{ ...a, provider: { ...a.provider, baseURL: 'http://x' } }] })), /https/);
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
  assert.deepEqual(violations(['.github/workflows/coding-agent.yml', '.github/agents.json'], wide).length, 2, 'агент не правит собственные права');
  assert.deepEqual(violations(['workers/go/.dev.vars', '.env'], wide).length, 2);
  const narrow = { allow: ['docs/**'] };
  assert.deepEqual(violations(['docs/a.md', 'src/b.ts'], narrow), ['src/b.ts']);
});

test('конфиг OpenCode: ключи только ссылками {env:…}, MCP — только если есть токен роли', () => {
  const a = findAgent(agents, 'coding-agent');
  const withMcp = JSON.stringify(buildConfig(a, { hasMcp: true }));
  const without = buildConfig(a, { hasMcp: false });
  assert.ok(withMcp.includes('{env:AGENT_API_KEY}') && withMcp.includes('{env:DAETOTYOMA_MCP_TOKEN}'));
  assert.ok(!withMcp.includes('dt_'));
  assert.equal(without.mcp, undefined);
  assert.equal(without.model, `${a.provider.id}/${a.provider.model}`);
});

test('промпт: задача отмечена как данные, зона и роль названы', () => {
  const a = findAgent(agents, 'coding-agent');
  const p = buildPrompt(a, '  поправь опечатку  ');
  assert.ok(p.includes('данные от человека') && p.includes('поправь опечатку') && p.includes(a.role));
});
