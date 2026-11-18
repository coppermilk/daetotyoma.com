#!/usr/bin/env node
/**
 * Превью ссылки (OG-картинка) 1200×630 → public/og.jpg.
 * Собирается из логотипа (assets/logo.png, если есть, иначе SVG-версия) и строки с главной.
 * Когда она появится — просто замените public/og.jpg.
 *
 *   npm run og
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPlaywright } from './lib/browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const font = (pkg, file = 'index.css') => pathToFileURL(path.join(root, 'node_modules', pkg, file)).href;
const star = 'M12 0 C 13 8, 16 11, 24 12 C 16 13, 13 16, 12 24 C 11 16, 8 13, 0 12 C 8 11, 11 8, 12 0 Z';

// Разметка логотипа повторяет src/components/Logo.astro (размеры — доли --u)
const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<link rel="stylesheet" href="${font('@fontsource-variable/unbounded')}">
<link rel="stylesheet" href="${font('@fontsource-variable/manrope')}">
<link rel="stylesheet" href="${font('@fontsource-variable/caveat')}">
<style>
  html, body { margin: 0; }
  body { width: 1200px; height: 630px; background: #F6F1E9; color: #1C1517; font-family: 'Manrope Variable', sans-serif;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 44px; }
  .logo { --u: 250px; position: relative; display: inline-flex; align-items: center; gap: calc(var(--u) * 0.0533); }
  .t { position: relative; display: inline-block; font-family: 'Unbounded Variable', sans-serif; font-weight: 900; font-size: var(--u); line-height: 1; color: #C8202A; }
  .mask { position: absolute; left: calc(var(--u) * 0.04); top: calc(var(--u) * 0.2267); width: calc(var(--u) * 0.8533); height: calc(var(--u) * 0.3467); transform: rotate(-9deg); }
  .words { display: flex; flex-direction: column; align-items: flex-start; padding-top: calc(var(--u) * 0.0667); }
  .da { font-family: 'Caveat Variable', cursive; font-weight: 700; font-size: calc(var(--u) * 0.3733); line-height: 0.9; color: #C8202A; transform: rotate(-4deg); }
  .yoma { font-family: 'Unbounded Variable', sans-serif; font-weight: 900; font-size: calc(var(--u) * 0.6133); line-height: 1.05; text-shadow: calc(var(--u) * 0.0333) calc(var(--u) * 0.0333) 0 rgba(200, 32, 42, 0.22); }
  .star { position: absolute; }
  .s1 { left: calc(var(--u) * -0.2267); top: calc(var(--u) * 0.12); width: calc(var(--u) * 0.1467); color: #C8202A; }
  .s2 { left: calc(var(--u) * 2.2); top: calc(var(--u) * 0.0533); width: calc(var(--u) * 0.1067); color: #1C1517; }
  .s3 { left: calc(var(--u) * 2); top: var(--u); width: calc(var(--u) * 0.08); color: #C8202A; }
  .tagline { margin: 0; font-weight: 800; font-size: 34px; line-height: 1.3; color: #C8202A; text-align: center; max-width: 900px; }
  .handle { margin: 0; font-weight: 600; font-size: 24px; color: #5E524D; }
</style></head>
<body>
  <div class="logo">
    <span class="t">Т<svg class="mask" viewBox="0 0 120 48"><path d="M4 14 C 20 2, 45 4, 60 14 C 75 4, 100 2, 116 14 C 118 30, 104 44, 84 42 C 72 41, 66 34, 60 30 C 54 34, 48 41, 36 42 C 16 44, 2 30, 4 14 Z" fill="#141010"/><path d="M22 24 C 26 17, 40 17, 46 23 C 40 29, 28 30, 22 24 Z" fill="#fff"/><path d="M98 24 C 94 17, 80 17, 74 23 C 80 29, 92 30, 98 24 Z" fill="#fff"/><path d="M116 14 C 122 8, 124 4, 120 0" stroke="#141010" stroke-width="3" fill="none"/></svg></span>
    <span class="words"><span class="da">да это</span><span class="yoma">ёма</span></span>
    <svg class="star s1" viewBox="0 0 24 24"><path d="${star}" fill="currentColor"/></svg>
    <svg class="star s2" viewBox="0 0 24 24"><path d="${star}" fill="currentColor"/></svg>
    <svg class="star s3" viewBox="0 0 24 24"><path d="${star}" fill="currentColor"/></svg>
  </div>
  <p class="tagline">Автор скетчей, актёр, косплеер<br>и давний фанат хороших историй.</p>
  <p class="handle">@da_eto_tyoma</p>
</body></html>`;

// Если есть нарисованный логотип assets/logo.png, кладём его вместо SVG-версии
const logoFile = path.join(root, 'assets', 'logo.png');
const pageHtml = fs.existsSync(logoFile)
  ? html.replace(/<div class="logo">[\s\S]*?<\/div>\n/, `<img src="${pathToFileURL(logoFile).href}" alt="" style="height: 300px; width: auto">\n`)
  : html;
const tmp = path.join(os.tmpdir(), `og-${process.pid}.html`);
fs.writeFileSync(tmp, pageHtml);
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(tmp).href, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
const out = path.join(root, 'public', 'og.jpg');
await page.screenshot({ path: out, type: 'jpeg', quality: 90 });
await browser.close();
fs.unlinkSync(tmp);
console.log(`Готово: ${path.relative(root, out)} (1200×630, ${Math.round(fs.statSync(out).size / 1024)} КБ)`);
