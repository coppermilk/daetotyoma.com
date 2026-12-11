// Workflow задач MCP (tasks.mjs): один шаг — вызов воркера, который сделала бы команда реестра сайта, его сырой ответ — итог задачи.
// Повторы — только у вызовов, которые можно повторить (CALLS в tasks.mjs), и только если воркер не ответил или ответил 5xx.
// Отдельный модуль, потому что cloudflare:workers есть только в рантайме Cloudflare: тесты в Node импортируют tasks.mjs и index.mjs.
import { WorkflowEntrypoint } from "cloudflare:workers";
import { internalFetch } from "./index.mjs";
import { runCall, shouldRetry } from "./tasks.mjs";

export class McpTaskFlow extends WorkflowEntrypoint {
  async run(event, step) {
    const call = event.payload.call;
    return step.do(
      "вызов воркера",
      { retries: { limit: call.retries || 0, delay: "10 seconds", backoff: "exponential" }, timeout: "5 minutes" },
      async () => {
        const r = await runCall(this.env, call, { goFetch: (request) => internalFetch(request, this.env, this.ctx) });
        if (shouldRetry(call, r)) throw new Error(r.error || `HTTP ${r.status}`);
        return r;
      },
    );
  }
}
