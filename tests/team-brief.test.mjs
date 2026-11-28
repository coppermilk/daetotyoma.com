// Бриф роли вместо своего текста в каждой рутине (решение Тёмы 28.11.2026: «одинаковая инструкция всем ролям, дальше они
// специализируются по роли»; бриф — в базе, правит только Тёма, Стратег предлагает): колонка brief и история team_briefs воркера go,
// GET/POST /api/team/<id>/brief, перенос из инструкций рутин (briefs-seed.mjs, только ролям без брифа), бриф в catchup, команды
// role_brief и team_brief, блок «Бриф роли» в «Штате». Запуск: npm test.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { migratedEnv } from './setup/d1.mjs';
import { handleTeam, tokenHash, getBrief, BRIEF_MAX, BRIEF_HISTORY, mayEditBrief } from '../workers/go/src/team.mjs';
import { migrate } from '../workers/go/src/schema.mjs';
import { catchup } from '../workers/go/src/catchup.mjs';
import { BRIEF_SEED, BRIEF_SEED_BY } from '../workers/go/src/briefs-seed.mjs';
import { run, COMMANDS } from '../functions/_lib/commands.mjs';
import { tokenPrompt } from '../functions/_lib/team.mjs';
import { rolePanel } from '../functions/_lib/org.mjs';

const GO = 'https://go.test';
let env;
beforeEach(async () => {
  env = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, name, kind] of [['strateg', 'Стратег-CEO', 'ceo'], ['analyst', 'Аналитик', 'worker'], ['architect', 'Страж архитектуры', 'controller']]) {
    await env.DB.prepare("INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?5)").bind(id, name, kind, await tokenHash(`dt_${id}`), at).run();
  }
});
const api = async (method, path, body) => {
  const url = new URL(`${GO}${path}`);
  const res = await handleTeam(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), env, url, url.pathname.split('/').filter(Boolean));
  return { status: res.status, body: await res.json() };
};
const callGo = async (path, init = {}) => { const r = await api(init.method || 'GET', path, init.body ? JSON.parse(init.body) : undefined); return { ok: r.status < 400, status: r.status, data: r.body }; };

test('права: бриф правит только Тёма; ceo и остальные — 403; владельцу, людям и уволенным брифа нет', async () => {
  const owner = { kind: 'owner' };
  assert.ok(mayEditBrief(owner, { kind: 'worker', state: 'active' }) && mayEditBrief(owner, { kind: 'ceo', state: 'planned' }));
  for (const target of [{ kind: 'owner', state: 'active' }, { kind: 'human', state: 'active' }, { kind: 'worker', state: 'fired' }]) assert.ok(!mayEditBrief(owner, target));
  for (const actor of ['strateg', 'analyst', 'architect', '']) assert.equal((await api('POST', '/api/team/analyst/brief', { text: 'ЗОНА: x', actor_id: actor })).status, 403, actor || 'без роли');
  assert.match((await api('POST', '/api/team/analyst/brief', { text: 'x', actor_id: 'strateg' })).body.error, /правит только Тёма/);
});

test('запись: текст целиком, кто и когда; прежняя версия — в историю (последние BRIEF_HISTORY); пустой снимает; предел длины', async () => {
  const w1 = await api('POST', '/api/team/analyst/brief', { text: 'ЗОНА: числа\r\n\r\n\r\nМЕТРИКА: 0  \n', actor_id: 'admin' });
  assert.equal(w1.status, 200);
  assert.equal(w1.body.brief.text, 'ЗОНА: числа\n\nМЕТРИКА: 0', 'переносы строк чистятся, как у заметок');
  assert.equal(w1.body.brief.by, 'админ');
  assert.equal(w1.body.role.has_brief, true);
  assert.equal((await api('POST', '/api/team/analyst/brief', { text: 'ЗОНА: числа\n\nМЕТРИКА: 0', actor_id: 'admin' })).body.unchanged, true, 'тот же текст — без новой версии');
  for (let i = 0; i < BRIEF_HISTORY + 3; i++) await api('POST', '/api/team/analyst/brief', { text: `версия ${i}`, actor_id: 'admin' });
  const got = await api('GET', `/api/team/analyst/brief?history=${BRIEF_HISTORY}`);
  assert.equal(got.body.brief.text, `версия ${BRIEF_HISTORY + 2}`);
  assert.equal(got.body.history.length, BRIEF_HISTORY, 'история не растёт бесконечно');
  assert.equal(got.body.history[0].text, `версия ${BRIEF_HISTORY + 1}`, 'новые сверху');
  const cleared = await api('POST', '/api/team/analyst/brief', { text: '', actor_id: 'admin' });
  assert.equal(cleared.body.brief, null);
  assert.equal(cleared.body.role.has_brief, false);
  assert.equal((await api('POST', '/api/team/analyst/brief', { text: 'я'.repeat(BRIEF_MAX + 1), actor_id: 'admin' })).status, 400);
  assert.equal((await api('GET', '/api/team/nobody/brief')).status, 404);
});

