// The model of an Actions agent role: a dropdown in the role card (default and allowed routes), the list check in the team_wake
// command, the model set at once in the go worker (no task for Tyoma), a gateway route with a slash as an allowed name. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { migratedEnv } from "./setup/d1.mjs";
import { render as renderAgentsGen, TARGET as AGENTS_GEN } from "../scripts/agents-gen.mjs";
import { agentForRole, modelOptions, modelAllowed } from "../shared/agent-registry.mjs";
import { t } from "../shared/phrases/admin.mjs";
import { parseModel } from "../shared/wake.mjs";
import { command } from "../functions/_lib/commands.mjs";
import { roleBody } from "../functions/_lib/role.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";

const AGENT = {
  id: "a1",
  role: "a1",
  model: "cloudflare/dynamic/sonnet",
  models: ["cloudflare/dynamic/sonnet", "cloudflare/dynamic/haiku"],
};

test("agentForRole and modelOptions: the Actions agent is found by role; the list is default plus allowed ones, a current value outside the list stays visible", () => {
  assert.equal(agentForRole("coding-agent")?.id, "coding-agent");
  assert.equal(agentForRole("analyst"), null, "a Claude Code routine role is not an Actions agent");
  assert.deepEqual(
    modelOptions(AGENT).map(([v]) => v),
    ["", "cloudflare/dynamic/sonnet", "cloudflare/dynamic/haiku"],
  );
  // the words are the admin's page (phrases of its catalog); without them — the ids as they are
  assert.equal(modelOptions(AGENT)[0][1], "default");
  const words = { byDefault: () => t("role.modelDefault"), outside: (model) => t("role.modelOutside", { model }) };
  assert.equal(modelOptions(AGENT, "", words)[0][1], t("role.modelDefault"));
  const odd = modelOptions(AGENT, "openrouter/old/model", words);
  assert.deepEqual(odd.at(-1), ["openrouter/old/model", t("role.modelOutside", { model: "openrouter/old/model" })]);
  assert.deepEqual(modelOptions(null), []);
  assert.equal(modelAllowed(AGENT, ""), true, "empty means default");
  assert.equal(modelAllowed(AGENT, "cloudflare/dynamic/haiku"), true);
  assert.equal(modelAllowed(AGENT, "openrouter/evil/m"), false);
  assert.equal(modelAllowed(null, "любая"), true, "a routine role's list is not checked");
});

test("parseModel: a gateway route provider/model is allowed, markup still is not", () => {
  assert.deepEqual(parseModel("cloudflare/dynamic/haiku"), { model: "cloudflare/dynamic/haiku" });
  assert.ok(parseModel("<b>x</b>").error);
  assert.ok(parseModel("/начало").error);
});

const roleCard = (roleId, model) => {
  const me = {
    id: roleId,
    name: `Роль ${roleId}`,
    kind: "worker",
    mode: "agent",
    state: "active",
    has_token: true,
    reports_to: "admin",
    model: model || null,
    model_ok: null,
    model_waits: !!model,
  };
  const roles = [{ id: "admin", name: "админ", kind: "owner", state: "active" }, me];
  return roleBody({
    t: { roles, departments: [], days: 30 },
    roles,
    base: "/admin/dashboard",
    id: roleId,
    tab: "launch",
    wake: null,
    tasks: [],
  });
};

test("role card: an Actions agent gets a dropdown with default and allowed models, without waiting-for-Tyoma; a routine role keeps the old text", () => {
  const html = roleCard("coding-agent", "cloudflare/dynamic/ergo");
  assert.match(html, /<select name="model">/);
  assert.ok(
    html.includes(`<option value="">${t("role.modelDefault")}</option>`),
    "default is the Anthropic subscription",
  );
  assert.ok(html.includes('<option value="cloudflare/dynamic/ergo" selected>'), "the chosen model is selected");
  assert.equal((html.match(/name="model"/g) || []).length, 1, "one model field: no hidden duplicate");
  assert.equal(html.includes("Ждёт тебя"), false);
  const routine = roleCard("analyst", "Haiku 5.5");
  assert.ok(routine.includes("Задаётся в рутине") && !routine.includes('<select name="model">'));
});

