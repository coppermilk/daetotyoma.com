// Trust boundaries (docs/ARCHITECTURE.md, phase 1): one password check and one brute-force counter for the site and
// both workers; the workers' internal entry for service bindings; the site's single door to the workers; the build's
// narrow key; the switch that closes the password on the workers' closed addresses. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  FAIL_LIMIT,
  LOCK_SECONDS,
  safeEqual,
  basicPassword,
  passwordMatches,
  bearerToken,
  keyMatches,
  isLocked,
  failStep,
  countedGate,
} from "../shared/auth.mjs";
import goWorker, { internalFetch as goInternal } from "../workers/go/src/index.mjs";
import { workerFetch, workerTransport, goUrl, socialUrl } from "../functions/_lib/html.mjs";
import { callGo as socialCallsGo } from "../workers/social/src/events.mjs";
import { buildAuth } from "../scripts/build-auth.mjs";
import { PASSWORD_LOGIN, passwordLoginLine } from "../shared/auth.mjs";
import { guardedFetch } from "./setup/no-network.mjs";
import { GO_URL, SOCIAL_URL } from "../shared/site.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import { allowJsonImports } from "./setup/json-imports.mjs";

allowJsonImports(); // the worker social imports a JSON file the way its bundler expects, not the way Node does
const { default: socialWorker, internalFetch: socialInternal } = await import("../workers/social/src/index.mjs");

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node has no node:sqlite";
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const basic = (password) => `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`;
const req = (url, { auth, method = "GET", ip = "203.0.113.7", body } = {}) =>
  new Request(url, {
    method,
    headers: { "cf-connecting-ip": ip, ...(auth ? { authorization: auth } : {}) },
    ...(body ? { body } : {}),
  });
const ctx = { waitUntil: () => {} };
/** Lines the code under test wrote to console.log while `run` was going. */
async function logged(run) {
  const real = console.log,
    lines = [];
  console.log = (...args) => void lines.push(args.join(" "));
  try {
    await run();
  } finally {
    console.log = real;
  }
  return lines;
}
const passwordLogins = (lines) => lines.filter((l) => l.startsWith(PASSWORD_LOGIN));

// ---------- shared/auth.mjs ----------

test("auth: constant-time comparison works on strings and bytes", () => {
  assert.equal(safeEqual("secret", "secret"), true);
  assert.equal(safeEqual("secret", "secreT"), false);
  assert.equal(safeEqual("secret", "secret1"), false);
  assert.equal(safeEqual(new TextEncoder().encode("пароль"), "пароль"), true);
  assert.equal(safeEqual("", ""), true);
});

test("auth: Basic gives everything after the first colon; other schemes and broken input give null", () => {
  const dec = (r) => new TextDecoder().decode(basicPassword(r));
  assert.equal(dec(req("https://x.example/", { auth: basic("pa:ss") })), "pa:ss");
  assert.equal(
    dec(req("https://x.example/", { auth: `Basic ${Buffer.from("anyone:пароль").toString("base64")}` })),
    "пароль",
  );
  assert.equal(basicPassword(req("https://x.example/")), null);
  assert.equal(basicPassword(req("https://x.example/", { auth: "Bearer abc" })), null);
  assert.equal(basicPassword(req("https://x.example/", { auth: "Basic ***" })), null);
});

test("auth: an empty expected password or key never matches", () => {
  const r = req("https://x.example/", { auth: basic("") });
  assert.equal(passwordMatches(r, ""), false);
  assert.equal(passwordMatches(r, undefined), false);
  assert.equal(passwordMatches(req("https://x.example/", { auth: basic("right") }), "right"), true);
  assert.equal(passwordMatches(req("https://x.example/", { auth: basic("wrong") }), "right"), false);
  const bearer = req("https://x.example/", { auth: "Bearer k1" });
  assert.equal(bearerToken(bearer), "k1");
  assert.equal(keyMatches(bearer, "k1"), true);
  assert.equal(keyMatches(bearer, "k2"), false);
  assert.equal(keyMatches(bearer, ""), false);
  assert.equal(keyMatches(req("https://x.example/"), ""), false, "no header and no key is not a match");
  assert.equal(keyMatches(req("https://x.example/", { auth: basic("k1") }), "k1"), false, "a key is Bearer only");
});

