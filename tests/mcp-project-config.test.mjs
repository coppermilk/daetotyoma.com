// Проектный .mcp.json (docs/MCP.md, «Подключение»): облачные сессии и рутины с этим репозиторием получают инструменты MCP сайта
// от своей роли — токен подставляет окружение, — а не через коннектор владельца. В файле только адрес: токена и заголовков нет,
// иначе секрет попал бы в репозиторий, а сессия перестала бы зависеть от своего окружения. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SITE_URL } from '../shared/site.mjs';

test('.mcp.json: один сервер — MCP сайта по адресу из shared/site.mjs, без заголовков и токенов', () => {
  const raw = readFileSync(new URL('../.mcp.json', import.meta.url), 'utf8');
  const { mcpServers } = JSON.parse(raw);
  assert.deepEqual(Object.keys(mcpServers), ['daetotyoma']);
  assert.deepEqual(mcpServers.daetotyoma, { type: 'http', url: `${SITE_URL}/mcp` });
  assert.ok(!/authorization|bearer|dt_|dto_|token/i.test(raw), 'токен роли подставляет окружение, в файле его быть не может');
});

test('.claude/settings.json: без вопроса — только инструменты сервера из .mcp.json (коннектор владельца по-прежнему спрашивает)', () => {
  const settings = JSON.parse(readFileSync(new URL('../.claude/settings.json', import.meta.url), 'utf8'));
  const { mcpServers } = JSON.parse(readFileSync(new URL('../.mcp.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(settings), ['permissions']);
  assert.deepEqual(settings.permissions, { allow: Object.keys(mcpServers).map((name) => `mcp__${name}`) });
});
