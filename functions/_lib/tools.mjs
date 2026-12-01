// «Команда» → «Табель» → «Инструменты»: заявки ролей «нужен инструмент» (слова Тёмы 29.11.2026, №269 п.12: «запрос на инсрументы,
// у агентов иногда нету интернета/скилов знаний, нужно сделать простую систему автоматической настройки этого.»; задачи №298, №344).
// Заявка — корневая заметка доски с тегом TOOL_TAG; своей таблицы нет: список — та же выборка доски по тегу (команда tool_requests),
// поля заявки — строки текста «НЕТ: …» и «ТЁМЕ: …» (docs/BOARD.md, «Заявки на инструменты»). Страница без скриптов: всё рисует сервер.
import { esc } from "./html.mjs";

export const TOOL_TAG = "нужен-инструмент";
/** Чего нет у роли: id — для фильтров и MCP, слова — для страницы. Первое слово строки «НЕТ:» или слово в тексте решает вид. */
export const LACKS = [
  ["internet", "интернет", /интернет|сеть|прокси|proxy|домен|host|curl|fetch|403|не открыва/i],
  ["skill", "скилл", /скилл|skill|знани|доктрин|инструкци/i],
  ["access", "доступ", /доступ|токен|ключ|секрет|парол|oauth|прав[оа]|access|token|key/i],
];
const LACK_NAME = Object.fromEntries([...LACKS.map(([id, name]) => [id, name]), ["other", "другое"]]);
const line = (text, re) => String(text ?? "").split(/\r?\n/).map((s) => s.trim()).find((s) => re.test(s))?.replace(re, "").trim() || "";
const NEED_RE = /^(?:нет|нужно|нужен|нужна|не хватает)\s*:\s*/i;
const FIX_RE = /^(?:тёме|теме|сделать тёме|сделать теме|что сделать тёме)\s*:\s*/i;
const firstLine = (text) => String(text ?? "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
const clip = (s, n) => { const a = [...String(s ?? "")]; return a.length > n ? `${a.slice(0, n - 1).join("")}…` : a.join(""); };

/** Вид нехватки: по строке «НЕТ:», без неё — по всему тексту; ничего не подошло — other. */
export function lackOf(need, text = "") {
  for (const src of [need, text]) for (const [id, , re] of LACKS) if (src && re.test(src)) return id;
  return "other";
}

/** Заявка из заметки доски: кто просит, чего нет, что сделать Тёме, есть ли ответ. Закрыта — в архиве или задача сделана. */
export function toolRequest(n) {
  const need = line(n.text, NEED_RE), fix = line(n.text, FIX_RE);
  const lack = lackOf(need, n.text);
  const closed = !!n.archived || ["done", "approved", "rejected"].includes(n.status);
  const state = closed ? "closed" : (n.replies || 0) > 0 ? "answered" : "waiting";
  return {
    id: n.id, ...(n.task_no ? { no: n.task_no } : {}), role: n.role || null, author: n.author || null, at: n.created_at || null,
    lack, lack_name: LACK_NAME[lack], need: clip(need || firstLine(n.text), 300), fix: fix ? clip(fix, 300) : null,
    replies: n.replies || 0, state, ...(n.archived ? { archive_note: n.archive_note || null } : {}),
  };
}

/** Список заявок по выборке доски: новые сверху, сначала ждущие ответа; счётчики по состоянию и виду. */
export function toolRequests(notes = []) {
  const ORDER = { waiting: 0, answered: 1, closed: 2 };
  const rows = (notes || []).filter((n) => n && !n.hidden).map(toolRequest)
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || String(b.at).localeCompare(String(a.at)) || b.id - a.id);
  const count = (f) => rows.filter(f).length;
  return {
    tag: TOOL_TAG, total: rows.length,
    waiting: count((r) => r.state === "waiting"), answered: count((r) => r.state === "answered"), closed: count((r) => r.state === "closed"),
    no_fix: count((r) => r.state !== "closed" && !r.fix),
    by_lack: Object.fromEntries([...LACKS.map(([id]) => id), "other"].map((id) => [id, count((r) => r.lack === id && r.state !== "closed")])),
    requests: rows,
  };
}

