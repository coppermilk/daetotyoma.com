// The fast path of migrate() (workers/go/src/schema.mjs) and 503 instead of code 1101 (workers/go/src/index.mjs), logs in wrangler.toml.
// Why: on an up-to-date database every cold start of the worker ran ~43 queries (37 "ALTER … ADD COLUMN" fail with "duplicate column"),
// and a D1 failure in this migration failed every waiting request with code 1101. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SCHEMA, LATE_COLUMNS, LATE_INDEXES, SCHEMA_VERSION, fingerprint, migrate } from "../workers/go/src/schema.mjs";
import { TEAM_FIXUPS } from "../workers/go/src/team.mjs";
import worker from "../workers/go/src/index.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import { refuse } from "../shared/refusal.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const versionRow = (db) => db.prepare("SELECT v FROM meta WHERE k = 'schema:version'").get();

/** Every SQL the code ran on env.DB while fn was running. */
async function recorded(env, fn) {
  const seen = [];
  const real = env.DB.prepare;
  env.DB.prepare = (sql) => {
    seen.push(sql);
    return real(sql);
  };
  try {
    await fn();
  } finally {
    env.DB.prepare = real;
  }
  return seen;
}

test(
  "the first migration (even without the meta table) writes the schema fingerprint; on such a database migrate is three queries, no ALTER, CREATE or writes",
  { skip },
  async () => {
    const env = await migratedEnv();
    assert.equal(versionRow(env.DB.raw).v, SCHEMA_VERSION);
    const sqls = await recorded(env, () => migrate(env));
    const writes = sqls.filter((s) => /^\s*(ALTER|CREATE|UPDATE|INSERT|DROP)/i.test(s));
    assert.deepEqual(writes, [], writes.join("\n"));
    assert.equal(
      sqls.length,
      3,
      `expected the fingerprint check, backfillTaskNo and seedTeam, got ${sqls.length}: ${sqls.join(" | ")}`,
    );
  },
);

test(
  "a different fingerprint (schema changed or no record) runs the full migration and writes the current one",
  { skip },
  async () => {
    const env = await migratedEnv();
    env.DB.raw.prepare("UPDATE meta SET v = 'старый' WHERE k = 'schema:version'").run();
    const sqls = await recorded(env, () => migrate(env));
    assert.equal(
      sqls.filter((s) => /^\s*ALTER TABLE/i.test(s)).length,
      Object.values(LATE_COLUMNS).flat().length,
      "all late columns are checked again",
    );
    assert.equal(versionRow(env.DB.raw).v, SCHEMA_VERSION);

    env.DB.raw.prepare("DELETE FROM meta WHERE k = 'schema:version'").run();
    assert.ok(
      (await recorded(env, () => migrate(env))).some((s) => /^\s*ALTER TABLE/i.test(s)),
      "no record also means a full migration",
    );
    assert.equal(versionRow(env.DB.raw).v, SCHEMA_VERSION);
  },
);

test("the fingerprint is computed from the schema definitions and changes with them", () => {
  assert.equal(SCHEMA_VERSION, fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS]));
  assert.match(SCHEMA_VERSION, /^[0-9a-f]{8}-\d+$/);
  const base = fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS]);
  assert.notEqual(
    fingerprint([[...SCHEMA, "CREATE TABLE x (a)"], LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS]),
    base,
    "new table",
  );
  assert.notEqual(
    fingerprint([SCHEMA, { ...LATE_COLUMNS, links: [...LATE_COLUMNS.links, "z TEXT"] }, LATE_INDEXES, TEAM_FIXUPS]),
    base,
    "new column",
  );
  assert.notEqual(
    fingerprint([SCHEMA, LATE_COLUMNS, [...LATE_INDEXES, "CREATE INDEX i ON links (url)"], TEAM_FIXUPS]),
    base,
    "new index",
  );
  assert.notEqual(
    fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, [...TEAM_FIXUPS, "UPDATE team_roles SET state = state"]]),
    base,
    "new data fixup",
  );
});

test("a D1 failure during the fingerprint check does not turn into a full migration: the error goes up after one query", async () => {
  const calls = [];
  const DB = {
    prepare: (sql) => {
      calls.push(sql);
      return {
        bind() {
          return this;
        },
        first: async () => {
          throw new Error("D1_ERROR: Network connection lost");
        },
      };
    },
    batch: async () => {
      throw new Error("migrate must not reach batch");
    },
  };
  await assert.rejects(migrate({ DB }), /Network connection lost/);
  assert.equal(calls.length, 1, calls.join(" | "));
});

test("an unhandled worker exception is a 503 with clear text and a log line, not code 1101", async () => {
  const boom = () => {
    throw new Error("D1_ERROR: boom");
  };
  const env = { DB: { prepare: boom, batch: boom }, DASHBOARD_PASSWORD: "секрет-пароль-42" };
  const ctx = { waitUntil() {} };
  const logged = [];
  const realError = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  try {
    const api = await worker.fetch(
      new Request("https://go.daetotyoma.com/api/links", { headers: { authorization: "Basic c2VjcmV0" } }),
      env,
      ctx,
    );
    assert.equal(api.status, 503);
    assert.equal(api.headers.get("retry-after"), "5");
    const body = await api.json();
    // a refusal is a code (shared/refusal.mjs); the site puts the phrase together
    assert.deepEqual(body, refuse("go.unavailable"));
    const phrase = refusalPhrase(body.error);
    assert.match(phrase, /Временный сбой воркера/);
    // the admin (functions/_lib/html.mjs: platformLimit) takes such words for a Cloudflare limit and gives the wrong advice: neither the code nor the phrase has them
    for (const said of [body.error, phrase]) assert.ok(!/\bD1\b|D1_|SQLITE_|exceeded|limit/i.test(said), said);

    const link = await worker.fetch(new Request("https://go.daetotyoma.com/abc123"), env, ctx);
    assert.equal(link.status, 503);
    assert.equal(link.headers.get("retry-after"), "5");
    assert.match(await link.text(), /временный сбой/);

    const text = logged.join("\n");
    assert.match(text, /go: GET \/api\/links: .*boom/);
    assert.match(text, /go: GET \/abc123: .*boom/);
    for (const leak of ["секрет-пароль-42", "c2VjcmV0"]) assert.ok(!text.includes(leak), `${leak} in the log`);
  } finally {
    console.error = realError;
  }
});

test("wrangler.toml keeps logs and Issues on: otherwise a deploy from git turns them off and a failure is again a bare code 1101", () => {
  const toml = readFileSync(new URL("../workers/go/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^\[observability\.logs\]\s*\nenabled = true/m);
  assert.match(toml, /^\[observability\.issue_detection\]\s*\nenabled = true/m);
});
