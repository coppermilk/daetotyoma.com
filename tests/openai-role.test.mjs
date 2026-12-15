// Запуск роли на модели OpenAI (scripts/openai-role.mjs): тело запроса, расход из ответа, ни ключа, ни токена в логе.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRequest, summarize, finalText, run, MCP_URL } from "../scripts/openai-role.mjs";

const response = {
  id: "resp_1",
  status: "completed",
  model: "m",
  usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 50 },
  output: [
    { type: "mcp_list_tools" },
    { type: "mcp_call", name: "start" },
    { type: "mcp_call", name: "memo", error: "boom" },
    { type: "message", content: [{ type: "output_text", text: "готово" }] },
  ],
};

test("запрос: mcp-сервер сайта, токен в authorization, без подтверждений, модель из параметра", () => {
  const r = buildRequest({ model: "m", token: "dt_x", prompt: "шаблон v5" });
  assert.equal(r.model, "m");
  assert.equal(r.input, "шаблон v5");
  assert.deepEqual(r.tools[0], {
    type: "mcp",
    server_label: "daetotyoma",
    server_url: MCP_URL,
    authorization: "dt_x",
    require_approval: "never",
  });
  assert.match(MCP_URL, /^https:\/\/.+\/mcp$/);
});

test("запрос без модели или токена — ошибка с названием причины", () => {
  assert.throws(() => buildRequest({ token: "t", prompt: "p" }), /OPENAI_MODEL/);
  assert.throws(() => buildRequest({ model: "m", prompt: "p" }), /PILOT_ROLE_TOKEN/);
});

test("расход: токены входа, кэша, выхода и вызовы MCP с ошибками; нет usage — ошибка", () => {
  assert.deepEqual(summarize(response), {
    id: "resp_1",
    status: "completed",
    model: "m",
    input_tokens: 1000,
    cached_tokens: 400,
    output_tokens: 50,
    mcp_calls: 2,
    mcp_errors: 1,
  });
  assert.throws(() => summarize({ id: "r" }), /нет usage/);
  assert.equal(finalText(response), "готово");
});

test("запуск: токен и ключ уходят только в запрос, в лог — только usage и итог", async () => {
  const logs = [];
  const log = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  let seen;
  try {
    await run({ OPENAI_MODEL: "m", OPENAI_API_KEY: "sk-secret", PILOT_ROLE_TOKEN: "dt_secret" }, async (url, init) => {
      seen = { url, init };
      return { ok: true, json: async () => response };
    });
  } finally {
    console.log = log;
  }
  assert.equal(seen.init.headers.Authorization, "Bearer sk-secret");
  assert.match(logs.join("\n"), /"input_tokens":1000/);
  assert.ok(!logs.join("\n").includes("secret"));
});

test("не завершённый запуск и отказ API — ошибка без секретов", async () => {
  const env = { OPENAI_MODEL: "m", OPENAI_API_KEY: "sk-secret", PILOT_ROLE_TOKEN: "dt_secret" };
  const quiet = console.log;
  console.log = () => {};
  try {
    await assert.rejects(
      run(env, async () => ({ ok: true, json: async () => ({ ...response, status: "incomplete" }) })),
      /статус incomplete/,
    );
  } finally {
    console.log = quiet;
  }
  await assert.rejects(
    run(env, async () => ({ ok: false, status: 401, text: async () => "bad key" })),
    /401/,
  );
});
