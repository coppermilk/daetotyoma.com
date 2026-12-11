// Каждая ссылка mailto: на страницах с адресом — внутри <EmailOff>: иначе Cloudflare Email Obfuscation превращает её в
// /cdn-cgi/l/email-protection, и без JS кнопка ведёт не в письмо (#224, #293). Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// «Написать мне» теперь ведёт к форме брифа (BRIEF_HREF), письмо — вторая ссылка в Cta и адрес на «Контактах», в подвале и в справке In English
const FILES = [
  "src/pages/collabs.astro",
  "src/pages/contact.astro",
  "src/components/Footer.astro",
  "src/components/Cta.astro",
  "src/pages/media-kit.astro",
  "src/components/ForeignPage.astro",
  "src/pages/privacy.astro",
  "src/pages/terms.astro",
  "src/pages/impressum.astro",
  "src/components/BriefForm.astro",
];
// the letter of a page goes in the language of the page: emailIn(locale) on the Russian templates, emailIn(lang) in the brief form
const LINK = /href=\{(email\.href|emailIn\((?:locale|lang)\)|emailEn|write|mail)\}/g;

for (const file of FILES) {
  test(`${file}: все ссылки на почту внутри <EmailOff>`, () => {
    const src = readFileSync(file, "utf8");
    const found = [...src.matchAll(LINK)];
    assert.ok(found.length > 0, "ссылок на почту не найдено — проверьте шаблон теста");
    for (const m of found) {
      const before = src.slice(0, m.index);
      const open = before.split("<EmailOff>").length - before.split("</EmailOff>").length;
      const line = before.split("\n").length;
      assert.ok(open > 0, `${file}:${line} — ${m[0]} вне <EmailOff>`);
    }
  });
}

// «Актёрство»: адреса агента, менеджера и Тёмы собираются функциями, а не email.href
test("src/pages/acting.astro: все ссылки на почту внутри <EmailOff>", () => {
  const src = readFileSync("src/pages/acting.astro", "utf8");
  const rows = src.split("\n").filter((l) => l.includes('class="rep"'));
  assert.equal(rows.length, 3);
  for (const row of rows) assert.match(row, /<EmailOff><a .*<\/a><\/EmailOff>/, row);
});
