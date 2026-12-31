// Short mode of the MCP tool list (docs/ARCHITECTURE.md, phase 2; docs/MCP.md, «Короткие описания»).
// A command carries two texts: `brief` — one or two sentences for the list, and `description` — the full prompt with the rules,
// the response fields and the examples. In short mode tools/list shows `brief`; the full text is one call away (command
// tool_help, resource docs://tools/<name>). Who gets the short list is decided here and nowhere else.
import { DEFAULT_LOCALE } from "../../../shared/i18n.mjs";
import { inLocale, t } from "../../../shared/phrases/admin.mjs";

/**
 * Roles whose tool list is short: ids from the role card, "admin" is the owner, "*" is every role except the owner
 * (the owner keeps the full list unless "admin" is named). Changing the list is a PR; rollback — name the roles again.
 * The rollout was an experiment with a metric (board task 631): two workers first, now every role.
 */
export const BRIEF_ROLES = ["*"];

/** Whether this caller gets the short tool list. */
export const isBrief = (who) => {
  // the public entry has one tool and no tool_help to send its caller to: it reads the full description
  if (who?.public) return false;
  if (who?.kind === "owner" || who?.id === "admin") return BRIEF_ROLES.includes("admin");
  return BRIEF_ROLES.includes("*") || (!!who?.id && BRIEF_ROLES.includes(who.id));
};

/** What the caller reads as the tool description in tools/list. */
export const listedDescription = (c, brief) => (brief ? c.brief : c.description);

/** The longest a brief may be, in characters. */
export const BRIEF_MAX = 200;

/**
 * Budget of the short list for the owner (every command), in tokens: docs/ARCHITECTURE.md, measurement A3 (14 000).
 * +100 for the command autocomment_text (task 746): the list had 18 tokens of room, the command takes about 120.
 * +200 for drive_search and drive_read and the folder field of doc_put and doc_list (task 754): the list had 7 tokens of room, the three take about 170.
 * +100 for tg_dm (task 788): the list had 0 tokens of room, the command takes about 76.
 * +100 for tg_dm_replies (task 885): the list was 52 tokens over, the command takes about 150.
 * +150 for team_text (one source of truth for the team's texts, 30.12.2026): the list had 0 tokens of room, the command takes about 130.
 * +150 for skill_add and the skill key of team_text (the same for the role skills, 30.12.2026): the list had 0 tokens of room, the two take about 100.
 * +100 for post_release (the owner releases the "edited in Telegram" mark by a command, notes 5899 and 5900): the list was 57 tokens over.
 * +50 for draft_single of post_own and post_text (a post takes one frame of an album): the list was 7 tokens over with a four-word description.
 * +50 for draft_more of post_own and post_text (a post takes several named frames as one album): the list was 41 tokens over.
 */
export const TOOL_LIST_BUDGET = 15_000;

/** Token estimate by characters, the one measurement A3 used: Cyrillic 2.6 characters per token, the rest 3.6. Not a model counter. */
export function estimateTokens(s) {
  const cyrillic = (String(s).match(/[Ѐ-ӿ]/g) || []).length;
  return cyrillic / 2.6 + (String(s).length - cyrillic) / 3.6;
}

/** Size of a tool list as the model reads it: name, description and input schema of every command. */
export function listSize(commands, brief) {
  let chars = 0,
    tokens = 0;
  for (const c of commands) {
    const s = c.name + listedDescription(c, brief) + JSON.stringify(c.input);
    chars += s.length;
    tokens += estimateTokens(s);
  }
  return { chars, tokens: Math.round(tokens) };
}

/** Address of the full description of one tool. */
export const TOOL_DOC_TEMPLATE = "docs://tools/{name}";
export const toolDocUri = (name) => `docs://tools/${name}`;

/** Full description of a command as a document: what the short list leaves out. */
export const toolDoc = (c) =>
  `# ${c.name} — ${c.title}\n\n${c.description}\n\n## ${t("registry.brief.schema")}\n\n\`\`\`json\n${JSON.stringify(c.input, null, 2)}\n\`\`\`\n`;

/** Added to the server instructions for a caller in short mode: words for MCP only, read once in its default language. */
export const BRIEF_HINT = inLocale(DEFAULT_LOCALE, () => t("registry.brief.hint", { lt: "<", gt: ">" }));

/** Added to a failed call in short mode: where the rules of this tool are. */
export const briefPointer = (name) => t("registry.brief.pointer", { name });
