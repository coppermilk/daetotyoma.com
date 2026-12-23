// Top-level keys of the go worker's wrangler.toml (workers/go/wrangler.toml) stand BEFORE the first table.
// In TOML everything after a [table] header belongs to it: while workers_dev, keep_vars and routes sat under [version_metadata],
// wrangler did not see them — a deploy left the *.workers.dev address on and did not publish the domains (build log:
// «Deployed … triggers» with the workers.dev address and no domains). Run: npm test.
// The social worker's layout is fixed too (workers/social/wrangler.toml); tests/trust.test.mjs also checks both files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const toml = readFileSync(new URL("../workers/go/wrangler.toml", import.meta.url), "utf8");
const firstTable = toml.search(/^\[/m); // the start of the first table: «[build]», «[[d1_databases]]» etc.
const top = toml.slice(0, firstTable);
const section = (name) => {
  const m = new RegExp(`^\\[${name}\\]\\s*\\n([^\\[]*)`, "m").exec(toml);
  return m ? m[1] : null;
};

test("workers_dev, keep_vars and routes are top level, before the first table", () => {
  assert.ok(firstTable > 0, "no tables in the file?");
  assert.match(top, /^workers_dev\s*=\s*false\b/m);
  assert.match(top, /^keep_vars\s*=\s*true\b/m);
  assert.match(top, /^routes\s*=\s*\[/m);
});

test("under [version_metadata] only binding: no workers_dev, keep_vars or routes", () => {
  const vm = section("version_metadata");
  assert.ok(vm !== null, "no [version_metadata]");
  assert.match(vm, /^binding\s*=\s*"CF_VERSION_METADATA"/m);
  assert.doesNotMatch(vm, /^\s*(workers_dev|keep_vars|routes)\s*=/m);
});

test("worker domains: the same eight entries as in the Cloudflare dashboard (7 custom domains and a wildcard route)", () => {
  const custom = [...top.matchAll(/\{\s*pattern\s*=\s*"([^"]+)",\s*custom_domain\s*=\s*true\s*\}/g)]
    .map((m) => m[1])
    .sort();
  assert.deepEqual(
    custom,
    ["go", "instagram", "letterboxd", "pinterest", "telegram", "tiktok", "youtube"].map((w) => `${w}.daetotyoma.com`),
  );
  assert.match(top, /\{\s*pattern\s*=\s*"\*\.daetotyoma\.com\/\*",\s*zone_name\s*=\s*"daetotyoma\.com"\s*\}/);
});
