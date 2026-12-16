// One markup mode for the posts of the Telegram channel and the checks that keep tags from showing as text (task 693, defect 687).
//
// The post text the site hands to the userbot (/post-approvals.json) is HTML: renderAuthorLine (shared/tgtext.mjs) escapes the author's
// words, turns "[label](url)" into <a href> and keeps checked <tg-emoji> tags. The parse mode is stated in the feed element (PARSE_MODE)
// so the userbot never has to guess. An edit of a published post (tgedit packages) is plain text plus <tg-emoji>; links there are entities
// the engine puts on the words (link_to), never tags in the text — so the same rule holds on every path: tags are never typed by hand.
//
// Three checks, the same words everywhere:
//   tagsInAuthorText   — before the post is made: the author typed a tag or an entity (<a href=…>, &lt;) — it would be escaped and shown.
//   visibleTagsInHtml  — at "yes": the HTML of a post already holds an escaped tag (&lt;a href …) — a reader would see it as letters.
//   visibleTagsInPlain — after publication: the channel snapshot text of a post holds a tag-like piece — the post went out broken.

/** The mode of the text in /post-approvals.json. */
export const PARSE_MODE = "html";

const TG_EMOJI = /<tg-emoji emoji-id="\d{1,20}">[^<>]{1,16}<\/tg-emoji>/g;
// A tag as people type it: <a href="…">, </a>, <b>, <br/>. "<3" or "a < b" is not a tag: the name starts with a letter.
const RAW_TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;
const ENTITY = /&(?:lt|gt|amp|quot|apos|#\d{1,7}|#x[\da-f]{1,6});/gi;
// The same tag after escaping (what a reader sees as letters): &lt;a href=&quot;…&quot;&gt;, &lt;/a&gt;.
const ESCAPED_TAG = /&lt;\/?[a-z][a-z0-9-]*(?:\s|\/|&gt;).{0,30}/gi;
const SAMPLE = 40;
const sample = (s) => (s.length > SAMPLE ? `${s.slice(0, SAMPLE)}…` : s);
const uniq = (list) => [...new Set(list)];

/** Tags and HTML entities typed by hand in the author text (checked <tg-emoji> tags are the site's own and are not counted).
 *  → { tags: [sample, …], entities: [sample, …] }, both empty when the text is clean. */
export function tagsInAuthorText(text) {
  const rest = String(text ?? "").replace(TG_EMOJI, "");
  return {
    tags: uniq((rest.match(RAW_TAG) ?? []).map(sample)),
    entities: uniq((rest.match(ENTITY) ?? []).map((s) => s.toLowerCase())),
  };
}

/** An escaped tag in the HTML of a post: the reader would see "<a href…" as letters. → samples of the visible tags (empty — clean). */
export function visibleTagsInHtml(html) {
  const shown = (s) =>
    s
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&amp;/gi, "&");
  return uniq((String(html ?? "").match(ESCAPED_TAG) ?? []).map((s) => sample(shown(s))));
}

/** A tag-like piece in the visible text of a published post (the channel snapshot text has no markup: a tag here was typed into the post as letters).
 *  → samples (empty — clean). */
export function visibleTagsInPlain(text) {
  return uniq((String(text ?? "").match(RAW_TAG) ?? []).filter((s) => !s.startsWith("<tg-emoji")).map(sample));
}
