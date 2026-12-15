// The go worker's brute-force lock (workers/go/src/gate.mjs) on real SQLite: the counter key is the IP for people and the site's
// zone for its subrequests (CF-Worker), so other workers on a shared Cloudflare address do not lock the admin and MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gate, failKey, isCloudflareIp, FAIL_LIMIT, LOCK_SECONDS, AUTH_FAIL_SCHEMA } from "../workers/go/src/gate.mjs";
import { LINK_DOMAIN } from "../shared/site.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";

function d1() {
  const db = new sqlite.DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql) };
}
async function freshEnv() {
  const env = { DB: d1() };
  await env.DB.prepare(AUTH_FAIL_SCHEMA).run();
  return env;
}

const POOL_IP = "172.70.1.1"; // a shared Cloudflare egress address (example, 172.64.0.0/13)
const GOOD = "Basic " + btoa("admin:right"),
  BAD = "Basic " + btoa("admin:wrong");
const req = (auth, worker, ip = POOL_IP) =>
  new Request("https://go.example/api/links", {
    headers: {
      "cf-connecting-ip": ip,
      ...(auth ? { authorization: auth } : {}),
      ...(worker ? { "cf-worker": worker } : {}),
    },
  });
const check = (_env, r) => r.headers.get("authorization") === GOOD;
const NOW = 1_800_000_000_000;

test("key: IP for people, w:<zone> for the site's subrequests, a foreign zone in CF-Worker does not change the key", () => {
  assert.equal(failKey(req(BAD)), POOL_IP);
  assert.equal(failKey(req(BAD, LINK_DOMAIN)), `w:${LINK_DOMAIN}`);
  assert.equal(failKey(req(BAD, LINK_DOMAIN.toUpperCase())), `w:${LINK_DOMAIN}`);
  assert.equal(failKey(req(BAD, "someone-else.dev")), POOL_IP);
  assert.equal(failKey(new Request("https://go.example/")), "unknown");
});

test(
  "a site→worker call is not blocked: 10 wrong ones from the same IP without CF-Worker → a site request with the right password = ok",
  { skip },
  async () => {
    const env = await freshEnv();
    for (let i = 0; i < FAIL_LIMIT; i++) await gate(env, req(BAD), check, { now: NOW });
    assert.deepEqual(
      await gate(env, req(BAD), check, { now: NOW + 1 }),
      { locked: true },
      "the pool address is locked",
    );
    assert.deepEqual(
      await gate(env, req(GOOD, LINK_DOMAIN), check, { now: NOW + 2 }),
      { ok: true },
      "the site goes through",
    );
    // another worker from the same address (its own zone in CF-Worker) — still under the IP lock
    assert.deepEqual(await gate(env, req(GOOD, "someone-else.dev"), check, { now: NOW + 3 }), { locked: true });
  },
);

test(
  "10 wrong ones with the site's CF-Worker → 429 for that key, IP and people unaffected; after an hour the lock is lifted",
  { skip },
  async () => {
    const env = await freshEnv();
    const results = [];
    for (let i = 0; i < FAIL_LIMIT; i++) results.push(await gate(env, req(BAD, LINK_DOMAIN), check, { now: NOW }));
    assert.deepEqual(results.at(-1), { locked: true }, "the tenth wrong one locks");
    assert.deepEqual(
      results.slice(0, -1).filter((r) => r.locked),
      [],
      "the first nine are just 401",
    );
    assert.deepEqual(
      await gate(env, req(GOOD, LINK_DOMAIN), check, { now: NOW + 1 }),
      { locked: true },
      "even the right password waits",
    );
    assert.deepEqual(
      await gate(env, req(GOOD), check, { now: NOW + 1 }),
      { ok: true },
      "an IP without CF-Worker is not locked",
    );
    assert.deepEqual(await gate(env, req(GOOD, LINK_DOMAIN), check, { now: NOW + LOCK_SECONDS * 1000 + 1 }), {
      ok: true,
    });
  },
);

test("without Authorization an attempt does not count; limits not loosened", { skip }, async () => {
  const env = await freshEnv();
  for (let i = 0; i < FAIL_LIMIT * 2; i++)
    assert.deepEqual(await gate(env, req(null), check, { now: NOW }), { ok: false });
  assert.equal(FAIL_LIMIT, 10);
  assert.equal(LOCK_SECONDS, 3600);
});

test("the site's CF-Worker from an address outside Cloudflare → key = IP (a forged header does not lock the site)", () => {
  assert.equal(failKey(req(BAD, LINK_DOMAIN, "203.0.113.5")), "203.0.113.5");
  assert.equal(failKey(req(BAD, LINK_DOMAIN, "2001:db8::1")), "2001:db8::1");
  assert.equal(failKey(req(BAD, LINK_DOMAIN, "not-an-ip")), "not-an-ip");
  assert.equal(failKey(new Request("https://go.example/", { headers: { "cf-worker": LINK_DOMAIN } })), "unknown");
});

test("the site's CF-Worker + 2a06:98c0:3600::103 (a worker subrequest) → w:<zone>", () => {
  assert.equal(failKey(req(BAD, LINK_DOMAIN, "2a06:98c0:3600::103")), `w:${LINK_DOMAIN}`);
  assert.equal(isCloudflareIp("2a06:98c7:ffff:ffff:ffff:ffff:ffff:ffff"), true, "end of /29");
  assert.equal(isCloudflareIp("2a06:98c8::"), false, "past /29");
  assert.equal(isCloudflareIp("2606:4700::6810:84e5"), true);
});

test("IPv4 at the range edges", () => {
  // 104.16.0.0/13 = 104.16.0.0–104.23.255.255
  assert.equal(isCloudflareIp("104.16.0.0"), true);
  assert.equal(isCloudflareIp("104.23.255.255"), true);
  assert.equal(isCloudflareIp("104.15.255.255"), false);
  // 104.24.0.0/14 = 104.24.0.0–104.27.255.255 (WARP 104.28.x is beyond it; no range covers 104.28)
  assert.equal(isCloudflareIp("104.27.255.255"), true);
  assert.equal(isCloudflareIp("104.28.0.1"), false);
  // 162.158.0.0/15 = 162.158.0.0–162.159.255.255
  assert.equal(isCloudflareIp("162.157.255.255"), false);
  assert.equal(isCloudflareIp("162.159.255.255"), true);
  assert.equal(isCloudflareIp("162.160.0.0"), false);
  // 172.64.0.0/13 = 172.64.0.0–172.71.255.255
  assert.equal(isCloudflareIp("172.71.255.255"), true);
  assert.equal(isCloudflareIp("172.72.0.0"), false);
  assert.equal(isCloudflareIp("256.1.1.1"), false);
  assert.equal(isCloudflareIp(""), false);
});
