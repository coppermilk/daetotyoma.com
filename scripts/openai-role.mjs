// Runs a role on an OpenAI model outside claude.ai (workflow .github/workflows/openai-role.yml, subtask 683).
// Responses API: the type "mcp" tool calls the site server itself (initialize → start → tasks → memo), the prompt is the role template
// tokenPrompt() as is, the role token goes in the authorization field of each request (the API does not keep it). The model is a run parameter,
// not in the code. Only the response usage (input, cache, output tokens) and the MCP call count go to the log: the run price is counted from them.
// The key and the token come only from the environment (docs/SECRETS.md): they never reach the log or the errors.
//   OPENAI_MODEL=<model> OPENAI_API_KEY=… PILOT_ROLE_TOKEN=… node scripts/openai-role.mjs
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";
import { tokenPrompt } from "../functions/_lib/team.mjs";

export const RESPONSES_URL = "https://api.openai.com/v1/responses";
export const MCP_URL = `${SITE_URL}/mcp`;

/** Request body: the model, the role template as input, the site MCP server without call approvals. */
export function buildRequest({ model, token, prompt }) {
  if (!model) throw new Error("No model set: OPENAI_MODEL");
  if (!token) throw new Error("No role token: PILOT_ROLE_TOKEN");
  return {
    model,
    input: prompt,
    tools: [
      {
        type: "mcp",
        server_label: "daetotyoma",
        server_url: MCP_URL,
        authorization: token,
        require_approval: "never",
      },
    ],
  };
}

/** Run spend from the response: input, cache, output tokens and the MCP call count; no usage is an error, not zeros. */
export function summarize(response) {
  const usage = response?.usage;
  if (!usage) throw new Error(`Response ${response?.id ?? "?"} has no usage: the run price cannot be counted`);
  const items = response.output ?? [];
  return {
    id: response.id,
    status: response.status,
    model: response.model,
    input_tokens: usage.input_tokens,
    cached_tokens: usage.input_tokens_details?.cached_tokens ?? 0,
    output_tokens: usage.output_tokens,
    mcp_calls: items.filter((i) => i.type === "mcp_call").length,
    mcp_errors: items.filter((i) => i.type === "mcp_call" && i.error).length,
  };
}

/** The role's final line: the model's last answer. */
export function finalText(response) {
  const messages = (response.output ?? []).filter((i) => i.type === "message");
  return messages
    .flatMap((m) => m.content ?? [])
    .map((c) => c.text ?? "")
    .join("\n")
    .trim();
}

export async function run(env = process.env, fetchImpl = fetch) {
  const body = buildRequest({ model: env.OPENAI_MODEL, token: env.PILOT_ROLE_TOKEN, prompt: tokenPrompt() });
  const res = await fetchImpl(RESPONSES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`OpenAI answered ${res.status}: ${(await res.text()).slice(0, 500)}`);
  const response = await res.json();
  const summary = summarize(response);
  console.log(`usage ${JSON.stringify(summary)}`);
  console.log(finalText(response));
  if (summary.status !== "completed") throw new Error(`Run not completed: status ${summary.status}`);
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
