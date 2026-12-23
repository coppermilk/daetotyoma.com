// A round avatar and the shared lightbox: the avatar is a real circle with transparent corners, not a square under a mask;
// lightbox gestures — swipe up/down closes, sideways pages. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import sharp from "sharp";
import { swipeAction } from "../src/lib/lightbox.ts";
import { findCircle } from "../scripts/portrait-round.mjs";

test("swipe: vertical closes, horizontal pages, a short one is a tap", () => {
  assert.equal(swipeAction(0, 120), "close");
  assert.equal(swipeAction(10, -90), "close");
  assert.equal(swipeAction(-100, 20), "next");
  assert.equal(swipeAction(100, -20), "prev");
  assert.equal(swipeAction(20, 30), null);
});

test("findCircle finds a drawn circle on a plain background", () => {
  const w = 101,
    h = 101,
    c = 3,
    data = Buffer.alloc(w * h * c, 240);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if ((x - 50) ** 2 + (y - 50) ** 2 <= 40 ** 2) data.fill(20, (y * w + x) * c, (y * w + x) * c + c);
    }
  const { cx, cy, r } = findCircle(data, w, h, c);
  assert.equal(cx, 50);
  assert.equal(cy, 50);
  assert.equal(r, 40);
});

test("portrait-round.webp: a square with transparent corners and an opaque centre", async () => {
  const { data, info } = await sharp("assets/photos/portrait-round.webp").raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.channels, 4);
  assert.equal(info.width, info.height);
  const alpha = (x, y) => data[(y * info.width + x) * 4 + 3];
  const last = info.width - 1;
  for (const [x, y] of [
    [0, 0],
    [last, 0],
    [0, last],
    [last, last],
  ])
    assert.equal(alpha(x, y), 0, `corner ${x},${y}`);
  assert.equal(alpha(info.width >> 1, info.height >> 1), 255);
});

test("the avatar on About (formerly on the home page) and on the links page is a round file with zoom", () => {
  for (const page of ["src/pages/about.astro", "src/pages/links.astro"]) {
    const src = fs.readFileSync(page, "utf8");
    assert.match(src, /portrait-round\.webp/, page);
    assert.match(src, /<Zoom [^>]*round/, page);
  }
});
