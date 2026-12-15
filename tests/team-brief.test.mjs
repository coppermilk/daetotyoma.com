// A role brief instead of each routine's own text (one instruction for all roles, then they specialise by role; the brief is in
// the database, only Tyoma edits, the Strategist proposes): the brief column and the team_briefs history of the go worker,
// GET/POST /api/team/<id>/brief, the brief in catchup, the commands
// role_brief and team_brief, the role brief block in Staff. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash, getBrief, BRIEF_MAX, BRIEF_HISTORY, mayEditBrief } from "../workers/go/src/team.mjs";
import { catchup } from "../workers/go/src/catchup.mjs";
import { run, COMMANDS } from "../functions/_lib/commands.mjs";
import { tokenPrompt } from "../functions/_lib/team.mjs";
import { roleBody } from "../functions/_lib/role.mjs";
/** The role card is a page (role.mjs); in tests — all tabs in a row. */
const rolePanel = (o) => roleBody({ tab: "all", tasks: [], ...o });

const GO = "https://go.test";
let env;
beforeEach(async () => {
  env = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, name, kind] of [
    ["strateg", "Стратег-CEO", "ceo"],
    ["analyst", "Аналитик", "worker"],
    ["architect", "Страж архитектуры", "controller"],
  ]) {
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?5)",
    )
      .bind(id, name, kind, await tokenHash(`dt_${id}`), at)
      .run();
  }
});
const api = async (method, path, body) => {
  const url = new URL(`${GO}${path}`);
  const res = await handleTeam(
    new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
    env,
    url,
    url.pathname.split("/").filter(Boolean),
  );
  return { status: res.status, body: await res.json() };
};
const callGo = async (path, init = {}) => {
  const r = await api(init.method || "GET", path, init.body ? JSON.parse(init.body) : undefined);
  return { ok: r.status < 400, status: r.status, data: r.body };
};

test("rights: Tyoma and ceo edit briefs (ceo its own too); a role edits its own and a direct report's; others get 403; the owner, people and fired roles have no brief", async () => {
  const owner = { kind: "owner" };
  assert.ok(
    mayEditBrief(owner, { kind: "worker", state: "active" }) && mayEditBrief(owner, { kind: "ceo", state: "planned" }),
  );
  for (const target of [
    { kind: "owner", state: "active" },
    { kind: "human", state: "active" },
    { kind: "worker", state: "fired" },
  ])
    assert.ok(!mayEditBrief(owner, target));
  assert.ok(
    mayEditBrief({ kind: "ceo", state: "active", id: "strateg" }, { id: "analyst", kind: "worker", state: "active" }) &&
      mayEditBrief({ kind: "ceo", state: "active", id: "strateg" }, { id: "strateg", kind: "ceo", state: "active" }) &&
      !mayEditBrief(
        { kind: "ceo", state: "paused", id: "strateg" },
        { id: "analyst", kind: "worker", state: "active" },
      ),
  );
  for (const actor of ["architect", ""])
    assert.equal(
      (await api("POST", "/api/team/analyst/brief", { text: "ЗОНА: x", actor_id: actor })).status,
      403,
      actor || "no role",
    );
  assert.equal(
    (await api("POST", "/api/team/analyst/brief", { text: "x", actor_id: "architect" })).body.error,
    "team.brief_denied",
  );
});

test("write: the whole text, who and when; the previous version goes to history (last BRIEF_HISTORY); empty clears; a length limit", async () => {
  const w1 = await api("POST", "/api/team/analyst/brief", {
    text: "ЗОНА: числа\r\n\r\n\r\nМЕТРИКА: 0  \n",
    actor_id: "admin",
  });
  assert.equal(w1.status, 200);
  assert.equal(w1.body.brief.text, "ЗОНА: числа\n\nМЕТРИКА: 0", "line breaks are cleaned as for notes");
  assert.equal(w1.body.brief.by, "админ");
  assert.equal(w1.body.role.has_brief, true);
  assert.equal(
    (await api("POST", "/api/team/analyst/brief", { text: "ЗОНА: числа\n\nМЕТРИКА: 0", actor_id: "admin" })).body
      .unchanged,
    true,
    "the same text makes no new version",
  );
  for (let i = 0; i < BRIEF_HISTORY + 3; i++)
    await api("POST", "/api/team/analyst/brief", { text: `версия ${i}`, actor_id: "admin" });
  const got = await api("GET", `/api/team/analyst/brief?history=${BRIEF_HISTORY}`);
  assert.equal(got.body.brief.text, `версия ${BRIEF_HISTORY + 2}`);
  assert.equal(got.body.history.length, BRIEF_HISTORY, "history does not grow forever");
  assert.equal(got.body.history[0].text, `версия ${BRIEF_HISTORY + 1}`, "newest first");
  const cleared = await api("POST", "/api/team/analyst/brief", { text: "", actor_id: "admin" });
  assert.equal(cleared.body.brief, null);
  assert.equal(cleared.body.role.has_brief, false);
  assert.equal(
    (await api("POST", "/api/team/analyst/brief", { text: "я".repeat(BRIEF_MAX + 1), actor_id: "admin" })).status,
    400,
  );
  assert.equal((await api("GET", "/api/team/nobody/brief")).status, 404);
});

