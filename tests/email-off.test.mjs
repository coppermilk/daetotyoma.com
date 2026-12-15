// Every mailto: link on pages with an address is inside <EmailOff>: otherwise Cloudflare Email Obfuscation turns it into
// /cdn-cgi/l/email-protection, and without JS the button does not open an email. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// «Написать мне» now leads to the brief form (BRIEF_HREF), email is the second link in Cta and the address on Contacts, in the footer and in the In English note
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

// Acting: the addresses of the agent, the manager and Tyoma are built by functions, not email.href
test("src/pages/acting.astro: все ссылки на почту внутри <EmailOff>", () => {
  const src = readFileSync("src/pages/acting.astro", "utf8");
  const rows = src.split("\n").filter((l) => l.includes('class="rep"'));
  assert.equal(rows.length, 3);
  for (const row of rows) assert.match(row, /<EmailOff><a .*<\/a><\/EmailOff>/, row);
});
