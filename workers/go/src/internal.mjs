// Internal entrypoint of the worker go: what the site (Pages functions) and the worker social call through a
// service binding instead of the public address. A named entrypoint has no route, so nothing on the internet can
// reach it; that is why calls through it need neither the password nor the brute-force counter.
// Kept apart from index.mjs: "cloudflare:workers" exists only in the Workers runtime, and index.mjs is imported by
// the tests and by the local admin preview under Node.
import { WorkerEntrypoint } from "cloudflare:workers";
import { internalFetch } from "./index.mjs";

export class Internal extends WorkerEntrypoint {
  fetch(request) {
    return internalFetch(request, this.env, this.ctx);
  }
}
