// The MCP tasks Workflow (tasks.mjs): one step — the worker call the site registry command would make, its raw answer is the task result.
// Retries only for calls that can be repeated (CALLS in tasks.mjs), and only if the worker did not answer or answered 5xx.
// A separate module because cloudflare:workers exists only in the Cloudflare runtime: tests in Node import tasks.mjs and index.mjs.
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
