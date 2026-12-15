// Publishes a self-contained build of scripts/routine-setup.mjs on the site as /routine-setup.mjs: role routines have no
// clone of the repository, the environment line downloads the script from the site — what gets set up changes here,
// without editing the environments.
// Build = source + the site address instead of the import + the embedded token hook (usage-hook.mjs together with
// shared/tokens.mjs): the build writes it to ~/.claude/usage-hook.mjs itself. The file is generated
// (public/routine-setup.mjs is in .gitignore), runs in prebuild; the test builds the same file.
// node scripts/routine-assets.mjs [--out <file>]
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(resolve(root, f), "utf8");
// Only imports of our own files (./, ../) are removed: their text is pasted into the build. Imports of Node built-in
// modules (node:fs) stay — without them the hook failed on readFileSync, catch swallowed the error, and no token report
// ever came from the routines.
const dropImports = (src) => src.replace(/^import .* from ["']\.{1,2}\/[^"']*["'];\n/gm, "");
const must = (src, from, to) => {
  if (!src.includes(from)) throw new Error(`routine-assets: в исходнике нет «${from}»`);
  return src.replace(from, to);
};

/** The token hook as one file: the site address, shared/tokens.mjs and the hook itself without imports. */
export const hookBundle = () =>
  `#!/usr/bin/env node\nconst SITE_URL = ${JSON.stringify(SITE_URL)};\n${dropImports(read("shared/tokens.mjs"))}\n${dropImports(read("scripts/usage-hook.mjs")).replace(/^#!.*\n/, "")}`;

/** Build of routine-setup.mjs for the site. */
export function routineSetupBundle() {
  let s = read("scripts/routine-setup.mjs");
  s = must(s, 'import { SITE_URL } from "../shared/site.mjs";', `const SITE_URL = ${JSON.stringify(SITE_URL)};`);
  s = must(s, "const EMBEDDED_HOOK = null;", `const EMBEDDED_HOOK = ${JSON.stringify(hookBundle())};`);
  return s;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--out");
  const out =
    at >= 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : resolve(root, "public/routine-setup.mjs");
  writeFileSync(out, routineSetupBundle());
  console.log(`routine-assets: ${out}`);
}
