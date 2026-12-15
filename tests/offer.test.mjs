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

test("data/offer.json: fields in three languages; only Tyoma's two terms are filled, no price — it is not published", () => {
  const offer = OfferData.parse(offerJson); // schema: every field is { ru, en, de }, no extra keys
  for (const field of FIELDS) {
    assert.deepEqual(Object.keys(offer[field]).sort(), [...LOCALES].sort(), `${field}: all site languages`);
    for (const lang of LOCALES) {
      const v = offer[field][lang];
      if (FILLED[field]) assert.equal(v, FILLED[field][lang], `${field}.${lang}: Tyoma's words of 15.12.2026`);
      else assert.ok(Array.isArray(v) ? v.length === 0 : v === "", `${field}.${lang}: not filled by Tyoma yet — empty`);
    }
  }
  assert.deepEqual(offer.packages, [], "no packages yet");
  assert.ok(
    !Object.keys(offerJson).some((k) => /_(en|de)$/.test(k)),
    "no more twin fields with a language suffix: the language is a key inside the field",
  );
});

test("the per-language field schema: a missing language or an extra key is an error, not a silently lost field", () => {
  const text = localized(z.string());
  assert.ok(text.safeParse({ ru: "а", en: "a", de: "a" }).success);
  assert.ok(!text.safeParse({ ru: "а", en: "a" }).success, "no German");
  assert.ok(!text.safeParse({ ru: "а", en: "a", de: "a", fr: "a" }).success, "a language the site does not have");
  assert.ok(!text.safeParse("а").success, "a string instead of a per-language field");
  assert.ok(!OfferData.safeParse({ ...offerJson, price_from_en: "" }).success, "a twin field with the old suffix");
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
  assert.ok(OfferData.safeParse(filled).success, "a package has the same per-language fields");
  assert.ok(
    !OfferData.safeParse({ ...offerJson, packages: [{ name: "Скетч" }] }).success,
    "a package without languages",
  );
});

test("inLocale: the value in the language; an empty one falls back only where the caller said", () => {
  const f = { ru: "от 500 €", en: "from €500", de: "" };
  assert.equal(inLocale(f, "ru"), "от 500 €");
  assert.equal(inLocale(f, "en"), "from €500");
  assert.equal(inLocale(f, "de"), "", "without a rule empty stays empty");
  assert.equal(inLocale(f, "de", ["en"]), "from €500", "no German — English");
  assert.equal(inLocale({ ...f, de: "ab 500 €" }, "de", ["en"]), "ab 500 €", "its own is filled — its own is taken");
  assert.equal(inLocale({ ru: "", en: " ", de: "" }, "de", ["en"]), "", "spaces are not a value");
  assert.deepEqual(
    inLocale({ ru: ["русский"], en: ["Russian"], de: [] }, "de", ["en"]),
    ["Russian"],
    "lists work the same",
  );
  assert.deepEqual(inLocale({ ru: [], en: [], de: [] }, "de", ["en"]), []);
  assert.equal(inLocale(f, "fr"), "от 500 €", "an unknown language — the default language");
});

test("src/lib/offer.ts: empty is not shown, filled only per language, de falls back to en", () => {
  const src = fs.readFileSync(new URL("../src/lib/offer.ts", import.meta.url), "utf8");
  assert.match(src, /return Object\.keys\(out\)\.length \? out : null/, "no terms — null, not an empty object");
  assert.match(src, /OfferData\.parse\(offerJson\)/, "the data passes the schema at build time");
  assert.match(src, /FALLBACK[^=]*= \{ ru: \[\], en: \[\], de: \["en"\] \}/, "German falls back to English");
  assert.match(src, /inLocale\(field, lang, FALLBACK\[lang\]\)/, "one rule for every field");
  assert.match(src, /phrases\("offer", l\)\.labels/, "term labels come from the catalog, not from code");
  for (const page of ["src/pages/llms.txt.ts", "src/lib/mediakit.ts"])
    assert.match(
      fs.readFileSync(new URL(`../${page}`, import.meta.url), "utf8"),
      /offer(Lines|Of)\(/,
      `${page} reads the terms through offer.ts`,
    );
});

test("the price is not published: price_from is empty, and the visible output (/media-kit.json, llms.txt, «For brands») has neither «€» nor an empty «Budget» line", () => {
  const offer = OfferData.parse(offerJson);
  for (const lang of LOCALES) assert.equal(offer.price_from[lang], "", `price_from.${lang}`);
  const collabs = fs.readFileSync(new URL("../src/pages/collabs.astro", import.meta.url), "utf8");
  assert.match(collabs, /t\.terms\.cta/, "the «send a brief and budget» call is a catalog phrase");
  const ru = JSON.parse(fs.readFileSync(new URL("../src/i18n/ru/collabs.json", import.meta.url), "utf8"));
  assert.match(ru.terms.cta, /бриф и бюджет/);
  assert.ok(!/\d|€/.test(ru.terms.cta), "the call has no amount");
});
