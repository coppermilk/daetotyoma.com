// MCP skills (the io.modelcontextprotocol/skills extension; functions/_lib/skills.mjs, functions/_lib/mcp-server.mjs): the SKILLS
// list from the registry, entries with hashes and sizes, reading files, skills/get, both protocol eras.
// Run: npm test.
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

/** A skill file's frontmatter as the SDK checks and parses it (skillEntry: name as the folder, description 1–1024). */
const sdkFrontmatter = async (name, text) =>
  (await skillEntry(name, { "SKILL.md": text }, { baseUri: "skill://" })).frontmatter;
import { OWNER } from "../functions/_lib/mcp-tokens.mjs";

const OPEN = SKILLS.filter((s) => !s.file).map((s) => s.name);
/** Role skills from skills/ — as the build lays them out (src/pages/admin/skills.json.ts). */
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
  // a role's skills are in its card (the skills column), not in the registry: the Strategist is assigned Tinkov, as in production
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
/** SKILL.md frontmatter as a client parses it: lines between "---", name as is, description — a double-quoted string. */
function frontmatterOf(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, "SKILL.md starts with front matter");
  return Object.fromEntries(
    m[1].split("\n").map((line) => {
      const i = line.indexOf(": ");
      const v = line.slice(i + 2);
      return [line.slice(0, i), v.startsWith('"') ? JSON.parse(v) : v];
    }),
  );
}

test("SKILLS registry: names per Agent Skills, no repeats, sources and references exist, descriptions no longer than 1024", async () => {
  assert.equal(new Set(SKILLS.map((s) => s.name)).size, SKILLS.length);
  const built = (await buildSkills(docs, roleSkills)).entries.map((e) => e.frontmatter.name);
  assert.deepEqual(
    built,
    SKILLS.map((s) => s.name),
    "every skill passes the SDK checks (name, front matter, description) and gets into the list",
  );
  for (const s of SKILLS) {
    assert.equal(
      [s.prompt, s.resource, s.file].filter(Boolean).length,
      1,
      `${s.name}: one source — a prompt, a resource or a file`,
    );
    if (s.file) continue; // the next test checks the skills/ files
    const src = s.prompt ? PROMPTS.find((p) => p.name === s.prompt) : RESOURCES.find((r) => r.key === s.resource);
    assert.ok(src, `${s.name}: no source`);
    assert.ok(src.description.length <= DESCRIPTION_MAX, `${s.name}: description longer than ${DESCRIPTION_MAX}`);
    for (const k of s.refs || [])
      assert.ok(
        RESOURCES.some((r) => r.key === k),
        `${s.name}: no resource ${k}`,
      );
  }
});

test("skills/list (new era): entries with front matter and the full file list; hash and size match what resources/read gives", async () => {
  const r = await modern("skills/list");
  assert.equal(r.status, 200);
  const { skills, resultType, ttlMs, cacheScope } = r.body.result;
  assert.deepEqual([resultType, ttlMs, cacheScope], ["complete", 3_600_000, "private"]);
  assert.deepEqual(
    skills.map((s) => s.frontmatter.name),
    OPEN,
    "a role without its own skills sees only the shared ones",
  );
  assert.ok(
    skills.every((s) => !("for" in s)),
    "who sees a skill does not leak out",
  );
  for (const s of skills) {
    assert.equal(s.uri, `skill://${s.frontmatter.name}/SKILL.md`, "the last path segment is the skill name");
    assert.equal(s.resources[0].uri, s.uri, "SKILL.md is in the file list");
    for (const f of s.resources) {
      assert.ok(f.uri.startsWith(`skill://${s.frontmatter.name}/`), f.uri);
      const read = await modern("resources/read", { uri: f.uri });
      const text = read.body.result.contents[0].text;
      assert.equal(f.digest, sha(text), `hash ${f.uri}`);
      assert.equal(f.size, Buffer.byteLength(text, "utf8"), `size of ${f.uri} in bytes, not characters`);
      if (f.uri === s.uri)
        assert.deepEqual(frontmatterOf(text), s.frontmatter, `front matter of ${s.uri} matches the entry`);
    }
  }
});

test("skill texts come from the registry and the documents: a resource as is, a prompt with references", async () => {
  const { files } = await buildSkills(docs);
  const team = files.get("skill://team-rules/SKILL.md").text;
  assert.ok(team.endsWith(docs.docs.team.text), "team rules — the document text as is after the front matter");
  const weekly = files.get("skill://weekly-report/SKILL.md").text;
  assert.ok(weekly.includes(PROMPTS.find((p) => p.name === "weekly_report").text({})), "the prompt text as is");
  assert.match(weekly, /\[references\/analytics\.md\]\(references\/analytics\.md\)/, "a reference as a relative link");
  assert.equal(files.get("skill://weekly-report/references/analytics.md").text, docs.docs.analytics.text);
  const video = files.get("skill://video-review/SKILL.md").text;
  assert.match(video, /<Код короткой ссылки/, "a required parameter as a placeholder from its description");
});

