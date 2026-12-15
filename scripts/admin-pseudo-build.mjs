#!/usr/bin/env node
/**
 * Pseudo-build of the admin (docs/ARCHITECTURE.md, phase 3, step M5): the admin pages the build renders («Видео», «Посты
 * канала», «Документы», «Что получает агент») in the pseudo-locale, into a separate folder. Whatever Cyrillic is left on
 * them outside the marked content is words hard-coded in code.
 *
 *   node scripts/admin-pseudo-build.mjs                  build into .astro/admin-qps/ and count words per page
 *   node scripts/admin-pseudo-build.mjs --out <folder>   a folder of your own
 *   node scripts/admin-pseudo-build.mjs --count          do not build, only count over a ready folder
 *
 * The build runs offline (BUILD_OFFLINE=1: numbers from the data/truth.json snapshot) with ADMIN_PSEUDO=1,
 * ADMIN_BUILD_LOCALE=qps (src/lib/admin-build.ts). The feeds in src/data/ must be in place (the prebuild of a normal build
 * writes them). To view the pages: npm run admin:preview -- --pseudo --dist .astro/admin-qps
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeWords } from "./lib/admin-i18n.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const at = argv.indexOf("--out");
const OUT = path.resolve(ROOT, at >= 0 ? argv[at + 1] : ".astro/admin-qps");

/** The admin pages of the build: every index.html under admin/ (the parts the pages load later are pages too). */
const pagesOf = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true })
        .filter((f) => f.endsWith(".html"))
        .map((f) => `/admin/${path.dirname(f) === "." ? "" : `${path.dirname(f)}/`}`.replace(/\\/g, "/"))
        .sort()
    : [];

if (!argv.includes("--count")) {
  const run = spawnSync("npx", ["astro", "build", "--outDir", OUT], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, BUILD_OFFLINE: "1", ADMIN_PSEUDO: "1", ADMIN_BUILD_LOCALE: "qps" },
  });
  if (run.status !== 0) {
    console.error(`[admin-pseudo-build] сборка упала (код ${run.status})`);
    process.exit(run.status || 1);
  }
}

const ADMIN = path.join(OUT, "admin");
const rows = pagesOf(ADMIN).map((p) => {
  const html = fs.readFileSync(path.join(OUT, p, "index.html"), "utf8");
  const words = codeWords(html);
  return { page: p, n: words.size, sample: [...words].slice(0, 8).join(" ") };
});
const total = rows.reduce((a, r) => a + r.n, 0);
for (const r of rows.filter((r) => r.n > 0)) console.log(`${String(r.n).padStart(5)}  ${r.page}  ${r.sample}`);
console.log(
  `[admin-pseudo-build] ${rows.length} страниц сборки в ${path.relative(ROOT, OUT)}: ${total} русских слов из кода`,
);
