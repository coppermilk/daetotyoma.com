// A post that waits for the other networks becomes ready by time alone (announce.json wait_hours): the hourly check
// must rebuild the site once when that moment passes, and never twice for the same video (task 907). KV and network are stubs.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { allowJsonImports } from "./setup/json-imports.mjs";
import { thresholdIn } from "../shared/announce-ready.mjs";

allowJsonImports();
const { default: social } = await import("../workers/social/src/index.mjs");
const WAIT = (await import("../data/announce.json", { with: { type: "json" } })).default.wait_hours;
const H = 3_600_000;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const kv = (seed = {}) => {
  const data = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    data,
    get: async (k, type) => (data.has(k) ? (type === "json" ? JSON.parse(data.get(k)) : data.get(k)) : null),
    put: async (k, v) => void data.set(k, String(v)),
    delete: async (k) => void data.delete(k),
    list: async () => ({ keys: [...data.keys()].map((name) => ({ name })), list_complete: true }),
  };
};

/** Hourly runs at the given clock times against one env; the feed holds one video published at `published`. */
async function runs(published, clocks) {
  const hooks = [];
  const env = {
    DASHBOARD_PASSWORD: "secret",
    DEPLOY_HOOK_URL: "https://hook.test/deploy",
    SOCIAL: kv({ "youtube:feed": { items: [{ id: "v1", published_at: new Date(published).toISOString() }] } }),
  };
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://hook.test")) hooks.push(1);
    return new Response("{}", { status: 200 });
  };
  const out = [];
  const realNow = Date.now;
  try {
    for (const at of clocks) {
      Date.now = () => at;
      const before = hooks.length;
      const pending = [];
      social.scheduled({ cron: "0 * * * *" }, env, { waitUntil: (p) => pending.push(p) });
      await Promise.all(pending);
      out.push(hooks.length > before);
    }
  } finally {
    Date.now = realNow;
  }
  return out;
}

const T0 = Date.parse("2026-12-30T12:00:00Z");

test("threshold: before wait_hours no rebuild, after it exactly one, then none", async () => {
  // published at T0; hourly runs at +WAIT-1.5h, +WAIT-0.5h, +WAIT+0.5h, +WAIT+1.5h
  const clocks = [-1.5, -0.5, 0.5, 1.5].map((d) => T0 + (WAIT + d) * H);
  assert.deepEqual(await runs(T0, clocks), [false, false, true, false]);
});

test("threshold: a run that was skipped for an hour still catches the video", async () => {
  const clocks = [T0 + (WAIT - 0.5) * H, T0 + (WAIT + 1.5) * H];
  assert.deepEqual(await runs(T0, clocks), [false, true]);
});

test("thresholdIn: window is open at from and closed at to; bad dates are ignored", () => {
  const w = { from: T0 + WAIT * H - H, to: T0 + WAIT * H };
  assert.equal(thresholdIn(new Date(T0).toISOString(), WAIT, w), true);
  assert.equal(thresholdIn(new Date(T0 - H).toISOString(), WAIT, w), false); // ready exactly at `from`
  assert.equal(thresholdIn(null, WAIT, w), false);
  assert.equal(thresholdIn("nope", WAIT, w), false);
});
