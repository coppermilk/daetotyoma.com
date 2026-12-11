#!/usr/bin/env node
/**
 * Снимки собранного сайта (dist/) на 1440 и 390 и автопроверки: нет горизонтальной прокрутки на 390, у всех <img> есть alt,
 * внутренние ссылки ведут на существующие файлы, на странице есть title, description и og:image, число [скобок] совпадает
 * с docs/TODO.md, шрифты собрались. Сервер — scripts/lib/server.mjs (отдаёт dist/ с заголовками из _headers).
 *
 *   npm run build && npm run shots            все страницы
 *   npm run shots -- /content/ /events/       только указанные адреса
 *   SHOTS_DIR=/куда/сложить npm run shots     папка для снимков (по умолчанию .shots/)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "./lib/browser.mjs";
import { serveDist } from "./lib/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const outDir = process.env.SHOTS_DIR || path.join(root, ".shots");
fs.mkdirSync(outDir, { recursive: true });

const ROUTES = [
  "/",
  "/content/",
  "/backstage/",
  "/collabs/",
  "/about/",
  "/premieres/",
  "/events/",
  "/links/",
  "/acting/",
  "/contact/",
  "/404.html",
  "/privacy/",
  "/terms/",
  "/impressum/",
];
const only = process.argv.slice(2);
const routes = ROUTES.filter((r) => !only.length || only.includes(r)).filter((r) =>
  fs.existsSync(r.endsWith(".html") ? path.join(dist, r) : path.join(dist, r, "index.html")),
);
const nameOf = (route) => (route === "/" ? "home" : route.replace(/^\/|\/$|\.html$/g, "").replace(/\//g, "-"));
const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
];

// Адреса функций Pages (их нет в dist/): админка, MCP, доска агентов
const FUNCTIONS = /^\/(admin|mcp|dashboard)(\/|\.|$)/;
const exists = (href) => {
  if (FUNCTIONS.test(href)) return true;
  const clean = href.split("#")[0].split("?")[0];
  if (!clean) return true;
  const rel = clean.replace(/^\//, "");
  return [
    path.join(dist, rel, "index.html"),
    path.join(dist, rel),
    path.join(dist, rel.replace(/\/$/, "") + ".html"),
  ].some((c) => fs.existsSync(c) && fs.statSync(c).isFile());
};

const { chromium } = await loadPlaywright();
const { base, close } = await serveDist(dist);
const browser = await chromium.launch();
const problems = [];
const seen = new Set();
const report = (msg) => {
  if (!seen.has(msg)) {
    seen.add(msg);
    problems.push(msg);
  }
};
const rows = [];

for (const route of routes) {
  const name = nameOf(route);
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(base + route, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const info = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      noAlt: [...document.images].filter((i) => !i.hasAttribute("alt")).length,
      links: [...document.querySelectorAll('a[href^="/"]')].map((a) => a.getAttribute("href")),
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.content ?? "",
      ogImage: document.querySelector('meta[property="og:image"]')?.content ?? "",
      brackets: ((document.querySelector("main")?.innerText ?? "").match(/\[[^\]]+\]/g) || []).length,
    }));
    const shot = path.join(outDir, `${name}-${vp.name}.png`);
    await page.screenshot({ path: shot, fullPage: true });
    const broken = [...new Set(info.links)].filter((h) => !exists(h));
    if (info.scrollWidth > vp.width)
      report(`${route} @${vp.name}: горизонтальная прокрутка, scrollWidth=${info.scrollWidth}`);
    if (info.noAlt) report(`${route} @${vp.name}: ${info.noAlt} <img> без alt`);
    if (broken.length) report(`${route}: битые ссылки ${broken.join(", ")}`);
    if (!info.title || !info.description || !info.ogImage) report(`${route}: нет title/description/og:image`);
    rows.push({
      route,
      vp: vp.name,
      scrollWidth: info.scrollWidth,
      brackets: info.brackets,
      shot: path.basename(shot),
    });
    await ctx.close();
  }
}
await browser.close();
close();

// Сверка с docs/TODO.md: сумма скобок на страницах (на 1440) должна совпадать с числом в файле
const todoFile = path.join(root, "docs", "TODO.md");
const totalBrackets = rows.filter((r) => r.vp === "1440").reduce((n, r) => n + r.brackets, 0);
if (!only.length) {
  const m = fs.existsSync(todoFile) && fs.readFileSync(todoFile, "utf8").match(/Всего мест в скобках: (\d+)/);
  if (!m) report("docs/TODO.md не найден или без итога — запустите npm run todo");
  else if (Number(m[1]) !== totalBrackets)
    report(
      `docs/TODO.md устарел: в нём ${m[1]} мест в скобках, на страницах ${totalBrackets} — запустите npm run todo`,
    );
}

// Шрифты: в dist должны быть woff2 и кириллические диапазоны в CSS
const astroDir = path.join(dist, "_astro");
const files = fs.existsSync(astroDir) ? fs.readdirSync(astroDir) : [];
const css = files
  .filter((f) => f.endsWith(".css"))
  .map((f) => fs.readFileSync(path.join(astroDir, f), "utf8"))
  .join("");
if (!files.some((f) => f.endsWith(".woff2"))) report("в dist/_astro нет woff2 — шрифты не собрались");
if (!/U\+0?400-/i.test(css)) report("в CSS нет кириллических диапазонов шрифтов");

console.table(rows);
if (problems.length) {
  console.log("\nПроблемы:");
  for (const p of problems) console.log(" - " + p);
  process.exitCode = 1;
} else {
  console.log("\nПроверки пройдены: прокрутки нет, alt на месте, ссылки целы, meta заполнены.");
}
console.log(`Снимки: ${outDir}`);
