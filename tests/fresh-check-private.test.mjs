// The hourly fresh check must not take a non-public YouTube upload for a new video: the feed keeps only public videos,
// so a private one in the uploads playlist would rebuild the site every hour (task 907). KV and the network are stubs.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { allowJsonImports } from "./setup/json-imports.mjs";

allowJsonImports();
const { default: social } = await import("../workers/social/src/index.mjs");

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
const TOKENS = { access_token: "t", refresh_token: "r", expires_at: Date.now() + 3600_000, scope: "" };

/** One hourly run: the uploads playlist holds `uploads` (id → privacy), the feed in KV holds `known`. */
async function hourly({ uploads, known }) {
  const e = {
    DASHBOARD_PASSWORD: "secret",
    SOCIAL: kv({ "youtube:tokens": TOKENS, "youtube:feed": { items: known.map((id) => ({ id })) } }),
  };
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    calls.push(u.pathname);
    if (u.pathname.endsWith("/channels"))
      return Response.json({ items: [{ contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] });
    if (u.pathname.endsWith("/playlistItems"))
      return Response.json({ items: Object.keys(uploads).map((videoId) => ({ contentDetails: { videoId } })) });
    if (u.pathname.endsWith("/videos"))
      return Response.json({
        items: Object.entries(uploads).map(([id, privacyStatus]) => ({ id, status: { privacyStatus } })),
      });
    return new Response("{}", { status: 404 });
  };
  const pending = [];
  social.scheduled({ cron: "0 * * * *" }, e, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return { record: JSON.parse(e.SOCIAL.data.get("fresh:last")), calls };
}

test("fresh check: a private upload that the feed never holds is not a new video, however often it is checked", async () => {
  const uploads = { pub1: "public", secret1: "private", hidden1: "unlisted" };
  for (let run = 0; run < 2; run++) {
    const { record, calls } = await hourly({ uploads, known: ["pub1"] });
    assert.deepEqual(record.found, []);
    assert.equal(record.deployed, false);
    assert.ok(!calls.some((p) => p.endsWith("/search")));
  }
});

test("fresh check: a public video missing from the feed is still found", async () => {
  const { record } = await hourly({ uploads: { new1: "public", pub1: "public" }, known: ["pub1"] });
  assert.deepEqual(record.found, ["YouTube +1"]);
});
