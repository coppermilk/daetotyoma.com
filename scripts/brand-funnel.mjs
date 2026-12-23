#!/usr/bin/env node
/**
 * Recount the calls to action that lead brands anywhere but the letter (buttons and links to Telegram, the social profiles,
 * the Links page and Support in the brand-side templates) and write the table to tests/fixtures/brand-funnel.json — the table
 * tests/brand-funnel.test.mjs holds the site to.
 *
 *   node scripts/brand-funnel.mjs           write, if no number grew (otherwise list what grew and exit 1, file untouched)
 *   node scripts/brand-funnel.mjs --check   only compare
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { measure, grown, totalOf } from "./lib/brand-funnel.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TABLE = path.join(ROOT, "tests/fixtures/brand-funnel.json");
const before = fs.existsSync(TABLE) ? JSON.parse(fs.readFileSync(TABLE, "utf8")) : null;
const now = measure(ROOT);
console.log(`[brand-funnel] ${totalOf(now)} (was ${before ? totalOf(before) : "none"})`);
const grew = before ? grown(now, before) : [];
if (grew.length) {
  console.error(
    `Grew — the site is for brands, the one target action is the letter; table untouched:\n  ${grew.join("\n  ")}`,
  );
  process.exit(1);
}
if (!process.argv.includes("--check")) fs.writeFileSync(TABLE, `${JSON.stringify(now, null, 2)}\n`);
