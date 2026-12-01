// «Команда» → «Табель» → «Доступы» (№330, просьба Тёмы №272): таблица роль × инструмент MCP строится из той же проверки, что делает
// сервер (visible / refusal в mcp-server.mjs, право роли — вход resolveRole в mcp-tokens.mjs), а не второй копией прав.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessModel, accessBody, whoOfRole } from '../functions/_lib/access.mjs';
import { ADMIN_CSS } from './setup/admin-css.mjs';
import { refusal } from '../functions/_lib/mcp-server.mjs';
import { resolveRole, forgetRoles } from '../functions/_lib/mcp-tokens.mjs';
import { COMMANDS } from '../functions/_lib/commands.mjs';
import { headBar } from '../functions/_lib/kanban.mjs';
import { header, sectionOf } from '../functions/_lib/html.mjs';
import { boardAdmin } from '../functions/_lib/board-http.mjs';
import { RIGHTS } from '../shared/org.mjs';

const DEPTS = [{ id: 'hq', name: 'Штаб' }, { id: 'site', name: 'Сайт' }];
const ROLES = [
  { id: 'admin', name: 'админ', kind: 'owner', mode: 'human', state: 'active' },
  { id: 'dev', name: 'Разработчик', kind: 'worker', mode: 'agent', state: 'active', dept: 'site', has_token: true },
  { id: 'lead', name: 'Тимлид', kind: 'lead', mode: 'agent', state: 'active', dept: 'site', has_token: true },
  { id: 'ceo', name: 'CEO', kind: 'ceo', mode: 'agent', state: 'active', dept: 'hq', has_token: true },
  { id: 'arch', name: 'Страж', kind: 'controller', mode: 'agent', state: 'active', dept: 'site', has_token: true },
  { id: 'design', name: 'Дизайнер', kind: 'worker', mode: 'agent', state: 'paused', dept: 'site', has_token: true },
  { id: 'plan', name: 'В плане', kind: 'worker', mode: 'agent', state: 'planned', dept: 'site' },
  { id: 'gone', name: 'Ушёл', kind: 'worker', mode: 'agent', state: 'fired', dept: 'site' },
  { id: 'mail', name: 'Почта', kind: 'human', mode: 'human', state: 'active' },
];

/** Кто за ролью так, как его увидит сервер: роль — по токену через resolveRole, Тёма — по OAuth владельца. */
async function serverWho(role) {
  forgetRoles();
  if (role.kind === 'owner') return resolveRole({}, async () => ({ ok: true, status: 200, data: { owner: true } }), 'Bearer dto_owner');
  return resolveRole({}, async () => ({ ok: true, status: 200, data: { role } }), `Bearer dt_${role.id}`);
}

test('доступы: каждая клетка таблицы совпадает с отказом сервера MCP для этой роли', async () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  assert.equal(m.groups.reduce((n, g) => n + g.tools.length, 0), COMMANDS.length, 'в таблице все инструменты реестра');
  for (const [j, col] of m.cols.entries()) {
    const who = await serverWho(col);
    const mine = whoOfRole(col);
    assert.deepEqual([mine.right, !!mine.admin, mine.kind], [who.right, !!who.admin, who.kind], `${col.id}: таблица видит роль так же, как вход MCP`);
    for (const g of m.groups) for (const t of g.tools) {
      const c = COMMANDS.find((x) => x.name === t.name);
      assert.equal(t.can[j], refusal(c, who, { paused: col.state === 'paused' ? '' : null }) === null, `${col.id} · ${t.name}`);
    }
  }
  const at = (id) => m.cols.findIndex((c) => c.id === id);
  assert.equal(m.counts[at('admin')], COMMANDS.length, 'Тёма может всё');
  assert.equal(m.counts[at('dev')], COMMANDS.filter((c) => c.scope !== 'admin').length, 'роль — всё, кроме «только Тёма»');
  assert.equal(m.counts[at('design')], COMMANDS.filter((c) => c.scope === 'read').length, 'пауза — только чтение');
});

test('доступы: колонки — Тёма и нанятые агенты по отделам из базы, руководитель первым; люди, план и уволенные — нет', () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  assert.deepEqual(m.cols.map((c) => c.id), ['admin', 'ceo', 'lead', 'design', 'dev', 'arch']);
  assert.deepEqual(m.cols.map((c) => c.dept_name), ['', 'Штаб', 'Сайт', 'Сайт', 'Сайт', 'Сайт']);
  assert.deepEqual(accessModel({}).cols.map((c) => c.kind), ['owner'], 'штат не получен — остаётся Тёма');
});

test('доступы: разметка — таблица в .scroll.wide, «да/нет» по клеткам, отделы шапкой, права словами из RIGHTS', () => {
  const html = accessBody({ m: accessModel({ roles: ROLES, departments: DEPTS }) });
  assert.ok(html.includes('<div class="scroll wide"><table class="ac-table">'));
  assert.ok(html.includes('<th colspan="4">Сайт</th>') && html.includes('<th colspan="1">Штаб</th>'));
  assert.ok(html.includes('title="Дизайнер · board_post: нет"') && html.includes('title="Разработчик · board_post: может"'));
  assert.ok(html.includes('На паузе сейчас: Дизайнер'));
  for (const text of Object.values(RIGHTS)) assert.ok(html.includes(text), text);
  assert.ok(!/<script|on[a-z]+=/i.test(html), 'без скриптов и обработчиков в атрибутах');
  assert.ok(/\.ac-[a-z ]+[^{]*\{[^}]*position:sticky/.test(ADMIN_CSS), 'имя инструмента не уезжает при прокрутке вбок');
});

test('«Доступы» — страница раздела «Команда» (бывш. «Табель» → «Доступы»): вкладок внутри страницы нет; страница из команды team', async () => {
  assert.equal(sectionOf('team.access').section.name, 'Команда');
  assert.ok(/aria-current="page">Доступы<\/a>/.test(header('team.access')) && /aria-current="page">Активность<\/a>/.test(header('team.activity')), 'страницы раздела — в шапке админки');
  for (const v of ['time', 'access', 'board']) assert.ok(!headBar('/admin/dashboard', v).includes('class="views'), `${v}: третьего уровня вкладок нет`);
  assert.ok(headBar('/admin/dashboard', 'access').includes('<h1>Доступы</h1>') && headBar('/admin/dashboard', 'time').includes('<h1>Активность</h1>'));
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const p = new URL(String(u)).pathname;
    if (p === '/api/team') return new Response(JSON.stringify({ roles: ROLES, departments: DEPTS }), { headers: { 'content-type': 'application/json' } });
    if (p === '/api/board') return new Response(JSON.stringify({ notes: [] }), { headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ error: 'нет' }), { status: 404 });
  };
  try {
    const url = new URL('https://daetotyoma.com/admin/team/access/');
    const env = { DASHBOARD_PASSWORD: 'x', GO_URL: 'https://go.test' };
    const res = await boardAdmin(new Request(url, { headers: { accept: 'text/html' } }), env, url, '', { view: 'access' });
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-security-policy').includes("script-src 'self'"));
    assert.ok(html.includes('<title>') && html.includes('доступы'));
    assert.ok(html.includes('<span>Разработчик</span>') && html.includes(`может, из ${COMMANDS.length}`));
    globalThis.fetch = async () => new Response('x', { status: 503 });
    const down = await (await boardAdmin(new Request(url, { headers: { accept: 'text/html' } }), env, url, '', { view: 'access' })).text();
    assert.ok(down.includes('Штат не получен'), 'воркер не ответил — сказано на самой странице');
  } finally { globalThis.fetch = real; }
});
