#!/usr/bin/env node
/**
 * Recount the Russian left in the developer layer (docs/ARCHITECTURE.md, «Перевод репозитория», step P2) and write it to
 * tests/fixtures/cyrillic-left.json, the table tests/cyrillic.test.mjs holds the repository to.
 *
 *   node scripts/cyrillic-left.mjs           write, if no number grew (otherwise list what grew and exit 1, file untouched)
 *   node scripts/cyrillic-left.mjs --check   only compare
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { measure, grown } from "./lib/cyrillic.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TABLE = path.join(ROOT, "tests/fixtures/cyrillic-left.json");
const before = fs.existsSync(TABLE) ? JSON.parse(fs.readFileSync(TABLE, "utf8")) : null;
const now = measure(ROOT);
const total = (t, k) => Object.values(t || {}).reduce((s, n) => s + n[k], 0);
console.log(
  `[cyrillic-left] comments ${total(now, "comments")} (was ${total(before, "comments")}), code ${total(now, "code")} (was ${total(before, "code")})`,
);
const grew = before ? grown(now, before) : [];
if (grew.length) {
  console.error(
    `Grew — write new comments, logs and test names in English (docs/GLOSSARY.md); table untouched:\n  ${grew.join("\n  ")}`,
  );
  process.exit(1);
}
if (!process.argv.includes("--check")) fs.writeFileSync(TABLE, `${JSON.stringify(now, null, 2)}\n`);
