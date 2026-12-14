// Компоненты админки — одиннадцать общих блоков (docs/ADMIN.md, «Дизайн-система»): кнопка, чип статуса, чип агента (tchip.mjs),
// таблица, карточка, вкладки, форма, плашка-тревога, пустое состояние, боковая панель, шапка страницы. Здесь — разметка тех, у
// кого она своя; стили всех — public/admin/assets/admin.css, раздел 4. Модуль зависит только от html.mjs: его берут и отрисовщики,
// которые импортирует реестр команд (иначе круг импортов).
import { esc, fmtN, when, plain } from "./html.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** Чип статуса: слово и точка; tone — ok · bad · warn · info · off (без заливки) или пусто. Цвет — не единственный признак. */
export const st = (label, tone = "") => `<span class="st${tone ? ` ${tone}` : ""}">${esc(label)}</span>`;
/** Блок «Для разработчика»: пути к файлам, JSON-адреса и имена функций — свёрнуто, основной текст пишется для человека. html — готовая разметка. */
export const devNote = (html) =>
  html ? `<details class="dev"><summary>${t("components.dev")}</summary><div>${html}</div></details>` : "";
/** Ссылка на JSON-двойник страницы для блока «Для разработчика». */
export const jsonLink = (command) => `JSON — <a href="/admin/api/${command}">/admin/api/${command}</a>`;
/** Шапка страницы: заголовок, одна фраза для человека, действия справа, «← назад» и свёрнутое «Для разработчика». */
export const pageHead = ({ title, lead = "", actions = "", dev = "", back = null }) =>
  `${back ? `<a class="back" href="${esc(back[0])}">← ${esc(back[1])}</a>` : ""}<div class="ph"><div><h1>${esc(title)}</h1>${lead ? `<p class="lead">${lead}</p>` : ""}</div>${actions ? `<div class="ph-act">${actions}</div>` : ""}</div>${devNote(dev)}`;
/** Плашка-тревога: tone — bad · warn · ok · info; title — что случилось, text — причина по-человечески, actions — кнопки (разметка). */
export const alertBox = (tone, title, text = "", actions = "") =>
  `<div class="alert ${tone}"${tone === "bad" ? ' role="alert"' : ' role="status"'}><div><b>${esc(title)}</b>${text ? `<p>${text}</p>` : ""}</div>${actions ? `<div class="act">${actions}</div>` : ""}</div>`;
/** Пустое состояние: что это и первое действие (action — [адрес, подпись] или пусто). */
export const empty = (title, text = "", action = null) =>
  `<div class="empty"><b>${esc(title)}</b>${text ? `<span>${esc(text)}</span>` : ""}${action ? `<br><a class="btn ghost" href="${esc(action[0])}">${esc(action[1])}</a>` : ""}</div>`;
/** Ошибка блока: причина и «Повторить» (ссылка на эту же страницу); старые данные блок показывает сам, с пометкой даты. */
export const blockError = (what, error, retry = "") =>
  alertBox(
    "bad",
    t("components.blockFailed", { what }),
    esc(error || t("components.noAnswer")),
    retry ? `<a class="btn ghost" href="${esc(retry)}">${t("components.retry")}</a>` : "",
  );
/** Вкладки внутри страницы: items — [[адрес, подпись, число?]], cur — адрес текущей. */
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
/** Плашка «показана копия»: какие блоки пришли не живьём (сервис не ответил) и от какого времени копия (cache.mjs); stale —
 *  [{ name, at, error }], retry — адрес «Обновить» (страница с ?fresh=1 спрашивает сервисы заново). */
export const staleNote = (stale = [], retry = "") =>
  stale.length
    ? alertBox(
        "warn",
        t("components.staleTitle"),
        staleText(stale),
        retry ? `<a class="btn ghost" href="${esc(retry)}">${t("components.refresh")}</a>` : "",
      )
    : "";

// ---------- объединённые страницы (план упрощения админки 08.12.2026, шаг 8) ----------
// Прежняя страница становится блоком новой: её отрисовщик зовут с wrap: bodyOf и получают тело без оболочки; block() снимает с
// тела шапку страницы (заголовок уходит в сворачиваемую строку блока, фраза-лид остаётся подписью) и вынимает «Для разработчика»
// — на объединённой странице он один, внизу (mergedPage). Тяжёлые блоки приходят свёрнутыми.

/** Вместо page(): тело страницы строкой, без оболочки. */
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
 * Блок объединённой страницы: { html, dev }. id — якорь (на него ведут редиректы со старых адресов), title — заголовок блока,
 * html — тело прежней страницы; open — раскрыт ли (свёрнутый открывается сам, когда на него пришли по якорю: admin.js),
 * note — короткая разметка рядом с заголовком (число, статус), lead: false — фразу-лид прежней страницы не показывать.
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
/** Тело объединённой страницы: шапка, блоки по порядку и один «Для разработчика» внизу (свой текст dev плюс собранное из блоков). */
export const mergedBody = ({ title, lead = "", actions = "", top = "", blocks = [], dev = "" }) =>
  `${pageHead({ title, lead, actions })}${top}${blocks.map((b) => b.html).join("")}${devNote([dev, ...blocks.map((b) => b.dev)].filter(Boolean).join("<br>"))}`;
