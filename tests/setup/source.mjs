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