test("auth: the counter locks after FAIL_LIMIT failed attempts for LOCK_SECONDS and then starts over", async () => {
  assert.equal(FAIL_LIMIT, 10);
  assert.equal(LOCK_SECONDS, 3600);
  const NOW = 1_800_000_000_000;
  let rec = { n: 0, until: 0 };
  for (let i = 0; i < FAIL_LIMIT - 1; i++) rec = failStep(rec, NOW);
  assert.deepEqual(rec, { n: FAIL_LIMIT - 1, until: 0 });
  assert.equal(isLocked(rec, NOW), false);
  rec = failStep(rec, NOW);
  assert.deepEqual(rec, { n: 0, until: NOW + LOCK_SECONDS * 1000 });
  assert.equal(isLocked(rec, NOW + 1), true);
  assert.equal(isLocked(rec, NOW + LOCK_SECONDS * 1000 + 1), false);

  const mem = new Map();
  const store = { read: async (k) => mem.get(k) || { n: 0, until: 0 }, write: async (k, v) => void mem.set(k, v) };
  // a request without credentials is not an attempt
  for (let i = 0; i < FAIL_LIMIT * 2; i++)
    assert.deepEqual(await countedGate(store, "ip", () => false, { attempted: false, now: NOW }), { ok: false });
  assert.equal(mem.size, 0);
  // `attempted` may be a function and is asked only after the check has failed
  let asked = 0;
  const attempted = () => (asked++, true);
  assert.deepEqual(await countedGate(store, "ip", () => true, { attempted, now: NOW }), { ok: true });
  assert.equal(asked, 0);
  for (let i = 0; i < FAIL_LIMIT; i++) await countedGate(store, "ip", () => false, { attempted, now: NOW });
  assert.equal(asked, FAIL_LIMIT);
  // locked: even the right credentials are refused until the lock ends
  assert.deepEqual(await countedGate(store, "ip", () => true, { now: NOW + 1 }), { locked: true });
  assert.deepEqual(await countedGate(store, "ip", () => true, { now: NOW + LOCK_SECONDS * 1000 + 1 }), { ok: true });
  // another key has its own counter
  assert.deepEqual(await countedGate(store, "other", () => true, { now: NOW + 1 }), { ok: true });
});

test("auth: the three services share one definition — no private copies of the limits or of the Basic parser", () => {
  for (const file of [
    "functions/_lib/html.mjs",
    "workers/go/src/gate.mjs",
    "workers/go/src/index.mjs",
    "workers/social/src/index.mjs",
  ]) {
    const src = read(file);
    assert.doesNotMatch(src, /FAIL_LIMIT\s*=\s*\d/, `${file}: the limit is defined in shared/auth.mjs`);
    assert.doesNotMatch(src, /LOCK_SECONDS\s*=\s*\d/, `${file}: the lock time is defined in shared/auth.mjs`);
    assert.doesNotMatch(src, /\^Basic\\s\+/, `${file}: the Basic parser is basicPassword() in shared/auth.mjs`);
  }
});

// ---------- worker go ----------

const goEnv = async (extra = {}) => Object.assign(await migratedEnv(), { DASHBOARD_PASSWORD: "secret", ...extra });
const GO = "https://go.daetotyoma.com";

test("go: the closed API from outside needs the password; the internal entry needs nothing", { skip }, async () => {
  const env = await goEnv();
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`), env, ctx)).status, 401);
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: basic("wrong") }), env, ctx)).status, 401);
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: basic("secret") }), env, ctx)).status, 200);
  const inside = await goInternal(new Request(`${GO}/api/links`), env, ctx);
  assert.equal(inside.status, 200);
  assert.ok(Array.isArray((await inside.json()).links));
});

test("go: the internal entry is not slowed or locked by the brute-force counter", { skip }, async () => {
  const env = await goEnv();
  for (let i = 0; i < FAIL_LIMIT; i++) await goWorker.fetch(req(`${GO}/api/links`, { auth: basic("wrong") }), env, ctx);
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: basic("secret") }), env, ctx)).status, 429);
  assert.equal((await goInternal(new Request(`${GO}/api/links`), env, ctx)).status, 200);
  assert.equal(
    env.DB.raw.prepare("SELECT COUNT(*) n FROM auth_fail").get().n,
    1,
    "internal calls leave no counter rows",
  );
});

test("go: API_PASSWORD=off closes the password from outside and leaves the internal entry open", { skip }, async () => {
  const env = await goEnv({ API_PASSWORD: "off" });
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: basic("secret") }), env, ctx)).status, 401);
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`), env, ctx)).status, 401);
  assert.equal((await goInternal(new Request(`${GO}/api/links`), env, ctx)).status, 200);
  // what was public stays public: the beacon, the version, a redirect miss
  assert.equal((await goWorker.fetch(req(`${GO}/version.json`), env, ctx)).status, 200);
});

