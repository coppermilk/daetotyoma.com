// Formatting-insensitive search in source text for the tests that guard the shape of the code.
// `flat` drops whitespace, unifies quotes and removes trailing commas, so a check survives line wrapping and quote style
// (the repository is formatted by Prettier: `npm run format`). Prefer testing behaviour; use this only for structure guards.
export const flat = (s) =>
  String(s)
    .replace(/\s+/g, "")
    .replace(/'/g, '"')
    .replace(/,(?=[)\]}])/g, "");
/** Does `src` contain the code fragment `needle`, formatting aside? */
export const hasCode = (src, needle) => flat(src).includes(flat(needle));
/** Position of the fragment in the flattened source (-1 when absent): for "A stands before B" checks. */
export const codeIndex = (src, needle) => flat(src).indexOf(flat(needle));

// Reading calls in source text: the tests that compare what a call passes with the placeholders of its phrase
// (tests/i18n-calls.test.mjs for the site, tests/admin-i18n.test.mjs for the admin).
/** Index just past a string or template literal that starts at `i` (templates may nest through `${…}`). */
export function skipString(src, i) {
  const quote = src[i];
  for (i++; i < src.length; i++) {
    if (src[i] === "\\") i++;
    else if (src[i] === quote) return i + 1;
    else if (quote === "`" && src[i] === "$" && src[i + 1] === "{") i = closing(src, i + 1);
  }
  return i;
}
/** Index of the bracket that closes the one at `open`. */
export function closing(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(src, i) - 1;
    else if ("{([".includes(c)) depth++;
    else if ("})]".includes(c) && --depth === 0) return i;
  }
  return src.length;
}
/** Top-level keys of the object literal whose `{` is at `open`. */
export function keysOfObject(src, open) {
  const end = closing(src, open);
  const keys = [];
  let start = open + 1;
  const take = (to) => {
    const entry = src.slice(start, to).trim();
    if (entry) keys.push(entry.match(/^['"]?(\w+)/)?.[1] ?? entry);
    start = to + 1;
  };
  for (let i = open + 1; i < end; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(src, i) - 1;
    else if ("{([".includes(c)) i = closing(src, i);
    else if (c === ",") take(i);
  }
  take(end);
  return keys.sort();
}
