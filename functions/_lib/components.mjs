// Admin components — eleven shared blocks (docs/ADMIN.md, «Дизайн-система»): button, status chip, agent chip (tchip.mjs), table, card,
// tabs, form, alert banner, empty state, side panel, page header. Here is the markup of those that have their own; styles of all are
// in public/admin/assets/admin.css, section 4. The module depends only on html.mjs: renderers imported by the command registry use it
// too (otherwise an import cycle).
import { esc, fmtN, when, plain } from "./html.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** Status chip: a word and a dot; tone — ok · bad · warn · info · off (no fill) or empty. Colour is not the only sign. */
export const st = (label, tone = "") => `<span class="st${tone ? ` ${tone}` : ""}">${esc(label)}</span>`;
/** The «For developers» block: file paths, JSON addresses and function names — collapsed, the main text is written for a human. html — ready markup. */
export const devNote = (html) =>
  html ? `<details class="dev"><summary>${t("components.dev")}</summary><div>${html}</div></details>` : "";
/** A link to the page's JSON twin for the «For developers» block. */
export const jsonLink = (command) => `JSON — <a href="/admin/api/${command}">/admin/api/${command}</a>`;
/** Page header: title, one phrase for a human, actions on the right, «← back» and a collapsed «For developers». */
export const pageHead = ({ title, lead = "", actions = "", dev = "", back = null }) =>
  `${back ? `<a class="back" href="${esc(back[0])}">← ${esc(back[1])}</a>` : ""}<div class="ph"><div><h1>${esc(title)}</h1>${lead ? `<p class="lead">${lead}</p>` : ""}</div>${actions ? `<div class="ph-act">${actions}</div>` : ""}</div>${devNote(dev)}`;
/** Alert banner: tone — bad · warn · ok · info; title — what happened, text — the reason in human terms, actions — buttons (markup). */
export const alertBox = (tone, title, text = "", actions = "") =>
  `<div class="alert ${tone}"${tone === "bad" ? ' role="alert"' : ' role="status"'}><div><b>${esc(title)}</b>${text ? `<p>${text}</p>` : ""}</div>${actions ? `<div class="act">${actions}</div>` : ""}</div>`;
/** Empty state: what it is and the first action (action — [address, label] or empty). */
export const empty = (title, text = "", action = null) =>
  `<div class="empty"><b>${esc(title)}</b>${text ? `<span>${esc(text)}</span>` : ""}${action ? `<br><a class="btn ghost" href="${esc(action[0])}">${esc(action[1])}</a>` : ""}</div>`;
/** Block error: the reason and «Retry» (a link to the same page); the block shows old data itself, with a date mark. */
export const blockError = (what, error, retry = "") =>
  alertBox(
    "bad",
    t("components.blockFailed", { what }),
    esc(error || t("components.noAnswer")),
    retry ? `<a class="btn ghost" href="${esc(retry)}">${t("components.retry")}</a>` : "",
  );
/** Tabs inside a page: items — [[address, label, number?]], cur — the current address. */
export const tabs = (items, cur, label = t("components.tabsLabel")) =>
  `<nav class="tabs" aria-label="${esc(label)}">${items.map(([to, name, n]) => `<a href="${esc(to)}"${to === cur ? ' class="cur" aria-current="page"' : ""}>${esc(name)}${n != null ? `<span class="n">${fmtN(n)}</span>` : ""}</a>`).join("")}</nav>`;
/** The text of staleNote: each block and the time of its copy, then why. */
const staleText = (stale) => {
  const items = stale
    .map((x) =>
      t("components.staleItem", {
        name: esc(x.name),
        at: when(x.at, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }),
      }),
    )
    .join("; ");
  return stale[0].error
    ? t("components.staleTextError", { items, error: esc(plain(stale[0].error).slice(0, 200)) })
    : t("components.staleText", { items });
};
/** The «copy» banner: which blocks came not live (the service did not answer) and how old the copy is (cache.mjs); stale —
 *  [{ name, at, error }], retry — the «Refresh» address (the page with ?fresh=1 asks the services again). */
export const staleNote = (stale = [], retry = "") =>
  stale.length
    ? alertBox(
        "warn",
        t("components.staleTitle"),
        staleText(stale),
        retry ? `<a class="btn ghost" href="${esc(retry)}">${t("components.refresh")}</a>` : "",
      )
    : "";

// ---------- combined pages ----------
// A former page becomes a block of a new one: its renderer is called with wrap: bodyOf and returns the body without the shell; block()
// strips the page header from the body (the title goes into the block's collapsible row, the lead phrase stays as a caption) and takes
// out «For developers» — a combined page has one, at the bottom (mergedPage). Heavy blocks come collapsed.

/** Instead of page(): the page body as a string, without the shell. */
export const bodyOf = (_title, body) => body;
const PH =
  /<div class="ph"><div><h1>[\s\S]*?<\/h1>(?:<p class="lead">([\s\S]*?)<\/p>)?<\/div>(?:<div class="ph-act">([\s\S]*?)<\/div>)?<\/div>/;
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** devNote's block, found by its summary in the language of the page. */
const devBlock = () =>
  new RegExp(
    `<details class="dev"><summary>${literal(t("components.dev"))}<\\/summary><div>([\\s\\S]*?)<\\/div><\\/details>`,
    "g",
  );
/**
 * A block of a combined page: { html, dev }. id — the anchor (redirects from old addresses lead to it), title — the block title,
 * html — the former page body; open — whether expanded (a collapsed one opens itself when reached by its anchor: admin.js),
 * note — short markup next to the title (a number, a status), lead: false — do not show the former page's lead phrase.
 */
export function block(id, title, html, { open = true, note = "", lead = true } = {}) {
  const dev = [];
  const body = String(html || "")
    .replace(devBlock(), (_, d) => {
      dev.push(d);
      return "";
    })
    .replace(
      PH,
      (_, text, act) =>
        `${lead && text ? `<p class="muted blk-lead">${text}</p>` : ""}${act ? `<div class="ph-act">${act}</div>` : ""}`,
    )
    .replace(/<(\/?)h2\b/g, "<$1h3")
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/g, "");
  return {
    html: `<details class="blk" id="${esc(id)}"${open ? " open" : ""}><summary><h2>${esc(title)}</h2>${note ? `<span class="blk-n">${note}</span>` : ""}</summary><div class="blk-b">${body}</div></details>`,
    dev: dev.join(" "),
  };
}
/** The combined page body: header, blocks in order and one «For developers» at the bottom (its own dev text plus what was gathered from the blocks). */
export const mergedBody = ({ title, lead = "", actions = "", top = "", blocks = [], dev = "" }) =>
  `${pageHead({ title, lead, actions })}${top}${blocks.map((b) => b.html).join("")}${devNote([dev, ...blocks.map((b) => b.dev)].filter(Boolean).join("<br>"))}`;
