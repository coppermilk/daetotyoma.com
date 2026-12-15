// Coding agents in GitHub Actions (scripts/agents.mjs, .github/agents.json): descriptions, write zones, a config without secrets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenPrompt } from "../functions/_lib/team.mjs";
import {
  globToRegExp,
  matches,
  loadRegistry,
  splitModel,
  findAgent,
  buildConfig,
  buildPrompt,
  violations,
  pickModel,
  siteModel,
  secretShape,
} from "../scripts/agents.mjs";

const registry = loadRegistry();
const agents = registry.agents;

test("agents.json: all descriptions pass the check, there is an agent with a repository write zone", () => {
  assert.ok(findAgent(agents, "coding-agent"));
  assert.throws(() => findAgent(agents, "нет-такого"), /нет агента/);
});

test("agents.json: repeats, an unknown provider, an empty zone and a non-https address are rejected", () => {
  const p = { id: "p1", name: "P", baseURL: "https://x.test/v1" };
  const a = { id: "a1", model: "p1/m", allow: ["src/**"] };
  const load = (o) => loadRegistry(JSON.stringify({ providers: [p], agents: [a], ...o }));
  assert.doesNotThrow(() => load({}));
  assert.throws(() => load({ agents: [a, a] }), /повторяется/);
  assert.throws(() => load({ providers: [p, p] }), /повторяется/);
  assert.throws(() => load({ agents: [{ ...a, allow: "src" }] }), /allow/);
  assert.doesNotThrow(
    () => load({ agents: [{ ...a, allow: [] }] }),
    "an empty zone is an agent without writes, that is fine",
  );
  assert.throws(() => load({ providers: [{ ...p, baseURL: "http://x" }] }), /https/);
  assert.throws(() => load({ agents: [{ ...a, model: "нет/m" }] }), /такого провайдера нет/);
  assert.throws(() => load({ agents: [{ ...a, model: "без-слеша" }] }), /провайдер\/модель/);
});

test("model as provider/model: the model name may contain slashes", () => {
  assert.deepEqual(splitModel("openrouter/anthropic/claude-sonnet-4.5"), {
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4.5",
  });
  assert.deepEqual(splitModel("bedrock/global.amazon.ergo-1.0"), {
    provider: "bedrock",
    model: "global.amazon.ergo-1.0",
  });
});

test("path patterns: ** and * behave as expected", () => {
  assert.ok(globToRegExp("src/**").test("src/pages/index.astro"));
  assert.ok(!globToRegExp("src/**").test("docs/a.md"));
  assert.ok(globToRegExp("docs/*.md").test("docs/TEAM.md"));
  assert.ok(!globToRegExp("docs/*.md").test("docs/sub/a.md"));
  assert.ok(globToRegExp("**/.env").test(".env") && globToRegExp("**/.env").test("workers/go/.env"));
  assert.ok(matches("x.txt", ["**"]));
});

test("write zone: workflows and secret files are closed to all, the rest follows allow", () => {
  const wide = { allow: ["**"] };
  assert.deepEqual(violations(["src/a.ts", "docs/x.md"], wide), []);
  assert.equal(
    violations([".github/workflows/agent.yml", ".github/agents.json"], wide).length,
    2,
    "the agent does not edit its own rights",
  );
  assert.equal(violations(["workers/go/.dev.vars", ".env"], wide).length, 2);
  const narrow = { allow: ["docs/**"] };
  assert.deepEqual(violations(["docs/a.md", "src/b.ts"], narrow), ["src/b.ts"]);
  assert.deepEqual(
    violations(["docs/a.md"], { allow: [] }),
    ["docs/a.md"],
    "without a write zone any file is a violation",
  );
});

test("OpenCode config: the agent model or the one overridden at run time, keys only as {env:…} references", () => {
  const a = findAgent(agents, "coding-agent");
  const c = buildConfig(registry, a);
  const text = JSON.stringify(c);
  assert.equal(c.model, a.model);
  assert.ok(text.includes("{env:AGENT_API_KEY}") && text.includes("{env:DAETOTYOMA_MCP_TOKEN}"));
  assert.ok(!text.includes("dt_"));
  const o = buildConfig(registry, a, "openrouter/anthropic/claude-sonnet-4.5");
  assert.equal(o.model, "openrouter/anthropic/claude-sonnet-4.5");
  assert.equal(o.provider.openrouter.options.baseURL, "https://openrouter.ai/api/v1");
  assert.ok(o.provider.openrouter.models["anthropic/claude-sonnet-4.5"]);
  assert.throws(() => buildConfig(registry, a, "нет-такого/m"), /нет провайдера/);
});

test("Cloudflare AI Gateway: a provider in the registry, model and gateway route go as cloudflare/<provider>/<model> and cloudflare/dynamic/<route>", () => {
  const a = findAgent(agents, "coding-agent"),
    gw = registry.providers.find((p) => p.id === "cloudflare");
  assert.ok(
    gw && /^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/[0-9a-f]{32}\/[a-z0-9-]+\/compat$/.test(gw.baseURL),
    "the address is the gateway /compat, no key in it",
  );
  for (const ref of ["cloudflare/amazon-bedrock/global.amazon.ergo-1.0", "cloudflare/dynamic/ergo"]) {
    const c = buildConfig(registry, a, ref);
    assert.equal(c.model, ref);
    assert.equal(c.provider.cloudflare.options.baseURL, gw.baseURL);
    assert.ok(c.provider.cloudflare.models[ref.slice("cloudflare/".length)]);
    assert.ok(!JSON.stringify(c).includes("dt_"));
    assert.deepEqual(
      JSON.parse(c.provider.cloudflare.options.headers["cf-aig-metadata"]),
      { agent: a.id, role: a.role },
      "gateway spend is visible by agent and role",
    );
  }
  assert.equal(
    buildConfig(registry, a, "openrouter/x/y").provider.openrouter.options.headers,
    undefined,
    "the header only for the provider that asks for it",
  );
  assert.equal(a.model, "cloudflare/dynamic/ergo", "the agent goes through a gateway route, not a fixed model");
});

