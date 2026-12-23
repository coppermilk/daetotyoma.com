// "Tyoma in the admin" (functions/_lib/presence.mjs): page visits and actions mark it, background script requests do not;
// to the worker at most once a minute per isolate; a worker failure does not affect the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isActivity, touchAdmin } from "../functions/_lib/presence.mjs";

const req = (method = "GET", dest = "") =>
  new Request("https://daetotyoma.com/admin/dashboard/", { method, headers: dest ? { "Sec-Fetch-Dest": dest } : {} });

test("what counts as presence: opening a page and an action — yes, a background fetch and static files — no", () => {
  assert.equal(isActivity(req("GET", "document")), true, "following a link");
  assert.equal(isActivity(req("GET")), true, "a browser without Sec-Fetch-Dest counts as navigation");
  assert.equal(isActivity(req("POST", "empty")), true, "a board button: status, plan, reply");
  assert.equal(
    isActivity(req("GET", "empty")),
    false,
    "the graph in an open tab refreshes itself once a minute — that is not presence",
  );
  for (const dest of ["script", "style", "image", "font"])
    assert.equal(isActivity(req("GET", dest)), false, `static (${dest})`);
});

test("one POST /api/team/presence a minute goes to the worker; a worker failure does not break the page", async () => {
  const calls = [],
    real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init?.method]);
    return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const env = { DASHBOARD_PASSWORD: "p", GO_URL: "https://go.example" };
    const t0 = Date.now() + 10 * 3_600_000; // "now" after any marks from other tests in this isolate
    assert.equal(await touchAdmin(env, req("GET", "script"), t0), false, "static files do not wake the worker");
    assert.equal(await touchAdmin(env, req("GET", "document"), t0), true);
    assert.deepEqual(calls, [["https://go.example/api/team/presence", "POST"]]);
    assert.equal(await touchAdmin(env, req("POST", "empty"), t0 + 30_000), false, "within a minute — no second call");
    assert.equal(await touchAdmin(env, req("GET", "document"), t0 + 61_000), true, "after a minute — again");
    assert.equal(calls.length, 2);
    globalThis.fetch = async () => {
      throw new Error("worker unavailable");
    };
    assert.equal(await touchAdmin(env, req("GET", "document"), t0 + 130_000), true, "the worker error is swallowed");
  } finally {
    globalThis.fetch = real;
  }
});
