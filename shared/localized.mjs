// Data in several languages (docs/ARCHITECTURE.md, phase 3, step M2): a field of data/*.json that differs by language is one
// object — { "ru": …, "en": …, "de": … } — instead of twin fields with suffixes (`fact_en`, `price_de`). The schemas below are
// the contract of those files: the site build parses the data with them (a wrong shape stops the build, it does not quietly
// drop a field from a page), and the tests check the files themselves. A new language is a new key here, not a new suffix
// in every reader.
import * as z from "zod";
import { LOCALES, localeOf } from "./i18n.mjs";

/**
 * A field in every language of the site: all languages present, nothing else. An empty value means "not filled yet".
 * @template {z.ZodType} T
 * @param {T} value
 */
export const localized = (value) =>
  z.strictObject(
    /** @type {Record<import("./i18n.mjs").Locale, T>} */ (Object.fromEntries(LOCALES.map((l) => [l, value]))),
  );

/** @param {unknown} v */
const filled = (v) => (Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim() !== "" : v != null);
/**
 * The value of a field in a language. `fallback` names the languages to look at when the field is empty in that language —
 * a rule the caller states out loud (the offer: German falls back to English); without it an empty field stays empty.
 * @template T
 * @param {Record<import("./i18n.mjs").Locale, T>} field
 * @param {unknown} [locale]
 * @param {readonly import("./i18n.mjs").Locale[]} [fallback]
 * @returns {T}
 */
export function inLocale(field, locale, fallback = []) {
  const own = localeOf(locale);
  for (const l of [own, ...fallback]) if (filled(field[l])) return field[l];
  return field[own];
}

const text = z.string();
/** A hint for the person who fills the file in; not data. */
const help = z.string().optional();

/** data/offer.json — terms of collaboration; everything is empty until Tyoma fills it in. */
export const OfferData = z.strictObject({
  _help: help,
  price_from: localized(text),
  packages: z.array(z.strictObject({ name: localized(text), text: localized(text), price: localized(text) })),
  packages_help: help,
  availability: localized(text),
  response_time: localized(text),
  rights: localized(text),
  languages: localized(z.array(text)),
  brand_categories: localized(z.array(text)),
  exclusions: localized(text),
});
