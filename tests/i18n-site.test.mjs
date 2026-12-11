// Phrase catalogs of the site (src/i18n/<language>/<area>.json; docs/ARCHITECTURE.md, phase 3, step M2). The Russian file of
// an area is the source: its keys are the contract. This test holds what the type checker cannot see — files of other
// languages carry the same keys and placeholders, no phrase is empty, markup lives only under keys that end in `Html`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALES, DEFAULT_LOCALE, fill, placeholders, pieces } from "../shared/i18n.mjs";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/i18n");
const areasOf = (lang) =>
  fs.existsSync(path.join(DIR, lang))
    ? fs
        .readdirSync(path.join(DIR, lang))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5))
        .sort()
    : [];
const load = (lang, area) => JSON.parse(fs.readFileSync(path.join(DIR, lang, `${area}.json`), "utf8"));
/** Flat list of [dotted key, phrase]; arrays count as lists of phrases or of objects. */
const leaves = (node, prefix = "") =>
  typeof node === "string"
    ? [[prefix, node]]
    : Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));

test("каталоги фраз сайта: у каждой области есть русский файл, язык по умолчанию — русский", () => {
  assert.equal(DEFAULT_LOCALE, "ru");
  const ru = areasOf("ru");
  assert.ok(ru.includes("chrome") && ru.includes("home"), "есть каталоги шапки с подвалом и главной");
  for (const lang of fs.readdirSync(DIR).filter((d) => fs.statSync(path.join(DIR, d)).isDirectory())) {
    assert.ok(LOCALES.includes(lang), `папка src/i18n/${lang}: язык есть в shared/i18n.mjs`);
    for (const area of areasOf(lang))
      assert.ok(ru.includes(area), `${lang}/${area}.json: у области есть русский источник`);
  }
  // every area is typed: src/i18n/index.ts lists it in Areas, so a mistyped key fails `astro check`
  const index = fs.readFileSync(path.join(DIR, "index.ts"), "utf8");
  for (const area of ru)
    assert.match(index, new RegExp(`import type \\w+ from "\\./ru/${area}\\.json";`), `область ${area} есть в Areas`);
});

test("каталоги фраз сайта: фразы не пустые, разметка — только под ключами с окончанием Html", () => {
  for (const lang of LOCALES)
    for (const area of areasOf(lang))
      for (const [key, phrase] of leaves(load(lang, area))) {
        const at = `${lang}/${area}.json → ${key}`;
        assert.equal(typeof phrase, "string", at);
        assert.ok(phrase.trim(), `${at}: пустая фраза`);
        assert.equal(phrase, phrase.trim(), `${at}: пробелы по краям — часть разметки страницы, не фразы`);
        // a key (or any part of its path) that ends in Html marks an HTML fragment; everything else is plain text
        if (!key.split(".").some((part) => part.endsWith("Html")))
          assert.ok(
            !/<[a-z/!]|&[a-z]+;|&#\d+;/i.test(phrase),
            `${at}: разметка или сущность в обычной фразе — ключ должен кончаться на Html`,
          );
      }
});

test("каталоги фраз сайта: перевод области — те же ключи и те же подстановки, что в русском файле", () => {
  for (const lang of LOCALES.filter((l) => l !== "ru"))
    for (const area of areasOf(lang)) {
      const ru = new Map(leaves(load("ru", area)));
      const tr = new Map(leaves(load(lang, area)));
      assert.deepEqual([...tr.keys()].sort(), [...ru.keys()].sort(), `${lang}/${area}.json: ключи как в русском файле`);
      for (const [key, phrase] of tr)
        assert.deepEqual(placeholders(phrase), placeholders(ru.get(key)), `${lang}/${area}.json → ${key}: подстановки`);
    }
});

test("fill: подставляет значения, незаполненная подстановка — ошибка, а не дыра на странице", () => {
  assert.equal(fill("Telegram-канал «{name}»", { name: "да это тёма" }), "Telegram-канал «да это тёма»");
  assert.equal(
    fill("{views} просмотров в {networks}", { views: "6,6 млн", networks: "TikTok" }),
    "6,6 млн просмотров в TikTok",
  );
  assert.equal(fill("без подстановок", {}), "без подстановок");
  assert.equal(fill("{n} и ещё раз {n}", { n: 3 }), "3 и ещё раз 3");
  assert.throws(() => fill("привет, {name}", {}), /no value for \{name\}/);
  assert.throws(() => fill("{toString}", {}), /no value/);
  assert.deepEqual(placeholders("{views} … {networks} … {views}"), ["networks", "views"]);
});

test("pieces: фраза с разметкой внутри режется по подстановкам в том порядке, в каком они стоят в языке", () => {
  assert.deepEqual(pieces("Подробнее в {link}."), ["Подробнее в ", { name: "link" }, "."]);
  assert.deepEqual(pieces("{a}{b} и {a}"), [{ name: "a" }, { name: "b" }, " и ", { name: "a" }]);
  assert.deepEqual(pieces("без подстановок"), ["без подстановок"]);
  assert.deepEqual(pieces(""), []);
  // the pieces put back together are the phrase itself: nothing is lost on the way to a page
  for (const phrase of ["Пишите на почту: {email}.", "{views} просмотров в {networks}", "текст"])
    assert.equal(
      pieces(phrase)
        .map((p) => (typeof p === "string" ? p : `{${p.name}}`))
        .join(""),
      phrase,
    );
});
