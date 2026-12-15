// Response charset (docs/DEPLOY.md, «Кодировка ответов»): one rule in public/_headers by text type extensions and the build
// check scripts/charset-check.mjs. Here — the check itself on small dists in a temp folder and the rule in the real public/_headers.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkDist } from "../scripts/charset-check.mjs";
import {
  TEXT_TYPES,
  contentTypeOf,
  decodeUtf8,
  headerValues,
  parseHeaders,
  patternRe,
} from "../scripts/lib/charset.mjs";

const HEADERS = fs.readFileSync("public/_headers", "utf8");

/** A dist in a temp folder: { path: content }; _headers by default — the real public/_headers. */
function fakeDist(files, headers = HEADERS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "charset-"));
  for (const [rel, body] of Object.entries({ _headers: headers, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

const SAMPLE = {
  "media-kit.json": '{"name":"Да это Тёма"}',
  "sitemap.xml": "<urlset/>",
  "index.html": "<p>Тёма</p>",
  "og.jpg": Buffer.from([0xff, 0xd8]),
};

test('path pattern as in Pages: "*" in the middle and at the end, ":name" is one segment', () => {
  assert.ok(patternRe("/*.json").test("/media-kit.json"));
  assert.ok(patternRe("/*.json").test("/admin/data.json"));
  assert.ok(!patternRe("/*.json").test("/media-kit.json5"));
  assert.ok(patternRe("/_astro/*").test("/_astro/a.css"));
  assert.ok(patternRe("/a/:x/b").test("/a/1/b") && !patternRe("/a/:x/b").test("/a/1/2/b"));
});

test("public/_headers: every text type has exactly one Content-Type with charset=utf-8", () => {
  const rules = parseHeaders(HEADERS);
  for (const ext of Object.keys(TEXT_TYPES))
    assert.deepEqual(headerValues(rules, `/feed.${ext}`, "content-type"), [contentTypeOf(ext)], ext);
  // eight addresses that were once served without charset
  for (const p of [
    "/media-kit.json",
    "/truth.json",
    "/posts.json",
    "/version.json",
    "/tgedit.json",
    "/site.webmanifest",
    "/sitemap-index.xml",
    "/sitemap-0.xml",
    "/sitemap.xml",
  ])
    assert.match(headerValues(rules, p, "content-type")[0] ?? "", /; charset=utf-8$/, p);
});

test("a build with the rule — not a single problem", () => {
  assert.deepEqual(checkDist(fakeDist(SAMPLE)), []);
});

test("without the rule the build is red: both the rule itself and every text file", () => {
  const noRule = HEADERS.split(/\r?\n(?=\S)/)
    .filter((block) => !/^\/\*\.\w+\r?\n\s+Content-Type:/.test(block))
    .join("\n");
  const problems = checkDist(fakeDist(SAMPLE, noRule));
  assert.ok(
    problems.some((p) => p.startsWith("_headers: для /*.json")),
    problems.join("\n"),
  );
  assert.ok(problems.some((p) => p.startsWith("/media-kit.json:")));
  assert.ok(problems.some((p) => p.startsWith("/sitemap.xml:")));
  assert.ok(
    !problems.some((p) => p.startsWith("/og.jpg") || p.startsWith("/index.html")),
    "binary and HTML do not need the rule",
  );
});

test("a second Content-Type for the same path is an error: Pages joins the values with a comma", () => {
  const problems = checkDist(fakeDist(SAMPLE, `${HEADERS}\n/media-kit.json\n  Content-Type: application/json\n`));
  assert.ok(
    problems.some((p) => p.startsWith("/media-kit.json: Content-Type из _headers")),
    problems.join("\n"),
  );
});

test("a new extension without a class is an error, not a quiet skip", () => {
  const problems = checkDist(fakeDist({ ...SAMPLE, "feed.rss": "<rss/>" }));
  assert.ok(
    problems.some((p) => p.startsWith("/feed.rss: расширение «rss» не описано")),
    problems.join("\n"),
  );
});

test("body: broken UTF-8 and mojibake inside a file are caught, ordinary Cyrillic is not", () => {
  assert.deepEqual(decodeUtf8(Buffer.from("Да это Тёма — Wien, café")), { text: "Да это Тёма — Wien, café" });
  assert.equal(decodeUtf8(Buffer.from([0x7b, 0xd0])).error, "не UTF-8");
  const mojibake = Buffer.from(Buffer.from("Сайт", "utf8").toString("latin1"), "utf8"); // what the phone saw: «Ð¡Ð°Ð¹Ñ‚»
  assert.match(decodeUtf8(mojibake).error, /^кракозябры внутри/);
  assert.ok(
    checkDist(fakeDist({ ...SAMPLE, "truth.json": mojibake })).some((p) => p.startsWith("/truth.json: кракозябры")),
  );
});

test("the build is checked after build: charset-check is in postbuild", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.match(pkg.scripts.postbuild, /scripts\/charset-check\.mjs/);
});