test("team_wake: an Actions agent does not get a model outside the list, listed ones and default are set with the applied flag; routine roles get no flag", async () => {
  const sent = [];
  const ctx = {
    role: { kind: "worker", id: "lead-site" },
    callGo: async (path, init) => {
      sent.push(JSON.parse(init.body));
      return { ok: true, status: 200, data: { role: { id: "x", name: "X", model: "m" } } };
    },
  };
  const wake = command("team_wake");
  const bad = await wake.run(ctx, { id: "coding-agent", model: "openrouter/evil/m" });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /не разрешена/);
  assert.equal(sent.length, 0, "did not reach the worker");
  assert.equal((await wake.run(ctx, { id: "coding-agent", model: "cloudflare/dynamic/ergo" })).ok, true);
  assert.equal(sent[0].applied, true);
  assert.equal((await wake.run(ctx, { id: "coding-agent", model: "" })).ok, true, "default is empty");
  assert.equal(sent[1].applied, true);
  assert.equal((await wake.run(ctx, { id: "analyst", model: "Haiku 5.5" })).ok, true);
  assert.equal(sent[2].applied, undefined, "a routine role keeps the manual click");
});

test("go worker: applied means the model is set at once, no task for Tyoma; without applied the old behaviour (a task and waiting-for-Tyoma)", async () => {
  const e = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, kind, boss] of [
    ["lead-site", "lead", "admin"],
    ["dev", "worker", "lead-site"],
  ]) {
    await e.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, reports_to, state, token_hash, created_at, updated_at) VALUES (?1, ?1, ?2, ?3, 'active', ?4, ?5, ?5)",
    )
      .bind(id, kind, boss, await tokenHash(`dt_${id}`), at)
      .run();
  }
  const post = async (body) => {
    const url = new URL("https://go.test/api/team/dev/wake");
    const res = await handleTeam(
      new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      e,
      url,
      url.pathname.split("/").filter(Boolean),
    );
    return { status: res.status, body: await res.json() };
  };
  const a = await post({
    model: "cloudflare/dynamic/haiku",
    applied: true,
    actor_id: "lead-site",
    reason: "Tests red three runs in a row",
  });
  assert.equal(a.status, 200);
  assert.equal(a.body.role.model, "cloudflare/dynamic/haiku");
  assert.equal(a.body.role.model_waits, false, "no click in the routine is needed");
  assert.equal(a.body.owner_task, undefined);
  assert.equal(
    (await post({ model: "", applied: true, actor_id: "lead-site", reason: "Tests red three runs in a row" })).body.role
      .model_waits,
    false,
    "default clears without waiting",
  );
  const b = await post({ model: "Model X", actor_id: "lead-site", reason: "Tests red three runs in a row" });
  assert.equal(b.body.role.model_waits, true, "without applied, as before");
  assert.ok(b.body.owner_task?.task_no);
});

test("shared/agents.gen.mjs matches .github/agents.json (fix: npm run agents:gen)", () => {
  const registry = JSON.parse(fs.readFileSync(new URL("../.github/agents.json", import.meta.url), "utf8"));
  assert.equal(
    fs.readFileSync(AGENTS_GEN, "utf8"),
    renderAgentsGen(registry),
    "shared/agents.gen.mjs is stale: run npm run agents:gen and commit the file",
  );
  for (const a of registry.agents)
    assert.ok(
      a.models === undefined || a.models.includes(a.model) || a.models.length === 0,
      `${a.id} has a default model outside the models list`,
    );
});

test("role card: token usage over 7 days is this role's row from the tokens command; no sessions means no data; not received means a warning", () => {
  const me = {
    id: "worker1",
    name: "Работник",
    kind: "worker",
    mode: "agent",
    state: "active",
    has_token: true,
    reports_to: "admin",
  };
  const roles = [{ id: "admin", name: "админ", kind: "owner", state: "active" }, me];
  const card = (usage) =>
    roleBody({
      t: { roles, departments: [], days: 30 },
      roles,
      base: "/admin/dashboard",
      id: "worker1",
      tab: "now",
      wake: null,
      tasks: [],
      usage,
    });
  const data = {
    days: 7,
    actors: [
      { key: "other", sessions: 9, turns: 99, output: 1, ctx_avg: 1, ctx_max: 1, usd: 9, partial: false },
      {
        key: "worker1",
        sessions: 3,
        turns: 40,
        output: 120_000,
        ctx_avg: 85_000,
        ctx_max: 140_000,
        usd: 4.5,
        partial: false,
      },
    ],
  };
  const ok = card(data);
  assert.match(ok, /Расход токенов за 7 дн\./);
  assert.match(ok, /<b>3<\/b><span>сессий/);
  assert.match(ok, /<b>40<\/b><span>ходов модели/);
  assert.match(ok, /<b>≈ \$4,50<\/b>/);
  assert.ok(!ok.includes("≈ $9"), "another role does not get in");
  assert.match(card({ days: 7, actors: [] }), /сессий нет данных/);
  assert.match(card(null), /Расход не получен/);
  assert.ok(!card(undefined).includes("Расход токенов"), "no data, no block (old calls)");
});