test("go: the build key opens GET /api/links and nothing else", { skip }, async () => {
  const env = await goEnv({ BUILD_KEY: "build-key-1", API_PASSWORD: "off" });
  const key = "Bearer build-key-1";
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: key }), env, ctx)).status, 200);
  assert.equal((await goWorker.fetch(req(`${GO}/api/links/`, { auth: key }), env, ctx)).status, 200);
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: "Bearer other" }), env, ctx)).status, 401);
  assert.equal((await goWorker.fetch(req(`${GO}/api/stats`, { auth: key }), env, ctx)).status, 401);
  assert.equal((await goWorker.fetch(req(`${GO}/api/clicks`, { auth: key }), env, ctx)).status, 401);
  assert.equal((await goWorker.fetch(req(`${GO}/api/export.csv`, { auth: key }), env, ctx)).status, 401);
  const write = req(`${GO}/api/links`, {
    auth: key,
    method: "POST",
    body: JSON.stringify({ url: "https://example.com/" }),
  });
  assert.equal((await goWorker.fetch(write, env, ctx)).status, 401);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n, 0);
  // a key as the Basic password is not accepted
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: basic("build-key-1") }), env, ctx)).status, 401);
});

test(
  "go: a password login from outside leaves one log line; the build key and the internal entry leave none",
  { skip },
  async () => {
    const env = await goEnv({ BUILD_KEY: "build-key-1" });
    const lines = await logged(async () => {
      assert.equal((await goWorker.fetch(req(`${GO}/api/links?q=x`, { auth: basic("secret") }), env, ctx)).status, 200);
      assert.equal(
        (await goWorker.fetch(req(`${GO}/api/links`, { auth: "Bearer build-key-1" }), env, ctx)).status,
        200,
      );
      assert.equal((await goWorker.fetch(req(`${GO}/api/links`, { auth: basic("wrong") }), env, ctx)).status, 401);
      assert.equal((await goInternal(new Request(`${GO}/api/links`), env, ctx)).status, 200);
      assert.equal((await goWorker.fetch(req(`${GO}/version.json`), env, ctx)).status, 200);
    });
    assert.deepEqual(passwordLogins(lines), ["auth: password GET /api/links"], "the method and the path, no query");
  },
);

