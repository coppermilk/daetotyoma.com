// A profile short link follows PROFILES (shared/site.mjs ← data/links.json) even if the database holds another address:
// when a profile changes in links.json, its short link must not stay on the old address without a manual create_link.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../workers/go/src/index.mjs";
import { PROFILES } from "../shared/site.mjs";
import { migratedEnv } from "./setup/d1.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const OLD = "https://at.pinterest.com/da_eto_tyoma/";
const CREATED = "2026-11-21T10:00:00.000Z";

async function envWithStaleProfile(slug, url) {
  const env = await migratedEnv();
  env.DB.raw
    .prepare("INSERT INTO links (slug, url, note, created_at, source) VALUES (?,?,?,?,?)")
    .run(slug, url, "Профиль: свой текст", CREATED, `url:${url}`);
  for (let i = 0; i < 3; i++)
    env.DB.raw
      .prepare("INSERT INTO clicks (ts, slug, bot) VALUES (?,?,0)")
      .run(`2026-11-2${i + 1}T12:00:00.000Z`, slug);
  return env;
}
async function visit(env, href) {
  const pending = [];
  const res = await worker.fetch(
    new Request(href, { headers: { "user-agent": "Mozilla/5.0 (iPhone)", "accept-language": "ru" } }),
    env,
    { waitUntil: (p) => pending.push(p) },
  );
  await Promise.all(pending);
  return res;
}

test("address changed in PROFILES → new redirect and row; name, note, date and clicks kept", { skip }, async () => {
  assert.ok(
    PROFILES.pinterest && PROFILES.pinterest !== OLD,
    "in PROFILES the pinterest profile is not at the old address",
  );
  const env = await envWithStaleProfile("pinterest", OLD);
  const res = await visit(env, "https://go.daetotyoma.com/pinterest?s=home");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), `${new URL(PROFILES.pinterest).href}?s=home`);
  const row = env.DB.raw.prepare("SELECT * FROM links WHERE slug = ?").get("pinterest");
  assert.equal(row.url, new URL(PROFILES.pinterest).href);
  assert.equal(row.note, "Профиль: свой текст");
  assert.equal(row.created_at, CREATED);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n, 1, "no new row appeared");
  // the test writes no new click (node has no Cache API for the rate counter) — what matters is that old ones stayed on the same name
  assert.equal(
    env.DB.raw.prepare("SELECT COUNT(*) n FROM clicks WHERE slug = ?").get("pinterest").n,
    3,
    "clicks are in place",
  );
});

test(
  "the profile subdomain root (pinterest.daetotyoma.com/) also leads to the PROFILES address",
  { skip },
  async () => {
    const env = await envWithStaleProfile("pinterest", OLD);
    const res = await visit(env, "https://pinterest.daetotyoma.com/");
    assert.equal(res.headers.get("location"), new URL(PROFILES.pinterest).href);
  },
);

test(
  "the address matches PROFILES → the row is not rewritten; a custom name outside PROFILES leads where it is recorded",
  { skip },
  async () => {
    const env = await envWithStaleProfile("tiktok", new URL(PROFILES.tiktok).href);
    env.DB.raw
      .prepare("INSERT INTO links (slug, url, note, created_at) VALUES (?,?,?,?)")
      .run("revolut", "https://revolut.me/x", "своя", CREATED);
    const writes = [];
    const real = env.DB.prepare;
    env.DB.prepare = (sql) => {
      if (/^\s*UPDATE links/i.test(sql)) writes.push(sql);
      return real(sql);
    };
    assert.equal(
      (await visit(env, "https://go.daetotyoma.com/tiktok")).headers.get("location"),
      new URL(PROFILES.tiktok).href,
    );
    assert.equal(
      (await visit(env, "https://go.daetotyoma.com/revolut")).headers.get("location"),
      "https://revolut.me/x",
    );
    assert.deepEqual(writes, []);
  },
);

test(
  "the database write failed → still 302 to the PROFILES address, the next click updates the row",
  { skip },
  async () => {
    const env = await envWithStaleProfile("pinterest", OLD);
    env.DB.batch = async () => {
      throw new Error("D1_ERROR: database is locked");
    };
    const errors = [];
    const realError = console.error;
    console.error = (msg) => errors.push(String(msg));
    try {
      const res = await visit(env, "https://pinterest.daetotyoma.com/");
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), new URL(PROFILES.pinterest).href);
    } finally {
      console.error = realError;
    }
    assert.ok(
      errors.some((e) => e.includes("pinterest") && e.includes("database is locked")),
      "the write failure is logged with the name and the reason",
    );
    assert.equal(
      env.DB.raw.prepare("SELECT url FROM links WHERE slug = ?").get("pinterest").url,
      OLD,
      "the row is untouched",
    );
  },
);