const STATE_NAME = { waiting: "ждёт ответа", answered: "есть ответ", closed: "закрыта" };
const roleName = (roles, id) => roles.find((r) => r.id === id)?.name || id || "—";
const day = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "");

/** Разметка подраздела «Инструменты»: строка-итог, как подать заявку, таблица (на телефоне — карточки строк). */
export function toolsBody({ m, base = "/admin/dashboard", roles = [], error = "" }) {
  const head = `<p class="muted tl-intro">Заявки ролей, которым не хватает интернета, скилла или доступа. Роль подаёт заявку заметкой с тегом <code>#${esc(TOOL_TAG)}</code> и строками «НЕТ: …» и «ТЁМЕ: …» — что сделать за 5 минут. Закрыть — ответить в треде или убрать в архив.</p>`;
  if (!m) return `${error ? `<p class="msg">${esc(error)}</p>` : ""}${head}`;
  const kpi = [["ждут ответа", m.waiting, m.waiting ? " tl-bad" : ""], ["с ответом", m.answered, ""], ["закрыто", m.closed, ""], ["без «ТЁМЕ:»", m.no_fix, m.no_fix ? " tl-warn" : ""]]
    .map(([label, n, cls]) => `<div class="card kpi${cls}"><b>${n}</b><span>${label}</span></div>`).join("");
  const lacks = Object.entries(m.by_lack).filter(([, n]) => n).map(([id, n]) => `${esc(LACK_NAME[id])} ${n}`).join(" · ");
  const rows = m.requests.map((r) => `<tr class="tl-${r.state}">
<td class="tl-no"><a href="${base}/${r.id}">${r.no ? `№${r.no}` : `#${r.id}`}</a><small>${day(r.at)}</small></td>
<td>${esc(roleName(roles, r.role))}</td>
<td><span class="tl-lack">${esc(r.lack_name)}</span> ${esc(r.need)}</td>
<td data-l="Тёме">${r.fix ? esc(r.fix) : '<span class="muted">не указано</span>'}</td>
<td class="tl-state">${STATE_NAME[r.state]}${r.replies ? ` · ответов ${r.replies}` : ""}</td></tr>`).join("");
  const table = m.requests.length
    ? `<div class="tl-wrap"><table class="tl-table"><thead><tr><th scope="col">заявка</th><th scope="col">роль</th><th scope="col">чего нет</th><th scope="col">что сделать Тёме</th><th scope="col">состояние</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="kb-empty">Заявок пока нет.</p>';
  return `${error ? `<p class="msg">${esc(error)}</p>` : ""}${head}
<div class="tl-kpis">${kpi}</div>${lacks ? `<p class="muted">открытые по видам: ${lacks}</p>` : ""}
<section class="card" aria-label="Заявки на инструменты">${table}</section>`;
}

export const TOOLS_CSS = `
.tl-intro{max-width:86ch;margin:6px 0 8px}
.tl-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:8px 0}
.tl-wrap{overflow-x:auto}.tl-kpis .card{margin:0}
.tl-kpis .kpi{display:flex;flex-direction:column;gap:2px;padding:10px 12px}.tl-kpis .kpi b{font-size:22px;font-variant-numeric:tabular-nums}.tl-kpis .kpi span{font-size:12px;color:var(--mute)}
.tl-kpis .tl-bad b{color:var(--bad)}.tl-kpis .tl-warn b{color:var(--warn)}
.tl-table{width:100%;border-collapse:collapse;font-size:13px}.tl-table th,.tl-table td{padding:6px 8px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
.tl-table th{font-size:12px;color:var(--mute);font-weight:600}.tl-no a{font-weight:700}.tl-no small{display:block;color:var(--mute)}
.tl-lack{display:inline-block;padding:1px 6px;border:1px solid var(--line2);border-radius:4px;font-size:11px;color:var(--accent)}
.tl-closed{opacity:.6}.tl-waiting .tl-state{color:var(--warn)}
@media(max-width:600px){.tl-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
.tl-table thead{display:none}.tl-table,.tl-table tbody,.tl-table tr,.tl-table td{display:block;width:auto}
.tl-table tr{padding:8px 0;border-bottom:1px solid var(--line)}.tl-table td{border:0;padding:2px 0}.tl-no small{display:inline;margin-left:6px}.tl-table td[data-l]::before{content:attr(data-l) ": ";color:var(--mute)}}
`;
