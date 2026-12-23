// Names from docs/SECRETS.md (secrets, variables, bindings) are not named on public pages (AGENTS.md, rule 9). The source
// documents stay as they are — agents and Tyoma read them in full; the public mirror hides the names while rendering.
// One parser for the build (src/lib/docs.ts) and the test (tests/developers-secrets.test.mjs).

/** What a hidden name is replaced with. */
export const HIDDEN = "[…]";

/** Names from the first column of the tables of docs/SECRETS.md (every section, removed names included), longest first. */
export function secretNames(markdown) {
  const names = new Set();
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) continue;
    const first = line.split("|")[1] || "";
    for (const m of first.matchAll(/`([A-Z][A-Z0-9_]+)(_<[^>]+>)?`/g)) names.add(m[1]);
  }
  return [...names].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A function that replaces every listed name (a whole word, upper case as in the list) in HTML or plain text with HIDDEN. */
export function namesHider(names) {
  if (!names.length) return (text) => text;
  const re = new RegExp(`(?<![A-Za-z0-9_])(?:${names.map(escapeRe).join("|")})(?![A-Za-z0-9_])`, "g");
  return (text) => text.replace(re, HIDDEN);
}

/** How many times each name is found in the text: { NAME: count }. */
export function countNames(names, text) {
  const found = {};
  for (const n of names) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRe(n)}(?![A-Za-z0-9_])`, "g");
    const c = (text.match(re) || []).length;
    if (c) found[n] = c;
  }
  return found;
}
