// Click rate from one address and the hosting network by ASN or network name (hosting.mjs) (workers/go/src/rate.mjs → logClick
// in index.mjs): above 60 a minute from one cf-connecting-ip the click row is written with bot=1 (clicks are not lost), the
// 302 redirect as always. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { redirect } from "../workers/go/src/index.mjs";
import { overRate, RATE_PER_MINUTE } from "../workers/go/src/rate.mjs";

// the Cloudflare data-center cache — in memory, like the worker's caches.default
const store = new Map();
globalThis.caches = {
  default: {
    match: async (req) => (store.has(req.url) ? new Response(store.get(req.url)) : undefined),
    put: async (req, res) => {
      store.set(req.url, await res.text());
    },
  },
};

// D1 without a database: the schema silently, the link is found, click inserts pile up in rows
function fakeEnv() {
  const rows = [];
  const stmt = (sql) => ({
    bind(...args) {
      this.args = args;
      return this;
    },
    run: async () => {
      if (sql.startsWith("INSERT INTO clicks")) rows.push(stmt.cols(sql, stmt.last.args));
      return {};
    },
    first: async () => (sql.startsWith("SELECT url FROM links") ? { url: "https://example.com/v" } : null),
    all: async () => ({ results: [] }),
  });
  stmt.cols = (sql, args) =>
    Object.fromEntries(
      sql
        .match(/\(([^)]*)\)/)[1]
        .split(", ")
        .map((c, i) => [c, args[i]]),
    );
  const DB = { prepare: (sql) => (stmt.last = stmt(sql)), batch: async () => [] };
  return { rows, env: { DB } };
}
const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const req = (ip) =>
  new Request("https://go.example/abc", {
    headers: { "cf-connecting-ip": ip, "user-agent": UA, "accept-language": "ru-RU,ru;q=0.9" },
  });
async function click(env, ip) {
  const waits = [];
  const res = await redirect(req(ip), env, { waitUntil: (p) => waits.push(p) }, "abc");
  await Promise.all(waits);
  return res;
}

test("clicks: 60 from one IP in a minute are people, the 61st is bot=1 and still 302, another IP in the same minute is a person", async () => {
  store.clear();
  const realNow = Date.now,
    t = 1_800_000_010_000; // one and the same minute for the whole test: a minute boundary mid-loop does not break it
  Date.now = () => t;
  try {
    const { rows, env } = fakeEnv();
    for (let i = 0; i < RATE_PER_MINUTE; i++) assert.equal((await click(env, "203.0.113.7")).status, 302);
    assert.equal(rows.length, 60);
    assert.ok(
      rows.every((r) => r.bot === 0),
      "the first 60 are not robots",
    );
    const res = await click(env, "203.0.113.7");
    assert.equal(res.status, 302, "the redirect over the limit does not change");
    assert.equal(res.headers.get("location"), "https://example.com/v");
    assert.equal(rows.length, 61, "the 61st click is recorded, not lost");
    assert.equal(rows[60].bot, 1);
    await click(env, "198.51.100.9");
    assert.equal(rows[61].bot, 0, "another address is counted separately");
  } finally {
    Date.now = realNow;
  }
});

test("overRate: event and click counters are separate, a new minute starts from zero", async () => {
  store.clear();
  const t = 1_800_000_000_000,
    r = req("192.0.2.1");
  for (let i = 0; i < 3; i++) assert.equal(await overRate(r, "clicks", 3, t), false);
  assert.equal(await overRate(r, "clicks", 3, t), true);
  assert.equal(await overRate(r, "events", 3, t), false, "the beacon does not share a counter with clicks");
  assert.equal(await overRate(r, "clicks", 3, t + 60_000), false, "the next minute");
});

test("clicks: from a hosting network (cf.asn or cf.asOrganization) bot=1, from a home provider network a person", async () => {
  store.clear();
  const { rows, env } = fakeEnv();
  const withNet = (ip, asn, asOrganization) =>
    Object.defineProperty(req(ip), "cf", { value: { asn, asOrganization, country: "AT" } });
  const nets = [
    ["192.0.2.10", 14061, "test"],
    ["192.0.2.11", 8412, "test"],
    ["192.0.2.12", 3356, "Palo Alto Networks, Inc"],
    ["192.0.2.13", 3356, "Level 3 Parent, LLC"],
  ];
  for (const [ip, asn, org] of nets) {
    const waits = [];
    assert.equal((await redirect(withNet(ip, asn, org), env, { waitUntil: (p) => waits.push(p) }, "abc")).status, 302);
    await Promise.all(waits);
  }
  assert.deepEqual(
    rows.map((r) => [r.asn, r.bot]),
    [
      [14061, 1],
      [8412, 0],
      [3356, 1],
      [3356, 0],
    ],
    "a row from hosting is written, but as a robot",
  );
});