test("catchup returns the role brief outside the answer budget", async () => {
  await api("POST", "/api/team/analyst/brief", { text: "Ш".repeat(9000), actor_id: "admin" });
  const out = await catchup(env, "analyst");
  assert.equal(out.brief.text.length, 9000, "a long brief is not cut by the 8 KB limit");
  assert.equal((await catchup(env, "strateg")).brief, null);
});

test("commands: role_brief for one's own or any role, history only for Tyoma; team_brief only Tyoma; a role's MCP does not see team_brief", async () => {
  await api("POST", "/api/team/analyst/brief", { text: "v1", actor_id: "admin" });
  await api("POST", "/api/team/analyst/brief", { text: "v2", actor_id: "admin" });
  const own = await run("role_brief", { role: { id: "analyst", kind: "worker" }, callGo }, {});
  assert.equal(own.data.brief.text, "v2");
  assert.equal(own.data.history.length, 1, "a role sees the history of its own brief");
  const ceo = await run("role_brief", { role: { id: "strateg", kind: "ceo" }, callGo }, { id: "analyst" });
  assert.equal(ceo.data.brief.text, "v2", "ceo reads another role's brief to propose an edit");
  const owner = await run("role_brief", { role: { id: "admin", kind: "owner" }, callGo }, { id: "analyst" });
  assert.deepEqual(
    owner.data.history.map((h) => h.text),
    ["v1"],
  );
  assert.ok(
    !(await run("team_brief", { role: { id: "strateg", kind: "ceo" }, callGo }, { id: "analyst", text: "x" })).ok,
  );
  const w = await run(
    "team_brief",
    { role: { id: "admin", kind: "owner", name: "админ" }, callGo },
    { id: "analyst", text: "v3" },
  );
  assert.ok(w.ok && /бриф записан, 2 знаков/.test(w.summary));
  assert.equal(COMMANDS.find((c) => c.name === "team_brief").scope, "admin");
  assert.equal(COMMANDS.find((c) => c.name === "role_brief").scope, "read");
});

test("routine instruction v2 is one for all roles: a role takes its brief and skills from start", () => {
  const p = tokenPrompt();
  assert.equal(p, tokenPrompt({ role: { id: "x", name: "Икс", kind: "worker" } }));
  assert.ok(
    p.includes("brief") && p.includes("skills") && p.includes("Брифа нет") && p.includes("Свой бриф не правишь"),
  );
  assert.ok(!/ЗОНА —|МЕТРИКА:|РАСПИСАНИЕ:/.test(p), "the instruction has nothing role-specific");
});

test("Staff: the role brief block has the text in a field, who and when, previous versions; people have no block", () => {
  const roles = [
    { id: "admin", name: "админ", kind: "owner", state: "active" },
    { id: "analyst", name: "Аналитик", kind: "worker", reports_to: "admin", state: "active" },
    { id: "mail", name: "почта", kind: "human", reports_to: "admin", state: "active" },
  ];
  const work = {
    brief: {
      brief: { text: "ЗОНА: <числа>", by: "админ", at: "2026-11-28T20:00:00.000Z" },
      history: [{ id: 1, text: "старое", by: "перенос", at: "2026-11-28T19:00:00.000Z", chars: 6 }],
    },
  };
  const html = rolePanel({ t: { roles, departments: [] }, roles, base: "/admin/dashboard", id: "analyst", work });
  assert.match(
    html,
    /action="\/admin\/dashboard\/team\/analyst\/save\/instructions"[^>]*data-guard/,
    "brief and skills are one form with one save button",
  );
  assert.ok(
    html.includes('class="savebar" hidden') && html.split('class="savebar"').length - 1 === 3,
    "one save bar per tab, shown only when something changed",
  );
  assert.match(html, /<textarea name="text"[^>]*>ЗОНА: &lt;числа&gt;<\/textarea>/, "the brief text is escaped");
  assert.match(html, /Прежние версии \(1\)/);
  assert.ok(
    !rolePanel({ t: { roles, departments: [] }, roles, base: "/admin/dashboard", id: "mail", work }).includes(
      '/save/instructions"',
    ),
  );
});
