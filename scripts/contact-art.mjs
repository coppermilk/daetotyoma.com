#!/usr/bin/env node
/**
 * Image for the contacts page (the "Нажмите здесь…" envelope and the taped note, drawn by Tyoma):
 *   scripts/lib/contact-art-source.webp (or .jpg/.png) → assets/photos/contact-art.webp      (the whole composition)
 *                                                         assets/photos/contact-envelope.webp (only the envelope — the mail link)
 *                                                         assets/photos/contact-note.webp     (only the note)
 * A transparent source is taken as is; a source on a white background has the background removed by a flood fill from
 * the edges (the note's light paper is not harmed). The border between envelope and note and the place where the note's
 * tape overlaps the envelope are found automatically.
 * Run: npm run contact-art (after replacing the source).
 */
import fs from "node:fs";
import sharp from "sharp";

const SRC = ["webp", "jpg", "jpeg", "png"]
  .map((e) => `scripts/lib/contact-art-source.${e}`)
  .find((f) => fs.existsSync(f));
if (!SRC) throw new Error("Нет исходника scripts/lib/contact-art-source.{webp,jpg,png}");
const OUT = "assets/photos";
const WHITE = 240; // lighter in every channel — background candidate (for a source on white)
const TAPE_MIN = 200; // in the overlap zone: tape is lighter than this, envelope darker

const { data, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const C = 4;
const corner = [0, W - 1, (H - 1) * W, H * W - 1].every((i) => data[i * C + 3] < 20);

let mask; // 0..255, opacity
if (corner) {
  // The source already has a transparent background — take its alpha
  mask = Buffer.alloc(W * H);
  for (let i = 0; i < W * H; i++) mask[i] = data[i * C + 3];
  console.log(`${SRC}: ${W}×${H}, прозрачный фон — берём как есть`);
} else {
  const light = (i) => data[i * C] >= WHITE && data[i * C + 1] >= WHITE && data[i * C + 2] >= WHITE;
  const bg = new Uint8Array(W * H);
  const stack = [];
  for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
  while (stack.length) {
    const i = stack.pop();
    if (bg[i] || !light(i)) continue;
    bg[i] = 1;
    const x = i % W,
      y = (i - x) / W;
    if (x > 0) stack.push(i - 1);
    if (x < W - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - W);
    if (y < H - 1) stack.push(i + W);
  }
  const hard = Buffer.alloc(W * H);
  for (let i = 0; i < W * H; i++) hard[i] = bg[i] ? 0 : 255;
  // blur the mask edge slightly to avoid jaggies (toColourspace so that one channel stays)
  mask = await sharp(hard, { raw: { width: W, height: H, channels: 1 } })
    .blur(0.6)
    .toColourspace("b-w")
    .raw()
    .toBuffer();
  console.log(`${SRC}: ${W}×${H}, белый фон убран`);
}

// Border between envelope and note: the "emptiest" column in the middle part; the note's tape is whatever is still in it
const col = new Array(W).fill(0);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mask[y * W + x] > 20) col[x]++;
let SPLIT_X = Math.floor(W * 0.5);
for (let x = Math.floor(W * 0.5); x < Math.floor(W * 0.75); x++) if (col[x] < col[SPLIT_X]) SPLIT_X = x;
const ys = [];
for (let y = 0; y < H; y++) if (mask[y * W + SPLIT_X] > 20) ys.push(y);
const TAPE = ys.length
  ? {
      x0: SPLIT_X - Math.round(W * 0.03),
      x1: SPLIT_X + Math.round(W * 0.05),
      y0: ys[0] - 12,
      y1: ys[ys.length - 1] + 12,
    }
  : null;
console.log(`граница x=${SPLIT_X}${TAPE ? `, скотч y=${TAPE.y0}…${TAPE.y1}` : ", наложения нет"}`);

// Assemble RGBA ourselves: joinChannel in sharp does not get along with extract
const withAlpha = (a) => {
  const rgba = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    rgba[i * 4] = data[i * C];
    rgba[i * 4 + 1] = data[i * C + 1];
    rgba[i * 4 + 2] = data[i * C + 2];
    rgba[i * 4 + 3] = a[i];
  }
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } });
};
// Trim transparent margins by the mask (6px of slack)
const bbox = (a) => {
  let x0 = W,
    x1 = -1,
    y0 = H,
    y1 = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (a[y * W + x] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  const pad = 6;
  const left = Math.max(0, x0 - pad),
    top = Math.max(0, y0 - pad);
  return { left, top, width: Math.min(W, x1 + pad + 1) - left, height: Math.min(H, y1 + pad + 1) - top };
};
const save = async (a, name) => {
  const r = await withAlpha(a).extract(bbox(a)).webp({ quality: 90, alphaQuality: 90 }).toFile(`${OUT}/${name}`);
  console.log(`${name}: ${r.width}×${r.height}, ${Math.round(r.size / 1024)} КБ`);
};

await save(mask, "contact-art.webp");

// Envelope: everything left of the border (the bit of tape at its edge stays — as in the original)
const envAlpha = Buffer.from(mask);
for (let y = 0; y < H; y++) for (let x = SPLIT_X; x < W; x++) envAlpha[y * W + x] = 0;
await save(envAlpha, "contact-envelope.webp");

// Note: everything right of the border plus the tape; left of the border keep only the tape's light pixels,
// make the envelope edge under it transparent
const noteAlpha = Buffer.from(mask);
for (let y = 0; y < H; y++)
  for (let x = 0; x < SPLIT_X; x++) {
    const i = y * W + x;
    const inTape = TAPE && x >= TAPE.x0 && x < TAPE.x1 && y >= TAPE.y0 && y < TAPE.y1;
    const isTape = inTape && Math.min(data[i * C], data[i * C + 1], data[i * C + 2]) >= TAPE_MIN;
    if (!isTape) noteAlpha[i] = 0;
  }
await save(noteAlpha, "contact-note.webp");
