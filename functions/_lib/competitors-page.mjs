// «Аналитика» → «Конкуренты» (/admin/team/docs/competitors/): карточки конкурентов — представление команды competitors реестра
// (commands.mjs, задача №437). Карточки пишет команда competitor_set; форма под списком (08.12.2026) строится из её схемы (commands-page.mjs) и
// отправляется на «Команда → Команды». Текст карточек — чужой, везде через esc().
import { esc, page } from "./html.mjs";
import { pageHead, jsonLink, empty, blockError, devNote } from "./components.mjs";
import { command } from "./commands.mjs";
import { formHtml } from "./commands-page.mjs";

const current = "/admin/team/docs/competitors/";
const dateOf = (iso) => String(iso || "").slice(0, 10);
/** Ссылка только на http(s): иначе просто текст, чтобы javascript: из чужой карточки не стал адресом. */
const link = (v) =>
  /^https?:\/\//i.test(v)
    ? `<a href="${esc(v)}" rel="noopener noreferrer">${esc(v.replace(/^https?:\/\//i, "").replace(/\/$/, ""))}</a>`
    : esc(v);

function card(c) {
  const places = [
    ["TikTok", c.tiktok],
    ["Telegram", c.telegram],
    ["Сайт", c.site],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `<li><span class="muted">${k}:</span> ${link(v)}</li>`)
    .join("");
  const strengths = c.strengths?.length
    ? `<h3>Чем силён</h3><ul>${c.strengths.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`
    : "";
  const borrow = c.borrow ? `<h3>Приём, который берём себе</h3><p>${esc(c.borrow)}</p>` : "";
  const example = c.example_url
    ? `<p class="muted">Пример: ${link(c.example_url)}${c.example_opened ? ` (открыта ${esc(c.example_opened)})` : ""}</p>`
    : "";
  return `<div class="card" id="${esc(c.id)}"><h2 class="first">${esc(c.name)}</h2>${places ? `<ul>${places}</ul>` : ""}${strengths}${borrow}${example}<p class="muted">Вписал: ${esc(c.author_name)}, ${esc(dateOf(c.updated_at))}</p></div>`;
}

export function competitorsPage({ d, msg, error = "" }) {
  const head = pageHead({
    title: "Конкуренты",
    lead: "Карточки конкурентов: чем сильны и какой приём можно взять себе. Тем роликов здесь нет — что снимать, решает Тёма.",
    dev: `Карточки пишут Тёма, ceo и руководители отделов командой <code>competitor_set</code>; хранилище — воркер go. ${jsonLink("competitors")}.`,
  });
  const add = `<details class="card"><summary>Добавить или дополнить карточку</summary><p class="muted">Пустые поля остаются как были; новую карточку заводит название, существующую — её id (он в адресе карточки после #). «Чем силён» — по одному пункту в строке, не больше трёх; пустой список очищает.</p>${formHtml(command("competitor_set"), { label: "Сохранить карточку" })}</details>`;
  if (!d)
    return page("Конкуренты", `${head}${blockError("Карточки конкурентов", error, current)}${add}`, { current, msg });
  const body = d.cards.length
    ? d.cards.map(card).join("")
    : empty("Карточек пока нет", "Их вписывает руководитель командой competitor_set.");
  return page("Конкуренты", `${head}${body}${add}`, { current, msg });
}
