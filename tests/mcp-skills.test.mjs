// Скиллы MCP (расширение io.modelcontextprotocol/skills; functions/_lib/skills.mjs, functions/_lib/mcp-server.mjs; решение Тёмы 28.11.2026
// «реализуй современный MCP»): список SKILLS из реестра, записи с хешами и размерами, чтение файлов, skills/get, обе эпохи протокола.
// Запуск: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { SKILLS, RESOURCES, PROMPTS } from "../functions/_lib/commands.mjs";
import {
  DESCRIPTION_MAX,
  SKILLS_EXTENSION,
  buildSkills,
  visibleSkills,
  skillsHint,
} from "../functions/_lib/skills.mjs";
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import os from "node:os";
import path from "node:path";
import {
  scan as scanSkills,
  render as renderSkillsGen,
  TARGET as SKILLS_GEN,
  SOURCE as SKILLS_DIR,
} from "../scripts/skills-gen.mjs";

/** Фронтматтер файла скилла так, как его проверяет и разбирает SDK (skillEntry: имя как папка, описание 1–1024). */
const sdkFrontmatter = async (name, text) =>
  (await skillEntry(name, { "SKILL.md": text }, { baseUri: "skill://" })).frontmatter;
import { OWNER } from "../functions/_lib/mcp-tokens.mjs";

const OPEN = SKILLS.filter((s) => !s.file).map((s) => s.name);
/** Скиллы ролей из skills/ — так, как их кладёт сборка (src/pages/admin/skills.json.ts). */
const roleSkills = {
  generated_at: "r1",
  skills: Object.fromEntries(
    SKILLS.filter((s) => s.file).map((s) => [
      s.name,
      { file: s.file, text: fs.readFileSync(new URL(`../${s.file}`, import.meta.url), "utf8") },
    ]),
  ),
};

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const V = "2026-07-28";
const META = { "io.modelcontextprotocol/protocolVersion": V, "io.modelcontextprotocol/clientCapabilities": {} };

let goEnv, env, docs;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  const parts = url.pathname.split("/").filter(Boolean);
  return handleTeam(
    new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body }),
    goEnv,
    url,
    parts,
  );
};

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
  const at = new Date().toISOString();
  await goEnv.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES ('analyst', 'Аналитик', 'worker', 'active', ?1, ?2, ?2)",
  )
    .bind(await tokenHash("dt_analyst"), at)
    .run();
  // скиллы роли — в её карточке (колонка skills), не в реестре: Стратегу назначен Тинькова, как в бою после переноса
  await goEnv.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, state, token_hash, skills, created_at, updated_at) VALUES ('strateg', 'Стратег-CEO', 'ceo', 'active', ?1, '[\"tinkov-management\"]', ?2, ?2)",
  )
    .bind(await tokenHash("dt_strateg"), at)
    .run();
  docs = {
    generated_at: `t-${Math.random()}`,
    docs: Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}\n\nТекст «${r.key}» — ёжик.\n` }])),
  };
  env = {
    DASHBOARD_PASSWORD: "pw",
    GO_URL: GO,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: {
      fetch: async (u) =>
        new Response(
          JSON.stringify(new URL(String(u.url ?? u)).pathname === "/admin/skills.json" ? roleSkills : docs),
          { headers: { "Content-Type": "application/json" } },
        ),
    },
  };
  forgetRoles();
});

async function modern(method, params = {}, token = "dt_analyst") {
  const name = method === "resources/read" ? params.uri : params.name;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "MCP-Protocol-Version": V,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
  };
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
    }),
    env,
  });
  return { status: res.status, body: await res.json() };
}
async function legacy(method, params = {}, token = "dt_analyst") {
  const res = await mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  });
  return { status: res.status, body: await res.json() };
}
const sha = (text) => `sha256:${createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")}`;
/** Фронтматтер SKILL.md так, как его разберёт клиент: строки между «---», name — как есть, description — строка в двойных кавычках. */
function frontmatterOf(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, "SKILL.md начинается с фронтматтера");
  return Object.fromEntries(
    m[1].split("\n").map((line) => {
      const i = line.indexOf(": ");
      const v = line.slice(i + 2);
      return [line.slice(0, i), v.startsWith('"') ? JSON.parse(v) : v];
    }),
  );
}

test("реестр SKILLS: имена по Agent Skills, без повторов, источники и справочники есть, описания не длиннее 1024", async () => {
  assert.equal(new Set(SKILLS.map((s) => s.name)).size, SKILLS.length);
  const built = (await buildSkills(docs, roleSkills)).entries.map((e) => e.frontmatter.name);
  assert.deepEqual(
    built,
    SKILLS.map((s) => s.name),
    "каждый скилл проходит проверки SDK (имя, фронтматтер, описание) и попадает в список",
  );
  for (const s of SKILLS) {
    assert.equal(
      [s.prompt, s.resource, s.file].filter(Boolean).length,
      1,
      `${s.name}: источник — промпт, ресурс или файл, один`,
    );
    if (s.file) continue; // файлы skills/ проверяет следующий тест
    const src = s.prompt ? PROMPTS.find((p) => p.name === s.prompt) : RESOURCES.find((r) => r.key === s.resource);
    assert.ok(src, `${s.name}: нет источника`);
    assert.ok(src.description.length <= DESCRIPTION_MAX, `${s.name}: описание длиннее ${DESCRIPTION_MAX}`);
    for (const k of s.refs || [])
      assert.ok(
        RESOURCES.some((r) => r.key === k),
        `${s.name}: нет ресурса ${k}`,
      );
  }
});

