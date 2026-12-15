// Functions without calls — candidates for removal. A static search over the sources at build time
// (src/pages/admin/deadcode.json.ts → the usage command → «Команда» → «Табель» → «Вызовы»): an export whose name occurs
// in no other code file and never again in its own. The name is searched as a word in the whole text — in strings and
// comments too, so the search is cautious: it finds nothing extra but may miss some. This is a list of candidates, not
// a verdict: remove only through a task, after checking by hand.
import fs from "node:fs";
import path from "node:path";

/** Where the code of the site, functions and workers lives; tests only to mark "called only in tests". */
export const CODE_DIRS = [
  "src",
  "functions",
  "shared",
  "scripts",
  "public",
  "workers/go/src",
  "workers/social/src",
  "tests",
];
/** Config files that name exports (Workflows and Durable Objects classes in wrangler.toml, the Astro config). */
export const CONFIG_FILES = ["astro.config.mjs", "workers/go/wrangler.toml", "workers/social/wrangler.toml"];
const EXT = /\.(?:mjs|js|ts|astro)$/;
/** Names that Astro, Pages Functions or Workers call, not our code. */
const FRAMEWORK = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "ALL",
  "OPTIONS",
  "prerender",
  "getStaticPaths",
  "partial",
  "onRequest",
  "onRequestGet",
  "onRequestPost",
  "onRequestPut",
  "onRequestPatch",
  "onRequestDelete",
  "onRequestOptions",
  "onRequestHead",
]);
const EXPORT_RE = /^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
const WORD_RE = /[A-Za-z_$][\w$]*/g;
const isTest = (file) => file.startsWith("tests/");

/** How many times each word occurs in the text. */
function wordCounts(text) {
  const counts = new Map();
  for (const w of text.match(WORD_RE) || []) counts.set(w, (counts.get(w) || 0) + 1);
  return counts;
}

/**
 * files — [{ file: path from the root, text }] → candidates [{ file, name, line, tests }], by file and line.
 * A candidate is an export not from tests whose name is in no other file except tests, and occurs exactly once in its
 * own file (the declaration).
 * tests — in how many test files the name occurs: "lives only for a test".
 */
export function deadExports(files) {
  const words = files.map((f) => ({ file: f.file, counts: wordCounts(f.text) }));
  const found = [];
  for (const f of files) {
    if (isTest(f.file) || !EXT.test(f.file)) continue;
    const own = words.find((w) => w.file === f.file).counts;
    for (const m of f.text.matchAll(EXPORT_RE)) {
      const name = m[1];
      if (FRAMEWORK.has(name) || own.get(name) > 1) continue;
      const elsewhere = words.filter((w) => w.file !== f.file && w.counts.has(name));
      if (elsewhere.some((w) => !isTest(w.file))) continue;
      found.push({ file: f.file, name, line: f.text.slice(0, m.index).split("\n").length, tests: elsewhere.length });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Code files from CODE_DIRS and CONFIG_FILES under root (without node_modules, builds and data). */
export function codeFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(path.join(root, dir))) return;
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(rel);
      } else if (EXT.test(e.name)) out.push(rel);
    }
  };
  CODE_DIRS.forEach(walk);
  const files = [...out, ...CONFIG_FILES.filter((f) => fs.existsSync(path.join(root, f)))];
  return files.map((file) => ({ file, text: fs.readFileSync(path.join(root, file), "utf8") }));
}

/** Result for the build: how many files and exports were scanned, and the candidates. */
export function deadcodeReport(root) {
  const files = codeFiles(root);
  const exports = files
    .filter((f) => !isTest(f.file) && EXT.test(f.file))
    .reduce((n, f) => n + [...f.text.matchAll(EXPORT_RE)].length, 0);
  return { files: files.length, exports, candidates: deadExports(files) };
}

// node scripts/deadcode.mjs — the same list to the terminal
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = deadcodeReport(process.cwd());
  for (const c of r.candidates)
    console.log(`${c.file}:${c.line}\t${c.name}${c.tests ? `\t(только в тестах: ${c.tests})` : ""}`);
  console.log(`файлов ${r.files}, экспортов ${r.exports}, кандидатов ${r.candidates.length}`);
}
