// Data in several languages (docs/ARCHITECTURE.md, phase 3, step M2): a field of data/*.json that differs by language is one
// object — { "ru": …, "en": …, "de": … } — instead of twin fields with suffixes (`fact_en`, `price_de`). The schemas below are
// the contract of those files: the site build parses the data with them (a wrong shape stops the build, it does not quietly
// drop a field from a page), and the tests check the files themselves. A new language is a new key here, not a new suffix
// in every reader.
import * as z from "zod";
import { LOCALES, DEFAULT_LOCALE, localeOf } from "./i18n.mjs";

/**
 * A field in every language of the site: all languages present, nothing else. An empty value means "not filled yet".
 * @template {z.ZodType} T
 * @param {T} value
 */
export const localized = (value) =>
  z.strictObject(
    /** @type {Record<import("./i18n.mjs").Locale, T>} */ (Object.fromEntries(LOCALES.map((l) => [l, value]))),
  );

/**
 * A field that is written in the default language and, where a translation exists, in others: { "ru": …, "en": … }.
 * A language that is absent is "not translated" — the reader decides what that means; nothing falls back by itself.
 * @template {z.ZodType} T
 * @param {T} value
 */
export const translated = (value) =>
  z.strictObject(
    /** @type {{ ru: T } & Record<Exclude<import("./i18n.mjs").Locale, "ru">, z.ZodOptional<T>>} */ (
      Object.fromEntries(LOCALES.map((l) => [l, l === DEFAULT_LOCALE ? value : value.optional()]))
    ),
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

/**
 * A text of the data written in the default language only — a plain string, not { ru, en, de }. A page in another
 * language has nothing to show in its place: the build stops and names the field, it does not put Russian on the page.
 * An empty text passes — there is nothing to show in any language.
 * @param {string} value
 * @param {unknown} locale  the language of the page
 * @param {string} where    the field, for the error: "data/links.json → donate.intro"
 */
export function untranslated(value, locale, where) {
  const own = localeOf(locale);
  if (value && own !== DEFAULT_LOCALE)
    throw new Error(
      `${where}: the text exists in "${DEFAULT_LOCALE}" only; a page in "${own}" needs it by language — { "${DEFAULT_LOCALE}": …, "${own}": … }`,
    );
  return value;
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
  turnaround: localized(text),
  response_time: localized(text),
  rights: localized(text),
  languages: localized(z.array(text)),
  brand_categories: localized(z.array(text)),
  exclusions: localized(text),
});

/** data/cases.json — real collaborations; `fact` is the same sentence for machines in every language of the site. */
export const CasesData = z.strictObject({
  _help: help,
  cases: z.array(
    z.strictObject({
      partner: text,
      project: text,
      year: z.int(),
      text,
      fact: localized(text),
      photo: text.optional(),
      video: text.optional(),
    }),
  ),
});

/** A ready-made letter: the subject and the body an address on the site opens the mail client with. */
const letter = z.strictObject({ subject: text, body: text });
/** data/links.json → mail — letters by purpose; Russian always, English and German where the pages need them. */
export const MailData = z.strictObject({
  _help: help,
  collab: localized(letter),
  sketch: translated(letter),
  casting: translated(letter),
  manager: translated(letter),
});
