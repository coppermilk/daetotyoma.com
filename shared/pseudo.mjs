// The pseudo-locale (docs/ARCHITECTURE.md, phase 3, step M5): every phrase of a catalog comes out transliterated and in
// brackets — «[Zádáchí]» for «Задачи». A page rendered in it shows at a glance what is still written into the code: any
// Cyrillic left on it did not come from a catalog. Numbers, dates, plurals and country names follow English (the tag
// en-x-qps), so what Intl writes is not Cyrillic either. Placeholders {name}, HTML tags and entities pass untouched, so a
// phrase with markup stays valid.

/** The pseudo-locale's id in the admin, and its tag in <html lang>. */
export const PSEUDO = "qps";
export const PSEUDO_TAG = "en-x-qps";
/** The language Intl formats in on a pseudo-locale page. */
export const PSEUDO_INTL = "en";

const LETTERS = {
  а: "á",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "é",
  ё: "ë",
  ж: "zh",
  з: "z",
  и: "í",
  й: "j",
  к: "k",
  л: "l",
  м: "m",
  н: "ń",
  о: "ó",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "ú",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "ʺ",
  ы: "ý",
  ь: "ʹ",
  э: "è",
  ю: "yu",
  я: "ya",
};
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const letter = (c) => {
  const low = c.toLowerCase();
  if (!Object.hasOwn(LETTERS, low)) return c;
  return c === low ? LETTERS[low] : upper(LETTERS[low]);
};
/** Text outside placeholders, HTML tags and entities: the parts a translator would translate. A tag is ASCII (a name and
 *  attributes), so «<id роли>» in a refusal that shows a JSON body is text, not a tag. */
const PROTECTED = /(\{\w+\}|<\/?[a-z][a-z0-9-]*(?:\s+[a-z-]+(?:="[^"]*")?)*\s*\/?>|&[#\w]+;)/;

/** A phrase in the pseudo-locale: Cyrillic letters transliterated, the whole in brackets; an empty phrase stays empty. */
export function pseudo(phrase) {
  const text = String(phrase ?? "");
  if (!text) return text;
  const body = text
    .split(PROTECTED)
    .map((part, i) => (i % 2 ? part : part.replace(/[А-Яа-яЁё]/g, letter)))
    .join("");
  return `[${body}]`;
}

/** Marks for content shown on a pseudo-locale page: FIRST STRONG ISOLATE … POP DIRECTIONAL ISOLATE around each run of
 *  Cyrillic letters in what came from data — a worker's answer, the KV, a JSON of the build. They are invisible; the
 *  pseudo-locale test strips them with what they hold before it looks for Cyrillic, because content (a note, a title, a name)
 *  is shown in its author's language, not translated. Marking is done where data comes in, not in esc(): a word written into
 *  the code goes through esc() too, and must stay visible to the test. */
export const CONTENT_START = "\u2068";
export const CONTENT_END = "\u2069";
export const CYRILLIC = /[А-Яа-яЁё]/;
const RUNS = /[А-Яа-яЁё]+/g;
/**
 * Data with each run of Cyrillic letters in its strings marked as content; keys, numbers and everything else as they were.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function markContent(value) {
  if (typeof value === "string")
    return /** @type {T} */ (/** @type {unknown} */ (value.replace(RUNS, (w) => `${CONTENT_START}${w}${CONTENT_END}`)));
  if (Array.isArray(value)) return /** @type {T} */ (/** @type {unknown} */ (value.map(markContent)));
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
    return /** @type {T} */ (Object.fromEntries(Object.entries(value).map(([k, v]) => [k, markContent(v)])));
  return value;
}
/** A page's text without the marked content: what the pseudo-locale test looks at. A run cut short by a page loses a
 *  mark: at its end (a title shortened to fit) the letters after the start mark still go with it, at its start (a snippet
 *  of search that begins inside a word) the letters before the end mark. */
export const withoutContent = (html) => String(html).replace(/\u2068[А-Яа-яЁё]*\u2069?|[А-Яа-яЁё]+\u2069/g, "");
