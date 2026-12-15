// The go worker's cache of hash names (workers/go/src/index.mjs → makeHashCache): a miss on a fresh video's code rereads the feeds
// at once, but at most once a minute; the full set lives 10 minutes; an empty feed answer does not overwrite the previous one. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHashCache, HASH_TTL_MS, MISS_REFRESH_MS } from "../workers/go/src/index.mjs";

const clock = () => {
  let t = 1_000_000;
  return {
    now: () => t,
    tick: (ms) => {
      t += ms;
    },
  };
};
const loader = (sets) => {
  let i = 0;
  const calls = [];
  return {
    calls,
    load: async (env) => {
      calls.push(env);
      return new Map(sets[Math.min(i++, sets.length - 1)]);
    },
  };
};

test("makeHashCache: a miss gives one reread at once, not after 10 minutes", async () => {
  const c = clock(),
    l = loader([
      [["old1234", "A"]],
      [
        ["old1234", "A"],
        ["new5678", "B"],
      ],
    ]);
  const get = makeHashCache(l.load, c.now);
  assert.equal(await get("env", "old1234"), "A");
  c.tick(MISS_REFRESH_MS);
  assert.equal(await get("env", "new5678"), "B", "a fresh video is found after a minute, not ten");
  assert.equal(l.calls.length, 2);
});

test("makeHashCache: a second miss within the same minute — no request", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]]]);
  const get = makeHashCache(l.load, c.now);
  await get("env", "a234567");
  c.tick(MISS_REFRESH_MS);
  assert.equal(await get("env", "zzzzzzz"), null);
  assert.equal(l.calls.length, 2);
  c.tick(MISS_REFRESH_MS - 1);
  assert.equal(await get("env", "yyyyyyy"), null);
  assert.equal(l.calls.length, 2, "a scanner with made-up codes does not hammer social");
});

test("makeHashCache: a hit does not reread until 10 minutes pass", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]]]);
  const get = makeHashCache(l.load, c.now);
  await get("env", "a234567");
  c.tick(HASH_TTL_MS);
  await get("env", "a234567");
  assert.equal(l.calls.length, 1);
  c.tick(1);
  await get("env", "a234567");
  assert.equal(l.calls.length, 2);
});

test("makeHashCache: an empty feeds answer does not wipe the previous set", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]], []]);
  const get = makeHashCache(l.load, c.now);
  await get("env", "a234567");
  c.tick(HASH_TTL_MS + 1);
  assert.equal(await get("env", "a234567"), "A");
});

test("makeHashCache: simultaneous misses — one request", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]]]);
  const get = makeHashCache(l.load, c.now);
  await Promise.all([get("env", "x234567"), get("env", "y234567"), get("env", "a234567")]);
  assert.equal(l.calls.length, 1);
});
