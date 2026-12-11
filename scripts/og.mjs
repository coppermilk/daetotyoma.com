#!/usr/bin/env node
/**
 * Превью ссылки (OG-картинка) 1200×630 → public/og.jpg: логотип assets/logo.png и строка с главной.
 * Когда появится настоящая картинка — просто замените public/og.jpg.
 *
 *   npm run og
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "./lib/browser.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const font = (pkg, file = "index.css") => pathToFileURL(path.join(root, "node_modules", pkg, file)).href;
const logo = path.join(root, "assets", "logo.png");
if (!fs.existsSync(logo)) throw new Error("Нет assets/logo.png");

const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<link rel="stylesheet" href="${font("@fontsource-variable/manrope")}">
<style>
  html, body { margin: 0; }
  body { width: 1200px; height: 630px; background: #F6F1E9; color: #1C1517; font-family: 'Manrope Variable', sans-serif;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 44px; }
  .tagline { margin: 0; font-weight: 800; font-size: 34px; line-height: 1.3; color: #C8202A; text-align: center; max-width: 900px; }
  .handle { margin: 0; font-weight: 600; font-size: 24px; color: #5E524D; }
</style></head>
<body>
  <img src="${pathToFileURL(logo).href}" alt="" style="height: 300px; width: auto">
  <p class="tagline">Автор скетчей, актёр, косплеер<br>и давний фанат хороших историй.</p>
  <p class="handle">@da_eto_tyoma</p>
</body></html>`;
const tmp = path.join(os.tmpdir(), `og-${process.pid}.html`);
fs.writeFileSync(tmp, html);
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(tmp).href, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
const out = path.join(root, "public", "og.jpg");
await page.screenshot({ path: out, type: "jpeg", quality: 90 });
await browser.close();
fs.unlinkSync(tmp);
console.log(`Готово: ${path.relative(root, out)} (1200×630, ${Math.round(fs.statSync(out).size / 1024)} КБ)`);
