// A ready channel post about a video: the site builds the post and the userbot just publishes it. The site builds the post
// from the author's text (exactly that text, no added link line: the role puts its own "[label](url)" links); the minion2
// userbot publishes the text it receives as is. Pure functions used by the go worker (workers/go/src/tgposts.mjs) and tests.
//
// The post follows the model the channel takes after: a heading, below it one line of links as words, then the body of the
// author's text. The old layout is gone from posts: no «@da_eto_tyoma» line, rotating announcement phrases, site emoji around
// the heading and title, a line with the video title, a two-column «Посмотреть» grid or a «сотрудничество» line. The role
// writes the text (post_text, shared/tgtext.mjs); until it does, the video title stands as the heading.
//
// Text markup is two tags that the userbot turns into Telegram formatting:
//   <tg-emoji emoji-id="…">glyph</tg-emoji> — a premium emoji (clients without premium see the glyph);
//   <a href="…">label</a> — a hidden link, underlined in the channel.
// The rest of the text is as is, only & < > written as &amp; &lt; &gt;.

import { renderAuthorLine, splitAuthorText } from "./tgtext.mjs";

/** Post layout: networks — networks in link-line order; names — how a network is named in the link; watch_one — the link label
 *  when there is one network; watch_many and separator — the line start and separator when there are several. author — the
 *  start of the first line in posts in the old layout: by it, editing a published post (workers/go/src/tgedits.mjs)
 *  recognizes that layout. */
export const STYLE = {
  networks: ["tiktok", "youtube", "instagram", "pinterest"],
  names: {
    tiktok: "TikTok",
    youtube: "YouTube",
    instagram: "Instagram",
    pinterest: "Pinterest",
  },
  watch_one: "Смотреть видео",
  watch_many: "Смотреть:",
  separator: " · ",
  author: "@da_eto_tyoma",
};

const escText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const link = (label, url) => `<a href="${escText(url).replace(/"/g, "&quot;")}">${escText(label)}</a>`;

/** A post has no random picks any more (announcement phrases and site emoji left with the old layout): a new post has no
 *  author text, the video title becomes the heading. The function stays so the database row still stores picks — the
 *  author's text (announce) and the basis (basis) go there. */
export function drawPicks() {
  return { announce: "" };
}

/** The link line: one network — «Смотреть видео» as a link; several — «Смотреть:» and network names as links with a separator. */
function watchLine(links, style) {
  const nets = style.networks.filter((net) => links?.[net]);
  if (!nets.length) return "";
  if (nets.length === 1) return link(style.watch_one, links[nets[0]]);
  return `${escText(style.watch_many)} ${nets.map((net) => link(style.names[net], links[net])).join(escText(style.separator))}`;
}

/** Post text with markup. With author text the post is exactly that (heading, body, its own "[label](url)" links); without it —
 *  a stub of the video title and the site's link line.
 *  post — an item of the /posts.json feed ({ title, links }), picks — { announce } from the database. The same data always
 *  gives the same text. */
export function composePost(post, picks, style = STYLE) {
  const { head, body } = splitAuthorText(picks?.announce);
  // author text exists — the post is exactly it, the site adds nothing: the role puts links itself, "[label](url)"
  if (head) return renderAuthorLine(String(picks.announce).trim());
  // no text yet — a stub: the video title and the link line, so an unwritten post does not go out without links
  return [escText(post.title), watchLine(post.links, style)].filter(Boolean).join("\n\n");
}

/** Text without markup — as a person reads it in the channel (shown to the approver). */
export function plainOf(markup) {
  return String(markup ?? "")
    .replace(/<\/?(?:tg-emoji|a)\b[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** A short text stamp (FNV-1a, 8 characters): a "yes" applies to exactly the text the approver read. */
export function revOf(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text ?? "")) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
