#!/usr/bin/env node
/**
 * Картинка для «Контактов» (конверт «Нажмите здесь…» и записка на скотче, нарисована Тёмой):
 *   scripts/lib/contact-art-source.webp (или .jpg/.png) → assets/photos/contact-art.webp      (вся композиция)
 *                                                           assets/photos/contact-envelope.webp (только конверт — ссылка на почту)
 *                                                           assets/photos/contact-note.webp     (только записка)
 * Прозрачный исходник берётся как есть; у исходника на белом фоне фон убирается заливкой от краёв (светлая бумага
 * записки не страдает). Граница конверта и записки и место, где скотч записки заходит на конверт, находятся сами.
 * Запуск: npm run contact-art (после замены исходника).
 */
import fs from "node:fs";
import sharp from "sharp";

const SRC = ["webp", "jpg", "jpeg", "png"]
  .map((e) => `scripts/lib/contact-art-source.${e}`)
  .find((f) => fs.existsSync(f));
if (!SRC) throw new Error("Нет исходника scripts/lib/contact-art-source.{webp,jpg,png}");
const OUT = "assets/photos";
const WHITE = 240; // светлее по всем каналам — кандидат в фон (для исходника на белом)
const TAPE_MIN = 200; // в зоне наложения: скотч светлее этого, конверт темнее

const { data, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const C = 4;
const corner = [0, W - 1, (H - 1) * W, H * W - 1].every((i) => data[i * C + 3] < 20);

let mask; // 0..255, непрозрачность
if (corner) {
  // Исходник уже с прозрачным фоном — берём его альфу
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
  // чуть размыть край маски, чтобы не было зубцов (toColourspace — чтобы остался один канал)
  mask = await sharp(hard, { raw: { width: W, height: H, channels: 1 } })
    .blur(0.6)
    .toColourspace("b-w")
    .raw()
    .toBuffer();
  console.log(`${SRC}: ${W}×${H}, белый фон убран`);
}

// Граница конверта и записки: самая «пустая» колонка в средней части; скотч записки — то, что в ней всё же есть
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

// RGBA собираем сами: joinChannel в sharp плохо дружит с extract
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
// Обрезать прозрачные поля по маске (с запасом 6px)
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

// Конверт: всё левее границы (кусочек скотча на его краю остаётся — так и в оригинале)
const envAlpha = Buffer.from(mask);
for (let y = 0; y < H; y++) for (let x = SPLIT_X; x < W; x++) envAlpha[y * W + x] = 0;
await save(envAlpha, "contact-envelope.webp");

// Записка: всё правее границы плюс скотч; левее границы оставляем только светлые пиксели скотча,
// край конверта под ним делаем прозрачным
const noteAlpha = Buffer.from(mask);
for (let y = 0; y < H; y++)
  for (let x = 0; x < SPLIT_X; x++) {
    const i = y * W + x;
    const inTape = TAPE && x >= TAPE.x0 && x < TAPE.x1 && y >= TAPE.y0 && y < TAPE.y1;
    const isTape = inTape && Math.min(data[i * C], data[i * C + 1], data[i * C + 2]) >= TAPE_MIN;
    if (!isTape) noteAlpha[i] = 0;
  }
await save(noteAlpha, "contact-note.webp");
