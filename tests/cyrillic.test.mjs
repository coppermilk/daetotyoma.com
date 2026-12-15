// The developer layer goes English (docs/ARCHITECTURE.md, «Перевод репозитория», steps P1–P2; terms — docs/GLOSSARY.md).
// Lines with Cyrillic in comments and in code are counted per area outside the allowed paths (catalogs, data, fixtures,
// skills); the numbers may only go down. After a translation, `node scripts/cyrillic-left.mjs` writes the new table.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { measure, grown, countFile, areaOf, codeFiles } from "../scripts/lib/cyrillic.mjs";

const TABLE = JSON.parse(fs.readFileSync(new URL("./fixtures/cyrillic-left.json", import.meta.url), "utf8"));

test("Russian in the developer layer does not grow in any area", () => {
  const grew = grown(measure("."), TABLE);
  assert.deepEqual(
    grew,
    [],
    `Write comments, logs and test names in English (docs/GLOSSARY.md); text for people goes to a phrase catalog.\n` +
      `After translating, refresh the table: node scripts/cyrillic-left.mjs\n  ${grew.join("\n  ")}`,
  );
});

test("the counter tells comments from strings, templates and regexes", () => {
  const R = "\u0436"; // one Cyrillic letter, so this file itself stays English
  const src = [
    `const a = \`x \${ { b: 1 }.b } ${R}\`; // ${R}`,
    `const r = /[${R}]/g; const d = a / 2 / 3; /* ${R}`,
    ` ${R} */ x("${R}");`,
    "const ok = 1; // English only",
  ].join("\n");
  assert.deepEqual(countFile("a.mjs", src), { comments: 3, code: 3 });
  const astro = `---\n// ${R}\nconst t = "${R}";\n---\n<!-- ${R} -->\n<p>{t}</p>\n<style>/* ${R} */</style>\n`;
  assert.deepEqual(countFile("a.astro", astro), { comments: 3, code: 1 });
});

test("catalogs, data, fixtures and skills are content, not developer text", () => {
  const files = codeFiles(".");
  for (const prefix of ["shared/phrases/", "src/i18n/", "data/", "skills/", "tests/fixtures/"])
    assert.ok(!files.some((f) => f.startsWith(prefix)), prefix);
  assert.equal(areaOf("workers/go/src/board.mjs"), "workers/go");
  assert.equal(areaOf("src/lib/truth.ts"), "src/lib");
  assert.equal(areaOf("functions/_lib/html.mjs"), "functions");
  assert.deepEqual(grown({ new: { comments: 1, code: 0 } }, {}), ["new comments 0 → 1"]);
});
