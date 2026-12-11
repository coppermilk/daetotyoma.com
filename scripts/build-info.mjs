#!/usr/bin/env node
// Пишет src/build-info.mjs воркера перед деплоем ([build] command в wrangler.toml): коммит и время сборки для /version.json
// (раздел «Версии» админки). Коммит — из переменной сборки Workers Builds (WORKERS_CI_COMMIT_SHA) или CI (GITHUB_SHA); вне CI
// файл остаётся с null, чтобы локальный wrangler dev не менял его в git. Использование: node ../../scripts/build-info.mjs src/build-info.mjs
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
