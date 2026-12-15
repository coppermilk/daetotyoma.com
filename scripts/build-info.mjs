#!/usr/bin/env node
// Writes the worker's src/build-info.mjs before deploy ([build] command in wrangler.toml): commit and build time for
// /version.json (the admin's «Версии» section). The commit comes from the Workers Builds variable (WORKERS_CI_COMMIT_SHA)
// or CI (GITHUB_SHA); outside CI the file stays null so that a local wrangler dev does not change it in git.
// Usage: node ../../scripts/build-info.mjs src/build-info.mjs
import fs from "node:fs";
const out = process.argv[2];
if (!out) {
  console.error("build-info: нужен путь к файлу");
  process.exit(1);
}
const commit = process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA || process.env.CF_PAGES_COMMIT_SHA || null;
const branch = process.env.WORKERS_CI_BRANCH || process.env.GITHUB_REF_NAME || process.env.CF_PAGES_BRANCH || null;
const info = commit
  ? { commit, branch, built_at: new Date().toISOString() }
  : { commit: null, branch: null, built_at: null };
fs.writeFileSync(
  out,
  `// Генерируется scripts/build-info.mjs перед деплоем (wrangler [build] command); вне CI — null. Не править руками.\nexport const BUILD = ${JSON.stringify(info)};\n`,
);
console.log(`[build-info] ${out}: ${commit ? `${commit.slice(0, 7)} ${branch || ""}` : "вне CI, без коммита"}`);
