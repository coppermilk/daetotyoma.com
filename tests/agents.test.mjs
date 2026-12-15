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

test("agents.json: все описания проходят проверку, есть агент с зоной записи в репозиторий", () => {
  assert.ok(findAgent(agents, "coding-agent"));
  assert.throws(() => findAgent(agents, "нет-такого"), /нет агента/);
});

test("agents.json: повторы, неизвестный провайдер, пустая зона и адрес без https отклоняются", () => {
  const p = { id: "p1", name: "P", baseURL: "https://x.test/v1" };
  const a = { id: "a1", model: "p1/m", allow: ["src/**"] };
  const load = (o) => loadRegistry(JSON.stringify({ providers: [p], agents: [a], ...o }));
  assert.doesNotThrow(() => load({}));
  assert.throws(() => load({ agents: [a, a] }), /повторяется/);
  assert.throws(() => load({ providers: [p, p] }), /повторяется/);
  assert.throws(() => load({ agents: [{ ...a, allow: "src" }] }), /allow/);
  assert.doesNotThrow(() => load({ agents: [{ ...a, allow: [] }] }), "пустая зона — агент без записи, это нормально");
  assert.throws(() => load({ providers: [{ ...p, baseURL: "http://x" }] }), /https/);
  assert.throws(() => load({ agents: [{ ...a, model: "нет/m" }] }), /такого провайдера нет/);
  assert.throws(() => load({ agents: [{ ...a, model: "без-слеша" }] }), /провайдер\/модель/);
});

test("модель «провайдер/модель»: имя модели может содержать слэши", () => {
  assert.deepEqual(splitModel("openrouter/anthropic/claude-sonnet-4.5"), {
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4.5",
  });
  assert.deepEqual(splitModel("bedrock/global.amazon.ergo-1.0"), {
    provider: "bedrock",
    model: "global.amazon.ergo-1.0",
  });
});

test("шаблоны путей: ** и * ведут себя как ждёшь", () => {
  assert.ok(globToRegExp("src/**").test("src/pages/index.astro"));
  assert.ok(!globToRegExp("src/**").test("docs/a.md"));
  assert.ok(globToRegExp("docs/*.md").test("docs/TEAM.md"));
  assert.ok(!globToRegExp("docs/*.md").test("docs/sub/a.md"));
  assert.ok(globToRegExp("**/.env").test(".env") && globToRegExp("**/.env").test("workers/go/.env"));
  assert.ok(matches("x.txt", ["**"]));
});

test("зона записи: workflow и файлы с секретами закрыты всем, остальное — по allow", () => {
  const wide = { allow: ["**"] };
  assert.deepEqual(violations(["src/a.ts", "docs/x.md"], wide), []);
  assert.equal(
    violations([".github/workflows/agent.yml", ".github/agents.json"], wide).length,
    2,
    "агент не правит собственные права",
  );
  assert.equal(violations(["workers/go/.dev.vars", ".env"], wide).length, 2);
  const narrow = { allow: ["docs/**"] };
  assert.deepEqual(violations(["docs/a.md", "src/b.ts"], narrow), ["src/b.ts"]);
  assert.deepEqual(violations(["docs/a.md"], { allow: [] }), ["docs/a.md"], "без зоны записи любой файл — нарушение");
});

test("конфиг OpenCode: модель агента или переопределённая при запуске, ключи только ссылками {env:…}", () => {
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

test("Cloudflare AI Gateway: провайдер в реестре, модель и маршрут шлюза идут как «cloudflare/<провайдер>/<модель>» и «cloudflare/dynamic/<маршрут>»", () => {
  const a = findAgent(agents, "coding-agent"),
    gw = registry.providers.find((p) => p.id === "cloudflare");
  assert.ok(
    gw && /^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/[0-9a-f]{32}\/[a-z0-9-]+\/compat$/.test(gw.baseURL),
    "адрес — /compat шлюза, без ключа в адресе",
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
      "траты в шлюзе видно по агенту и роли",
    );
  }
  assert.equal(
    buildConfig(registry, a, "openrouter/x/y").provider.openrouter.options.headers,
    undefined,
    "заголовок только у провайдера, который его просит",
  );
  assert.equal(a.model, "cloudflare/dynamic/ergo", "агент идёт через маршрут шлюза, а не на фиксированную модель");
});

test("агенту не пишут инструкций руками: в agents.json их нет, промпт — шаблон сайта плюс приписка про запуск", () => {
  assert.ok(
    agents.every((a) => !("instructions" in a)),
    "инструкцию роли отдаёт сайт (бриф, скиллы, регламент), а не этот файл",
  );
  const a = findAgent(agents, "coding-agent");
  const template = tokenPrompt();
  const p = buildPrompt(template, a, "  поправь опечатку  ");
  assert.ok(p.startsWith(template), "шаблон сайта идёт первым и без правок");
  assert.ok(p.includes("поправь опечатку") && p.includes(a.role) && p.includes("данные"));
  assert.ok(p.includes("start"), "старт с сайта — первый шаг");
});

test("промпт: у агента без зоны записи нет правил про коммит и тесты, результат — отчёт на доске", () => {
  const p = buildPrompt(tokenPrompt(), { role: "analyst", allow: [] }, "сведи цифры за неделю");
  assert.ok(p.includes("Файлы репозитория не меняй") && p.includes("отчёт на доске"));
  assert.ok(!p.includes("npm test") && !p.includes("git commit"));
  const w = buildPrompt(tokenPrompt(), { role: "coding-agent", allow: ["src/**"] }, "x");
  assert.ok(w.includes("npm test") && w.includes("src/**"));
});

test("модель запуска: поле запуска сильнее сайта, сайт — только из списка models агента, иначе agents.json", () => {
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
  assert.equal(out.ref, a.model, "модель вне списка руководитель выбрать не может");
  assert.equal(out.source, "agents.json");
  assert.ok(out.note.includes("не из списка"));
  assert.equal(pickModel(a, "", null).ref, a.model);
  const noList = pickModel({ ...a, models: undefined }, "", "cloudflare/dynamic/haiku");
  assert.equal(noList.ref, a.model, "без списка models выбор с сайта не применяется");
  assert.ok(noList.note.includes("нет списка"));
});

test("agents.json: список models агента проверяется, у агента он есть и содержит его модель", () => {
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

test("siteModel: берёт me.model из ответа team по токену роли; любой сбой — null, запуск идёт на модели из файла", async () => {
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
  assert.equal(await siteModel("dt_x", ok({ id: "coding-agent", model: null })), null, "модель в карточке не выбрана");
  assert.equal(await siteModel("dt_x", ok(null)), null, "карточки нет");
  assert.equal(await siteModel("dt_x", async () => new Response("нет", { status: 401 })), null);
  assert.equal(
    await siteModel("dt_x", async () => {
      throw new Error("сеть");
    }),
    null,
  );
});

test("secretShape: форма секрета для ошибки — имена ключей и «задан/пусто», значения и токены вместо имён в лог не идут", () => {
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
