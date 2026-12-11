#!/usr/bin/env node
/**
 * Круглый аватар: настоящий круг с прозрачностью вокруг, а не квадрат под маской (задача №335, слова Тёмы №269 п.3).
 *
 *   npm run portrait:round  — assets/photos/portrait.jpg → assets/photos/portrait-round.webp
 *
 * В portrait.jpg круг уже нарисован на кремовом фоне. Скрипт находит его края по средней строке и столбцу
 * (где кончается фон), отступает внутрь на EDGE пикселей, чтобы не осталось кремовой каймы, обрезает квадрат
 * по кругу и делает всё вне круга прозрачным. Метаданные sharp не переносит (GPS и камеры в файле нет).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(root, "assets/photos/portrait.jpg");
const OUT = path.join(root, "assets/photos/portrait-round.webp");
const EDGE = 8; // px внутрь от края нарисованного круга
const TOLERANCE = 25; // сумма разниц RGB, после которой пиксель — уже не фон

/** Края круга: первая и последняя «не фоновая» точка средней строки и среднего столбца. */
export function findCircle(data, width, height, channels) {
  const px = (x, y) => {
    const i = (y * width + x) * channels;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const bg = px(2, 2);
  const isBg = (p) => Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]) <= TOLERANCE;
  const span = (len, at) => {
    let a = -1,
      b = -1;
    for (let i = 0; i < len; i++)
      if (!isBg(at(i))) {
        if (a < 0) a = i;
        b = i;
      }
    return [a, b];
  };
  const [left, right] = span(width, (x) => px(x, Math.floor(height / 2)));
  const [top, bottom] = span(height, (y) => px(Math.floor(width / 2), y));
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  const r = Math.min(right - left, bottom - top) / 2;
  return { cx, cy, r };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { data, info } = await sharp(SRC).raw().toBuffer({ resolveWithObject: true });
  const { cx, cy, r } = findCircle(data, info.width, info.height, info.channels);
  const radius = Math.floor(r - EDGE);
  const size = radius * 2;
  const left = Math.round(cx - radius);
  const top = Math.round(cy - radius);
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${radius}" cy="${radius}" r="${radius}" fill="#fff"/></svg>`,
  );
  await sharp(SRC)
    .extract({ left, top, width: size, height: size })
    .ensureAlpha()
    .composite([{ input: mask, blend: "dest-in" }])
    .webp({ quality: 90, alphaQuality: 100, effort: 6 })
    .toFile(OUT);
  console.log(`круг: центр ${cx}×${cy}, радиус ${r} → ${size}×${size}, ${path.relative(root, OUT)}`);
}
