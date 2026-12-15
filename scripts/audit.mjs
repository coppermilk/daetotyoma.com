#!/usr/bin/env node
/**
 * Audit of the built site before launch:
 *   - accessibility: axe-core (WCAG 2.1 AA + best practice) on every page in Chromium;
 *   - HTML validity: html-validate (html-validate:recommended with the adjustments below).
 *
 *   npm run build && npm run audit
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { HtmlValidate } from "html-validate";
import { loadPlaywright } from "./lib/browser.mjs";
import { serveDist } from "./lib/server.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
if (!fs.existsSync(dist)) {
  console.error("Нет dist/ — сначала npm run build");
  process.exit(1);
}

const htmlFiles = [];
(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (f.endsWith(".html")) htmlFiles.push(p);
  }
})(dist);
const routes = htmlFiles.map(
  (f) =>
    "/" +
    path
      .relative(dist, f)
      .replace(/\\/g, "/")
      .replace(/index\.html$/, ""),
);

let problems = 0;

// ---- HTML ----
const hv = new HtmlValidate({
  extends: ["html-validate:recommended"],
  rules: {
    "no-inline-style": "off", // CSS variables and aspect-ratio are set via the style attribute on purpose
    "require-sri": "off", // all scripts and styles are our own
    "no-trailing-whitespace": "off",
    "long-title": "off",
    "attribute-boolean-style": "off",
    "void-style": "off",
    "no-redundant-role": "off",
  },
});
console.log("HTML (html-validate):");
for (const file of htmlFiles) {
  const report = await hv.validateFile(file);
  const rel = path.relative(dist, file);
  if (report.valid) {
    console.log(`  ✓ ${rel}`);
    continue;
  }
  for (const r of report.results)
    for (const m of r.messages) {
      problems++;
      console.log(`  ✗ ${rel}:${m.line}:${m.column} [${m.ruleId}] ${m.message}`);
    }
}

// ---- axe ----
const { chromium } = await loadPlaywright();
const { base, close } = await serveDist(dist);
const browser = await chromium.launch();
const axePath = require.resolve("axe-core/axe.min.js");
console.log("\nДоступность (axe-core):");
for (const route of routes) {
  const width = route === "/links/" ? 390 : 1440;
  // bypassCSP: axe is injected by an inline script, which the production CSP (script-src 'self') would block
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, bypassCSP: true });
  const page = await ctx.newPage();
  await page.goto(base + route, { waitUntil: "networkidle" });
  await page.addScriptTag({ path: axePath });
  const result = await page.evaluate(() =>
    axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] },
      resultTypes: ["violations"],
    }),
  );
  if (!result.violations.length) console.log(`  ✓ ${route}`);
  for (const v of result.violations) {
    problems++;
    const targets = v.nodes
      .slice(0, 3)
      .map((n) => n.target.join(" "))
      .join(" | ");
    console.log(`  ✗ ${route} [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length}) → ${targets}`);
  }
  await ctx.close();
}
await browser.close();
close();

console.log(problems ? `\nНайдено проблем: ${problems}` : "\nПроблем не найдено.");
process.exitCode = problems ? 1 : 0;
