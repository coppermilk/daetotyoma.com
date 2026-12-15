#!/usr/bin/env node
/**
 * Screenshots of the admin pages on demo data: starts the preview (scripts/admin-preview.mjs) in this same process on a
 * free port and captures each page in Chromium at 1440 and on a 390×844 phone (touch, mobile User-Agent).
 *
 *   node scripts/admin-shots.mjs                          all pages, both widths → shots/admin/<key>-<width>.png
 *   node scripts/admin-shots.mjs --only board,today       only pages whose key contains "board" or "today"; "/system/" — part of an address
 *   node scripts/admin-shots.mjs --widths 390 --dpr 2     one width; phone pixel density 2 (default 1)
 *   node scripts/admin-shots.mjs --out /where/to/put      a folder of your own
 *   node scripts/admin-shots.mjs --viewport               only the first screen (default is the whole page; --full is the same as default)
 *   node scripts/admin-shots.mjs --axe                    also axe-core (WCAG 2.2 AA) on every page and width; violations — exit code 1
 *   node scripts/admin-shots.mjs --list                   only print the keys and addresses
 *   node scripts/admin-shots.mjs --net | --empty          as in the preview: external network, no demo data
 *   node scripts/admin-shots.mjs --pseudo [--dist <dir>]  in the pseudo-locale (?lang=qps, step M5): after the page scripts counts
 *                                                         Russian words from code in text, hints and labels (title, aria-label,
 *                                                         placeholder, alt) and in what styles draw (::before, ::after) — and in
 *                                                         the board task window; any found — exit code 1. Build pages in the
 *                                                         pseudo-locale come from the pseudo-build (--dist .astro/admin-qps,
 *                                                         node scripts/admin-pseudo-build.mjs)
 *
 * Always checked: at 390 there is no horizontal scroll (document width not above the window) and the page answered
 * without a server error. Also the board state: board-task-<width>.png, the task window after clicking the first card
 * (first screen, not the whole page). On a phone the whole page is captured in a window stretched to its height: the
 * bottom bar ends up at the bottom of the shot, not in the middle. Outbound browser requests are closed (fonts, players,
 * Google): the shots do not depend on the network. Playwright — as in scripts/shots.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "./lib/browser.mjs";
import { startPreview, flag } from "./admin-preview.mjs";
import { TIME_ZONE, intlLocale } from "../shared/i18n.mjs";
import { PSEUDO } from "../shared/pseudo.mjs";
import { codeWords } from "./lib/admin-i18n.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const outDir = path.resolve(
  typeof flag(argv, "out") === "string"
    ? flag(argv, "out")
    : path.join(root, "shots", flag(argv, "pseudo") ? "admin-qps" : "admin"),
);
const only =
  typeof flag(argv, "only") === "string"
    ? flag(argv, "only")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
const widths = String(typeof flag(argv, "widths") === "string" ? flag(argv, "widths") : "1440,390")
  .split(",")
  .map(Number)
  .filter((w) => w >= 320 && w <= 3840);
const dpr = Math.min(Math.max(Number(flag(argv, "dpr")) || 1, 1), 3);
const fullPage = !flag(argv, "viewport");
const axe = !!flag(argv, "axe");
const pseudo = !!flag(argv, "pseudo");
const dist = typeof flag(argv, "dist") === "string" ? path.resolve(flag(argv, "dist")) : null;
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
/** Width up to 600 is a phone: height 844, touch, mobile User-Agent; wider — a window 900 high. */
const PHONE_HEIGHT = 844;
const viewportOf = (w) =>
  w <= 600
    ? {
        viewport: { width: w, height: PHONE_HEIGHT },
        deviceScaleFactor: dpr,
        isMobile: true,
        hasTouch: true,
        userAgent: PHONE_UA,
      }
    : { viewport: { width: w, height: 900 }, deviceScaleFactor: 1 };

const preview = await startPreview({ port: 0, net: !!flag(argv, "net"), seed: !flag(argv, "empty"), pseudo, dist });
/** The address of a page; on the pseudo-locale with ?lang=qps (the cookie keeps it for the scripts' own requests). */
const urlOf = (p) => {
  const url = new URL(preview.base + p.path);
  if (pseudo) url.searchParams.set("lang", PSEUDO);
  return url.href;
};
// --only: part of a key ("board" — board, board-me, board-archive…) or part of an address if it starts with "/" ("/system/")
const pages = preview.pages.filter(
  (p) => !only.length || only.some((s) => (s.startsWith("/") ? p.path.includes(s) : p.key.includes(s))),
);
if (flag(argv, "list")) {
  for (const p of preview.pages) console.log(`${p.key.padEnd(16)} ${p.path}`);
  await preview.close();
  process.exit(0);
}
fs.mkdirSync(outDir, { recursive: true });
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const axePath = axe ? createRequire(import.meta.url).resolve("axe-core/axe.min.js") : null;
const rows = [],
  problems = [],
  violations = [];

