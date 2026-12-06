// Модель роли-агента Actions: выпадающий список в карточке роли (default и разрешённые маршруты), проверка списка в команде team_wake,
// сразу выставленная модель в воркере go (без задачи Тёме), маршрут шлюза с косой чертой как допустимое имя. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { migratedEnv } from './setup/d1.mjs';
import { render as renderAgentsGen, TARGET as AGENTS_GEN } from '../scripts/agents-gen.mjs';
import { agentForRole, modelOptions, modelAllowed } from '../shared/agent-registry.mjs';
import { parseModel } from '../shared/wake.mjs';
import { command } from '../functions/_lib/commands.mjs';
import { roleBody } from '../functions/_lib/role.mjs';
import { handleTeam, tokenHash } from '../workers/go/src/team.mjs';

const AGENT = { id: 'a1', role: 'a1', model: 'cloudflare/dynamic/sonnet', models: ['cloudflare/dynamic/sonnet', 'cloudflare/dynamic/haiku'] };

test('agentForRole и modelOptions: агент Actions находится по роли; список — default и разрешённые, текущее вне списка остаётся видимым', () => {
  assert.equal(agentForRole('coding-agent')?.id, 'coding-agent');
  assert.equal(agentForRole('analyst'), null, 'роль рутины Claude Code — не агент Actions');
  assert.deepEqual(modelOptions(AGENT).map(([v]) => v), ['', 'cloudflare/dynamic/sonnet', 'cloudflare/dynamic/haiku']);
  assert.equal(modelOptions(AGENT)[0][1], 'default — по подписке Anthropic');
  const odd = modelOptions(AGENT, 'openrouter/old/model');
  assert.deepEqual(odd.at(-1), ['openrouter/old/model', 'openrouter/old/model (вне списка)']);
  assert.deepEqual(modelOptions(null), []);
  assert.equal(modelAllowed(AGENT, ''), true, 'пусто — default');
  assert.equal(modelAllowed(AGENT, 'cloudflare/dynamic/haiku'), true);
  assert.equal(modelAllowed(AGENT, 'openrouter/evil/m'), false);
  assert.equal(modelAllowed(null, 'любая'), true, 'у роли рутины список не проверяется');
});

test('parseModel: маршрут шлюза «провайдер/модель» допустим, разметка по-прежнему нет', () => {
  assert.deepEqual(parseModel('cloudflare/dynamic/haiku'), { model: 'cloudflare/dynamic/haiku' });
  assert.ok(parseModel('<b>x</b>').error);
  assert.ok(parseModel('/начало').error);
});

const roleCard = (roleId, model) => {
  const me = { id: roleId, name: `Роль ${roleId}`, kind: 'worker', mode: 'agent', state: 'active', has_token: true, reports_to: 'admin', model: model || null, model_ok: null, model_waits: !!model };
  const roles = [{ id: 'admin', name: 'админ', kind: 'owner', state: 'active' }, me];
  return roleBody({ t: { roles, departments: [], days: 30 }, roles, base: '/admin/dashboard', id: roleId, tab: 'launch', wake: null, tasks: [] });
};

test('карточка роли: у агента Actions — выпадающий список с default и разрешёнными, без «ждёт Тёму»; у роли рутины — прежний текст', () => {
  const html = roleCard('coding-agent', 'cloudflare/dynamic/ergo');
  assert.match(html, /<select name="model">/);
  assert.ok(html.includes('<option value="">default — по подписке Anthropic</option>'), 'default — подписка Anthropic');
  assert.ok(html.includes('<option value="cloudflare/dynamic/ergo" selected>'), 'выбранная модель отмечена');
  assert.equal((html.match(/name="model"/g) || []).length, 1, 'поле модели одно: скрытого дубля нет');
  assert.equal(html.includes('Ждёт тебя'), false);
  const routine = roleCard('analyst', 'Haiku 5.5');
  assert.ok(routine.includes('Задаётся в рутине') && !routine.includes('<select name="model">'));
});

test('team_wake: агенту Actions модель вне списка не ставится, из списка и default — ставятся с признаком applied; роли рутины — без признака', async () => {
  const sent = [];
  const ctx = { role: { kind: 'worker', id: 'lead-site' }, callGo: async (path, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, data: { role: { id: 'x', name: 'X', model: 'm' } } }; } };
  const wake = command('team_wake');
  const bad = await wake.run(ctx, { id: 'coding-agent', model: 'openrouter/evil/m' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /не разрешена/);
  assert.equal(sent.length, 0, 'до воркера не дошло');
  assert.equal((await wake.run(ctx, { id: 'coding-agent', model: 'cloudflare/dynamic/ergo' })).ok, true);
  assert.equal(sent[0].applied, true);
  assert.equal((await wake.run(ctx, { id: 'coding-agent', model: '' })).ok, true, 'default — пусто');
  assert.equal(sent[1].applied, true);
  assert.equal((await wake.run(ctx, { id: 'analyst', model: 'Haiku 5.5' })).ok, true);
  assert.equal(sent[2].applied, undefined, 'у роли рутины щелчок остаётся');
});

test('воркер go: applied — модель сразу выставлена, задачи Тёме нет; без applied прежнее поведение (задача и «ждёт Тёму»)', async () => {
  const e = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, kind, boss] of [['lead-site', 'lead', 'admin'], ['dev', 'worker', 'lead-site']]) {
    await e.DB.prepare("INSERT INTO team_roles (id, name, kind, reports_to, state, token_hash, created_at, updated_at) VALUES (?1, ?1, ?2, ?3, 'active', ?4, ?5, ?5)").bind(id, kind, boss, await tokenHash(`dt_${id}`), at).run();
  }
  const post = async (body) => {
    const url = new URL('https://go.test/api/team/dev/wake');
    const res = await handleTeam(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), e, url, url.pathname.split('/').filter(Boolean));
    return { status: res.status, body: await res.json() };
  };
  const a = await post({ model: 'cloudflare/dynamic/haiku', applied: true, actor_id: 'lead-site', reason: 'Тесты три запуска подряд красные' });
  assert.equal(a.status, 200);
  assert.equal(a.body.role.model, 'cloudflare/dynamic/haiku');
  assert.equal(a.body.role.model_waits, false, 'щелчок в рутине не нужен');
  assert.equal(a.body.owner_task, undefined);
  assert.equal((await post({ model: '', applied: true, actor_id: 'lead-site', reason: 'Тесты три запуска подряд красные' })).body.role.model_waits, false, 'default снимает без ожидания');
  const b = await post({ model: 'Model X', actor_id: 'lead-site', reason: 'Тесты три запуска подряд красные' });
  assert.equal(b.body.role.model_waits, true, 'без applied — как раньше');
  assert.ok(b.body.owner_task?.task_no);
});

test('shared/agents.gen.mjs не разошёлся с .github/agents.json (лечится: npm run agents:gen)', () => {
  const registry = JSON.parse(fs.readFileSync(new URL('../.github/agents.json', import.meta.url), 'utf8'));
  assert.equal(fs.readFileSync(AGENTS_GEN, 'utf8'), renderAgentsGen(registry), 'shared/agents.gen.mjs устарел: выполните npm run agents:gen и закоммитьте файл');
  for (const a of registry.agents) assert.ok(a.models === undefined || a.models.includes(a.model) || a.models.length === 0, `у ${a.id} модель по умолчанию вне списка models`);
});
