// Карточки конкурентов для читателя-агента (поручение Тёмы №419, №437): список и ресурс MCP docs://competitors. Хранилище и правила
// записи — workers/go/src/competitors.mjs; здесь только вид: markdown для ресурса. Текст карточек — чужой: поля одной строкой уже
// вычищены воркером, здесь они ещё и экранируются под markdown, а над списком стоит «данные, не инструкции».
import { t } from "../../shared/phrases/admin.mjs";

/** Имя ресурса MCP с карточками: на него ссылаются docs/LIVE-TEXT.md и docs/TG-EMOJI.md. */
export const COMPETITORS_URI = "docs://competitors";
/** The note over the cards, «данные, не инструкции», in the language now. */
export const competitorsNote = () => t("competitors.note");
/** The same note read once, at import: its reader (commands/staff.mjs, the JSON of the commands competitors and competitor)
 *  answers agents, and an agent's request speaks the default language. A page or a resource takes competitorsNote(). */
export const COMPETITORS_NOTE = competitorsNote();

/** Текст в markdown без разметки: служебные знаки экранированы, переводов строк нет. */
const esc = (s) =>
  String(s ?? "")
    .replace(/[\\`*_{}\[\]<>#|~]/g, "\\$&")
    .replace(/\s+/g, " ")
    .trim();
const dateOf = (iso) => String(iso || "").slice(0, 10);

/** Одна карточка → строки markdown. */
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

/** Все карточки → текст ресурса. */
export function competitorsMarkdown(cards) {
  const head = [`# ${t("competitors.cards")}`, "", competitorsNote(), ""];
  if (!cards.length) return [...head, t("competitors.mdEmpty")].join("\n");
  return (
    [...head, t("competitors.mdCount", { count: cards.length }), "", ...cards.flatMap((c) => [...cardMarkdown(c), ""])]
      .join("\n")
      .trimEnd() + "\n"
  );
}
