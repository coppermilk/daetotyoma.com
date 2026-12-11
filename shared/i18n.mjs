// Locale is a parameter (docs/ARCHITECTURE.md, phase 3, step M1). This module is the only place that names Intl locales and the
// time zone: whatever formats a number, a date or a plural for a person takes `locale` and goes through here. Phrases are not
// here yet — catalogs arrive with steps M2 and M5; until then the default locale reproduces the previous output byte for byte
// (tests/i18n.test.mjs compares with the former implementations).

/** Site languages → BCP 47 tags for Intl; the sitemap (astro.config.mjs) uses the same map. */
export const INTL_LOCALES = Object.freeze({ ru: "ru-RU", en: "en-US", de: "de-AT" });
/** @typedef {keyof typeof INTL_LOCALES} Locale */
export const LOCALES = Object.freeze(/** @type {Locale[]} */ (Object.keys(INTL_LOCALES)));
/** The language of the pages without a prefix; typed as itself, so "every language but the default" can be told in types. */
export const DEFAULT_LOCALE = /** @type {const} */ ("ru");
/** The time zone is a setting of its own, not a part of the language. */
export const TIME_ZONE = "Europe/Vienna";

/**
 * Any value → a known locale. Unknown values fall back to the default, so `list.map(fmtStat)` (the index lands in `locale`) is safe.
 * @param {unknown} [locale]
 * @returns {Locale}
 */
export const localeOf = (locale) =>
  typeof locale === "string" && Object.hasOwn(INTL_LOCALES, locale) ? /** @type {Locale} */ (locale) : DEFAULT_LOCALE;
/** @param {unknown} [locale] */
export const intlLocale = (locale) => INTL_LOCALES[localeOf(locale)];
/** The language of a page for Open Graph: "ru_RU", "en_US", "de_AT". @param {unknown} [locale] */
export const ogLocale = (locale) => intlLocale(locale).replace("-", "_");
/**
 * The name of a language in that language itself: "English", "Deutsch" — for a link to the pages in it.
 * @param {unknown} locale
 * @returns {string}
 */
export const languageName = (locale) =>
  new Intl.DisplayNames([intlLocale(locale)], { type: "language" }).of(localeOf(locale)) ?? localeOf(locale);

const cache = new Map();
/** @template T @param {string} key @param {() => T} make @returns {T} */
const memo = (key, make) => {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key);
};

/**
 * @param {unknown} [locale]
 * @param {Intl.NumberFormatOptions} [opts]
 * @returns {Intl.NumberFormat}
 */
export const numberFormat = (locale, opts) =>
  memo(
    `n|${localeOf(locale)}|${opts ? JSON.stringify(opts) : ""}`,
    () => new Intl.NumberFormat(intlLocale(locale), opts),
  );
/**
 * Dates: the caller names the time zone in `opts` (TIME_ZONE for "Vienna time"); without it Intl uses the zone of the machine.
 * @param {Intl.DateTimeFormatOptions} [opts]
 * @param {unknown} [locale]
 * @returns {Intl.DateTimeFormat}
 */
export const dateFormat = (opts, locale) =>
  memo(
    `d|${localeOf(locale)}|${opts ? JSON.stringify(opts) : ""}`,
    () => new Intl.DateTimeFormat(intlLocale(locale), opts),
  );
/**
 * A calendar day in words, the way the pages write it — the Russian form goes without the trailing "г.":
 * "5 ноября 2026" · "November 5, 2026" · "5. November 2026".
 * @param {Date} date
 * @param {unknown} [locale]
 * @param {string} [timeZone] whose calendar day it is; TIME_ZONE unless the caller names another
 */
export const fmtDay = (date, locale, timeZone = TIME_ZONE) =>
  withoutYearMark(dateFormat({ day: "numeric", month: "long", year: "numeric", timeZone }, locale).format(date));
/**
 * The calendar day of a moment in numbers: { year: 2026, month: 11, day: 5 } — for a pattern of a catalog or an ISO day.
 * @param {Date} date
 * @param {string} [timeZone] whose calendar day it is; TIME_ZONE unless the caller names another
 * @returns {{ year: number, month: number, day: number }}
 */