test("skills/list (новая эпоха): записи с фронтматтером и полным списком файлов; хеш и размер совпадают с тем, что отдаёт resources/read", async () => {
  const r = await modern("skills/list");
  assert.equal(r.status, 200);
  const { skills, resultType, ttlMs, cacheScope } = r.body.result;
  assert.deepEqual([resultType, ttlMs, cacheScope], ["complete", 3_600_000, "private"]);
  assert.deepEqual(
    skills.map((s) => s.frontmatter.name),
    OPEN,
    "роль без своих скиллов видит только общие",
  );
  assert.ok(
    skills.every((s) => !("for" in s)),
    "кому виден скилл — наружу не уходит",
  );
  for (const s of skills) {
    assert.equal(s.uri, `skill://${s.frontmatter.name}/SKILL.md`, "последний сегмент пути — имя скилла");
    assert.equal(s.resources[0].uri, s.uri, "SKILL.md — в списке файлов");
    for (const f of s.resources) {
      assert.ok(f.uri.startsWith(`skill://${s.frontmatter.name}/`), f.uri);
      const read = await modern("resources/read", { uri: f.uri });
      const text = read.body.result.contents[0].text;
      assert.equal(f.digest, sha(text), `хеш ${f.uri}`);
      assert.equal(f.size, Buffer.byteLength(text, "utf8"), `размер ${f.uri} — в байтах, не в знаках`);
      if (f.uri === s.uri)
        assert.deepEqual(frontmatterOf(text), s.frontmatter, `фронтматтер ${s.uri} совпадает с записью`);
    }
  }
});

test("тексты скиллов — из реестра и документов: ресурс как есть, промпт со справочниками", async () => {
  const { files } = await buildSkills(docs);
  const team = files.get("skill://team-rules/SKILL.md").text;
  assert.ok(team.endsWith(docs.docs.team.text), "регламент — текст документа как есть после фронтматтера");
  const weekly = files.get("skill://weekly-report/SKILL.md").text;
  assert.ok(weekly.includes(PROMPTS.find((p) => p.name === "weekly_report").text({})), "текст промпта как есть");
  assert.match(
    weekly,
    /\[references\/analytics\.md\]\(references\/analytics\.md\)/,
    "справочник — относительной ссылкой",
  );
  assert.equal(files.get("skill://weekly-report/references/analytics.md").text, docs.docs.analytics.text);
  const video = files.get("skill://video-review/SKILL.md").text;
  assert.match(video, /<Код короткой ссылки/, "обязательный параметр — заглушкой из его описания");
});

test("skills/get: известный — та же запись, что в списке; неизвестный — -32602 в обеих эпохах", async () => {
  const list = (await modern("skills/list")).body.result.skills;
  const got = await modern("skills/get", { uri: "skill://tg-emoji/SKILL.md" });
  assert.deepEqual(
    got.body.result.skill,
    list.find((s) => s.uri === "skill://tg-emoji/SKILL.md"),
  );
  assert.equal(got.body.result.ttlMs, 3_600_000);
  assert.equal((await modern("skills/get", { uri: "skill://nope/SKILL.md" })).body.error.code, -32602);
  assert.equal((await legacy("skills/get", { uri: "skill://nope/SKILL.md" })).body.error.code, -32602);
  assert.equal((await modern("resources/read", { uri: "skill://nope/SKILL.md" })).body.error.code, -32602);
  // файлы скиллов отдаёт расширение SDK: «нет такого» — -32602 и в старой эпохе (общие ресурсы там — -32002, клиенты принимают оба)
  assert.equal((await legacy("resources/read", { uri: "skill://nope/SKILL.md" })).body.error.code, -32602);
});

test("расширение объявлено в обеих эпохах: server/discover и initialize; старая эпоха отдаёт тот же список без полей кэша", async () => {
  const d = (await modern("server/discover")).body.result;
  assert.deepEqual(d.capabilities.extensions[SKILLS_EXTENSION], {});
  assert.match(d.instructions, /Скиллы сервера.*weekly-report.*team-rules/);
  const init = (
    await legacy("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "old", version: "1" },
    })
  ).body.result;
  assert.deepEqual(init.capabilities.extensions[SKILLS_EXTENSION], {});
  const old = (await legacy("skills/list")).body.result;
  assert.equal(old.ttlMs, undefined);
  assert.equal(old.skills.length, OPEN.length);
});

