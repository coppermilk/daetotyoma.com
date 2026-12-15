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

test("mail: every ready letter has a subject and a body", () => {
  assert.deepEqual(
    Object.keys(mail).filter((k) => !k.startsWith("_")),
    ["collab", "sketch", "casting", "manager"],
  );
  for (const [kind, lang, letter] of letters) {
    assert.ok(LOCALES.includes(lang), `${kind}.${lang}: a site language`);
    assert.ok(letter.subject.trim(), `${kind}.${lang}: subject`);
    assert.ok(letter.body.trim(), `${kind}.${lang}: body`);
  }
  assert.ok(
    !Object.keys(links.mail).some((k) => /_(en|de)$/.test(k)),
    "no more twin letters with a language suffix: the language is a key inside the letter",
  );
});

test("letters by language: the schema catches a letter without Russian and a language the site does not have", () => {
  const letter = { subject: "тема", body: "тело" };
  assert.ok(!MailData.safeParse({ ...links.mail, sketch: { en: letter } }).success, "a letter without Russian");
  assert.ok(
    !MailData.safeParse({ ...links.mail, sketch: { ru: letter, fr: letter } }).success,
    "a language not from the site",
  );
  assert.ok(!MailData.safeParse({ ...links.mail, collab: { ru: letter } }).success, "collab is in every language");
  assert.ok(!MailData.safeParse({ ...links.mail, collab_en: letter }).success, "a twin letter with the old suffix");
  assert.ok(
    MailData.safeParse({ ...links.mail, sketch: { ru: letter, en: letter } }).success,
    "a translation is optional",
  );
});

test("mail.collab.en: an English subject and brief without Cyrillic", () => {
  const en = mail.collab.en;
  assert.doesNotMatch(en.subject + en.body, /[а-яё]/i);
});

test("«In English» on «Collabs» leads to the English letter", () => {
  const page = readFileSync(new URL("../src/pages/collabs.astro", import.meta.url), "utf8");
  // the block is written in English on the page of any language: its phrases are t.english.*, its letter is the English one
  assert.match(page, /const ENGLISH = 'en';/);
  const block = page.slice(
    page.indexOf("title={t.english.title}"),
    page.indexOf("</section>", page.indexOf("title={t.english.title}")),
  );
  assert.match(block, /href=\{emailIn\(ENGLISH\)\}/);
  assert.doesNotMatch(
    block,
    /\blocale\b/,
    "the block's numbers, list and letter are English, not in the page's language",
  );
  const data = readFileSync(new URL("../src/lib/data.ts", import.meta.url), "utf8");
  assert.match(
    data,
    /emailIn = \(lang: Locale\) => \(email\.filled \? mailto\(links\.email, "collab", lang\) : email\.href\)/,
  );
  assert.match(data, /emailEn = emailIn\("en"\)/);
});

test("/en/ and /de/: the letter is in the page's language", () => {
  const page = readFileSync(new URL("../src/components/ForeignPage.astro", import.meta.url), "utf8");
  assert.match(page, /const mail = emailIn\(locale\);/);
  assert.equal(page.match(/href=\{mail\}/g)?.length, 2, "the «write» button and the address in contacts");
});

test("mail.collab.de: a German subject and brief without Cyrillic, with the «how you found us» question", () => {
  const de = mail.collab.de;
  assert.doesNotMatch(de.subject + de.body, /[а-яё]/i);
  assert.match(de.body, /aufmerksam wurden/);
});

test("«how you found us»: the line is in every ready letter (plan «how AI finds Tyoma», item 4)", () => {
  for (const [kind, lang, letter] of letters)
    assert.match(
      letter.body,
      /Откуда узнали о Тёме|How you found Tyoma|Wie wir auf Tyoma aufmerksam wurden/,
      `${kind}.${lang}`,
    );
});
