// Кодировка ответов (docs/DEPLOY.md, «Кодировка ответов»): одно правило в public/_headers по расширениям текстовых типов и проверка
// сборки scripts/charset-check.mjs. Здесь — сама проверка на маленьких dist во временной папке и правило в настоящем public/_headers.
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

/** dist во временной папке: { путь: содержимое }; _headers по умолчанию — настоящий public/_headers. */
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

test("шаблон пути как у Pages: «*» в середине и в конце, «:имя» — один сегмент", () => {
  assert.ok(patternRe("/*.json").test("/media-kit.json"));
  assert.ok(patternRe("/*.json").test("/admin/data.json"));
  assert.ok(!patternRe("/*.json").test("/media-kit.json5"));
  assert.ok(patternRe("/_astro/*").test("/_astro/a.css"));
  assert.ok(patternRe("/a/:x/b").test("/a/1/b") && !patternRe("/a/:x/b").test("/a/1/2/b"));
});

test("public/_headers: у каждого текстового типа ровно одно Content-Type с charset=utf-8", () => {
  const rules = parseHeaders(HEADERS);
  for (const ext of Object.keys(TEXT_TYPES))
    assert.deepEqual(headerValues(rules, `/feed.${ext}`, "content-type"), [contentTypeOf(ext)], ext);
  // восемь адресов, которые 27.11.2026 отдавались без charset (№247)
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

test("сборка с правилом — ни одной проблемы", () => {
  assert.deepEqual(checkDist(fakeDist(SAMPLE)), []);
});

test("без правила сборка красная: и само правило, и каждый текстовый файл", () => {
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
    "двоичные и HTML правило не требуют",
  );
});

test("второй Content-Type на тот же путь — ошибка: Pages склеит значения через запятую", () => {
  const problems = checkDist(fakeDist(SAMPLE, `${HEADERS}\n/media-kit.json\n  Content-Type: application/json\n`));
  assert.ok(
    problems.some((p) => p.startsWith("/media-kit.json: Content-Type из _headers")),
    problems.join("\n"),
  );
});

test("новое расширение без класса — ошибка, а не тихий пропуск", () => {
  const problems = checkDist(fakeDist({ ...SAMPLE, "feed.rss": "<rss/>" }));
  assert.ok(
    problems.some((p) => p.startsWith("/feed.rss: расширение «rss» не описано")),
    problems.join("\n"),
  );
});

test("тело: битый UTF-8 и кракозябры внутри файла ловятся, обычная кириллица — нет", () => {
  assert.deepEqual(decodeUtf8(Buffer.from("Да это Тёма — Wien, café")), { text: "Да это Тёма — Wien, café" });
  assert.equal(decodeUtf8(Buffer.from([0x7b, 0xd0])).error, "не UTF-8");
  const mojibake = Buffer.from(Buffer.from("Сайт", "utf8").toString("latin1"), "utf8"); // то, что видел телефон: «Ð¡Ð°Ð¹Ñ‚»
  assert.match(decodeUtf8(mojibake).error, /^кракозябры внутри/);
  assert.ok(
    checkDist(fakeDist({ ...SAMPLE, "truth.json": mojibake })).some((p) => p.startsWith("/truth.json: кракозябры")),
  );
});

test("сборка проверяется после build: charset-check стоит в postbuild", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.match(pkg.scripts.postbuild, /scripts\/charset-check\.mjs/);
});