test("ограничения спецификации: не больше 512 файлов и 16 МиБ на скилл", async () => {
  const { entries } = await buildSkills(docs, roleSkills);
  for (const s of entries) {
    assert.ok(s.resources.length <= 512);
    assert.ok(s.resources.reduce((a, f) => a + f.size, 0) <= 16 * 1024 * 1024);
  }
});

test("скиллы ролей в skills/: SKILL.md с фронтматтером name и description, имя — как папка и запись реестра; кому — не в реестре", async () => {
  const files = SKILLS.filter((s) => s.file);
  assert.ok(files.length >= 6);
  for (const s of files) {
    assert.equal(s.file, `skills/${s.name}/SKILL.md`, `${s.name}: файл — skills/<имя>/SKILL.md`);
    const fm = await sdkFrontmatter(s.name, roleSkills.skills[s.name].text); // бросит, если файл не проходит проверки Agent Skills
    assert.equal(fm.name, s.name);
    assert.ok(fm.description.length > 0 && fm.description.length <= DESCRIPTION_MAX, `${s.name}: описание`);
    assert.equal(s.for, undefined, `${s.name}: кому виден — в карточке роли (team_skills), не в реестре`);
  }
});

test("папка skills/ — единственный источник: shared/skills.gen.mjs не разошёлся с ней, каждая папка есть в реестре (лечится: npm run skills)", () => {
  assert.equal(
    fs.readFileSync(SKILLS_GEN, "utf8"),
    renderSkillsGen(scanSkills()),
    "shared/skills.gen.mjs устарел: выполните npm run skills и закоммитьте файл",
  );
  const folders = fs
    .readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  assert.deepEqual(
    SKILLS.filter((s) => s.file)
      .map((s) => s.name)
      .sort(),
    folders,
    "скиллы ролей в реестре — ровно папки skills/",
  );
});

test("генератор списка скиллов роняет сборку на папке без SKILL.md и на имени, которое не совпало с папкой", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
  const put = (name, text) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    if (text !== null) fs.writeFileSync(path.join(dir, name, "SKILL.md"), text);
  };
  put("good-one", '---\nname: "good-one"\ndescription: "ёжик"\n---\n\n# Текст\n');
  put("plain-name", "---\nname: plain-name\ndescription: без кавычек\n---\n");
  assert.deepEqual(scanSkills(dir), [
    { name: "good-one", file: "skills/good-one/SKILL.md" },
    { name: "plain-name", file: "skills/plain-name/SKILL.md" },
  ]);
  put("empty", null);
  assert.throws(() => scanSkills(dir), /skills\/empty: нет SKILL\.md/);
  fs.rmSync(path.join(dir, "empty"), { recursive: true });
  put("renamed", '---\nname: "old-name"\ndescription: "ёжик"\n---\n');
  assert.throws(() => scanSkills(dir), /renamed.*old-name/);
  fs.rmSync(dir, { recursive: true });
});

test("изоляция по роли: скилл роли видит она и Тёма; другой роли он не виден ни в списке, ни в get, ни в чтении", async () => {
  const mine = (await modern("skills/list", {}, "dt_strateg")).body.result.skills.map((s) => s.frontmatter.name);
  assert.deepEqual(mine, [...OPEN, "tinkov-management"], "Стратегу — общие и Тинькова, чужих доктрин нет");
  const uri = "skill://tinkov-management/SKILL.md";
  const read = await modern("resources/read", { uri }, "dt_strateg");
  const entry = (await modern("skills/get", { uri }, "dt_strateg")).body.result.skill;
  assert.equal(entry.resources[0].digest, sha(read.body.result.contents[0].text), "хеш — от текста файла как есть");
  assert.equal(read.body.result.contents[0].text, roleSkills.skills["tinkov-management"].text);
  assert.deepEqual(
    entry.frontmatter,
    await sdkFrontmatter("tinkov-management", roleSkills.skills["tinkov-management"].text),
  );
  for (const [method, params] of [
    ["skills/get", { uri }],
    ["resources/read", { uri }],
  ]) {
    assert.equal((await modern(method, params)).body.error.code, -32602, `чужой ${method} — как несуществующий`);
  }
  assert.equal((await legacy("resources/read", { uri })).body.error.code, -32602);
  const owner = visibleSkills(await buildSkills(docs, roleSkills), OWNER).entries.map((s) => s.frontmatter.name);
  assert.deepEqual(
    owner,
    SKILLS.map((s) => s.name),
    "Тёма видит все",
  );
});

test("инструкция сервера: роли — её скиллы и правило не грузить скиллы аккаунта; Тёме — все, без правила", async () => {
  const strateg = (await modern("server/discover", {}, "dt_strateg")).body.result.instructions;
  assert.match(strateg, /Скилл твоей роли: tinkov-management\./);
  assert.match(strateg, /anthropic-skills.*не загружай/);
  const analyst = (await modern("server/discover")).body.result.instructions;
  assert.ok(!analyst.includes("tinkov-management"), "чужой скилл в инструкции не назван");
  assert.match(analyst, /не загружай/);
  const owner = skillsHint(OWNER);
  assert.ok(owner.includes("mitnick-privacy") && !owner.includes("не загружай"));
});
