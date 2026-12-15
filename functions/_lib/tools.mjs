// «Команда» → «Доска» → «Заявки» (бывш. «Табель» → «Инструменты»): заявки ролей «нужен инструмент» (слова Тёмы 29.11.2026, №269 п.12: «запрос на инсрументы,
// у агентов иногда нету интернета/скилов знаний, нужно сделать простую систему автоматической настройки этого.»; задачи №298, №344).
// Заявка — корневая заметка доски с тегом TOOL_TAG; своей таблицы нет: список — та же выборка доски по тегу (команда tool_requests),
// поля заявки — строки текста «НЕТ: …» и «ТЁМЕ: …» (docs/BOARD.md, «Заявки на инструменты»). Страница без скриптов: всё рисует сервер.
import { esc, whenDay } from "./html.mjs";
import { t, asContent } from "../../shared/phrases/admin.mjs";

export const TOOL_TAG = "нужен-инструмент";
/** A kind of lack: [id, its name — a phrase read in the language of the request each time it is asked for, the words it is
 *  recognized by]. @param {string} id @param {() => string} name @param {RegExp} re @returns {[string, string, RegExp]} */
const lackKind = (id, name, re) => {
  /** @type {[string, string, RegExp]} */
  const kind = [id, "", re];
  return Object.defineProperty(kind, 1, { get: name, enumerable: true });
};
/** Чего нет у роли: id — для фильтров и MCP, слова — для страницы. Первое слово строки «НЕТ:» или слово в тексте решает вид.
 *  @type {Array<[string, string, RegExp]>} */
export const LACKS = [
  lackKind(
    "internet",
    () => t("tools.lackInternet"),
    /интернет|сеть|прокси|proxy|домен|host|curl|fetch|403|не открыва/i,
  ),
  lackKind("skill", () => t("tools.lackSkill"), /скилл|skill|знани|доктрин|инструкци/i),
  lackKind("access", () => t("tools.lackAccess"), /доступ|токен|ключ|секрет|парол|oauth|прав[оа]|access|token|key/i),
];
/** The name of a kind of lack by its id, other included. */
const lackName = (id) => (id === "other" ? t("tools.lackOther") : LACKS.find(([k]) => k === id)?.[1]);
const line = (text, re) =>
  String(text ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => re.test(s))
    ?.replace(re, "")
    .trim() || "";
const NEED_RE = /^(?:нет|нужно|нужен|нужна|не хватает)\s*:\s*/i;
const FIX_RE = /^(?:тёме|теме|сделать тёме|сделать теме|что сделать тёме)\s*:\s*/i;
const firstLine = (text) =>
  String(text ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean) || "";
const clip = (s, n) => {
  const a = [...String(s ?? "")];
  return a.length > n ? `${a.slice(0, n - 1).join("")}…` : a.join("");
};

/** Вид нехватки: по строке «НЕТ:», без неё — по всему тексту; ничего не подошло — other. */
export function lackOf(need, text = "") {
  for (const src of [need, text]) for (const [id, , re] of LACKS) if (src && re.test(src)) return id;
  return "other";
}

/** Заявка из заметки доски: кто просит, чего нет, что сделать Тёме, есть ли ответ. Закрыта — в архиве или задача сделана. */
export function toolRequest(n) {
  const need = line(n.text, NEED_RE),
    fix = line(n.text, FIX_RE);
  const lack = lackOf(need, n.text);
  const closed = !!n.archived || ["done", "approved", "rejected"].includes(n.status);
  const state = closed ? "closed" : (n.replies || 0) > 0 ? "answered" : "waiting";
  return {
    id: n.id,
    ...(n.task_no ? { no: n.task_no } : {}),
    role: n.role || null,
    author: n.author || null,
    at: n.created_at || null,
    lack,
    lack_name: lackName(lack),
    need: clip(need || firstLine(n.text), 300),
    fix: fix ? clip(fix, 300) : null,
    replies: n.replies || 0,
    state,
    ...(n.archived ? { archive_note: n.archive_note || null } : {}),
  };
}

