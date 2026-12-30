// The team's texts on Google Drive (Tyoma's decision of 30.12.2026: the rules and the «where things are» reference move to Drive,
// as the briefs and the role skills did — edited as a document, no PR). One description for both sides: the social worker keeps
// the folder (workers/social/src/docs.mjs: /docs/texts_list, /docs/text_put), the site serves the texts to roles
// (functions/_lib/team-texts.mjs). Imports only a list of words: both sides bundle it.

/**
 * The documents whose text roles get from Drive: keys of the registry's RESOURCES (functions/_lib/commands/resources.mjs), also the
 * files' names in the folder — «team.md» is the rules (team://rules), «map.md» the reference (docs://map). The repository's file of
 * the same key (docs/TEAM.md, docs/MAP.md) is what the folder is first filled with and what is served when Drive has no usable text.
 */
import { PROTECTED_HEADINGS } from "./phrases/team-rules-headings.mjs";

export const TEAM_TEXT_KEYS = /** @type {["team", "map"]} */ (["team", "map"]);

/**
 * Whether a file's text can stand for a document: it opens with a markdown heading. An emptied file, or one turned into a Google
 * document whose export lost the markup, never replaces the text roles work by — the repository's is served instead.
 */
export const isTeamText = (text) => typeof text === "string" && /^#{1,3} \S/.test(text.trimStart());

/**
 * Sections of the rules that ceo may not change without Tyoma (the section of protected things itself, the role rights,
 * the rules of the independent check — they live in the rights sections). Matched by the start of the `## ` heading,
 * so a number or a note after the name does not slip past.
 */
export { PROTECTED_HEADINGS };

/** Where each `## ` section of `text` starts and ends: `[{ heading, start, end }]`; the part before the first heading is no section. */
const sectionsOf = (text) => {
  const found = [...text.matchAll(/^## (.*)$/gm)];
  return found.map((m, i) => ({
    heading: m[1].trim(),
    start: m.index,
    end: i + 1 < found.length ? found[i + 1].index : text.length,
  }));
};
const isProtectedHeading = (heading) => PROTECTED_HEADINGS.some((name) => heading.startsWith(name));

/**
 * Does the edit touch a protected section: `find` (which stands once in `text`) overlaps one, or `replace` brings a protected heading
 * in. Judged on the text as it stands now, so moving a heading cannot hide a section from the check.
 */
export function touchesProtected(text, find, replace) {
  const at = text.indexOf(find);
  const to = at + find.length;
  const inside = sectionsOf(text).some((s) => isProtectedHeading(s.heading) && at < s.end && to > s.start);
  const brings = sectionsOf(replace).some((s) => isProtectedHeading(s.heading));
  return inside || brings;
}
