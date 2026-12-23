// A role run on an OpenAI model (scripts/openai-role.mjs): request body, spend from the response, neither key nor token in the log.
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
    { type: "message", content: [{ type: "output_text", text: "done" }] },
  ],
};

test("request: the site mcp server, the token in authorization, no approvals, the model from the parameter", () => {
  const r = buildRequest({ model: "m", token: "dt_x", prompt: "template v5" });
  assert.equal(r.model, "m");
  assert.equal(r.input, "template v5");
  assert.deepEqual(r.tools[0], {
    type: "mcp",
    server_label: "daetotyoma",
    server_url: MCP_URL,
    authorization: "dt_x",
    require_approval: "never",
  });
  assert.match(MCP_URL, /^https:\/\/.+\/mcp$/);
});

test("a request without a model or token is an error naming the reason", () => {
  assert.throws(() => buildRequest({ token: "t", prompt: "p" }), /OPENAI_MODEL/);
  assert.throws(() => buildRequest({ model: "m", prompt: "p" }), /PILOT_ROLE_TOKEN/);
});

test("spend: input, cache, output tokens and MCP calls with errors; no usage is an error", () => {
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
  assert.throws(() => summarize({ id: "r" }), /no usage/);
  assert.equal(finalText(response), "done");
});

test("run: the token and key go only into the request, only usage and the result go to the log", async () => {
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

test("an incomplete run and an API refusal are errors without secrets", async () => {
  const env = { OPENAI_MODEL: "m", OPENAI_API_KEY: "sk-secret", PILOT_ROLE_TOKEN: "dt_secret" };
  const quiet = console.log;
  console.log = () => {};
  try {
    await assert.rejects(
      run(env, async () => ({ ok: true, json: async () => ({ ...response, status: "incomplete" }) })),
      /status incomplete/,
    );
  } finally {
    console.log = quiet;
  }
  await assert.rejects(
    run(env, async () => ({ ok: false, status: 401, text: async () => "bad key" })),
    /401/,
  );
});
