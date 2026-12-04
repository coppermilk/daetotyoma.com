// Модель запуска роли в GitHub Actions: поле agent_model в карточке роли, команда team_model (права по дереву, причина обязательна,
// смена — заметкой на доску) и выбор модели раннером (scripts/agents.mjs → pickModel). Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migratedEnv } from './setup/d1.mjs';
import { parseAgentModel } from '../shared/wake.mjs';
import { handleTeam, tokenHash } from '../workers/go/src/team.mjs';
import { loadRegistry, findAgent, pickModel, siteModel } from '../scripts/agents.mjs';

test('parseAgentModel: «провайдер/модель», как в agents.json; пусто — снять; остальное — ошибка', () => {
  assert.deepEqual(parseAgentModel('cloudflare/anthropic/claude-sonnet-5-5'), { model: 'cloudflare/anthropic/claude-sonnet-5-5', provider: 'cloudflare' });
  assert.deepEqual(parseAgentModel('  '), { model: null });
  for (const bad of ['claude', 'Cloud/x', 'cloudflare/', '/x', 'cloudflare/модель', `cloudflare/${'x'.repeat(130)}`]) assert.ok(parseAgentModel(bad).error, bad);
});

async function teamEnv() {
  const e = await migratedEnv();
  const at = new Date().toISOString();
  const rows = [['ceo', 'Стратег-CEO', 'ceo', 'admin'], ['lead-site', 'Тимлид сайта', 'lead', 'ceo'], ['lead-brand', 'Тимлид бренда', 'lead', 'ceo'], ['dev', 'Разработчик', 'worker', 'lead-site'], ['qa', 'Страж', 'controller', 'lead-site']];
  for (const [id, name, kind, boss] of rows) await e.DB.prepare("INSERT INTO team_roles (id, name, kind, reports_to, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?6, ?6)").bind(id, name, kind, boss, await tokenHash(`dt_${id}`), at).run();
  return e;
}
const post = async (e, id, body) => {
  const url = new URL(`https://go.test/api/team/${id}/model`);
  const res = await handleTeam(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), e, url, url.pathname.split('/').filter(Boolean));
  return { status: res.status, body: await res.json() };
};
const notes = async (e) => (await e.DB.prepare("SELECT author, kind, text FROM board_notes WHERE text LIKE 'Модель запуска роли%' ORDER BY id").all()).results;
const M = 'openrouter/anthropic/claude-opus-5-5', REASON = 'Сонет три раза подряд сдал PR с красными тестами';

test('POST /model: руководитель меняет модель своему работнику, причина уходит заметкой на доску от его имени', async () => {
  const e = await teamEnv();
  const r = await post(e, 'dev', { model: M, reason: REASON, actor_id: 'lead-site' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.role.agent_model, r.body.role.agent_model_by, r.body.role.agent_model_reason], [M, 'Тимлид сайта', REASON]);
  assert.ok(r.body.note?.id, 'заметка на доске');
  const [n] = await notes(e);
  assert.equal(n.author, 'Тимлид сайта');
  assert.equal(n.kind, 'note');
  assert.ok(n.text.includes(`из agents.json → ${M}`) && n.text.includes(REASON), n.text);
  // та же модель второй раз — без новой заметки
  const again = await post(e, 'dev', { model: M, reason: REASON, actor_id: 'lead-site' });
  assert.equal(again.body.unchanged, true);
  assert.equal((await notes(e)).length, 1);
  // снять — тоже с причиной и заметкой
  const off = await post(e, 'dev', { model: '', reason: 'Опус дорог, задачи у роли простые', actor_id: 'lead-site' });
  assert.equal(off.body.role.agent_model, null);
  assert.match((await notes(e))[1].text, /→ снята, снова из agents\.json/);
});

test('POST /model: права по дереву — ceo своим прямым, руководитель своим, себе, чужим и независимой проверке — 403; Тёма — всем', async () => {
  const e = await teamEnv();
  assert.equal((await post(e, 'lead-site', { model: M, reason: REASON, actor_id: 'ceo' })).status, 200, 'ceo — руководителю отдела');
  assert.equal((await post(e, 'dev', { model: M, reason: REASON, actor_id: 'ceo' })).status, 403, 'работника руководителя — руководитель');
  assert.equal((await post(e, 'dev', { model: M, reason: REASON, actor_id: 'lead-brand' })).status, 403, 'чужой отдел');
  assert.equal((await post(e, 'qa', { model: M, reason: REASON, actor_id: 'lead-site' })).status, 403, 'независимая проверка');
  assert.equal((await post(e, 'dev', { model: M, reason: REASON, actor_id: 'dev' })).status, 403, 'себе');
  assert.equal((await post(e, 'qa', { model: M, reason: REASON, actor_id: 'admin' })).status, 200, 'Тёма — любой роли-агенту');
});

test('POST /model: без причины, с короткой причиной, без model и с моделью не того вида — 400, в базе ничего не меняется', async () => {
  const e = await teamEnv();
  const noReason = await post(e, 'dev', { model: M, actor_id: 'lead-site' });
  assert.equal(noReason.status, 400);
  assert.match(noReason.body.error, /reason/);
  assert.equal((await post(e, 'dev', { model: M, reason: 'надо', actor_id: 'lead-site' })).status, 400);
  assert.equal((await post(e, 'dev', { reason: REASON, actor_id: 'lead-site' })).status, 400);
  assert.equal((await post(e, 'dev', { model: 'Opus 5.5', reason: REASON, actor_id: 'lead-site' })).status, 400);
  assert.equal((await e.DB.prepare("SELECT agent_model FROM team_roles WHERE id = 'dev'").first()).agent_model, null);
  assert.equal((await notes(e)).length, 0);
});

test('pickModel: вписанная при запуске → модель роли с сайта → agents.json; сайт молчит или провайдера нет — файл и предупреждение', () => {
  const registry = loadRegistry();
  const agent = findAgent(registry.agents, 'coding-agent');
  assert.deepEqual(pickModel(registry, agent, { override: 'bedrock/x', site: M }), { ref: 'bedrock/x', source: 'input', warning: null });
  assert.deepEqual(pickModel(registry, agent, { site: M }), { ref: M, source: 'site', warning: null });
  assert.deepEqual(pickModel(registry, agent, { site: null }), { ref: agent.model, source: 'file', warning: null });
  const down = pickModel(registry, agent, { siteError: 'нет ответа за 20 с' });
  assert.deepEqual([down.ref, down.source], [agent.model, 'file']);
  assert.match(down.warning, /нет ответа/);
  const unknown = pickModel(registry, agent, { site: 'nosuch/model' });
  assert.deepEqual([unknown.ref, unknown.source], [agent.model, 'file']);
  assert.match(unknown.warning, /провайдера «nosuch» нет в agents\.json/);
  assert.equal(pickModel(registry, agent, { site: 'garbage' }).source, 'file');
});

test('siteModel: сайт недоступен — ошибка словами, а не исключение', async () => {
  const r = await siteModel('dt_test', { url: 'http://127.0.0.1:9/mcp', timeoutMs: 3000 });
  assert.ok(r.error && !r.model, JSON.stringify(r));
});
