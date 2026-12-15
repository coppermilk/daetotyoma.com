// Competitors (/admin/team/docs/competitors/): competitor cards — a view of the registry command competitors (commands.mjs). Cards
// are written by the competitor_set command; the form under the list is built from its schema (commands-page.mjs) and posted to
// Team → Commands. Card text is foreign, always through esc().
import { esc, page } from "./html.mjs";
import { pageHead, jsonLink, empty, blockError, devNote } from "./components.mjs";
import { command } from "./commands.mjs";
import { formHtml } from "./commands-page.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const current = "/admin/team/docs/competitors/";
const dateOf = (iso) => String(iso || "").slice(0, 10);
/** A link only to http(s): otherwise just text, so javascript: from a foreign card does not become an address. */
const link = (v) =>
  /^https?:\/\//i.test(v)
    ? `<a href="${esc(v)}" rel="noopener noreferrer">${esc(v.replace(/^https?:\/\//i, "").replace(/\/$/, ""))}</a>`
    : esc(v);

function card(c) {
  const places = [
    ["TikTok", c.tiktok],
    ["Telegram", c.telegram],
    [t("competitors.site"), c.site],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `<li><span class="muted">${k}:</span> ${link(v)}</li>`)
    .join("");
  const strengths = c.strengths?.length
    ? `<h3>${t("competitors.strengths")}</h3><ul>${c.strengths.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`
    : "";
  const borrow = c.borrow ? `<h3>${t("competitors.borrow")}</h3><p>${esc(c.borrow)}</p>` : "";
  const example = c.example_url
    ? `<p class="muted">${t("competitors.example", { link: link(c.example_url), opened: c.example_opened ? ` ${t("competitors.opened", { date: esc(c.example_opened) })}` : "" })}</p>`
    : "";
  return `<div class="card" id="${esc(c.id)}"><h2 class="first">${esc(c.name)}</h2>${places ? `<ul>${places}</ul>` : ""}${strengths}${borrow}${example}<p class="muted">${t("competitors.author", { name: esc(c.author_name), date: esc(dateOf(c.updated_at)) })}</p></div>`;
}

export function competitorsPage({ d, msg, error = "" }) {
  const head = pageHead({
    title: t("competitors.title"),
    lead: t("competitors.lead"),
    dev: t("competitors.devHtml", { json: jsonLink("competitors") }),
  });
  const add = `<details class="card"><summary>${t("competitors.add")}</summary><p class="muted">${t("competitors.addText")}</p>${formHtml(command("competitor_set"), { label: t("competitors.saveCard") })}</details>`;
  if (!d)
    return page(t("competitors.title"), `${head}${blockError(t("competitors.cards"), error, current)}${add}`, {
      current,
      msg,
    });
  const body = d.cards.length
    ? d.cards.map(card).join("")
    : empty(t("competitors.noCards"), t("competitors.noCardsText"));
  return page(t("competitors.title"), `${head}${body}${add}`, { current, msg });
}
