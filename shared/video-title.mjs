// One rule of "these two captions name the same video" for the subtitle sync on Tyoma's computer (scripts/subtitles.mjs) and for the
// text that comes from the NAS on its own (shared/nas-subs.mjs, task 850): a comparison key of the caption and the window of days
// between the project and the publication. Russian letters are written as escapes so the rule can live in shared/.

const TAG_RE = /#[\p{L}\p{N}_]+/gu;
// Latin letters that look like Russian ones (they occur in captions: a Russian word with a Latin "e") are read as Russian inside
// Russian words
const HOMO = {
  a: "\u0430",
  e: "\u0435",
  o: "\u043e",
  p: "\u0440",
  c: "\u0441",
  x: "\u0445",
  y: "\u0443",
  k: "\u043a",
  m: "\u043c",
  t: "\u0442",
  h: "\u043d",
  b: "\u0432",
};
const fixHomoglyphs = (w) =>
  /[\u0430-\u044f\u0451]/.test(w) && /[a-z]/.test(w) ? w.replace(/[aeopcxykmthb]/g, (c) => HOMO[c]) : w;

/** Video caption → comparison key: without hashtags, handles and links, lowercase, yo = ye, only letters and digits. */
export const normTitle = (s) =>
  String(s || "")
    .replace(TAG_RE, " ")
    .replace(/@\S+|https?:\/\/\S+/g, " ")
    .toLowerCase()
    .replace(/\u0451/g, "\u0435")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .map(fixHomoglyphs)
    .join(" ");

/** The hashtags of a caption, each once. */
export const hashtagsOf = (s) => [...new Set(String(s || "").match(TAG_RE) || [])];

/** Whole days from a to b (negative — b is earlier). */
export const dayDiff = (a, b) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000);

/** The shortest key that may match by its start alone, and the shortest key that is compared at all. */
export const PREFIX_MIN = 12,
  KEY_MIN = 4;
/** A video comes out from a day before the project's date to two weeks after it. */
export const DAYS_BEFORE = 1,
  DAYS_AFTER = 14;

/** Two keys name one video: they are equal, or one is the start of the other and both have at least PREFIX_MIN characters. */
export const sameKey = (a, b) =>
  a === b || (Math.min(a.length, b.length) >= PREFIX_MIN && (a.startsWith(b) || b.startsWith(a)));

/** The publication day fits the project's day (either unknown — fits). */
export function inWindow(project, published) {
  if (!project || !published) return true;
  const d = dayDiff(project, published);
  return d >= -DAYS_BEFORE && d <= DAYS_AFTER;
}
