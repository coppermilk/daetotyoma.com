// The author text of a channel post (post_text): the rules as code, not as a memo. Pure functions without network — used by the
// go worker (emoji, arrow, basis), Pages Functions and tests.
// The text is in blocks, not a single line (a role must not write one line with the rest hard-coded): the first line is the
// post heading, the rest is the body, placed under the link line (shared/tgpost.mjs, composePost).
// Emoji outside the docs://tg-emoji set are not used in the channel at all — only <tg-emoji> with an id from the set; the site
// puts the "down" arrow under the title; the video length («60 секунд») is not written in the text, words of the video title
// are allowed. A rule's refusal is a code and params (shared/refusal.mjs), not a phrase: phrases live in
// shared/phrases/ru/refusals/tgtext.mjs.
import { TG_EMOJI_IDS, TG_EMOJI_POINTING_DOWN, TG_EMOJI_BY_N } from "./tg-emoji.gen.mjs";
import { refuse } from "./refusal.mjs";
import { tagsInAuthorText } from "./tgmarkup.mjs";

/** How many set emoji the author text may hold: a long post per the personal-channel-style skill — up to 10–12. */
export const AUTHOR_EMOJI_MAX = 12;
/** Author text: how many characters and lines (empty lines count). */
export const AUTHOR_TEXT_LIMIT = 800,
  AUTHOR_LINES_MAX = 16;
/** The whole post as a reader sees it: the post goes out as a cover caption, and Telegram accepts no longer caption (1024 characters). */
export const POST_PLAIN_LIMIT = 1000;
/** Basis: minimum characters (not «по правилам канала») and maximum. */
export const BASIS_MIN = 20,
  BASIS_LIMIT = 1000;

const TAG = /<tg-emoji emoji-id="(\d{1,20})">([^<>]{1,16})<\/tg-emoji>/g;
const ARROW_DOWN = /[⬇↓]/u;
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣️]/gu;
const IDS = new Set(TG_EMOJI_IDS),
  DOWN = new Set(TG_EMOJI_POINTING_DOWN);
// the hint of the two emoji refusals names the token and an example of it: literal braces, so they travel as parameters
const HINT_TOKEN = "{eN}",
  HINT_EXAMPLE = "{e3}",
  HINT_ITALIC = "{i}…{/i}",
  HINT_BOLD = "{b}…{/b}",
  HINT_QUOTE = "{q}…{/q}";
const TOKEN = /\{e(\d{1,3})\}/g;
// Italic: a pair {i}words{/i}, bold: {b}words{/b}; no nesting (not even one inside the other), not empty. Not "_words_": underscores
// live in addresses and names (tg_dm).
const ITALIC_MARK = /\{(\/?)i\}/g;
const STYLE_MARK = /\{(\/?)([ibq])\}/g;
const HINTS = { i: HINT_ITALIC, b: HINT_BOLD, q: HINT_QUOTE };
const UNPAIRED = { i: "tgtext.italic_unpaired", b: "tgtext.bold_unpaired", q: "tgtext.quote_unpaired" };

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Author text as typed → clean text in blocks: line breaks are kept, control characters and trailing spaces are removed,
 *  spaces within a line are collapsed, at most one empty line in a row. */
export function normalizeAuthorText(raw) {
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, " ")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Author text → heading (the first line) and body (everything else, without empty lines at the edges). */
export function splitAuthorText(text) {
  const [head = "", ...rest] = String(text ?? "").split("\n");
  return { head: head.trim(), body: rest.join("\n").replace(/^\n+|\n+$/g, "") };
}

/** {eN} tokens (N — a docs://tg-emoji card number) → <tg-emoji> tags; the rest of the text as is. An unknown number — a coded
 *  refusal. The old tag form keeps working: checkAuthorLine checks it. */
export function expandTokens(line) {
  const errors = [];
  const text = String(line ?? "").replace(TOKEN, (whole, n) => {
    const card = TG_EMOJI_BY_N[Number(n)];
    if (!card) {
      errors.push(refuse("tgtext.card_unknown", { n }));
      return whole;
    }
    return `<tg-emoji emoji-id="${card[0]}">${card[1]}</tg-emoji>`;
  });
  return { text, errors };
}

// Addresses in the author text: the internal go. host is not shown to people, nor is a video address with a code
// (tiktok.daetotyoma.com/jb4nw3g): network links use the readable name (tiktok.daetotyoma.com/odna-krasavitsa).
// A code is recognized by a digit in a 7–12 character name: a readable name (shared/linknames.mjs, NAME_RE) has no digits.
const SHORT_ADDRESS = /\b(go|tiktok|youtube|instagram|pinterest)\.daetotyoma\.com\/([a-z0-9-]+)/gi;
const CODE_NAME = /^(?=[a-z0-9]*\d)[a-z0-9]{7,12}$/i;

