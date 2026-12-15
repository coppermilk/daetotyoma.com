// Collaboration terms (data/offer.json → src/lib/offer.ts): until Tyoma fills anything in, nothing shows anywhere; what is filled
// goes out in three languages, and when German is missing the English is taken. Fields are per language ({ ru, en, de }), schema —
// shared/localized.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { LOCALES } from "../shared/i18n.mjs";
import { OfferData, inLocale, localized } from "../shared/localized.mjs";
import * as z from "zod";

const offerJson = JSON.parse(fs.readFileSync(new URL("../data/offer.json", import.meta.url), "utf8"));
const FIELDS = [
  "price_from",
  "availability",
  "turnaround",
  "response_time",
  "rights",
  "languages",
  "brand_categories",
  "exclusions",
];
// Filled in by Tyoma: the time from brief to release and the reply time; he chose not to publish a price.
const FILLED = {
  turnaround: { ru: "от 7 дней", en: "from 7 days", de: "ab 7 Tagen" },
  response_time: { ru: "в течение 7 дней", en: "within 7 days", de: "innerhalb von 7 Tagen" },
};

test("data/offer.json: поля на трёх языках; заполнены только два срока Тёмы, цены нет — её не публикуем", () => {
  const offer = OfferData.parse(offerJson); // schema: every field is { ru, en, de }, no extra keys
  for (const field of FIELDS) {
    assert.deepEqual(Object.keys(offer[field]).sort(), [...LOCALES].sort(), `${field}: все языки сайта`);
    for (const lang of LOCALES) {
      const v = offer[field][lang];
      if (FILLED[field]) assert.equal(v, FILLED[field][lang], `${field}.${lang}: слова Тёмы 15.12.2026`);
      else assert.ok(Array.isArray(v) ? v.length === 0 : v === "", `${field}.${lang}: пока не заполнено Тёмой — пусто`);
    }
  }
  assert.deepEqual(offer.packages, [], "пакетов пока нет");
  assert.ok(
    !Object.keys(offerJson).some((k) => /_(en|de)$/.test(k)),
    "полей-близнецов с суффиксом языка больше нет: язык — ключ внутри поля",
  );
});

test("схема полей по языкам: нет языка или лишний ключ — ошибка, а не тихо пропавшее поле", () => {
  const text = localized(z.string());
  assert.ok(text.safeParse({ ru: "а", en: "a", de: "a" }).success);
  assert.ok(!text.safeParse({ ru: "а", en: "a" }).success, "нет немецкого");
  assert.ok(!text.safeParse({ ru: "а", en: "a", de: "a", fr: "a" }).success, "язык, которого нет на сайте");
  assert.ok(!text.safeParse("а").success, "строка вместо поля по языкам");
  assert.ok(!OfferData.safeParse({ ...offerJson, price_from_en: "" }).success, "поле-близнец со старым суффиксом");
  const filled = {
    ...offerJson,
    packages: [
      {
        name: { ru: "Скетч", en: "Sketch", de: "" },
        text: { ru: "", en: "", de: "" },
        price: { ru: "", en: "", de: "" },
      },
    ],
  };
  assert.ok(OfferData.safeParse(filled).success, "пакет — те же поля по языкам");
  assert.ok(!OfferData.safeParse({ ...offerJson, packages: [{ name: "Скетч" }] }).success, "пакет без языков");
});

test("inLocale: значение на языке; пустое падает только туда, куда сказал вызывающий", () => {
  const f = { ru: "от 500 €", en: "from €500", de: "" };
  assert.equal(inLocale(f, "ru"), "от 500 €");
  assert.equal(inLocale(f, "en"), "from €500");
  assert.equal(inLocale(f, "de"), "", "без правила пустое остаётся пустым");
  assert.equal(inLocale(f, "de", ["en"]), "from €500", "немецкого нет — английское");
  assert.equal(inLocale({ ...f, de: "ab 500 €" }, "de", ["en"]), "ab 500 €", "своё заполнено — берётся своё");
  assert.equal(inLocale({ ru: "", en: " ", de: "" }, "de", ["en"]), "", "пробелы — не значение");
  assert.deepEqual(
    inLocale({ ru: ["русский"], en: ["Russian"], de: [] }, "de", ["en"]),
    ["Russian"],
    "списки — так же",
  );
  assert.deepEqual(inLocale({ ru: [], en: [], de: [] }, "de", ["en"]), []);
  assert.equal(inLocale(f, "fr"), "от 500 €", "незнакомый язык — язык по умолчанию");
});

test("src/lib/offer.ts: пустое не выводится, заполненное — только по языкам, de падает на en", () => {
  const src = fs.readFileSync(new URL("../src/lib/offer.ts", import.meta.url), "utf8");
  assert.match(src, /return Object\.keys\(out\)\.length \? out : null/, "нет условий — null, а не пустой объект");
  assert.match(src, /OfferData\.parse\(offerJson\)/, "данные проходят схему при сборке");
  assert.match(src, /FALLBACK[^=]*= \{ ru: \[\], en: \[\], de: \["en"\] \}/, "немецкий падает на английский");
  assert.match(src, /inLocale\(field, lang, FALLBACK\[lang\]\)/, "по каждому полю — одно правило");
  assert.match(src, /phrases\("offer", l\)\.labels/, "подписи условий — из каталога, не из кода");
  for (const page of ["src/pages/llms.txt.ts", "src/lib/mediakit.ts"])
    assert.match(
      fs.readFileSync(new URL(`../${page}`, import.meta.url), "utf8"),
      /offer(Lines|Of)\(/,
      `${page} читает условия через offer.ts`,
    );
});

test("цену не публикуем: price_from пуст, а в видимом выводе (/media-kit.json, llms.txt, «Брендам») нет ни «€», ни пустой строки «Бюджет»", () => {
  const offer = OfferData.parse(offerJson);
  for (const lang of LOCALES) assert.equal(offer.price_from[lang], "", `price_from.${lang}`);
  const collabs = fs.readFileSync(new URL("../src/pages/collabs.astro", import.meta.url), "utf8");
  assert.match(collabs, /t\.terms\.cta/, "призыв «пришлите бриф и бюджет» — фраза каталога");
  const ru = JSON.parse(fs.readFileSync(new URL("../src/i18n/ru/collabs.json", import.meta.url), "utf8"));
  assert.match(ru.terms.cta, /бриф и бюджет/);
  assert.ok(!/\d|€/.test(ru.terms.cta), "в призыве нет суммы");
});