/** Список заявок по выборке доски: новые сверху, сначала ждущие ответа; счётчики по состоянию и виду. */
export function toolRequests(notes = []) {
  const ORDER = { waiting: 0, answered: 1, closed: 2 };
  const rows = (notes || [])
    .filter((n) => n && !n.hidden)
    .map(toolRequest)
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || String(b.at).localeCompare(String(a.at)) || b.id - a.id);
  const count = (f) => rows.filter(f).length;
  return {
    tag: TOOL_TAG,
    total: rows.length,
    waiting: count((r) => r.state === "waiting"),
    answered: count((r) => r.state === "answered"),
    closed: count((r) => r.state === "closed"),
    no_fix: count((r) => r.state !== "closed" && !r.fix),
    by_lack: Object.fromEntries(
      [...LACKS.map(([id]) => id), "other"].map((id) => [id, count((r) => r.lack === id && r.state !== "closed")]),
    ),
    requests: rows,
  };
}

const STATE_NAME = {
  get waiting() {
    return t("tools.stateWaiting");
  },
  get answered() {
    return t("tools.stateAnswered");
  },
  get closed() {
    return t("tools.stateClosed");
  },
};
const roleName = (roles, id) => roles.find((r) => r.id === id)?.name || id || "—";
const day = (iso) => (iso ? whenDay(iso) : ""); // один формат даты: html.mjs

/** Разметка подраздела «Инструменты»: строка-итог, как подать заявку, таблица (на телефоне — карточки строк). */
export function toolsBody({ m, base = "/admin/dashboard", roles = [], error = "" }) {
  const head = `<p class="muted tl-intro">${t("tools.introHtml", { tag: esc(asContent(TOOL_TAG)) })}</p>`;
  if (!m) return `${error ? `<p class="msg">${esc(error)}</p>` : ""}${head}`;
  const kpi = [
    [t("tools.kpiWaiting"), m.waiting, m.waiting ? " tl-bad" : ""],
    [t("tools.kpiAnswered"), m.answered, ""],
    [t("tools.kpiClosed"), m.closed, ""],
    [t("tools.kpiNoFix"), m.no_fix, m.no_fix ? " tl-warn" : ""],
  ]
    .map(([label, n, cls]) => `<div class="card kpi${cls}"><b>${n}</b><span>${label}</span></div>`)
    .join("");
  const lacks = Object.entries(m.by_lack)
    .filter(([, n]) => n)
    .map(([id, n]) => `${esc(lackName(id))} ${n}`)
    .join(" · ");
  const rows = m.requests
    .map(
      (r) => `<tr class="tl-${r.state}">
<td class="tl-no"><a href="${base}/${r.id}">${r.no ? `№${r.no}` : `#${r.id}`}</a><small>${day(r.at)}</small></td>
<td>${esc(roleName(roles, r.role))}</td>
<td><span class="tl-lack">${esc(r.lack_name)}</span> ${esc(r.need)}</td>
<td data-l="${t("tools.forTyoma")}">${r.fix ? esc(r.fix) : `<span class="muted">${t("tools.notGiven")}</span>`}</td>
<td class="tl-state">${STATE_NAME[r.state]}${r.replies ? ` · ${t("board.repliesCount", { count: r.replies })}` : ""}</td></tr>`,
    )
    .join("");
  const table = m.requests.length
    ? `<div class="tl-wrap"><table class="tl-table"><thead><tr><th scope="col">${t("tools.colRequest")}</th><th scope="col">${t("tools.colRole")}</th><th scope="col">${t("tools.colLack")}</th><th scope="col">${t("tools.colFix")}</th><th scope="col">${t("tools.colState")}</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p class="kb-empty">${t("tools.none")}</p>`;
  return `${error ? `<p class="msg">${esc(error)}</p>` : ""}${head}
<div class="tl-kpis">${kpi}</div>${lacks ? `<p class="muted">${t("tools.byLack", { list: lacks })}</p>` : ""}
<section class="card" aria-label="${t("tools.section")}">${table}</section>`;
}
