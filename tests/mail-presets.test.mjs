// Ready-made emails (data/links.json → mail): each has a subject and a brief; emails are per language ({ ru, en, de }, schema —
// shared/localized.mjs); the In English block on Collaborations opens the English one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES } from "../shared/i18n.mjs";
import { MailData } from "../shared/localized.mjs";

const links = JSON.parse(readFileSync(new URL("../data/links.json", import.meta.url), "utf8"));
const mail = MailData.parse(links.mail); // schema: every email has Russian, no extra keys or languages
/** All emails: [purpose, language, email]. */
const letters = Object.entries(mail)
  .filter(([kind]) => !kind.startsWith("_"))
  .flatMap(([kind, byLang]) => Object.entries(byLang).map(([lang, letter]) => [kind, lang, letter]));

test("mail: у каждого готового письма есть тема и тело", () => {
  assert.deepEqual(
    Object.keys(mail).filter((k) => !k.startsWith("_")),
    ["collab", "sketch", "casting", "manager"],
  );
  for (const [kind, lang, letter] of letters) {
    assert.ok(LOCALES.includes(lang), `${kind}.${lang}: язык сайта`);
    assert.ok(letter.subject.trim(), `${kind}.${lang}: тема`);
    assert.ok(letter.body.trim(), `${kind}.${lang}: тело`);
  }
  assert.ok(
    !Object.keys(links.mail).some((k) => /_(en|de)$/.test(k)),
    "писем-близнецов с суффиксом языка больше нет: язык — ключ внутри письма",
  );
});

test("письма по языкам: схема ловит письмо без русского и язык, которого нет на сайте", () => {
  const letter = { subject: "тема", body: "тело" };
  assert.ok(!MailData.safeParse({ ...links.mail, sketch: { en: letter } }).success, "письмо без русского");
  assert.ok(!MailData.safeParse({ ...links.mail, sketch: { ru: letter, fr: letter } }).success, "язык не с сайта");
  assert.ok(!MailData.safeParse({ ...links.mail, collab: { ru: letter } }).success, "collab — на всех языках");
  assert.ok(!MailData.safeParse({ ...links.mail, collab_en: letter }).success, "письмо-близнец со старым суффиксом");
  assert.ok(MailData.safeParse({ ...links.mail, sketch: { ru: letter, en: letter } }).success, "перевод — по желанию");
});

test("mail.collab.en: английская тема и бриф без кириллицы", () => {
  const en = mail.collab.en;
  assert.doesNotMatch(en.subject + en.body, /[а-яё]/i);
});

test("«In English» на «Коллаборациях» ведёт на английское письмо", () => {
  const page = readFileSync(new URL("../src/pages/collabs.astro", import.meta.url), "utf8");
  // the block is written in English on the page of any language: its phrases are t.english.*, its letter is the English one
  assert.match(page, /const ENGLISH = 'en';/);
  const block = page.slice(
    page.indexOf("title={t.english.title}"),
    page.indexOf("</section>", page.indexOf("title={t.english.title}")),
  );
  assert.match(block, /href=\{emailIn\(ENGLISH\)\}/);
  assert.doesNotMatch(block, /\blocale\b/, "числа, перечисление и письмо блока — английские, а не на языке страницы");
  const data = readFileSync(new URL("../src/lib/data.ts", import.meta.url), "utf8");
  assert.match(
    data,
    /emailIn = \(lang: Locale\) => \(email\.filled \? mailto\(links\.email, "collab", lang\) : email\.href\)/,
  );
  assert.match(data, /emailEn = emailIn\("en"\)/);
});

test("/en/ и /de/: письмо — на языке страницы", () => {
  const page = readFileSync(new URL("../src/components/ForeignPage.astro", import.meta.url), "utf8");
  assert.match(page, /const mail = emailIn\(locale\);/);
  assert.equal(page.match(/href=\{mail\}/g)?.length, 2, "кнопка «написать» и адрес в контактах");
});

test("mail.collab.de: немецкая тема и бриф без кириллицы, с вопросом «откуда узнали»", () => {
  const de = mail.collab.de;
  assert.doesNotMatch(de.subject + de.body, /[а-яё]/i);
  assert.match(de.body, /aufmerksam wurden/);
});

test("«откуда узнали»: строка есть в каждом готовом письме (план «как ИИ найдёт Тёму», п. 4)", () => {
  for (const [kind, lang, letter] of letters)
    assert.match(
      letter.body,
      /Откуда узнали о Тёме|How you found Tyoma|Wie wir auf Tyoma aufmerksam wurden/,
      `${kind}.${lang}`,
    );
});
