// Скиллы MCP (расширение io.modelcontextprotocol/skills; functions/_lib/skills.mjs, functions/mcp.js; решение Тёмы 28.11.2026
// «реализуй современный MCP»): список SKILLS из реестра, записи с хешами и размерами, чтение файлов, skills/get, обе эпохи протокола.
// Запуск: npm test.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { migratedEnv } from './setup/d1.mjs';
import { handleTeam, tokenHash } from '../workers/go/src/team.mjs';
import { onRequest as mcp } from '../functions/mcp.js';
import { forgetRoles } from '../functions/_lib/mcp-tokens.mjs';
import { SKILLS, RESOURCES, PROMPTS } from '../functions/_lib/commands.mjs';
import { NAME_RE, DESCRIPTION_MAX, SKILLS_EXTENSION, buildSkills } from '../functions/_lib/skills.mjs';

const ORIGIN = 'https://daetotyoma.com';
const GO = 'https://go.test';
const V = '2026-07-28';
const META = { 'io.modelcontextprotocol/protocolVersion': V, 'io.modelcontextprotocol/clientCapabilities': {} };

let goEnv, env, docs;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === 'string' ? input : input.url);
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  const parts = url.pathname.split('/').filter(Boolean);
  return handleTeam(new Request(url, { method: init.method || 'GET', headers: init.headers, body: init.body }), goEnv, url, parts);
};

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = 'pw';
  const at = new Date().toISOString();
  await goEnv.DB.prepare("INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES ('analyst', 'Аналитик', 'worker', 'active', ?1, ?2, ?2)").bind(await tokenHash('dt_analyst'), at).run();
  docs = { generated_at: `t-${Math.random()}`, docs: Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}\n\nТекст «${r.key}» — ёжик.\n` }])) };
  env = {
    DASHBOARD_PASSWORD: 'pw', GO_URL: GO,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: { fetch: async () => new Response(JSON.stringify(docs), { headers: { 'Content-Type': 'application/json' } }) },
  };
  forgetRoles();
});

async function modern(method, params = {}) {
  const name = method === 'resources/read' ? params.uri : params.name;
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer dt_analyst', 'MCP-Protocol-Version': V, 'Mcp-Method': method, ...(name ? { 'Mcp-Name': name } : {}) };
  const res = await mcp({ request: new Request(`${ORIGIN}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: META } }) }), env });
  return { status: res.status, body: await res.json() };
}
async function legacy(method, params = {}) {
  const res = await mcp({ request: new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dt_analyst' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }), env });
  return { status: res.status, body: await res.json() };
}
const sha = (text) => `sha256:${createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')}`;
/** Фронтматтер SKILL.md так, как его разберёт клиент: строки между «---», name — как есть, description — строка в двойных кавычках. */
function frontmatterOf(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, 'SKILL.md начинается с фронтматтера');
  return Object.fromEntries(m[1].split('\n').map((line) => { const i = line.indexOf(': '); const v = line.slice(i + 2); return [line.slice(0, i), v.startsWith('"') ? JSON.parse(v) : v]; }));
}

test('реестр SKILLS: имена по Agent Skills, без повторов, источники и справочники есть, описания не длиннее 1024', () => {
  assert.equal(new Set(SKILLS.map((s) => s.name)).size, SKILLS.length);
  for (const s of SKILLS) {
    assert.match(s.name, NAME_RE, s.name);
    assert.ok(!!s.prompt !== !!s.resource, `${s.name}: источник — промпт или ресурс, один`);
    const src = s.prompt ? PROMPTS.find((p) => p.name === s.prompt) : RESOURCES.find((r) => r.key === s.resource);
    assert.ok(src, `${s.name}: нет источника`);
    assert.ok(src.description.length <= DESCRIPTION_MAX, `${s.name}: описание длиннее ${DESCRIPTION_MAX}`);
    for (const k of s.refs || []) assert.ok(RESOURCES.some((r) => r.key === k), `${s.name}: нет ресурса ${k}`);
  }
});

test('skills/list (новая эпоха): записи с фронтматтером и полным списком файлов; хеш и размер совпадают с тем, что отдаёт resources/read', async () => {
  const r = await modern('skills/list');
  assert.equal(r.status, 200);
  const { skills, resultType, ttlMs, cacheScope } = r.body.result;
  assert.deepEqual([resultType, ttlMs, cacheScope], ['complete', 3_600_000, 'private']);
  assert.deepEqual(skills.map((s) => s.frontmatter.name), SKILLS.map((s) => s.name));
  for (const s of skills) {
    assert.equal(s.uri, `skill://${s.frontmatter.name}/SKILL.md`, 'последний сегмент пути — имя скилла');
    assert.equal(s.resources[0].uri, s.uri, 'SKILL.md — в списке файлов');
    for (const f of s.resources) {
      assert.ok(f.uri.startsWith(`skill://${s.frontmatter.name}/`), f.uri);
      const read = await modern('resources/read', { uri: f.uri });
      const text = read.body.result.contents[0].text;
      assert.equal(f.digest, sha(text), `хеш ${f.uri}`);
      assert.equal(f.size, Buffer.byteLength(text, 'utf8'), `размер ${f.uri} — в байтах, не в знаках`);
      if (f.uri === s.uri) assert.deepEqual(frontmatterOf(text), s.frontmatter, `фронтматтер ${s.uri} совпадает с записью`);
    }
  }
});

test('тексты скиллов — из реестра и документов: ресурс как есть, промпт со справочниками', async () => {
  const { files } = await buildSkills(docs);
  const team = files.get('skill://team-rules/SKILL.md').text;
  assert.ok(team.endsWith(docs.docs.team.text), 'регламент — текст документа как есть после фронтматтера');
  const weekly = files.get('skill://weekly-report/SKILL.md').text;
  assert.ok(weekly.includes(PROMPTS.find((p) => p.name === 'weekly_report').text({})), 'текст промпта как есть');
  assert.match(weekly, /\[references\/analytics\.md\]\(references\/analytics\.md\)/, 'справочник — относительной ссылкой');
  assert.equal(files.get('skill://weekly-report/references/analytics.md').text, docs.docs.analytics.text);
  const video = files.get('skill://video-review/SKILL.md').text;
  assert.match(video, /<Код короткой ссылки/, 'обязательный параметр — заглушкой из его описания');
});

test('skills/get: известный — та же запись, что в списке; неизвестный — -32602 в обеих эпохах', async () => {
  const list = (await modern('skills/list')).body.result.skills;
  const got = await modern('skills/get', { uri: 'skill://live-text/SKILL.md' });
  assert.deepEqual(got.body.result.skill, list.find((s) => s.uri === 'skill://live-text/SKILL.md'));
  assert.equal(got.body.result.ttlMs, 3_600_000);
  assert.equal((await modern('skills/get', { uri: 'skill://nope/SKILL.md' })).body.error.code, -32602);
  assert.equal((await legacy('skills/get', { uri: 'skill://nope/SKILL.md' })).body.error.code, -32602);
  assert.equal((await modern('resources/read', { uri: 'skill://nope/SKILL.md' })).body.error.code, -32602);
  assert.equal((await legacy('resources/read', { uri: 'skill://nope/SKILL.md' })).body.error.code, -32002);
});

test('расширение объявлено в обеих эпохах: server/discover и initialize; старая эпоха отдаёт тот же список без полей кэша', async () => {
  const d = (await modern('server/discover')).body.result;
  assert.deepEqual(d.capabilities.extensions, { [SKILLS_EXTENSION]: {} });
  assert.match(d.instructions, /Скиллы сервера.*weekly-report.*team-rules/);
  const init = (await legacy('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'old', version: '1' } })).body.result;
  assert.deepEqual(init.capabilities.extensions, { [SKILLS_EXTENSION]: {} });
  const old = (await legacy('skills/list')).body.result;
  assert.equal(old.ttlMs, undefined);
  assert.equal(old.skills.length, SKILLS.length);
});

test('ограничения спецификации: не больше 512 файлов и 16 МиБ на скилл', async () => {
  const { entries } = await buildSkills(docs);
  for (const s of entries) {
    assert.ok(s.resources.length <= 512);
    assert.ok(s.resources.reduce((a, f) => a + f.size, 0) <= 16 * 1024 * 1024);
  }
});