export const dayParts = (date, timeZone = TIME_ZONE) => {
  const parts = dateFormat({ year: "numeric", month: "numeric", day: "numeric", timeZone }, "en").formatToParts(date);
  /** @param {string} type */
  const n = (type) => Number(parts.find((p) => p.type === type)?.value);
  return { year: n("year"), month: n("month"), day: n("day") };
};
/** The same day as "2026-11-05". @param {Date} date @param {string} [timeZone] */
export const isoDay = (date, timeZone = TIME_ZONE) => {
  const { year, month, day } = dayParts(date, timeZone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};
/**
 * A month with its year: "ноябрь 2026" · "November 2026".
 * @param {Date} date
 * @param {unknown} [locale]
 * @param {string} [timeZone]
 */
export const fmtMonthYear = (date, locale, timeZone = TIME_ZONE) =>
  withoutYearMark(dateFormat({ month: "long", year: "numeric", timeZone }, locale).format(date));
/** Intl ends a Russian date with " г."; the approved pages do not. @param {string} s */
const withoutYearMark = (s) => s.replace(/\s*г\.$/, "");
/**
 * Names in a row with the language's own "and": "TikTok, YouTube и Instagram" · "TikTok und YouTube".
 * @param {readonly string[]} items
 * @param {unknown} [locale]
 * @returns {string}
 */
export const fmtList = (items, locale) =>
  memo(
    `l|${localeOf(locale)}`,
    () => new Intl.ListFormat(intlLocale(locale), { style: "long", type: "conjunction" }),
  ).format(items);
/** 1234567 → "1 234 567" (ru), "1,234,567" (en). @param {number} n @param {unknown} [locale] */
export const fmtNumber = (n, locale) => numberFormat(locale).format(n);

/** @param {unknown} [locale] @returns {string} */
const decimalMark = (locale) =>
  memo(
    `m|${localeOf(locale)}`,
    () =>
      numberFormat(locale)
        .formatToParts(1.5)
        .find((p) => p.type === "decimal")?.value ?? ".",
  );
/** One decimal, honest rounding, no trailing zero: 6.58 → "6,6", 6.02 → "6". @param {number} x @param {unknown} [locale] */
const oneDecimal = (x, locale) => {
  const s = (Math.round(x * 10) / 10).toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s.replace(".", decimalMark(locale));
};

// Short units of audience numbers. Intl's compact notation is not used on purpose: it writes thousands differently from the
// approved pages ("31.000" in German instead of "31 Tsd.") and truncates where the pages round.
/** @type {Record<Locale, { million: string, thousand: string }>} */
const STAT_UNITS = {
  ru: { million: " млн", thousand: " тыс." },
  en: { million: "M", thousand: "K" },
  de: { million: " Mio.", thousand: " Tsd." },
};
const missing = (/** @type {unknown} */ n) => n == null || Number.isNaN(+n);

/**
 * Audience numbers: 6 580 465 → "6,6 млн" · "6.6M" · "6,6 Mio."; 30 750 → "31 тыс." · "31K" · "31 Tsd."; 940 → "940".
 * @param {unknown} n
 * @param {unknown} [locale]
 */
export function fmtStat(n, locale) {
  if (missing(n)) return "—";
  const x = +(/** @type {number} */ (n));
  const u = STAT_UNITS[localeOf(locale)];
  if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000, locale)}${u.million}`;
  if (x >= 1_000) return `${Math.round(x / 1000)}${u.thousand}`;
  return String(Math.round(x));
}
/**
 * Views under a video, one decimal for thousands too: 537 600 → "537,6 тыс.", 66 000 → "66 тыс.", 1 200 000 → "1,2 млн".
 * @param {unknown} n
 * @param {unknown} [locale]
 */
export function fmtViews(n, locale) {
  if (missing(n)) return "—";
  const x = +(/** @type {number} */ (n));
  const u = STAT_UNITS[localeOf(locale)];
  if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000, locale)}${u.million}`;
  if (x >= 1_000) return `${oneDecimal(x / 1_000, locale)}${u.thousand}`;
  return String(Math.round(x));
}
/**
 * A percentage that is already in percent, one decimal: 12.6 → "12,6%" · "12.6%".
 * @param {unknown} p
 * @param {unknown} [locale]
 */
