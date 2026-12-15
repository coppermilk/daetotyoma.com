// Audit: the write-to-me button everywhere leads to the brief form, email is the second link; email addresses at least 40px high.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

test("the call to action at the end of pages: the button leads to the brief form, email is the second link", () => {
  for (const f of ["content", "backstage", "about", "acting", "events", "premieres"]) {
    const cta = (read(`src/pages/${f}.astro`).match(/<Cta\b[^>]*>/) || [""])[0];
    assert.match(cta, /href=\{BRIEF_HREF\}/, `${f}: the button leads to the brief form`);
    assert.match(cta, /\bmail\b/, `${f}: email is the second link`);
  }
});

test("email addresses in page text have a tap area of at least 40px", () => {
  const rules = [
    ["src/pages/acting.astro", /\.rep a \{[^}]*min-height: 44px/],
    ["src/pages/contact.astro", /\.reps a \{[^}]*min-height: 44px/],
    ["src/pages/contact.astro", /\.address \{[^}]*min-height: 44px/],
    ["src/pages/collabs.astro", /\.pitch a \{[^}]*min-height: 44px/],
  ];
  for (const [f, re] of rules) assert.match(read(f), re, `${f}: ${re}`);
});
