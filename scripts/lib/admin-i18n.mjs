// How step M5 measures what is left to move (tests/admin-i18n.test.mjs and scripts/admin-i18n-left.mjs count the same way):
// the files of the admin's code, the lines of a file with Cyrillic outside comments, and the Russian words a pseudo-locale
// page shows outside marked content.
import fs from "node:fs";
import path from "node:path";
import { withoutContent } from "../../shared/pseudo.mjs";

const walk = (root, dir) =>
  fs
    .readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(root, `${dir}/${e.name}`) : [`${dir}/${e.name}`]));

/** The admin's code: Pages functions, its client scripts (the shell script too), the pages and modules of its build.
 *  Catalogs are not code. */
export const adminFiles = (root) =>
  ["functions", "public/admin", "src/pages/admin", "src/components/admin"]
    .flatMap((d) => walk(root, d))
    .concat(walk(root, "src/lib").filter((f) => /\/admin[^/]*\.ts$/.test(f)))
    .filter((f) => /\.(m?js|ts|astro)$/.test(f))
    .sort();

/** Lines with Cyrillic letters outside comments. */
export const russianLines = (src) =>
  src
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .map((line) => line.replace(/\s+\/\/\s.*$/, ""))
    .filter((line) => /[А-Яа-яЁё]/.test(line)).length;

const WORD = /[А-Яа-яЁё]+/g;
/** Distinct Russian words of a pseudo-locale page that came from the code: marked content and the request's query aside. */
export function codeWords(html, query = "") {
  const words = new Set(withoutContent(html).match(WORD) || []);
  for (const w of query.match(WORD) || []) words.delete(w);
  return words;
}