test("go: without anything to present the closed API says it is not configured, as before", { skip }, async () => {
  const env = Object.assign(await migratedEnv(), {});
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`), env, ctx)).status, 503);
  // switched off on purpose is not "not configured"
  env.API_PASSWORD = "off";
  assert.equal((await goWorker.fetch(req(`${GO}/api/links`), env, ctx)).status, 401);
});

// ---------- worker social ----------

const kv = (data = {}) => {
  const m = new Map(Object.entries(data));
  return {
    get: async (k, type) => {
      const v = m.get(k);
      return v == null ? null : type === "json" ? JSON.parse(v) : v;
    },
    put: async (k, v) => void m.set(k, String(v)),
    delete: async (k) => void m.delete(k),
    list: async () => ({ keys: [...m.keys()].map((name) => ({ name })), list_complete: true }),
  };
};
const socialEnv = (extra = {}) => ({
  DASHBOARD_PASSWORD: "secret",
  SOCIAL: kv({ "instagram:account": JSON.stringify({ account: { followers: 1 } }), "youtube:analytics": "{}" }),
  ...extra,
});
const SOCIAL = "https://social.daetotyoma.com";

test("social: closed addresses need the password from outside and nothing through the internal entry", async () => {
  const env = socialEnv();
  assert.equal((await socialWorker.fetch(req(`${SOCIAL}/instagram/account.json`), env, ctx)).status, 401);
  assert.equal(
    (await socialWorker.fetch(req(`${SOCIAL}/instagram/account.json`, { auth: basic("secret") }), env, ctx)).status,
    200,
  );
  assert.equal((await socialInternal(new Request(`${SOCIAL}/instagram/account.json`), env, ctx)).status, 200);
  assert.equal((await socialInternal(new Request(`${SOCIAL}/youtube/analytics.json`), env, ctx)).status, 200);
});

test("social: API_PASSWORD=off closes the worker for the password; a person's login goes through the admin", async () => {
  const env = socialEnv({ API_PASSWORD: "off" });
  const pw = basic("secret");
  for (const path of [
    "/instagram/account.json",
    "/youtube/analytics.json",
    "/autocomment.json",
    "/autopost/queue.json",
  ])
    assert.equal((await socialWorker.fetch(req(`${SOCIAL}${path}`, { auth: pw }), env, ctx)).status, 401, path);
  assert.equal(
    (await socialWorker.fetch(req(`${SOCIAL}/refresh`, { auth: pw, method: "POST" }), env, ctx)).status,
    401,
  );
  assert.equal((await socialInternal(new Request(`${SOCIAL}/instagram/account.json`), env, ctx)).status, 200);
  // /login/<network>: while the worker takes the password, it asks for it as before
  const asking = await socialWorker.fetch(req(`${SOCIAL}/login/tiktok`), socialEnv(), ctx);
  assert.equal(asking.status, 401);
  assert.match(asking.headers.get("www-authenticate") || "", /^Basic/);
  // with the password off the browser is sent to the admin's login address, flags kept, nothing else
  const { loginUrl } = await import("../shared/connections.mjs");
  for (const e of [env, socialEnv({ DASHBOARD_PASSWORD: "" })]) {
    const login = await socialWorker.fetch(req(`${SOCIAL}/login/youtube?drive=1&x=1`, { auth: pw }), e, ctx);
    assert.equal(login.status, 302);
    assert.equal(login.headers.get("location"), `${loginUrl("youtube")}?drive=1`);
    assert.equal(login.headers.get("set-cookie"), null, "no login is started here");
    const threads = await socialWorker.fetch(req(`${SOCIAL}/login/threads`), e, ctx);
    assert.equal(threads.headers.get("location"), loginUrl("threads"));
    // the admin sent the browser here because the site has no binding: no loop, the page says what is missing
    const loop = await socialWorker.fetch(req(`${SOCIAL}/login/tiktok?from=admin`), e, ctx);
    assert.equal(loop.status, 503);
    assert.match(await loop.text(), /Вход не настроен/);
  }
  // open feeds stay open
  assert.notEqual((await socialWorker.fetch(req(`${SOCIAL}/tiktok/feed.json`), env, ctx)).status, 401);
});

test("social: a password login from outside leaves one log line; the build key and the internal entry leave none", async () => {
  const env = socialEnv({ BUILD_KEY: "build-key-1" });
  const lines = await logged(async () => {
    const account = `${SOCIAL}/instagram/account.json`;
    assert.equal((await socialWorker.fetch(req(account, { auth: basic("secret") }), env, ctx)).status, 200);
    assert.equal((await socialWorker.fetch(req(account, { auth: "Bearer build-key-1" }), env, ctx)).status, 200);
    assert.equal((await socialWorker.fetch(req(account, { auth: basic("wrong") }), env, ctx)).status, 401);
    assert.equal((await socialInternal(new Request(account), env, ctx)).status, 200);
    assert.equal((await socialWorker.fetch(req(`${SOCIAL}/version.json`), env, ctx)).status, 200);
  });
  assert.deepEqual(passwordLogins(lines), ["auth: password GET /instagram/account.json"]);
  assert.equal(
    passwordLoginLine(new Request(`${SOCIAL}/refresh?x=1`, { method: "POST" })),
    "auth: password POST /refresh",
  );
});

test("social: the build key opens GET /instagram/account.json and nothing else", async () => {
  const env = socialEnv({ BUILD_KEY: "build-key-1", API_PASSWORD: "off" });
  const key = "Bearer build-key-1";
  assert.equal(
    (await socialWorker.fetch(req(`${SOCIAL}/instagram/account.json`, { auth: key }), env, ctx)).status,
    200,
  );
  assert.equal(
    (await socialWorker.fetch(req(`${SOCIAL}/instagram/account.json`, { auth: "Bearer no" }), env, ctx)).status,
    401,
  );
  assert.equal(
    (await socialWorker.fetch(req(`${SOCIAL}/youtube/analytics.json`, { auth: key }), env, ctx)).status,
    401,
  );
  assert.equal((await socialWorker.fetch(req(`${SOCIAL}/autopost/queue.json`, { auth: key }), env, ctx)).status, 401);
  assert.equal(
    (await socialWorker.fetch(req(`${SOCIAL}/refresh`, { auth: key, method: "POST" }), env, ctx)).status,
    401,
  );
});

test("social → go: over the binding without a password, over HTTP with it, and an honest refusal with neither", async () => {
  let bound;
  const viaBinding = await socialCallsGo(
    { GO_API: { fetch: async (url, init) => ((bound = { url, init }), new Response("{}")) } },
    "/api/signals",
    { a: 1 },
    {
      fetchImpl: async () => {
        throw new Error("the network must not be used when the binding exists");
      },
    },
  );
  assert.equal(viaBinding.ok, true);
  assert.equal(bound.url, `${GO_URL}/api/signals`);
  assert.equal(bound.init.headers.Authorization, undefined);
  assert.equal(bound.init.body, '{"a":1}');

  let sent;
  const viaHttp = await socialCallsGo(
    { DASHBOARD_PASSWORD: "secret" },
    "/api/signals",
    {},
    {
      fetchImpl: async (url, init) => ((sent = { url, init }), new Response("{}")),
    },
  );
  assert.equal(viaHttp.ok, true);
  assert.equal(sent.init.headers.Authorization, basic("secret"));

  const none = await socialCallsGo({}, "/api/signals", {});
  assert.equal(none.ok, false);
});

// ---------- the site's door to the workers ----------

test("site: with a binding the request goes through it and carries no password", async () => {
  const calls = [];
  const binding = { fetch: async (url, init) => (calls.push({ url, init }), new Response('{"ok":true}')) };
  const env = { DASHBOARD_PASSWORD: "secret", GO_API: binding, SOCIAL_API: binding };
  await workerFetch(env, `${goUrl(env)}/api/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  await workerFetch(env, `${socialUrl(env)}/instagram/account.json`);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, `${GO_URL}/api/links`);
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(calls[0].init.headers, { "Content-Type": "application/json" });
  assert.equal(calls[1].url, `${SOCIAL_URL}/instagram/account.json`);
  assert.equal(JSON.stringify(calls).includes("Basic"), false, "no password on the binding path");
  assert.equal(workerTransport(env, goUrl(env)), "binding");
  assert.equal(workerTransport(env, socialUrl(env)), "binding");
});

