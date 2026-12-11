// Готовые письма (data/links.json → mail): у каждого — тема и бриф; блок «In English» на «Коллаборациях» открывает английское (№128).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const links = JSON.parse(readFileSync(new URL("../data/links.json", import.meta.url), "utf8"));

test("mail: у каждого готового письма есть тема и тело", () => {
  for (const [kind, preset] of Object.entries(links.mail)) {
    if (kind.startsWith("_")) continue;
    assert.ok(preset.subject?.trim(), `${kind}: тема`);
    assert.ok(preset.body?.trim(), `${kind}: тело`);
  }
});

test("mail.collab_en: английская тема и бриф без кириллицы", () => {
  const en = links.mail.collab_en;
  assert.ok(en, "нет mail.collab_en");
  assert.doesNotMatch(en.subject + en.body, /[а-яё]/i);
});

test("«In English» на «Коллаборациях» ведёт на английское письмо", () => {
  const page = readFileSync(new URL("../src/pages/collabs.astro", import.meta.url), "utf8");
  const block = page.slice(
    page.indexOf('title="In English"'),
    page.indexOf("</section>", page.indexOf('title="In English"')),
  );
  assert.match(block, /href=\{emailEn\}/);
});

test("mail.collab_de: немецкая тема и бриф без кириллицы, с вопросом «откуда узнали»", () => {
  const de = links.mail.collab_de;
  assert.ok(de, "нет mail.collab_de");
  assert.doesNotMatch(de.subject + de.body, /[а-яё]/i);
  assert.match(de.body, /aufmerksam wurden/);
});

test("«откуда узнали»: строка есть в каждом готовом письме (план «как ИИ найдёт Тёму», п. 4)", () => {
  for (const [kind, preset] of Object.entries(links.mail)) {
    if (kind.startsWith("_")) continue;
    assert.match(preset.body, /Откуда узнали о Тёме|How you found Tyoma|Wie wir auf Tyoma aufmerksam wurden/, kind);
  }
});