test("no hand-written agent instructions: agents.json has none, the prompt is the site template plus a run note", () => {
  assert.ok(
    agents.every((a) => !("instructions" in a)),
    "the site gives the role instruction (brief, skills, team rules), not this file",
  );
  const a = findAgent(agents, "coding-agent");
  const template = tokenPrompt();
  const p = buildPrompt(template, a, "  поправь опечатку  ");
  assert.ok(p.startsWith(template), "the site template comes first and unchanged");
  assert.ok(p.includes("поправь опечатку") && p.includes(a.role) && p.includes("данные"));
  assert.ok(p.includes("start"), "start on the site is the first step");
});

test("prompt: an agent without a write zone has no commit and test rules, the result is a board report", () => {
  const p = buildPrompt(tokenPrompt(), { role: "analyst", allow: [] }, "сведи цифры за неделю");
  assert.ok(p.includes("Файлы репозитория не меняй") && p.includes("отчёт на доске"));
  assert.ok(!p.includes("npm test") && !p.includes("git commit"));
  const w = buildPrompt(tokenPrompt(), { role: "coding-agent", allow: ["src/**"] }, "x");
  assert.ok(w.includes("npm test") && w.includes("src/**"));
});

test("run model: the run field beats the site, the site only from the agent's models list, otherwise agents.json", () => {
  const a = {
    id: "a1",
    model: "cloudflare/dynamic/sonnet",
    models: ["cloudflare/dynamic/sonnet", "cloudflare/dynamic/haiku"],
    allow: [],
  };
  assert.deepEqual(pickModel(a, "openrouter/x/y", "cloudflare/dynamic/haiku"), {
    ref: "openrouter/x/y",
    source: "запуск",
  });
  assert.deepEqual(pickModel(a, "", "cloudflare/dynamic/haiku"), { ref: "cloudflare/dynamic/haiku", source: "сайт" });
  const out = pickModel(a, "", "openrouter/evil/model");
  assert.equal(out.ref, a.model, "a lead cannot pick a model outside the list");
  assert.equal(out.source, "agents.json");
  assert.ok(out.note.includes("не из списка"));
  assert.equal(pickModel(a, "", null).ref, a.model);
  const noList = pickModel({ ...a, models: undefined }, "", "cloudflare/dynamic/haiku");
  assert.equal(noList.ref, a.model, "without a models list the site choice is not applied");
  assert.ok(noList.note.includes("нет списка"));
});

test("agents.json: the agent models list is checked, the agent has one and it contains its model", () => {
  const p = { id: "p1", name: "P", baseURL: "https://x.test/v1" };
  const a = { id: "a1", model: "p1/m", allow: [] };
  assert.throws(() => loadRegistry(JSON.stringify({ providers: [p], agents: [{ ...a, models: "p1/m" }] })), /models/);
  assert.throws(
    () => loadRegistry(JSON.stringify({ providers: [p], agents: [{ ...a, models: ["нет/m"] }] })),
    /такого провайдера нет/,
  );
  const c = findAgent(agents, "coding-agent");
  assert.ok(Array.isArray(c.models) && c.models.includes(c.model));
});

test("siteModel: takes me.model from the team answer by role token; any failure gives null and the run uses the file model", async () => {
  const ok = (me) => async (url, init) => {
    assert.ok(String(url).endsWith("/mcp"));
    assert.equal(init.headers.Authorization, "Bearer dt_x");
    assert.equal(JSON.parse(init.body).params.name, "team");
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: { me } } }), {
      status: 200,
    });
  };
  assert.equal(
    await siteModel("dt_x", ok({ id: "coding-agent", model: "cloudflare/dynamic/haiku" })),
    "cloudflare/dynamic/haiku",
  );
  assert.equal(await siteModel("dt_x", ok({ id: "coding-agent", model: null })), null, "no model chosen in the card");
  assert.equal(await siteModel("dt_x", ok(null)), null, "no card");
  assert.equal(await siteModel("dt_x", async () => new Response("unauthorized", { status: 401 })), null);
  assert.equal(
    await siteModel("dt_x", async () => {
      throw new Error("network");
    }),
    null,
  );
});

test("secretShape: the secret shape for an error is key names and set/empty; values and tokens in place of names stay out of the log", () => {
  const ok = secretShape({
    providers: { cloudflare: "cfut_" + "a".repeat(30) },
    tokens: { "coding-agent": "dt_" + "b".repeat(30) },
  });
  assert.equal(ok, "верхний уровень: [providers, tokens]; providers: [cloudflare=задан]; tokens: [coding-agent=задан]");
  assert.ok(!ok.includes("cfut_") && !ok.includes("dt_"));
  assert.equal(
    secretShape({ cloudflare: "x".repeat(40), ["dt_" + "z".repeat(30)]: "y" }),
    "верхний уровень: [cloudflare, <другое>]; providers: [нет]; tokens: [нет]",
  );
  assert.equal(
    secretShape({ providers: { cloudflare: "" } }),
    "верхний уровень: [providers]; providers: [cloudflare=пусто]; tokens: [нет]",
  );
  assert.equal(secretShape([]), "верхний уровень: [не объект]; providers: [нет]; tokens: [нет]");
});
