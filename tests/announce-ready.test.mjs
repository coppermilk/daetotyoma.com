// Readiness of a post about a new video (shared/announce-ready.mjs, docs/ANNOUNCE.md, task 737).
import { test } from "node:test";
import assert from "node:assert/strict";
import { postReady } from "../shared/announce-ready.mjs";
import cfg from "../data/announce.json" with { type: "json" };

const T0 = Date.parse("2026-12-17T16:04:00Z");
const min = (n) => T0 + n * 60_000;
const post = (nets, now) => ({ nets, published: new Date(T0).toISOString(), now });

test("config: core networks are TikTok, YouTube, Instagram and wait 10 minutes", () => {
  assert.deepEqual(cfg.core_platforms, ["tiktok", "youtube", "instagram"]);
  assert.equal(cfg.core_wait_minutes, 10);
});

test("three core networks out, 10 minutes passed: ready without Pinterest", () => {
  assert.equal(postReady(post(["tiktok", "instagram", "youtube"], min(10)), cfg), true);
});

test("three core networks out, before 10 minutes: not ready", () => {
  assert.equal(postReady(post(["tiktok", "instagram", "youtube"], min(9)), cfg), false);
});

test("a core network missing: waits for wait_hours, then ready with what there is", () => {
  assert.equal(postReady(post(["tiktok", "youtube"], min(60)), cfg), false);
  assert.equal(postReady(post(["tiktok", "youtube"], min(cfg.wait_hours * 60)), cfg), true);
});

test("all networks out: ready at once", () => {
  assert.equal(postReady(post(["tiktok", "youtube", "instagram", "pinterest"], min(0)), cfg), true);
});

test("no publication date and networks missing: not ready", () => {
  assert.equal(postReady({ nets: ["tiktok"], published: null, now: min(999) }, cfg), false);
});
