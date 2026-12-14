// Phrases of the admin's client scripts (docs/ARCHITECTURE.md, phase 3, step M5). The scripts in public/admin/ cannot import a
// catalog, and the CSP lets in scripts only as files of this site, so the catalogs of the client come as a file of their own:
// /admin/phrases.<language>.js. It holds the phrases of every area whose name starts with "client"
// (shared/phrases/<language>/admin/client*.mjs) and the function self.phrase(key, params) that reads them the way t() does on
// the server: placeholders {name}, the forms of a plural chosen by `n` and the count written with the separators of the
// language. Every admin page loads the file before the shell script; the address carries the version of the file, so it is
// cached for good and a deploy that changes a phrase changes the address. The pseudo-locale gets its phrases already
// transliterated and numbers in English, as on the server.
import { ADMIN, adminLocales } from "../../shared/phrases/admin.mjs";
import { PSEUDO, PSEUDO_INTL, pseudo } from "../../shared/pseudo.mjs";
import { DEFAULT_LOCALE, intlLocale } from "../../shared/i18n.mjs";

/** Whether an area of the catalog goes to the client scripts. @param {string} area */
export const isClientArea = (area) => /^client(?:[A-Z]|$)/.test(area);

/**
 * The phrases of the client in a language: { "clientArea.key": phrase }.
 * @param {string} locale
 */
export function clientPhrases(locale) {
  const qps = locale === PSEUDO;
  const catalogs = ADMIN[qps ? DEFAULT_LOCALE : locale] ?? ADMIN[DEFAULT_LOCALE];
  const form = (/** @type {string} */ s) => (qps ? pseudo(s) : s);
  /** @type {Record<string, string | Record<string, string>>} */
  const out = {};
  for (const [area, phrases] of Object.entries(catalogs))
    if (isClientArea(area))
      for (const [name, p] of Object.entries(phrases))
        out[`${area}.${name}`] =
          typeof p === "string" ? form(p) : Object.fromEntries(Object.entries(p).map(([f, v]) => [f, form(v)]));
  return out;
}

/**
 * The reader of the phrases in the browser. It goes into the file as its source text, so it must not use anything from
 * outside its own body. A missing key comes back as itself and a placeholder without a value stays as it is: the test checks
 * every call against its phrase, so neither reaches a page, and a slip does not stop the script.
 * @param {Record<string, string | Record<string, string>>} phrases
 * @param {string} tag the Intl locale of plurals and numbers
 * @returns {(key: string, params?: Record<string, unknown>) => string}
 */
export function phraseReader(phrases, tag) {
  const rules = new Intl.PluralRules(tag);
  const numbers = new Intl.NumberFormat(tag);
  return function phrase(key, params) {
    /** @type {Record<string, unknown>} */
    const values = Object.assign({}, params);
    let form = phrases[key];
    if (form === undefined) return key;
    if (typeof form !== "string") {
      const n = values.n;
      form = form[rules.select(Math.abs(Number(n)) || 0)] ?? form.other;
      if (typeof n === "number") values.n = numbers.format(n);
    }
    return form.replace(/\{(\w+)\}/g, (m, k) =>
      Object.prototype.hasOwnProperty.call(values, k) ? String(values[k]) : m,
    );
  };
}

/** The Intl locale the client writes numbers and plurals in: the server's (adminIntl, then intlLocale). */
const intlOf = (/** @type {string} */ locale) => intlLocale(locale === PSEUDO ? PSEUDO_INTL : locale);

/**
 * The file /admin/phrases.<language>.js. `<` is escaped so no phrase can close a script.
 * @param {string} locale
 */
export const clientPhrasesJs = (locale) =>
  `self.ADMIN_PHRASES=${JSON.stringify(clientPhrases(locale)).replace(/</g, "\\u003c")};\n` +
  `self.phrase=(${phraseReader.toString()})(self.ADMIN_PHRASES,${JSON.stringify(intlOf(locale))});\n`;

let version = "";
/** The version of the client file (catalogs of all languages and the reader): a short hash, computed once per isolate. */
export function phrasesVersion() {
  if (!version) {
    const text = [...adminLocales(), PSEUDO].map(clientPhrasesJs).join("\n");
    let h = 0x811c9dc5; // FNV-1a, 32 bits: enough to tell two versions of the file apart in an address
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    version = (h >>> 0).toString(16).padStart(8, "0");
  }
  return version;
}

/** The address of the file for a language. @param {string} locale */
export const phrasesSrc = (locale) => `/admin/phrases.${locale}.js?v=${phrasesVersion()}`;

/**
 * The answer for /admin/phrases.<language>.js; null when the admin does not speak the language (the pseudo-locale only where
 * the environment allows it). A versioned address is cached for good.
 * @param {string} locale
 * @param {{ pseudo?: boolean, versioned?: boolean }} [opts]
 */
export function phrasesResponse(locale, { pseudo: allowPseudo = false, versioned = false } = {}) {
  if (locale === PSEUDO ? !allowPseudo : !adminLocales().includes(locale)) return null;
  return new Response(clientPhrasesJs(locale), {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": versioned ? "public, max-age=31536000, immutable" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
