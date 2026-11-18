#!/usr/bin/env node
/**
 * Иконки сайта из маски логотипа: favicon.ico (32), apple-touch-icon (180), PNG 192 и 512 для Android,
 * maskable-вариант и site.webmanifest.
 *
 *   npm run icons
 *
 * Два рисунка: красный круг с маской на прозрачном (как favicon.svg) для вкладок и обычных иконок,
 * и красный квадрат с маской в безопасной зоне для iOS и maskable-иконок Android (систему скругляет сама).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const iconsDir = path.join(pub, 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

const MASK = '<path d="M4 14 C 20 2, 45 4, 60 14 C 75 4, 100 2, 116 14 C 118 30, 104 44, 84 42 C 72 41, 66 34, 60 30 C 54 34, 48 41, 36 42 C 16 44, 2 30, 4 14 Z" fill="#141010"/><path d="M22 24 C 26 17, 40 17, 46 23 C 40 29, 28 30, 22 24 Z" fill="#FFFFFF"/><path d="M98 24 C 94 17, 80 17, 74 23 C 80 29, 92 30, 98 24 Z" fill="#FFFFFF"/>';
const circle = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="#C8202A"/><g transform="translate(8 22.4) scale(0.4)">${MASK}</g></svg>`;
const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#C8202A"/><g transform="translate(11 23.6) scale(0.35)">${MASK}</g></svg>`;

/** SVG с viewBox 64 → PNG нужного размера (density подбирается так, чтобы растр рисовался сразу в размер). */
const png = (svg, size) => sharp(Buffer.from(svg), { density: (72 * size) / 64 }).resize(size, size).png().toBuffer();

/** ICO с одной PNG-записью (формат, который понимают все браузеры с Vista). */
function ico(pngBuf, size) {
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0);          // reserved
  header.writeUInt16LE(1, 2);          // тип: иконка
  header.writeUInt16LE(1, 4);          // одна картинка
  header.writeUInt8(size === 256 ? 0 : size, 6);
  header.writeUInt8(size === 256 ? 0 : size, 7);
  header.writeUInt8(0, 8);             // палитра
  header.writeUInt8(0, 9);             // reserved
  header.writeUInt16LE(1, 10);         // planes
  header.writeUInt16LE(32, 12);        // бит на пиксель
  header.writeUInt32LE(pngBuf.length, 14);
  header.writeUInt32LE(22, 18);        // смещение данных
  return Buffer.concat([header, pngBuf]);
}

const out = [];
const write = (file, buf) => { fs.writeFileSync(file, buf); out.push(`${path.relative(root, file)} (${Math.round(buf.length / 1024)} КБ)`); };

write(path.join(pub, 'favicon.ico'), ico(await png(circle, 32), 32));
write(path.join(pub, 'apple-touch-icon.png'), await png(square, 180));
write(path.join(iconsDir, 'icon-192.png'), await png(circle, 192));
write(path.join(iconsDir, 'icon-512.png'), await png(circle, 512));
write(path.join(iconsDir, 'icon-maskable-512.png'), await png(square, 512));

const manifest = {
  name: 'Да это Тёма',
  short_name: 'Тёма',
  description: 'Автор скетчей, актёр, косплеер и давний фанат хороших историй.',
  lang: 'ru',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#F6F1E9',
  theme_color: '#F6F1E9',
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};
write(path.join(pub, 'site.webmanifest'), Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));

console.log('Готово:\n  ' + out.join('\n  '));