test('перенос из инструкций рутин: только ролям без брифа; правленое и снятое Тёмой не трогается', async () => {
  await api('POST', '/api/team/analyst/brief', { text: 'правка Тёмы', actor_id: 'admin' });
  await api('POST', '/api/team/architect/brief', { text: '', actor_id: 'admin' });
  env.DB.raw.prepare("DELETE FROM meta WHERE k = 'schema:version'").run(); // следующий деплой со сменой схемы
  await migrate(env);
  const strateg = await getBrief(env, 'strateg');
  assert.equal(strateg.text, BRIEF_SEED.strateg);
  assert.equal(strateg.by, BRIEF_SEED_BY);
  assert.equal((await getBrief(env, 'analyst')).text, 'правка Тёмы');
  assert.equal(await getBrief(env, 'architect'), null, 'снятый бриф не возвращается');
});

test('перенос: у каждой из 21 роли — своё без общего шаблона: зона и метрика есть, шаблона, токенов и общих правил нет', () => {
  assert.equal(Object.keys(BRIEF_SEED).length, 21);
  for (const [id, text] of Object.entries(BRIEF_SEED)) {
    assert.ok(text.startsWith('Ты — ') && text.includes(`роль \`${id}\``), `${id}: первая строка — кто это`);
    assert.ok(text.includes('ЗОНА') && text.includes('МЕТРИКА'), `${id}: зона и метрика`);
    for (const bad of ['шаблон v', '\nКАЖДЫЙ ЗАПУСК\n', '\nПРАВИЛА\n', 'Bearer', 'skill://', 'dt_', 'Киев']) assert.ok(!text.includes(bad), `${id}: без «${bad}»`);
    assert.ok([...text].length <= BRIEF_MAX, `${id}: не длиннее предела`);
  }
});

test('catchup отдаёт бриф роли вне бюджета ответа', async () => {
  await api('POST', '/api/team/analyst/brief', { text: 'Ш'.repeat(9000), actor_id: 'admin' });
  const out = await catchup(env, 'analyst');
  assert.equal(out.brief.text.length, 9000, 'длинный бриф не срезается лимитом 8 КБ');
  assert.equal((await catchup(env, 'strateg')).brief, null);
});

test('команды: role_brief — свой или любой роли, история только Тёме; team_brief — только Тёма; в MCP роли team_brief не видна', async () => {
  await api('POST', '/api/team/analyst/brief', { text: 'v1', actor_id: 'admin' });
  await api('POST', '/api/team/analyst/brief', { text: 'v2', actor_id: 'admin' });
  const own = await run('role_brief', { role: { id: 'analyst', kind: 'worker' }, callGo }, {});
  assert.equal(own.data.brief.text, 'v2');
  assert.equal(own.data.history, undefined, 'роли — без истории');
  const ceo = await run('role_brief', { role: { id: 'strateg', kind: 'ceo' }, callGo }, { id: 'analyst' });
  assert.equal(ceo.data.brief.text, 'v2', 'ceo читает чужой бриф, чтобы предложить правку');
  const owner = await run('role_brief', { role: { id: 'admin', kind: 'owner' }, callGo }, { id: 'analyst' });
  assert.deepEqual(owner.data.history.map((h) => h.text), ['v1']);
  assert.ok(!(await run('team_brief', { role: { id: 'strateg', kind: 'ceo' }, callGo }, { id: 'analyst', text: 'x' })).ok);
  const w = await run('team_brief', { role: { id: 'admin', kind: 'owner', name: 'админ' }, callGo }, { id: 'analyst', text: 'v3' });
  assert.ok(w.ok && /бриф записан, 2 знаков/.test(w.summary));
  assert.equal(COMMANDS.find((c) => c.name === 'team_brief').scope, 'admin');
  assert.equal(COMMANDS.find((c) => c.name === 'role_brief').scope, 'read');
});

test('инструкция рутины v2 — одна на все роли: роль берёт бриф и скиллы из catchup', () => {
  const p = tokenPrompt();
  assert.equal(p, tokenPrompt({ role: { id: 'x', name: 'Икс', kind: 'worker' } }));
  assert.ok(p.includes('brief') && p.includes('skills') && p.includes('Брифа нет') && p.includes('Свой бриф не правишь'));
  assert.ok(!/ЗОНА —|МЕТРИКА:|РАСПИСАНИЕ:/.test(p), 'своего у роли в инструкции нет');
});

test('«Штат»: блок «Бриф роли» — текст в поле, кто и когда, прежние версии; у людей блока нет', () => {
  const roles = [
    { id: 'admin', name: 'админ', kind: 'owner', state: 'active' },
    { id: 'analyst', name: 'Аналитик', kind: 'worker', reports_to: 'admin', state: 'active' },
    { id: 'mail', name: 'почта', kind: 'human', reports_to: 'admin', state: 'active' },
  ];
  const work = { brief: { brief: { text: 'ЗОНА: <числа>', by: 'админ', at: '2026-11-28T20:00:00.000Z' }, history: [{ id: 1, text: 'старое', by: 'перенос', at: '2026-11-28T19:00:00.000Z', chars: 6 }] } };
  const html = rolePanel({ t: { roles, departments: [] }, roles, base: '/admin/dashboard', id: 'analyst', work });
  assert.match(html, /action="\/admin\/dashboard\/team\/analyst\/brief"/);
  assert.match(html, /<textarea name="text"[^>]*>ЗОНА: &lt;числа&gt;<\/textarea>/, 'текст брифа экранирован');
  assert.match(html, /Прежние версии \(1\)/);
  assert.ok(!rolePanel({ t: { roles, departments: [] }, roles, base: '/admin/dashboard', id: 'mail', work }).includes('/brief"'));
});