export const fmtPercent = (p, locale) =>
  missing(p) ? "—" : `${String(Math.round(+(/** @type {number} */ (p)) * 10) / 10).replace(".", decimalMark(locale))}%`;

/** @typedef {Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }} PluralForms */
/**
 * The word for a count by the language's own rules (Intl.PluralRules), without the number.
 * `forms` — `{ one, few, many, other }`, or an array for short: `[one, few, many]` (Russian) or `[one, other]` (English, German).
 * The sign is ignored: −2 takes the form of 2.
 * @param {unknown} n
 * @param {PluralForms | readonly string[]} forms
 * @param {unknown} [locale]
 * @returns {string}
 */
export function pluralForm(n, forms, locale) {
  /** @type {PluralForms} */
  const f = Array.isArray(forms)
    ? forms.length > 2
      ? { one: forms[0], few: forms[1], many: forms[2], other: forms[2] }
      : { one: forms[0], other: forms[1] ?? forms[0] }
    : /** @type {PluralForms} */ (forms);
  const rules = memo(`p|${localeOf(locale)}`, () => new Intl.PluralRules(intlLocale(locale)));
  return f[rules.select(Math.abs(+(/** @type {number} */ (n))) || 0)] ?? f.other;
}
/**
 * A count with its word: 1 ролик, 2 ролика, 5 роликов, 21 ролик (the count is rounded and shown without a sign).
 * @param {unknown} n
 * @param {PluralForms | readonly string[]} forms
 * @param {unknown} [locale]
 */
export function plural(n, forms, locale) {
  const x = Math.abs(Math.round(+(/** @type {number} */ (n))));
  return `${x} ${pluralForm(x, forms, locale)}`;
}

/**
 * A count inside its phrase — the catalog form of a plural: one phrase per form of the language, the number is `{n}`.
 * counted(3, { one: "{n} ролик", few: "{n} ролика", many: "{n} роликов", other: "{n} ролика" }) → "3 ролика".
 * The count is rounded and shown without a sign, as in `plural`.
 * @param {unknown} n
 * @param {PluralForms} forms
 * @param {unknown} [locale]
 */
export function counted(n, forms, locale) {
  const x = Math.abs(Math.round(+(/** @type {number} */ (n))));
  return fill(pluralForm(x, forms, locale), { n: x });
}

/**
 * Put values into a phrase of a catalog: fill("Telegram-канал «{name}»", { name }). A placeholder without a value is an error,
 * not an empty spot on a page.
 * @param {string} phrase
 * @param {Record<string, string | number>} values
 */
export function fill(phrase, values) {
  return phrase.replace(/\{(\w+)\}/g, (_, /** @type {string} */ key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`i18n: no value for {${key}} in "${phrase}"`);
    return String(values[key]);
  });
}
/**
 * A phrase cut at its placeholders, in the order the language puts them: pieces("Подробнее в {link}.") →
 * ["Подробнее в ", { name: "link" }, "."]. For phrases with page markup inside (src/components/Phrase.astro): the text stays
 * one sentence for a translator, the page supplies the element for each placeholder.
 * @param {string} phrase
 * @returns {(string | { name: string })[]}
 */
export function pieces(phrase) {
  /** @type {(string | { name: string })[]} */
  const out = [];
  let at = 0;
  for (const m of phrase.matchAll(/\{(\w+)\}/g)) {
    if (m.index > at) out.push(phrase.slice(at, m.index));
    out.push({ name: m[1] });
    at = m.index + m[0].length;
  }
  if (at < phrase.length) out.push(phrase.slice(at));
  return out;
}
/** Placeholders of a phrase, sorted: "{views} … {networks}" → ["networks", "views"]. @param {string} phrase */
export const placeholders = (phrase) => [...new Set([...phrase.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
