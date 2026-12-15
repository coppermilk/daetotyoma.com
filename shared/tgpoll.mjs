// A poll in the Telegram channel: the rules as code, not as a memo. Pure functions without network — used by the go worker
// (workers/go/src/tgposts.mjs), the `poll` command and tests. Modeled on shared/tgtext.mjs (the post author's line).
// The question and options go to the channel as plain text (the userbot builds InputMediaPoll without markup), so there are no
// <tg-emoji> tags or {eN} tokens here, and any emoji is a refusal (emoji outside the set are not used in the channel at all).
// A rule's refusal is a code and params (shared/refusal.mjs), not a phrase: phrases live in shared/phrases/ru/refusals/tgpoll.mjs.
import { BASIS_LIMIT, BASIS_MIN, checkBasis } from "./tgtext.mjs";
import { refuse } from "./refusal.mjs";

/** Question: maximum characters (Telegram's limit is 300; ours is stricter by design). */
export const QUESTION_LIMIT = 255;
/** Options: how many and how long (Telegram's limits are 2–10 of 100 characters). */
export const OPTIONS_MIN = 2,
  OPTIONS_MAX = 10,
  OPTION_LIMIT = 100;
/** How many polls may be created: over the last day and the last seven days (rejected ones do not count). */
export const POLLS_PER_DAY = 1,
  POLLS_PER_WEEK = 3;
/** The same question is not repeated for this many days. */
export const DUPLICATE_DAYS = 30;
export { BASIS_LIMIT, BASIS_MIN, checkBasis };

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣️]/u;
const MARKUP = /\{e\d{1,3}\}|<\/?tg-emoji/i;
const clean = (s) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** A question ignoring case, ё/е and whitespace: how repeats of questions and options are found. */
export const foldPoll = (s) => clean(s).toLowerCase().replace(/ё/g, "е");

const emojiError = (field) => refuse("tgpoll.emoji", { field });

/**
 * Validation of the `poll` command input → { errors, poll: { question, options } | null, basis }; errors are coded refusals.
 * Refusals in order: quiz and multiple choice, question (1–255 characters, one line, no emoji), options (2–10, each 1–100,
 * no case-insensitive repeats, no emoji), basis (at least 20 characters, as in post_text).
 */
export function checkPoll(input = {}) {
  const errors = [];
  if (input.quiz === true || input.quiz === "true") errors.push(refuse("tgpoll.quiz"));
  if (input.multiple_choice === true || input.multiple_choice === "true") errors.push(refuse("tgpoll.multiple_choice"));
  const raw = String(input.question ?? "");
  if (/[\r\n]/.test(raw.trim())) errors.push(refuse("tgpoll.question_multiline"));
  const question = clean(raw);
  if (!question) errors.push(refuse("tgpoll.question_required"));
  else if (question.length > QUESTION_LIMIT)
    errors.push(refuse("tgpoll.question_too_long", { max: QUESTION_LIMIT, now: question.length }));
  else if (EMOJI.test(question) || MARKUP.test(question)) errors.push(emojiError("question"));
  const list = Array.isArray(input.options) ? input.options : null;
  const options = [];
  if (!list) errors.push(refuse("tgpoll.options_required", { min: OPTIONS_MIN, max: OPTIONS_MAX }));
  else {
    if (list.length < OPTIONS_MIN || list.length > OPTIONS_MAX)
      errors.push(refuse("tgpoll.options_count", { min: OPTIONS_MIN, max: OPTIONS_MAX, now: list.length }));
    const seen = new Map();
    list.forEach((o, i) => {
      const text = clean(o),
        index = i + 1;
      if (typeof o !== "string" || !text) return errors.push(refuse("tgpoll.option_empty", { index }));
      if (/[\r\n]/.test(o.trim())) return errors.push(refuse("tgpoll.option_multiline", { index }));
      if (text.length > OPTION_LIMIT)
        return errors.push(refuse("tgpoll.option_too_long", { index, max: OPTION_LIMIT, now: text.length }));
      if (EMOJI.test(text) || MARKUP.test(text)) return errors.push(emojiError(`options[${index}]`));
      const key = foldPoll(text);
      if (seen.has(key)) return errors.push(refuse("tgpoll.option_repeated", { index, first: seen.get(key), text }));
      seen.set(key, index);
      options.push(text);
    });
  }
  const why = checkBasis(input.basis);
  if (why.error) errors.push(why);
  return { errors, poll: errors.length ? null : { question, options }, basis: why.basis ?? null };
}

/** Canonical form of a poll: rev is computed from it (a "yes" is given to exactly this question and these options) and the feed returns it. */
export const canonicalPoll = (poll) => JSON.stringify({ question: poll.question, options: poll.options });

/** A poll from the canonical text (the text column) — null if the row is not a poll. */
export function parsePoll(text) {
  try {
    const p = JSON.parse(text);
    return typeof p?.question === "string" && Array.isArray(p.options)
      ? { question: p.question, options: p.options.map(String) }
      : null;
  } catch {
    return null;
  }
}

/** A poll as the approver sees it: the question and numbered options. */
export const plainPoll = (poll) => `${poll.question}\n${poll.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`;

/** Poll id: poll-<8 characters>; rand — 8 hex characters (replaced in tests). */
export const pollId = (rand = () => crypto.randomUUID().replace(/-/g, "").slice(0, 8)) => `poll-${rand()}`;
