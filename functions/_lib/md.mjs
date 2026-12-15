// Board note Markdown → HTML for admin pages. Notes are foreign text, so the order is strict: first esc() of the whole text, then
// parsing (public/admin/md.js — the same as in the task window). After esc() the text has no «<», «>» or quote: whatever strings the
// parser returns, tags appear here only from the templates below, and raw HTML of a note stays visible text. The parser lets a link
// address through only if it is http(s) with a host and without quotes; «javascript:» and other schemes are text. JSON, txt, md,
// atom and command answers are not affected.
import "../../public/admin/md.js";
import { esc } from "./html.mjs";

const { parse } = globalThis.tyomaMd;

/** Task field labels at the start of a line («ЧТО:», «ГОТОВО, КОГДА:») — bold, as before; the text does not change. */
const FIELD = /(^|<br>)([А-ЯЁA-Z][А-ЯЁA-Z0-9 ,/-]{1,28}:)(?=\s|<br>|$)/g;

/**
 * text — the raw note text. leaf(escaped) — what to do with a plain text leaf (autolinks №N, #N, @role and addresses: the board's
 * linkify); ext(href) — attributes of a [text](address) link by its address. cls — the paragraph class («note-text» in a thread).
 * @param {string} text
 * @param {{ leaf?: (escaped: string) => string, ext?: (href: string) => string, cls?: string }} [opts]
 */
export function mdHtml(
  text,
  { leaf = (s) => s, ext = () => ' target="_blank" rel="noopener noreferrer"', cls = "note-text" } = {},
) {
  const inl = (nodes, inLink = false) =>
    nodes
      .map((n) => {
        if (n.t === "text") return (inLink ? n.v : leaf(n.v)).replace(/\n/g, "<br>");
        if (n.t === "code") return `<code class="md-c">${n.v}</code>`;
        if (n.t === "a") return `<a href="${n.href}"${ext(n.href)}>${inl(n.c, true)}</a>`;
        const tag = { b: "strong", i: "em", s: "del" }[n.t];
        return tag ? `<${tag}>${inl(n.c, inLink)}</${tag}>` : "";
      })
      .join("");
  const list = (b) =>
    `<${b.t} class="md-list"${b.t === "ol" && b.start !== 1 ? ` start="${Number(b.start) || 1}"` : ""}>${b.items.map((it) => `<li>${inl(it.c)}${it.sub.map(block).join("")}</li>`).join("")}</${b.t}>`;
  function block(b) {
    if (b.t === "p") return `<p class="${cls}">${inl(b.c).replace(FIELD, '$1<b class="fld">$2</b>')}</p>`;
    if (b.t === "h") {
      const l = Math.min(Number(b.level) || 1, 6),
        tag = `h${Math.min(l + 2, 6)}`;
      return `<${tag} class="md-h md-h${l}">${inl(b.c)}</${tag}>`;
    }
    if (b.t === "ul" || b.t === "ol") return list(b);
    if (b.t === "code") return `<div class="scroll md-pre" tabindex="0"><pre><code>${b.v}</code></pre></div>`;
    if (b.t === "quote") return `<blockquote class="md-quote">${b.blocks.map(block).join("")}</blockquote>`;
    if (b.t === "table")
      return `<div class="scroll"><table class="md"><thead><tr>${b.head.map((c) => `<th>${inl(c)}</th>`).join("")}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${inl(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    if (b.t === "hr") return '<hr class="md-hr">';
    return "";
  }
  return parse(esc(text), { escaped: true }).map(block).join("");
}