test("skills/get: a known one is the same entry as in the list; an unknown one is -32602 in both eras", async () => {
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
  // skill files are served by the SDK extension: "no such" is -32602 in the old era too (shared resources there — -32002, clients accept both)
  assert.equal((await legacy("resources/read", { uri: "skill://nope/SKILL.md" })).body.error.code, -32602);
});

test("the extension is declared in both eras: server/discover and initialize; the old era gives the same list without cache fields", async () => {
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

test("spec limits: no more than 512 files and 16 MiB per skill", async () => {
  const { entries } = await buildSkills(docs, roleSkills);
  for (const s of entries) {
    assert.ok(s.resources.length <= 512);
    assert.ok(s.resources.reduce((a, f) => a + f.size, 0) <= 16 * 1024 * 1024);
  }
});

test("role skills in skills/: SKILL.md with name and description front matter, the name matches the folder and the registry entry; who gets it is not in the registry", async () => {
  const files = SKILLS.filter((s) => s.file);
  assert.ok(files.length >= 6);
  for (const s of files) {
    assert.equal(s.file, `skills/${s.name}/SKILL.md`, `${s.name}: the file is skills/<name>/SKILL.md`);
    const fm = await sdkFrontmatter(s.name, roleSkills.skills[s.name].text); // throws if the file does not pass the Agent Skills checks
    assert.equal(fm.name, s.name);
    assert.ok(fm.description.length > 0 && fm.description.length <= DESCRIPTION_MAX, `${s.name}: description`);
    assert.equal(s.for, undefined, `${s.name}: who sees it is in the role card (team_skills), not in the registry`);
  }
});

test("the skills/ folder is the only source: shared/skills.gen.mjs has not drifted from it, every folder is in the registry (fix: npm run skills)", () => {
  assert.equal(
    fs.readFileSync(SKILLS_GEN, "utf8"),
    renderSkillsGen(scanSkills()),
    "shared/skills.gen.mjs is stale: run npm run skills and commit the file",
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
    "role skills in the registry are exactly the skills/ folders",
  );
});

test("the skill list generator fails the build on a folder without SKILL.md and on a name that does not match the folder", () => {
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

test("isolation by role: a role's skill is seen by it and Tyoma; another role sees it neither in the list, nor in get, nor in a read", async () => {
  const mine = (await modern("skills/list", {}, "dt_strateg")).body.result.skills.map((s) => s.frontmatter.name);
  assert.deepEqual(
    mine,
    [...OPEN, "tinkov-management"],
    "the Strategist gets the shared ones and Tinkov's, no foreign doctrines",
  );
  const uri = "skill://tinkov-management/SKILL.md";
  const read = await modern("resources/read", { uri }, "dt_strateg");
  const entry = (await modern("skills/get", { uri }, "dt_strateg")).body.result.skill;
  assert.equal(entry.resources[0].digest, sha(read.body.result.contents[0].text), "the hash is of the file text as is");
  assert.equal(read.body.result.contents[0].text, roleSkills.skills["tinkov-management"].text);
  assert.deepEqual(
    entry.frontmatter,
    await sdkFrontmatter("tinkov-management", roleSkills.skills["tinkov-management"].text),
  );
  for (const [method, params] of [
    ["skills/get", { uri }],
    ["resources/read", { uri }],
  ]) {
    assert.equal((await modern(method, params)).body.error.code, -32602, `a foreign ${method} — as a nonexistent one`);
  }
  assert.equal((await legacy("resources/read", { uri })).body.error.code, -32602);
  // ceo reads any role skill by its address (it edits and assigns them), and its list stays its own
  const foreign = "skill://mitnick-privacy/SKILL.md";
  const byAddress = await modern("resources/read", { uri: foreign }, "dt_strateg");
  assert.equal(byAddress.body.result.contents[0].text, roleSkills.skills["mitnick-privacy"].text);
  assert.ok(!mine.includes("mitnick-privacy"));
  assert.equal((await modern("resources/read", { uri: foreign })).body.error.code, -32602, "a worker — not");
  const owner = visibleSkills(await buildSkills(docs, roleSkills), OWNER).entries.map((s) => s.frontmatter.name);
  assert.deepEqual(
    owner,
    SKILLS.map((s) => s.name),
    "Tyoma sees all",
  );
});

test("server instruction: a role gets its skills and the rule not to load account skills; Tyoma gets all, without the rule", async () => {
  const strateg = (await modern("server/discover", {}, "dt_strateg")).body.result.instructions;
  assert.match(strateg, /Скилл твоей роли: tinkov-management\./);
  assert.match(strateg, /anthropic-skills.*не загружай/);
  const analyst = (await modern("server/discover")).body.result.instructions;
  assert.ok(!analyst.includes("tinkov-management"), "a foreign skill is not named in the instruction");
  assert.match(analyst, /не загружай/);
  const owner = skillsHint(OWNER);
  assert.ok(owner.includes("mitnick-privacy") && !owner.includes("не загружай"));
});
