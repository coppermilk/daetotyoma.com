#!/usr/bin/env node
/**
 * Картинка для «Контактов» (конверт «Нажмите здесь…» и записка на скотче, нарисована Тёмой на белом фоне):
 * убирает белый фон (заливка от краёв, чтобы не тронуть светлую бумагу записки) и режет на части для телефона.
 *   assets/photos/contact-art-source.jpg → assets/photos/contact-art.webp      (вся композиция, прозрачный фон)
 *                                          assets/photos/contact-envelope.webp (только конверт — ссылка на почту)
 *                                          assets/photos/contact-note.webp     (только записка)
 * Запуск: node scripts/contact-art.mjs (после замены исходника).
 */
import sharp from 'sharp';

const SRC = 'assets/photos/contact-art-source.jpg';
const OUT = 'assets/photos';
const WHITE = 240;      // пиксель светлее по всем каналам — кандидат в фон
const SPLIT_X = 640;    // правее — записка, левее — конверт (скотч записки заходит на конверт в полосе TAPE)
const TAPE = { x0: 598, x1: 702, y0: 672, y1: 768 };

const { data, info } = await sharp(SRC).raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H, channels: C } = info;
const light = (i) => data[i * C] >= WHITE && data[i * C + 1] >= WHITE && data[i * C + 2] >= WHITE;

// Фон — светлые пиксели, связанные с краями картинки (заливка в ширину)
const bg = new Uint8Array(W * H);
const stack = [];
for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
while (stack.length) {
  const i = stack.pop();
  if (bg[i] || !light(i)) continue;
  bg[i] = 1;
  const x = i % W, y = (i - x) / W;
  if (x > 0) stack.push(i - 1);
  if (x < W - 1) stack.push(i + 1);
  if (y > 0) stack.push(i - W);
  if (y < H - 1) stack.push(i + W);
}

const alpha = Buffer.alloc(W * H);
for (let i = 0; i < W * H; i++) alpha[i] = bg[i] ? 0 : 255;
// Чуть размыть край маски, чтобы не было зубцов (toColourspace — чтобы на выходе остался один канал)
const softAlpha = await sharp(alpha, { raw: { width: W, height: H, channels: 1 } }).blur(0.6).toColourspace('b-w').raw().toBuffer();
if (softAlpha.length !== W * H) throw new Error(`маска: ожидал ${W * H} байт, получил ${softAlpha.length}`);

// RGBA собираем сами: joinChannel в sharp плохо дружит с extract (канал альфы не обрезается вместе с картинкой)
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
  let x0 = W, x1 = -1, y0 = H, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (a[y * W + x] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const pad = 6;
  return { left: Math.max(0, x0 - pad), top: Math.max(0, y0 - pad), width: Math.min(W, x1 + pad + 1) - Math.max(0, x0 - pad), height: Math.min(H, y1 + pad + 1) - Math.max(0, y0 - pad) };
};
const save = async (a, name) => {
  const info = await withAlpha(a).extract(bbox(a)).webp({ quality: 90, alphaQuality: 90 }).toFile(`${OUT}/${name}`);
  console.log(`${name}: ${info.width}×${info.height}, ${Math.round(info.size / 1024)} КБ`);
};

await save(softAlpha, 'contact-art.webp');

// Конверт: всё левее SPLIT_X (кусочек скотча на его краю остаётся — так и в оригинале)
const envAlpha = Buffer.from(softAlpha);
for (let y = 0; y < H; y++) for (let x = SPLIT_X; x < W; x++) envAlpha[y * W + x] = 0;
await save(envAlpha, 'contact-envelope.webp');

// Записка: всё правее SPLIT_X плюс скотч. Левее SPLIT_X оставляем только светлые пиксели скотча,
// серый край конверта под ним делаем прозрачным.
const TAPE_MIN = 188; // скотч светлее, конверт темнее
const noteAlpha = Buffer.from(softAlpha);
for (let y = 0; y < H; y++) for (let x = 0; x < SPLIT_X; x++) {
  const i = y * W + x;
  const inTape = x >= TAPE.x0 && x < TAPE.x1 && y >= TAPE.y0 && y < TAPE.y1;
  const isTape = inTape && Math.min(data[i * C], data[i * C + 1], data[i * C + 2]) >= TAPE_MIN;
  if (!isTape) noteAlpha[i] = 0;
}
await save(noteAlpha, 'contact-note.webp');
