// Запуск роли на модели OpenAI вне claude.ai (workflow .github/workflows/openai-role.yml, подзадача №683).
// Responses API: инструмент type "mcp" ходит на сервер сайта сам (initialize → start → задачи → memo), промпт — шаблон роли
// tokenPrompt() как есть, токен роли — в поле authorization каждого запроса (API его не хранит). Модель — параметр запуска, в коде
// её нет. В лог идёт только usage ответа (токены входа, кэша, выхода) и счёт вызовов MCP: по нему считается цена запуска.
// Ключ и токен — только из окружения (docs/SECRETS.md): ни в лог, ни в ошибки они не попадают.
//   OPENAI_MODEL=<модель> OPENAI_API_KEY=… PILOT_ROLE_TOKEN=… node scripts/openai-role.mjs
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";
import { tokenPrompt } from "../functions/_lib/team.mjs";

export const RESPONSES_URL = "https://api.openai.com/v1/responses";
export const MCP_URL = `${SITE_URL}/mcp`;

/** Тело запроса: модель, шаблон роли как input, MCP-сервер сайта без подтверждений вызовов. */
export function buildRequest({ model, token, prompt }) {
  if (!model) throw new Error("Не задана модель: OPENAI_MODEL");
  if (!token) throw new Error("Нет токена роли: PILOT_ROLE_TOKEN");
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

/** Расход запуска из ответа: токены входа, кэша, выхода и число вызовов MCP; usage нет — ошибка, а не нули. */
export function summarize(response) {
  const usage = response?.usage;
  if (!usage) throw new Error(`В ответе ${response?.id ?? "?"} нет usage: цену запуска не посчитать`);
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

/** Текст итоговой строки роли: последний ответ модели. */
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
  if (!res.ok) throw new Error(`OpenAI ответил ${res.status}: ${(await res.text()).slice(0, 500)}`);
  const response = await res.json();
  const summary = summarize(response);
  console.log(`usage ${JSON.stringify(summary)}`);
  console.log(finalText(response));
  if (summary.status !== "completed") throw new Error(`Запуск не завершён: статус ${summary.status}`);
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
