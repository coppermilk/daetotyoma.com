// Entry of the worker social (wrangler.toml → main): the handlers live in index.mjs, the Internal entrypoint is what
// the site (Pages functions) calls through a service binding instead of the public address. A named entrypoint has
// no route, so nothing on the internet can reach it; calls through it need neither the password nor the
// brute-force counter. Kept apart from index.mjs: "cloudflare:workers" exists only in the Workers runtime, and
// index.mjs is imported by the tests and by the local admin preview under Node.
import { WorkerEntrypoint } from "cloudflare:workers";
import handlers, { internalFetch } from "./index.mjs";

export default handlers;

export class Internal extends WorkerEntrypoint {
  fetch(request) {
    return internalFetch(request, this.env, this.ctx);
  }
}
