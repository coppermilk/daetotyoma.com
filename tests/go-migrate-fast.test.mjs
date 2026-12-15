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
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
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
  "первая миграция (даже без таблицы meta) пишет отпечаток схемы; на такой базе migrate — три запроса, без ALTER, CREATE и записи",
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
      `ждали проверку отпечатка, backfillTaskNo и seedTeam, а было ${sqls.length}: ${sqls.join(" | ")}`,
    );
  },
);

test(
  "другой отпечаток (схема изменилась или записи нет) — миграция идёт полностью и записывает текущий",
  { skip },
  async () => {
    const env = await migratedEnv();
    env.DB.raw.prepare("UPDATE meta SET v = 'старый' WHERE k = 'schema:version'").run();
    const sqls = await recorded(env, () => migrate(env));
    assert.equal(
      sqls.filter((s) => /^\s*ALTER TABLE/i.test(s)).length,
      Object.values(LATE_COLUMNS).flat().length,
      "все поздние колонки проверены заново",
    );
    assert.equal(versionRow(env.DB.raw).v, SCHEMA_VERSION);

    env.DB.raw.prepare("DELETE FROM meta WHERE k = 'schema:version'").run();
    assert.ok(
      (await recorded(env, () => migrate(env))).some((s) => /^\s*ALTER TABLE/i.test(s)),
      "без записи — тоже полная миграция",
    );
    assert.equal(versionRow(env.DB.raw).v, SCHEMA_VERSION);
  },
);

test("отпечаток считается из определений схемы и меняется вместе с ними", () => {
  assert.equal(SCHEMA_VERSION, fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS]));
  assert.match(SCHEMA_VERSION, /^[0-9a-f]{8}-\d+$/);
  const base = fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS]);
  assert.notEqual(
    fingerprint([[...SCHEMA, "CREATE TABLE x (a)"], LATE_COLUMNS, LATE_INDEXES, TEAM_FIXUPS]),
    base,
    "новая таблица",
  );
  assert.notEqual(
    fingerprint([SCHEMA, { ...LATE_COLUMNS, links: [...LATE_COLUMNS.links, "z TEXT"] }, LATE_INDEXES, TEAM_FIXUPS]),
    base,
    "новая колонка",
  );
  assert.notEqual(
    fingerprint([SCHEMA, LATE_COLUMNS, [...LATE_INDEXES, "CREATE INDEX i ON links (url)"], TEAM_FIXUPS]),
    base,
    "новый индекс",
  );
  assert.notEqual(
    fingerprint([SCHEMA, LATE_COLUMNS, LATE_INDEXES, [...TEAM_FIXUPS, "UPDATE team_roles SET state = state"]]),
    base,
    "новая правка данных",
  );
});

test("сбой D1 при проверке отпечатка не превращается в полную миграцию: ошибка идёт наверх одним запросом", async () => {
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
      throw new Error("migrate не должен дойти до batch");
    },
  };
  await assert.rejects(migrate({ DB }), /Network connection lost/);
  assert.equal(calls.length, 1, calls.join(" | "));
});

test("необработанное исключение воркера — 503 с понятным текстом и строка в лог, а не код 1101", async () => {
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
    for (const leak of ["секрет-пароль-42", "c2VjcmV0"]) assert.ok(!text.includes(leak), `в логе ${leak}`);
  } finally {
    console.error = realError;
  }
});

test("wrangler.toml держит логи и Issues включёнными: иначе деплой из git их выключит и при сбое снова останется «код 1101» без текста", () => {
  const toml = readFileSync(new URL("../workers/go/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^\[observability\.logs\]\s*\nenabled = true/m);
  assert.match(toml, /^\[observability\.issue_detection\]\s*\nenabled = true/m);
});
