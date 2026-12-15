// /posts.json is an open copy of /admin/posts.json for the userbot's grid engine (docs/ANNOUNCE.md). The site is static: a header
// from the endpoint's Response does not reach the build, so noindex is only a line in public/_headers.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(p, "utf8");

/** public/_headers → { path: [header lines] } in the Cloudflare Pages format: the path from the line start, headers indented. */
function headerRules(text) {
  const rules = {};
  let current = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (/^\s/.test(line)) rules[current].push(line.trim());
    else rules[(current = line.trim())] = [];
  }
  return rules;
}

test("/posts.json отдаётся с noindex из public/_headers", () => {
  const rules = headerRules(read("public/_headers"));
  assert.ok(rules["/posts.json"], "нет блока /posts.json в public/_headers");
  assert.ok(
    rules["/posts.json"].some((h) => /^X-Robots-Tag:\s*noindex\b/i.test(h)),
    "у /posts.json нет X-Robots-Tag: noindex",
  );
});

test("posts.json.ts не ставит X-Robots-Tag в Response — в статике он теряется", () => {
  assert.doesNotMatch(read("src/pages/posts.json.ts"), /X-Robots-Tag/i);
});

const dist = "dist";
test(
  "собранный /posts.json — те же посты, что /admin/posts.json (только после npm run build)",
  { skip: fs.existsSync(path.join(dist, "posts.json")) ? false : "нет dist" },
  () => {
    const open = JSON.parse(read(path.join(dist, "posts.json")));
    const closed = JSON.parse(read(path.join(dist, "admin/posts.json")));
    assert.ok(open.posts.length > 0);
    assert.deepEqual(open.posts, closed.posts);
  },
);
