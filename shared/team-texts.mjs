// The team's texts on Google Drive (Tyoma's decision of 30.12.2026: the rules and the «where things are» reference move to Drive,
// as the briefs and the role skills did — edited as a document, no PR). One description for both sides: the social worker keeps
// the folder (workers/social/src/docs.mjs: /docs/texts_list, /docs/text_put), the site serves the texts to roles
// (functions/_lib/team-texts.mjs). No imports: both sides bundle it.

/**
 * The documents whose text roles get from Drive: keys of the registry's RESOURCES (functions/_lib/commands/resources.mjs), also the
 * files' names in the folder — «team.md» is the rules (team://rules), «map.md» the reference (docs://map). The repository's file of
 * the same key (docs/TEAM.md, docs/MAP.md) is what the folder is first filled with and what is served when Drive has no usable text.
 */
export const TEAM_TEXT_KEYS = /** @type {["team", "map"]} */ (["team", "map"]);

/**
 * Whether a file's text can stand for a document: it opens with a markdown heading. An emptied file, or one turned into a Google
 * document whose export lost the markup, never replaces the text roles work by — the repository's is served instead.
 */
export const isTeamText = (text) => typeof text === "string" && /^#{1,3} \S/.test(text.trimStart());