/** Address refusals in the author text (codes): the go. host and a video address with a code. Empty list — no addresses, or readable ones. */
export function checkAddresses(text) {
  const errors = [];
  for (const [whole, host, name] of String(text ?? "").matchAll(SHORT_ADDRESS)) {
    if (host.toLowerCase() === "go") errors.push(refuse("tgtext.address_go_host", { address: whole }));
    else if (CODE_NAME.test(name)) errors.push(refuse("tgtext.address_is_code", { address: whole }));
  }
  return errors;
}

/** The first style (i, b or q) whose {i}…{/i} / {b}…{/b} / {q}…{/q} marks are broken: a mark without its pair, a nested one (also one style
 *  inside the other), or an empty pair; null when all is well. */
export function brokenStyle(text) {
  let open = null;
  for (const m of String(text ?? "").matchAll(STYLE_MARK)) {
    const closing = m[1] === "/",
      style = m[2];
    if (closing !== (open !== null)) return style; // "{/i}" with nothing open, or a mark inside an open pair
    if (closing && open.style !== style) return style; // "{i}…{/b}": the pair is not its own
    if (closing && m.index === open.end) return style; // "{i}{/i}": nothing to set in the style
    open = closing ? null : { style, end: m.index + m[0].length };
  }
  return open?.style ?? null;
}

/** Text with {i}…{/i} → the plain text and the italic ranges [offset, length] in UTF-16 units of that plain text (an edit of a
 *  published post sends plain words plus entities, never tags). Marks must be paired (italicUnpaired). */
export function italicRanges(text) {
  let plain = "",
    at = 0,
    from = -1;
  const ranges = [];
  for (const m of String(text ?? "").matchAll(ITALIC_MARK)) {
    plain += text.slice(at, m.index);
    at = m.index + m[0].length;
    if (m[1] === "/") ranges.push([from, plain.length - from]);
    else from = plain.length;
  }
  return { text: plain + String(text ?? "").slice(at), ranges };
}

/** Author text → { errors, markup }: errors — coded refusals, markup — the same text if there are none. <tg-emoji> tags are
 *  recognized only in their exact form and only with a set id; any other emoji and ⬇ — a refusal with the reason. max — how
 *  many emoji are allowed (fewer for a one-line edit). `tags: false` — the caller refuses angle brackets by its own rule (tgedit new). */
export function checkAuthorLine(line, max = AUTHOR_EMOJI_MAX, { tags: checkTags = true } = {}) {
  const text = String(line ?? "");
  const errors = [];
  const tags = [...text.matchAll(TAG)];
  for (const [, id, glyph] of tags) {
    if (!IDS.has(id)) errors.push(refuse("tgtext.emoji_not_in_set", { id, token: HINT_TOKEN, example: HINT_EXAMPLE }));
    else if (DOWN.has(id) || ARROW_DOWN.test(glyph)) errors.push(refuse("tgtext.emoji_is_arrow_down", { id }));
  }
  if (tags.length > max) errors.push(refuse("tgtext.too_many_emoji", { max, now: tags.length }));
  const rest = text.replace(TAG, "");
  if (/<\/?tg-emoji/i.test(rest)) errors.push(refuse("tgtext.emoji_tag_malformed"));
  errors.push(...checkAddresses(rest));
  // tags and HTML entities typed by hand would be escaped and shown as letters (defect 687): links are "[label](url)", emoji are {eN}
  const typed = checkTags ? tagsInAuthorText(rest) : { tags: [], entities: [] };
  const broken = brokenStyle(rest);
  if (broken) errors.push(refuse(UNPAIRED[broken], { token: HINTS[broken] }));
  if (typed.tags.length) errors.push(refuse("tgtext.html_tag", { tag: typed.tags[0], token: HINT_TOKEN }));
  if (typed.entities.length) errors.push(refuse("tgtext.html_entity", { entity: typed.entities[0] }));
  if (ARROW_DOWN.test(rest)) errors.push(refuse("tgtext.arrow_down"));
  const plain = [...new Set(rest.match(EMOJI) ?? [])].filter((c) => c !== "️" || !ARROW_DOWN.test(rest));
  const shown = plain.filter((c) => c !== "️" && c !== "⬇");
  if (shown.length)
    errors.push(refuse("tgtext.plain_emoji", { emoji: shown.join(" "), token: HINT_TOKEN, example: HINT_EXAMPLE }));
  return { errors, markup: errors.length ? null : text };
}

// Links in the author text: the site no longer adds a link line, the role writes it itself — "[label](url)". Addresses may be
// only this video's short links from post_drafts → links (clicks are counted); any other address in a text about the video
// is refused (checkLinks).
const LINK_MD = /\[([^\]\n]{1,80})\]\((https?:\/\/[^\s()<>]+)\)/g;
const ANY_URL = /https?:\/\/[^\s()<>\[\]]+/g;

