// VideoObject in the markup: every node has a thumbnailUrl with a stable address (Search Console: «Missing field thumbnailUrl»).
// YouTube — i.ytimg.com, TikTok — our own copy of the cover (/images/tiktok/<id>.webp, scripts/fetch-feeds.mjs); temporary network
// links do not go into the markup, and a video without a cover gets no node at all. The dist check runs after the build.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { videoThumbnail, thumbOf } from "../shared/video-thumb.mjs";

const site = new URL("https://daetotyoma.com/");
const tt = {
  title: "Ролик",
  published: "2026-01-01T00:00:00Z",
  url: "https://www.tiktok.com/@da_eto_tyoma/video/1?utm_source=x",
  embed: "https://www.tiktok.com/player/v1/1?rel=0",
  platform: "tiktok",
};

test("TikTok with a cover on the site: thumbnailUrl is absolute and ours", () => {
  const n = videoThumbnail(site, { ...tt, thumbnail: "/images/tiktok/1.webp" });
  assert.equal(n, "https://daetotyoma.com/images/tiktok/1.webp");
});

test("TikTok without a cover: no node; the network's temporary link does not reach the markup", () => {
  assert.equal(videoThumbnail(site, tt), null);
  assert.equal(videoThumbnail(site, { ...tt, thumbnail: null }), null);
});

test("YouTube: an i.ytimg.com cover without a file on the site", () => {
  const n = videoThumbnail(site, {
    ...tt,
    platform: "youtube",
    url: "https://www.youtube.com/shorts/abcdefghijk",
    embed: "https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0",
  });
  assert.equal(n, "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg");
});

test("thumbOf: its own cover, else the cover of any copy of the sketch, else null", () => {
  assert.equal(thumbOf({ thumb: "/a.webp", copies: [{ thumb: "/b.webp" }] }), "/a.webp");
  assert.equal(thumbOf({ copies: [{ thumb: null }, { thumb: "/b.webp" }] }), "/b.webp");
  assert.equal(thumbOf({ thumb: null, copies: [] }), null);
});

const dist = path.resolve("dist");
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? e.name === "admin"
          ? []
          : walk(path.join(d, e.name))
        : e.name.endsWith(".html")
          ? [path.join(d, e.name)]
          : [],
    );
const pages = fs.existsSync(dist) ? walk(dist) : [];
const videos = (o) =>
  o && typeof o === "object" ? [...(o["@type"] === "VideoObject" ? [o] : []), ...Object.values(o).flatMap(videos)] : [];

test(
  "in built pages every VideoObject has its own stable thumbnailUrl (only after npm run build)",
  { skip: pages.length ? false : "no dist: run npm run build first" },
  () => {
    let total = 0;
    for (const f of pages) {
      const rel = path.relative(dist, f);
      for (const m of fs
        .readFileSync(f, "utf8")
        .matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
        for (const v of videos(JSON.parse(m[1]))) {
          total++;
          const u = v.thumbnailUrl;
          assert.ok(typeof u === "string" && u, `${rel}: VideoObject «${v.name}» has no thumbnailUrl`);
          assert.match(
            u,
            /^(https:\/\/i\.ytimg\.com\/vi\/[\w-]{11}\/hqdefault\.jpg|https:\/\/daetotyoma\.com\/images\/tiktok\/\d+\.webp)$/,
            `${rel}: thumbnailUrl is not a stable one: ${u}`,
          );
          if (u.includes("/images/tiktok/"))
            assert.ok(
              fs.existsSync(path.join(dist, new URL(u).pathname)),
              `${rel}: the cover file is not in dist: ${u}`,
            );
        }
      }
    }
    assert.ok(total > 0, "no VideoObject in dist: the markup is gone");
  },
);
