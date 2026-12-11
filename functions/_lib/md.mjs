// Markdown заметок доски → HTML для страниц админки. Заметки — чужой текст, поэтому порядок жёсткий: сначала esc() всего текста, потом
// разбор (public/admin/md.js — тот же, что в окне задачи). После esc() в тексте нет ни «<», ни «>», ни кавычки: какие бы строки ни вернул
// разбор, теги здесь появляются только из шаблонов ниже, а сырой HTML заметки остаётся видимым текстом. Адрес ссылки разбор пропускает
// только http(s) с хостом и без кавычек; «javascript:» и прочие схемы — текст. JSON, txt, md, atom и ответы команд этим не затронуты.
import "../../public/admin/md.js";
import { esc } from "./html.mjs";

const { parse } = globalThis.tyomaMd;

/** Подписи полей задачи в начале строки («ЧТО:», «ГОТОВО, КОГДА:») — жирным, как раньше; текст не меняется. */
const FIELD = /(^|<br>)([А-ЯЁA-Z][А-ЯЁA-Z0-9 ,/-]{1,28}:)(?=\s|<br>|$)/g;

/**
 * text — сырой текст заметки. leaf(escaped) — что сделать с листом обычного текста (автоссылки №N, #N, @роль и адреса: linkify доски);
 * ext(href) — атрибуты ссылки [текст](адрес) по её адресу. cls — класс абзаца («note-text» в треде).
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