test("site: without a binding, with WORKER_TRANSPORT=http or with a local worker address — HTTP with the password", async () => {
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => (sent.push({ url, init }), new Response("{}"));
  try {
    const binding = {
      fetch: async () => {
        throw new Error("the binding must not be used");
      },
    };
    const plain = { DASHBOARD_PASSWORD: "secret" };
    await workerFetch(plain, `${goUrl(plain)}/api/links`);
    assert.equal(workerTransport(plain, goUrl(plain)), "http");

    const forced = { DASHBOARD_PASSWORD: "secret", GO_API: binding, SOCIAL_API: binding, WORKER_TRANSPORT: "http" };
    await workerFetch(forced, `${goUrl(forced)}/api/links`);
    await workerFetch(forced, `${socialUrl(forced)}/refresh`, { method: "POST" });
    assert.equal(workerTransport(forced, goUrl(forced)), "http");

    // only the go binding is set: social still goes over HTTP
    const half = { DASHBOARD_PASSWORD: "secret", GO_API: { fetch: async () => new Response("{}") } };
    await workerFetch(half, `${socialUrl(half)}/refresh`, { method: "POST" });
    assert.equal(workerTransport(half, goUrl(half)), "binding");
    assert.equal(workerTransport(half, socialUrl(half)), "http");

    assert.equal(sent.length, 4);
    for (const s of sent) assert.equal(s.init.headers.Authorization, basic("secret"));
    assert.equal(sent[2].init.method, "POST");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("site: the password is put into an outgoing request in exactly one place — workerFetch", () => {
  const files = fs
    .readdirSync(new URL("../functions/", import.meta.url), { recursive: true })
    .filter((f) => /\.(mjs|js)$/.test(String(f)))
    .map((f) => `functions/${String(f).replaceAll("\\", "/")}`);
  assert.ok(files.length > 40);
  const senders = files.filter((f) => /`Basic \$\{|Basic \$\{b64|"Basic "\s*\+/.test(read(f)));
  assert.deepEqual(senders, ["functions/_lib/html.mjs"]);
  const html = read("functions/_lib/html.mjs");
  assert.equal(html.match(/basicAuth\(env\)/g).length, 1, "basicAuth() is called once, inside workerFetch");
  assert.doesNotMatch(html, /export const basicAuth/, "basicAuth is not exported: nobody else can attach the password");
});

// ---------- the build's own key ----------

test("build: BUILD_KEY is sent as Bearer; without it the password, as before; with neither — nothing", () => {
  assert.equal(buildAuth({ BUILD_KEY: " k1 ", DASHBOARD_PASSWORD: "secret" }), "Bearer k1");
  assert.equal(buildAuth({ DASHBOARD_PASSWORD: "secret" }), basic("secret"));
  assert.equal(buildAuth({}), "");
  // the three build readers all go through buildAuth and no longer build the header themselves
  for (const file of ["src/lib/golinks.ts", "src/lib/announce.ts", "scripts/fetch-feeds.mjs"]) {
    const src = read(file);
    assert.match(src, /buildAuth\(\)/, file);
    assert.doesNotMatch(src, /DASHBOARD_PASSWORD\}?`?\)?\.toString\("base64"\)|admin:\$\{/, file);
  }
});

// ---------- configuration ----------

/** Top-level keys of a wrangler.toml: everything before the first [table] header. */
function topLevel(file) {
  const lines = read(file).split("\n");
  const first = lines.findIndex((l) => /^\s*\[/.test(l));
  return lines.slice(0, first === -1 ? lines.length : first).join("\n");
}

test("workers: workers.dev is off and routes are top-level keys, not lost inside a table", () => {
  for (const w of ["go", "social"]) {
    const top = topLevel(`workers/${w}/wrangler.toml`);
    assert.match(top, /^workers_dev = false\b/m, `${w}: workers_dev = false must stand before the first table`);
    assert.match(top, /^routes = \[/m, `${w}: routes must stand before the first table`);
    assert.match(top, /^main = "src\/main\.mjs"/m, `${w}: the entry module is main.mjs`);
    const main = read(`workers/${w}/src/main.mjs`);
    assert.match(main, /Internal/, `${w}: main.mjs exports the Internal entrypoint`);
  }
  // "cloudflare:workers" exists only in the Workers runtime: the modules the tests and the admin preview import stay free of it
  for (const file of ["workers/go/src/index.mjs", "workers/social/src/index.mjs", "workers/go/src/tasks.mjs"])
    assert.doesNotMatch(read(file), /from "cloudflare:workers"/, file);
});

test("workers: each worker reaches the other through a service binding to its Internal entrypoint", () => {
  const block = (file, binding) => {
    const m = new RegExp(`\\[\\[services\\]\\]\\s*\\n((?:[a-z_]+ = .*\\n)+)`, "g");
    return [...read(file).matchAll(m)].map((x) => x[1]).find((b) => b.includes(`binding = "${binding}"`)) || "";
  };
  const go = block("workers/go/wrangler.toml", "SOCIAL_API");
  assert.match(go, /^service = "daetotyoma-social"$/m);
  assert.match(go, /^entrypoint = "Internal"$/m, "go → social: the named entrypoint, not the public handler");
  const social = block("workers/social/wrangler.toml", "GO_API");
  assert.match(social, /^service = "daetotyoma-go"$/m);
  assert.match(social, /^entrypoint = "Internal"$/m, "social → go: the named entrypoint, not the public handler");
  // the names of the workers are the ones the configs declare
  assert.match(read("workers/go/wrangler.toml"), /^name = "daetotyoma-go"$/m);
  assert.match(read("workers/social/wrangler.toml"), /^name = "daetotyoma-social"$/m);
});

test("auth: the cache-backed counter store keeps the counter under a per-service address and survives a missing cache", async () => {
  const { cacheFailStore } = await import("../shared/auth.mjs");
  const mem = new Map();
  const cache = {
    match: async (r) => (mem.has(r.url) ? new Response(mem.get(r.url)) : undefined),
    put: async (r, res) => void mem.set(r.url, await res.text()),
  };
  const store = cacheFailStore("social-throttle", cache);
  assert.deepEqual(await store.read("203.0.113.7"), { n: 0, until: 0 });
  await store.write("203.0.113.7", { n: 3, until: 0 });
  assert.deepEqual(await store.read("203.0.113.7"), { n: 3, until: 0 });
  assert.deepEqual([...mem.keys()], ["https://social-throttle.invalid/203.0.113.7"]);
  // no cache at all (Node, tests): reads give an empty counter and writes do nothing
  const none = cacheFailStore("admin-throttle");
  await none.write("ip", { n: 9, until: 0 });
  assert.deepEqual(await none.read("ip"), { n: 0, until: 0 });
});

// ---------- the login of a network without a password at the worker ----------

test("social: /login/start exists only on the internal entry and returns where to send the browser and the state", async () => {
  allowJsonImports();
  const social = await import("../workers/social/src/index.mjs");
  const env = { TIKTOK_CLIENT_KEY: "ck", TIKTOK_CLIENT_SECRET: "cs", DASHBOARD_PASSWORD: "pw" };
  const ask = (body, method = "POST") =>
    new Request("https://social.daetotyoma.com/login/start", {
      method,
      headers: { "Content-Type": "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    });
  const outside = await social.default.fetch(ask({ network: "tiktok" }), env, {});
  assert.equal(outside.status, 404, "from the internet the address does not exist, with or without the password");
  const withPw = new Request("https://social.daetotyoma.com/login/start", {
    method: "POST",
    headers: { Authorization: `Basic ${btoa("admin:pw")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ network: "tiktok" }),
  });
  assert.equal((await social.default.fetch(withPw, env, {})).status, 404);
  const r = await social.internalFetch(ask({ network: "tiktok" }), env, {});
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const d = await r.json();
  assert.match(d.location, /^https:\/\/www\.tiktok\.com\//, "the authorize address of the network");
  assert.match(d.state, /^tiktok\.[0-9a-f]{32}$/);
  assert.ok(d.location.includes(d.state), "the same state goes to the network and into the cookie");
  assert.equal(d.max_age, 600);
  assert.equal(
    (await social.internalFetch(ask({ network: "telegram" }), env, {})).status,
    400,
    "no login for this network",
  );
  assert.equal((await social.internalFetch(ask({}, "GET"), env, {})).status, 405);
  // only the known flags reach the worker's login address
  const yt = await (
    await social.internalFetch(ask({ network: "youtube", query: "?drive=1&evil=1" }), { YOUTUBE_CLIENT_ID: "id" }, {})
  ).json();
  assert.match(yt.state, /^youtube\.drive\.[0-9a-f]{32}$/, "the drive flag is kept");
});

test("site: the login address of the admin starts the login over the binding and falls back to the worker's own login", async () => {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const { loginUrl, loginQuery, LOGIN_PATH } = await import("../shared/connections.mjs");
  assert.equal(loginQuery(new URLSearchParams("drive=1&x=2&publish=1")), "?drive=1&publish=1");
  assert.equal(loginQuery(new URLSearchParams("drive=0")), "");
  assert.ok(loginUrl("tiktok").endsWith(`${LOGIN_PATH}/tiktok`));
  const auth = { Authorization: `Basic ${btoa("admin:pw")}` };
  const open = (env, path, headers = auth) =>
    onRequest({
      request: new Request(`https://daetotyoma.com${path}`, { headers }),
      env,
      params: {},
      waitUntil: () => {},
      next: () => new Response("static", { status: 404 }),
    });
  // without the admin login — no start at all
  const anon = await open({ DASHBOARD_PASSWORD: "pw" }, `${LOGIN_PATH}/tiktok`, {});
  assert.equal(anon.status, 401);
  // no binding: to the worker's own login (it asks for the password), flags kept
  const plain = await open({ DASHBOARD_PASSWORD: "pw" }, `${LOGIN_PATH}/youtube?drive=1&evil=1`);
  assert.equal(plain.status, 302);
  assert.equal(plain.headers.get("location"), `${socialUrl({})}/login/youtube?drive=1&from=admin`);
  const bare = await open({ DASHBOARD_PASSWORD: "pw" }, `${LOGIN_PATH}/tiktok`);
  assert.equal(bare.headers.get("location"), `${socialUrl({})}/login/tiktok?from=admin`);
  assert.equal(plain.headers.get("set-cookie"), null);
  // with the binding: the site asks the worker and sends the browser to the network itself
  const seen = [];
  const SOCIAL_API = {
    fetch: async (url, init) => {
      seen.push([String(url), init?.method, init?.headers?.Authorization ?? null, init?.body]);
      return Response.json({
        location: "https://network.example/authorize?state=tiktok.abc12345",
        state: "tiktok.abc12345",
        max_age: 600,
      });
    },
  };
  const bound = await open({ DASHBOARD_PASSWORD: "pw", SOCIAL_API }, `${LOGIN_PATH}/tiktok`);
  assert.equal(bound.status, 302);
  assert.equal(bound.headers.get("location"), "https://network.example/authorize?state=tiktok.abc12345");
  assert.equal(
    bound.headers.get("set-cookie"),
    "social_state=tiktok.abc12345; Domain=daetotyoma.com; Path=/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax",
    "the cookie reaches the worker's callback address and no script",
  );
  assert.deepEqual(seen, [
    [`${socialUrl({})}/login/start`, "POST", null, JSON.stringify({ network: "tiktok", query: "" })],
  ]);
  // the worker refused: back to the page with the reason, no cookie
  const refused = await open(
    {
      DASHBOARD_PASSWORD: "pw",
      // the worker refuses with a code; call() turns it into the catalog phrase
      SOCIAL_API: {
        fetch: async () => Response.json({ error: "social.no_login_network", params: {} }, { status: 400 }),
      },
    },
    `${LOGIN_PATH}/nothing`,
  );
  assert.ok([302, 303].includes(refused.status));
  assert.match(decodeURIComponent(refused.headers.get("location")), /Вход не начат: Нет такой сети со входом/);
  assert.equal(refused.headers.get("set-cookie"), null);
});

test("mcp: the key of the confirmation state comes from the site signing key, the password only while that key is not set", async () => {
  const { stateSecret, stateKey } = await import("../functions/_lib/mcp-server.mjs");
  assert.equal(stateSecret({ ADMIN_SESSION_KEY: "k", DASHBOARD_PASSWORD: "pw" }), "k");
  assert.equal(stateSecret({ DASHBOARD_PASSWORD: "pw" }), "pw");
  assert.equal(stateSecret({}), "");
  const hex = (k) => Buffer.from(k).toString("hex");
  const a = hex(await stateKey(stateSecret({ ADMIN_SESSION_KEY: "k", DASHBOARD_PASSWORD: "pw-1" })));
  const b = hex(await stateKey(stateSecret({ ADMIN_SESSION_KEY: "k", DASHBOARD_PASSWORD: "pw-2" })));
  assert.equal(a, b, "a new password does not change the key");
  assert.notEqual(a, hex(await stateKey("k2")));
  assert.equal(a.length, 64);
});

test("workers: both keep request logs — the evidence for switching the password off lives there", () => {
  for (const w of ["go", "social"]) {
    const toml = read(`workers/${w}/wrangler.toml`);
    const block = toml.split(/^\[observability\.logs\]$/m)[1]?.split(/^\[/m)[0] ?? "";
    assert.match(block, /^enabled = true$/m, `${w}: logs are on`);
    assert.match(block, /^invocation_logs = true$/m, `${w}: every request is logged`);
    assert.match(block, /^persist = true$/m, `${w}: logs are stored`);
  }
});

test("tests: fetch to anything but this machine is refused, and npm test runs under that guard", async () => {
  assert.equal(globalThis.fetch, guardedFetch, "this file itself runs under the guard");
  for (const url of [`${GO}/api/links`, `${SOCIAL}/refresh`, "https://daetotyoma.com/admin/posts.json"])
    await assert.rejects(() => fetch(url), /tests do not call the network/);
  await assert.rejects(() => fetch(new Request(`${GO}/api/team/presence`, { method: "POST" })), /refused/);
  const script = JSON.parse(read("package.json")).scripts.test;
  assert.match(script, /--import \.\/tests\/setup\/no-network\.mjs/);
});