/** Screenshot and checks of the open page: file name, document width, axe violations. */
async function capture(page, key, w, route, { full = fullPage } = {}) {
  const file = path.join(outDir, `${key}-${w}.png`);
  await page.evaluate(() => document.fonts.ready);
  const { scrollWidth, scrollHeight } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
  }));
  // Phone, whole page: for the shot the window stretches to the page's full height — otherwise the bottom bar
  // (position: fixed) lands in the middle of the shot, at the first screen's level, and covers the content. The first
  // screen as is — --viewport.
  const tall = full && w <= 600 && scrollHeight > PHONE_HEIGHT;
  if (tall) {
    await page.setViewportSize({ width: w, height: Math.min(scrollHeight, 12_000) });
    await page.waitForTimeout(100);
  }
  await page.screenshot({ path: file, fullPage: full });
  if (tall) await page.setViewportSize({ width: w, height: PHONE_HEIGHT });
  if (w <= 600 && scrollWidth > w)
    problems.push(`${key} @${w}: горизонтальная прокрутка, ширина документа ${scrollWidth} (${route})`);
  let found = null;
  if (axe) {
    await page.addScriptTag({ path: axePath });
    // eslint-disable-next-line no-undef
    const result = await page.evaluate(
      (tags) => window.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations"] }),
      AXE_TAGS,
    );
    found = result.violations.length;
    for (const v of result.violations)
      violations.push({
        key,
        w,
        id: v.id,
        impact: v.impact,
        count: v.nodes.length,
        target: v.nodes[0]?.target?.join(" ") || "",
        help: v.help,
      });
  }
  let ru = null;
  if (pseudo) {
    // what a person sees or hears once the scripts have run: the title, the text, the words of attributes (hints, labels) and
    // what the styles draw (::before, ::after with attr() read off the element); the data is marked as content and not counted
    const text = await page.evaluate(() => {
      const parts = [document.title, document.body.innerText];
      for (const el of document.querySelectorAll("body *")) {
        for (const a of ["placeholder", "title", "aria-label", "aria-description", "alt"]) {
          const v = el.getAttribute(a);
          if (v) parts.push(v);
        }
        for (const pe of ["::before", "::after"]) {
          const c = getComputedStyle(el, pe).content;
          if (c && c !== "none" && c !== "normal")
            parts.push(c.replace(/attr\(([\w-]+)\)/g, (_, n) => el.getAttribute(n) || ""));
        }
      }
      return parts.join("\n");
    });
    const words = [...codeWords(text, new URL(page.url()).searchParams.get("q") || "")];
    ru = words.length;
    if (ru)
      problems.push(`${key} @${w}: русские слова из кода на псевдоязыке (${ru}): ${words.slice(0, 12).join(" ")}`);
  }
  rows.push({
    page: key,
    width: w,
    scrollWidth,
    ...(axe ? { axe: found } : {}),
    ...(pseudo ? { ru } : {}),
    file: path.basename(file),
  });
}

for (const w of widths) {
  // bypassCSP: axe is injected as a script, which the admin CSP (script-src 'self') would not let in
  const ctx = await browser.newContext({
    ...viewportOf(w),
    bypassCSP: axe,
    locale: intlLocale(),
    timezoneId: TIME_ZONE,
  });
  await ctx.route(
    (url) => !/^(127\.0\.0\.1|localhost)$/.test(url.hostname),
    (r) => r.abort(),
  );
  for (const p of pages) {
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      const res = await page.goto(urlOf(p), { waitUntil: "load", timeout: 30_000 });
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
      if (!res || res.status() >= 500) problems.push(`${p.key} @${w}: ответ ${res?.status() ?? "нет"} (${p.path})`);
      await capture(page, p.key, w, p.path);
      if (p.key === "board") {
        // task window: click on the title of the board's first card (public/admin/board.js opens the window on .kb-title)
        const title = page.locator(".kb-card .kb-title").first();
        if (await title.count()) {
          await title.click().catch(() => {});
          if (
            await page.waitForSelector(".kb-modal", { timeout: 3_000 }).then(
              () => true,
              () => false,
            )
          )
            await capture(page, "board-task", w, `${p.path} → карточка`, { full: false }); // the window is above the page — the first screen is captured
          else problems.push(`board-task @${w}: окно задачи не открылось по нажатию на название карточки`);
        }
      }
      if (errors.length) problems.push(`${p.key} @${w}: ошибка скрипта страницы — ${errors[0]}`);
    } catch (err) {
      problems.push(`${p.key} @${w}: ${String(err?.message || err).split("\n")[0]}`);
    }
    await page.close();
  }
  await ctx.close();
}
await browser.close();
await preview.close();

console.table(rows);
if (preview.warnings.length)
  console.log(`\nЗамечания предпросмотра:\n${preview.warnings.map((x) => ` - ${x}`).join("\n")}`);
if (axe) {
  console.log(
    violations.length
      ? "\nДоступность (axe-core, WCAG 2.2 AA):"
      : "\nДоступность (axe-core, WCAG 2.2 AA): нарушений нет.",
  );
  for (const v of violations)
    console.log(` ✗ ${v.key} @${v.w} [${v.impact}] ${v.id} ×${v.count} → ${v.target}  (${v.help})`);
}
if (problems.length) {
  console.log("\nПроблемы:");
  for (const p of problems) console.log(` - ${p}`);
} else
  console.log(
    `\nПроверки пройдены: страницы открылись${widths.some((w) => w <= 600) ? ", на телефоне горизонтальной прокрутки нет" : ""}.`,
  );
console.log(`Снимки: ${outDir}`);
process.exitCode = problems.length || violations.length ? 1 : 0;
