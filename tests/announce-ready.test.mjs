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

// Duplicate of a channel post (task 908): Tyoma announced the video himself, the site must not build a second post.
import { channelSlugs, announcedInChannel } from "../shared/announce-ready.mjs";

const slugOf = (href) => new URL(href).pathname.replace(/^\/|\/$/g, "") || null;
const NOW = Date.parse("2026-12-31T13:00:00Z");
const channel = [
  {
    date: "2026-12-31T09:47:48Z",
    text: "ignored: the text is never read",
    links: [
      { href: "https://youtube.daetotyoma.com/hpm4ehm", short: true },
      { href: "https://example.com/other", short: false },
    ],
  },
  { date: "2026-12-01T09:00:00Z", links: [{ href: "https://tiktok.daetotyoma.com/old1234", short: true }] },
];

test("channel slugs: only short links of the last 14 days", () => {
  assert.deepEqual([...channelSlugs(channel, NOW, 14, slugOf)], ["hpm4ehm"]);
});

test("video _mjKNax8HRw: the issued name or any alias in the channel marks a duplicate", () => {
  const inChannel = channelSlugs(channel, NOW, 14, slugOf);
  assert.equal(announcedInChannel(["garri-potter-oshibka", "hpm4ehm"], inChannel), true);
  assert.equal(announcedInChannel(["zzzzzzz"], inChannel), false);
  assert.equal(announcedInChannel([], inChannel), false);
});
