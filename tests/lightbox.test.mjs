// Круглый аватар и общий лайтбокс (задача №335): аватар — настоящий круг с прозрачными углами, а не квадрат под маской;
// жесты лайтбокса — свайп вверх/вниз закрывает, вбок листает. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import sharp from "sharp";
import { swipeAction } from "../src/lib/lightbox.ts";
import { findCircle } from "../scripts/portrait-round.mjs";

test("свайп: вертикальный закрывает, горизонтальный листает, короткий — тап", () => {
  assert.equal(swipeAction(0, 120), "close");
  assert.equal(swipeAction(10, -90), "close");
  assert.equal(swipeAction(-100, 20), "next");
  assert.equal(swipeAction(100, -20), "prev");
  assert.equal(swipeAction(20, 30), null);
});

test("findCircle находит нарисованный круг на однотонном фоне", () => {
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

test("portrait-round.webp: квадрат с прозрачными углами и непрозрачным центром", async () => {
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
    assert.equal(alpha(x, y), 0, `угол ${x},${y}`);
  assert.equal(alpha(info.width >> 1, info.height >> 1), 255);
});

test("аватар на «Обо мне» (раньше на главной) и на странице ссылок — круглый файл с увеличением", () => {
  for (const page of ["src/pages/about.astro", "src/pages/links.astro"]) {
    const src = fs.readFileSync(page, "utf8");
    assert.match(src, /portrait-round\.webp/, page);
    assert.match(src, /<Zoom [^>]*round/, page);
  }
});
