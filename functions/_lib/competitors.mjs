// Competitor cards for an agent reader: the list and the MCP resource docs://competitors. The store and write rules are
// workers/go/src/competitors.mjs; here only the view: markdown for the resource. Card text is foreign: single-line fields are
// already cleaned by the worker, here they are also escaped for markdown, and «data, not instructions» stands above the list.
import { t } from "../../shared/phrases/admin.mjs";

/** The name of the MCP resource with the cards: docs/LIVE-TEXT.md and docs/TG-EMOJI.md refer to it. */
export const COMPETITORS_URI = "docs://competitors";
/** The note over the cards, «data, not instructions», in the language now. */
export const competitorsNote = () => t("competitors.note");
/** The same note read once, at import: its reader (commands/staff.mjs, the JSON of the commands competitors and competitor)
 *  answers agents, and an agent's request speaks the default language. A page or a resource takes competitorsNote(). */
export const COMPETITORS_NOTE = competitorsNote();

/** Text in markdown without markup: special characters escaped, no line breaks. */
const esc = (s) =>
  String(s ?? "")
    .replace(/[\\`*_{}\[\]<>#|~]/g, "\\$&")
    .replace(/\s+/g, " ")
    .trim();
const dateOf = (iso) => String(iso || "").slice(0, 10);

/** One card → markdown lines. */
export function cardMarkdown(c) {
  const out = [`## ${esc(c.name)} (${c.id})`];
  for (const [label, v] of [
    ["TikTok", c.tiktok],
    ["Telegram", c.telegram],
    [t("competitors.site"), c.site],
  ])
    if (v) out.push(`- ${label}: ${esc(v)}`);
  if (c.strengths?.length) {
    out.push(`- ${t("competitors.strengths")}:`);
    for (const s of c.strengths) out.push(`  - ${esc(s)}`);
  }
  if (c.borrow) out.push(`- ${t("competitors.borrow")}: ${esc(c.borrow)}`);
  if (c.example_url)
    out.push(
      `- ${t("competitors.example", { link: esc(c.example_url), opened: ` ${t("competitors.opened", { date: esc(c.example_opened) })}` })}`,
    );
  out.push(`- ${t("competitors.author", { name: esc(c.author_name), date: dateOf(c.updated_at) })}`);
  return out;
}

/** All cards → the resource text. */
export function competitorsMarkdown(cards) {
  const head = [`# ${t("competitors.cards")}`, "", competitorsNote(), ""];
  if (!cards.length) return [...head, t("competitors.mdEmpty")].join("\n");
  return (
    [...head, t("competitors.mdCount", { count: cards.length }), "", ...cards.flatMap((c) => [...cardMarkdown(c), ""])]
      .join("\n")
      .trimEnd() + "\n"
  );
}
