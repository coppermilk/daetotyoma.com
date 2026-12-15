// Role skills are in the role card, not in code (managing skills is a command for the admin and CEO):
// the skills column in the go worker's team_roles, the mayAssignSkills rights (Tyoma — any role, ceo — bosses and workers, not itself
// and not the independent controller), POST /api/team/<id>/skills, moving former assignments from the registry (TEAM_FIXUPS), the
// team_skills command and what a role sees over MCP: skills/list, the server instruction, catchup. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash, mayAssignSkills, skillsOf, TEAM_FIXUPS, SKILLS_MAX } from "../workers/go/src/team.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { SKILLS, RESOURCES, run, roleSkillPool } from "../functions/_lib/commands.mjs";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const V = "2026-07-28";
const META = { "io.modelcontextprotocol/protocolVersion": V, "io.modelcontextprotocol/clientCapabilities": {} };
const roleSkills = {
  generated_at: "r1",
  skills: Object.fromEntries(
    SKILLS.filter((s) => s.file).map((s) => [
      s.name,
      { file: s.file, text: fs.readFileSync(new URL(`../${s.file}`, import.meta.url), "utf8") },
    ]),
  ),
};

let goEnv, env;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  return handleTeam(
    new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body }),
    goEnv,
    url,
    url.pathname.split("/").filter(Boolean),
  );
};