/** Author text without link markup "[label](url)" and style marks → as the reader sees it (for the character limit). */
export const visibleAuthorText = (text) =>
  String(text ?? "")
    .replace(LINK_MD, "$1")
    .replace(STYLE_MARK, "");

/** The author line for the post text: the text is escaped, checked <tg-emoji> tags stay tags, "[label](url)" becomes a hidden
 *  <a href> link. An address without a label stays plain text (Telegram makes it a link itself). */
export function renderAuthorLine(markup) {
  const src = String(markup ?? "");
  const found = [
    ...[...src.matchAll(TAG)].map((m) => ({
      i: m.index,
      len: m[0].length,
      html: `<tg-emoji emoji-id="${m[1]}">${esc(m[2])}</tg-emoji>`,
    })),
    ...[...src.matchAll(LINK_MD)].map((m) => ({
      i: m.index,
      len: m[0].length,
      html: `<a href="${esc(m[2]).replace(/"/g, "&quot;")}">${esc(m[1])}</a>`,
    })),
  ].sort((x, y) => x.i - y.i);
  let out = "",
    at = 0;
  for (const f of found) {
    if (f.i < at) continue;
    out += esc(src.slice(at, f.i)) + f.html;
    at = f.i + f.len;
  }
  // {i}…{/i}, {b}…{/b} and {q}…{/q} survive escaping (braces are not escaped) and are paired by checkAuthorLine; a lone mark stays as letters
  return (out + esc(src.slice(at))).replace(/\{([ibq])\}(.*?)\{\/\1\}/gs, (_, mark, words) => {
    const tag = mark === "q" ? "blockquote" : mark;
    return `<${tag}>${words}</${tag}>`;
  });
}

/** Addresses in the author text about a video that are not among the allowed ones (this video's short links): a refusal with
 *  the reason. allowed — addresses from post_drafts → links. Returns { errors, text } — errors — coded refusals, one per
 *  address; text without the allowed addresses (checkAddresses and the emoji check run on it next: an allowed address with a
 *  code in its name is not an error). */
export function checkLinks(line, allowed) {
  const ok = new Set([...allowed].map((u) => String(u)));
  const errors = new Map(); // one refusal per address, however many times it stands in the text
  for (const [url] of String(line ?? "").matchAll(ANY_URL))
    if (!ok.has(url) && !errors.has(url))
      errors.set(
        url,
        ok.size
          ? refuse("tgtext.link_foreign", { url, allowed: [...ok].join(", ") })
          : refuse("tgtext.link_foreign_no_links", { url }),
      );
  let rest = String(line ?? "");
  for (const u of ok) rest = rest.split(u).join("");
  return { errors: [...errors.values()], text: rest };
}

/** The text's basis: which live detail it holds and where it comes from, which of Tyoma's posts served as the model. One line.
 *  → { basis } or a coded refusal { error, params }. */
export function checkBasis(raw) {
  const basis = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!basis) return refuse("tgtext.basis_required");
  if (basis.length < BASIS_MIN) return refuse("tgtext.basis_too_short", { length: basis.length, min: BASIS_MIN });
  if (basis.length > BASIS_LIMIT) return refuse("tgtext.basis_too_long", { max: BASIS_LIMIT });
  return { basis };
}

/** Duration in a text about a video («60 секунд», «минутный», «за 2 минуты»): a post is not tied to the video's length — it is
 *  not a live detail and not the channel's style. A coded refusal in post_text and tgedit_edit, not a memo for the role.
 *  Returns the pieces found. */
const L = "[а-яё]";
const NUM = `\\d+|${L}*(?:дцать|надцать|десят|сорок|сто)|одну|одна|две|два|три|четыре|пять|шесть|семь|восемь|девять|десять|полторы|пару|несколько`;
const UNIT = `(?:секунд${L}*|сек|минут${L}*|мин)`;
// \b and \w in JS do not know Cyrillic: word boundaries are explicit lookarounds
const DURATION = new RegExp(
  `(?<!${L})(?:${NUM})\\s*${UNIT}(?!${L})|(?<!${L})(?:минутк${L}*|минутн${L}*|получас${L}*|полминуты)(?!${L})`,
  "giu",
);
export function durationIn(line) {
  return [...new Set((String(line ?? "").match(DURATION) ?? []).map((m) => m.trim().toLowerCase()))];
}
/** Refusals of an author line about a video (codes): duration is forbidden. */
export function checkDuration(line) {
  const hits = durationIn(line);
  return hits.length ? [refuse("tgtext.duration", { found: hits.join(", ") })] : [];
}
