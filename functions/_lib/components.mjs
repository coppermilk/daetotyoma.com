// Компоненты админки — одиннадцать общих блоков (docs/ADMIN.md, «Дизайн-система»): кнопка, чип статуса, чип агента (tchip.mjs),
// таблица, карточка, вкладки, форма, плашка-тревога, пустое состояние, боковая панель, шапка страницы. Здесь — разметка тех, у
// кого она своя; стили всех — public/admin/assets/admin.css, раздел 4. Модуль зависит только от html.mjs: его берут и отрисовщики,
// которые импортирует реестр команд (иначе круг импортов).
import { esc, fmtN, when, plain } from "./html.mjs";

/** Чип статуса: слово и точка; tone — ok · bad · warn · info · off (без заливки) или пусто. Цвет — не единственный признак. */
export const st = (label, tone = "") => `<span class="st${tone ? ` ${tone}` : ""}">${esc(label)}</span>`;
/** Блок «Для разработчика»: пути к файлам, JSON-адреса и имена функций — свёрнуто, основной текст пишется для человека. html — готовая разметка. */
export const devNote = (html) => (html ? `<details class="dev"><summary>Для разработчика</summary><div>${html}</div></details>` : "");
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
  alertBox("bad", `${what}: не получилось`, esc(error || "нет ответа"), retry ? `<a class="btn ghost" href="${esc(retry)}">Повторить</a>` : "");
/** Вкладки внутри страницы: items — [[адрес, подпись, число?]], cur — адрес текущей. */
export const tabs = (items, cur, label = "Вид страницы") =>
  `<nav class="tabs" aria-label="${esc(label)}">${items.map(([to, name, n]) => `<a href="${esc(to)}"${to === cur ? ' class="cur" aria-current="page"' : ""}>${esc(name)}${n != null ? `<span class="n">${fmtN(n)}</span>` : ""}</a>`).join("")}</nav>`;
/** Плашка «показана копия»: какие блоки пришли не живьём (сервис не ответил) и от какого времени копия (cache.mjs); stale —
 *  [{ name, at, error }], retry — адрес «Обновить» (страница с ?fresh=1 спрашивает сервисы заново). */
export const staleNote = (stale = [], retry = "") => (stale.length
  ? alertBox("warn", "Часть данных — последняя удачная копия", `${stale.map((x) => `${esc(x.name)} — от ${when(x.at, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`).join("; ")}. Сервис не ответил${stale[0].error ? `: ${esc(plain(stale[0].error).slice(0, 200))}` : ""}.`, retry ? `<a class="btn ghost" href="${esc(retry)}">Обновить</a>` : "")
  : "");