const ROLES = [
  ["strateg", "Стратег-CEO", "ceo"],
  ["site-lead", "Тимлид сайта", "lead"],
  ["analyst", "Аналитик", "worker"],
  ["architect", "Страж архитектуры", "controller"],
];
beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
  const at = new Date().toISOString();
  for (const [id, name, kind] of ROLES)
    await goEnv.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?5)",
    )
      .bind(id, name, kind, await tokenHash(`dt_${id}`), at)
      .run();
  const docs = {
    generated_at: `t-${Math.random()}`,
    docs: Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}\n` }])),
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

const role = (id) => goEnv.DB.prepare("SELECT * FROM team_roles WHERE id = ?").bind(id).first();
const assign = async (id, skills, actor) => {
  const url = new URL(`${GO}/api/team/${id}/skills`);
  const res = await handleTeam(
    new Request(url, { method: "POST", body: JSON.stringify({ skills, actor_id: actor }) }),
    goEnv,
    url,
    url.pathname.split("/").filter(Boolean),
  );
  return { status: res.status, body: await res.json() };
};
async function modern(method, params = {}, token) {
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
  return (await res.json()).result;
}
const listed = async (token) => (await modern("skills/list", {}, token)).skills.map((s) => s.frontmatter.name);

test("rights: Tyoma to any agent role; ceo to leads and workers; not to itself, the check, people or the fired", () => {
  const owner = { id: "admin", kind: "owner", state: "active" },
    ceo = { id: "strateg", kind: "ceo", state: "active" };
  const t = (id, kind, state = "active") => ({ id, kind, state });
  assert.ok(mayAssignSkills(owner, t("strateg", "ceo")) && mayAssignSkills(owner, t("architect", "controller")));
  assert.ok(
    mayAssignSkills(ceo, t("site-lead", "lead")) &&
      mayAssignSkills(ceo, t("analyst", "worker")) &&
      mayAssignSkills(ceo, t("merch", "worker", "planned")),
  );
  assert.ok(!mayAssignSkills(ceo, t("strateg", "ceo")), "ceo does not assign skills to itself");
  assert.ok(mayAssignSkills(ceo, t("architect", "controller")), "ceo has Tyoma's rights: the independent check too");
  assert.ok(!mayAssignSkills({ ...ceo, state: "paused" }, t("analyst", "worker")), "ceo is paused");
  for (const actor of [t("site-lead", "lead"), t("analyst", "worker"), t("architect", "controller"), null])
    assert.ok(!mayAssignSkills(actor, t("analyst", "worker")));
  for (const target of [t("admin", "owner"), t("mail", "human"), t("old", "worker", "fired")])
    assert.ok(!mayAssignSkills(owner, target));
});

test("POST /api/team/<id>/skills: the whole list, who and when; others — 403; bad names and extras — 400", async () => {
  const r = await assign("site-lead", ["tinkov-management", "Tinkov-Management", " audience-hound "], "strateg");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.role.skills, ["tinkov-management", "audience-hound"], "duplicates and case give one name");
  assert.equal(r.body.role.skills_by, "Стратег-CEO");
  assert.ok(r.body.role.skills_at);
  assert.deepEqual((await assign("site-lead", [], "admin")).body.role.skills, [], "an empty list removes all");
  assert.equal((await role("site-lead")).skills, "[]");
  for (const [id, actor] of [
    ["strateg", "strateg"],
    ["analyst", "site-lead"],
    ["analyst", "analyst"],
    ["analyst", ""],
  ]) {
    assert.equal((await assign(id, ["tinkov-management"], actor)).status, 403, `${actor || "no role"} → ${id}`);
  }
  assert.equal((await assign("analyst", ["../etc"], "admin")).status, 400);
  assert.equal(
    (
      await assign(
        "analyst",
        Array.from({ length: SKILLS_MAX + 1 }, (_, i) => `s${i}`),
        "admin",
      )
    ).status,
    400,
  );
  assert.equal((await assign("nobody", ["tinkov-management"], "admin")).status, 404);
});

test("migration from the registry: the old assignments go to roles with no skills set yet; removed ones do not come back", async () => {
  await goEnv.DB.prepare("UPDATE team_roles SET skills = '[]' WHERE id = 'architect'").run();
  for (const sql of TEAM_FIXUPS) await goEnv.DB.prepare(sql).run();
  assert.deepEqual(skillsOf((await role("strateg")).skills), ["tinkov-management"]);
  assert.equal((await role("strateg")).skills_by, "перенос из реестра");
  assert.deepEqual(
    skillsOf((await role("architect")).skills),
    [],
    "what Tyoma removed does not come back at the next migration",
  );
  assert.equal((await role("analyst")).skills, null, "a role with nothing in the registry gets nothing");
  const moved = TEAM_FIXUPS.join(" ");
  // the move covers only skills assigned in the registry at the time of the move; later ones are assigned by team_skills
  const migrated = [
    "tinkov-management",
    "clean-code-martin",
    "mitnick-privacy",
    "audience-hound",
    "bernays-audience-head",
    "call-saul-lawyer",
  ];
  for (const name of migrated) {
    assert.ok(roleSkillPool().includes(name), `${name}: the skill stayed in the registry`);
    assert.ok(moved.includes(`"${name}"`), `${name}: the assignment was moved`);
  }
});

test("MCP: ceo assigns a skill to a lead with the team_skills command — the lead sees it in the list, in the instructions and in catchup", async () => {
  assert.ok(!(await listed("dt_site-lead")).includes("tinkov-management"));
  const call = await modern(
    "tools/call",
    { name: "team_skills", arguments: { id: "site-lead", skills: ["tinkov-management"] } },
    "dt_strateg",
  );
  assert.ok(!call.isError, call.content?.[0]?.text);
  assert.match(call.content[0].text, /Тимлид сайта: скиллы — tinkov-management/);
  forgetRoles(); // in production — the role cache for up to a minute
  assert.ok((await listed("dt_site-lead")).includes("tinkov-management"));
  assert.match(
    (await modern("server/discover", {}, "dt_site-lead")).instructions,
    /Скилл твоей роли: tinkov-management\. Прочитай его до первого решения в запуске \(resources\/read skill:\/\/<имя>\/SKILL\.md\): его назначили тебе в карточке роли; список — skills в ответе catchup\./,
    "the assignment works without editing the role prompt",
  );
  const unknown = await modern(
    "tools/call",
    { name: "team_skills", arguments: { id: "site-lead", skills: ["no-such"] } },
    "dt_strateg",
  );
  assert.ok(
    unknown.isError && /Нет таких скиллов роли: no-such\. Есть: .*tinkov-management/.test(unknown.content[0].text),
    "the answer has the whole pool, in the order of the skills/ folder",
  );
  const worker = await modern(
    "tools/call",
    { name: "team_skills", arguments: { id: "site-lead", skills: [] } },
    "dt_analyst",
  );
  assert.ok(worker.isError && /назначают Тёма и ceo/.test(worker.content[0].text), "a worker gets the worker's 403");
  const self = await modern(
    "tools/call",
    { name: "team_skills", arguments: { id: "strateg", skills: [] } },
    "dt_strateg",
  );
  assert.ok(self.isError, "ceo does not assign to itself");
});

test("commands: team gives skill_pool and the roles' skills; a role's catchup gives its skills", async () => {
  const pool = roleSkillPool();
  assert.deepEqual(
    pool,
    SKILLS.filter((s) => s.file).map((s) => s.name),
  );
  const team = await run(
    "team",
    {
      role: { id: "admin", kind: "owner" },
      callGo: async (path) =>
        path.startsWith("/api/team")
          ? {
              ok: true,
              status: 200,
              data: { roles: [{ id: "strateg", skills: ["tinkov-management"] }], departments: [] },
            }
          : { ok: true, status: 200, data: { notes: [] } },
    },
    {},
  );
  assert.deepEqual(team.data.skill_pool, pool);
  assert.deepEqual(team.data.roles[0].skills, ["tinkov-management"]);
  const ctx = {
    role: { id: "site-lead", kind: "lead", skills: ["audience-hound"] },
    callGo: async () => ({
      ok: true,
      status: 200,
      data: { since: "x", counts: { queue: 0, overdue: 0, review: 0, replies: 0, events: 0 } },
    }),
    assets: null,
  };
  assert.deepEqual((await run("catchup", ctx, {})).data.skills, ["audience-hound"]);
});

test("Staff: the role card has skill checkboxes from skill_pool, the assigned ones ticked, who and when; people have no such block", async () => {
  const { roleBody } = await import("../functions/_lib/role.mjs");
  const rolePanel = (o) => roleBody({ tab: "all", tasks: [], ...o });
  const roles = [
    { id: "admin", name: "админ", kind: "owner", state: "active" },
    {
      id: "strateg",
      name: "Стратег-CEO",
      kind: "ceo",
      reports_to: "admin",
      state: "active",
      skills: ["tinkov-management"],
      skills_by: "перенос из реестра",
      skills_at: "2026-11-28T00:00:00.000Z",
    },
    { id: "mail", name: "почта", kind: "human", reports_to: "admin", state: "active" },
  ];
  const t = { roles, departments: [], skill_pool: roleSkillPool() };
  const html = rolePanel({ t, roles, base: "/admin/dashboard", id: "strateg" });
  assert.match(html, /action="\/admin\/dashboard\/team\/strateg\/save\/instructions"/);
  assert.match(html, /name="skill_tinkov-management" value="1" checked/);
  assert.match(html, /name="skill_clean-code-martin" value="1" data-label="скиллы">/);
  const about = rolePanel({
    t,
    roles,
    base: "/admin/dashboard",
    id: "strateg",
    skills: {
      "tinkov-management": {
        text: '---\nname: "tinkov-management"\ndescription: "Управленческий советник: наём и увольнения. Используй, когда нужен совет."\n---',
      },
    },
  });
  assert.ok(
    about.includes("<small>Управленческий советник:</small>") || about.includes("Управленческий советник"),
    "a skill has one phrase on what it gives",
  );
  assert.match(html, /Назначил: перенос из реестра/);
  assert.ok(
    !rolePanel({ t, roles, base: "/admin/dashboard", id: "mail" }).includes('name="skill_'),
    "skills are not assigned to people",
  );
});
