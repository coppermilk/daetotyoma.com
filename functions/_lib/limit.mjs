// «Версии» → «Стоп запусков» (/admin/limit/): процент лимита плана Claude и «отключить всех» — представление команды team_limit
// реестра (commands.mjs, задача №345). Решает код воркера go (workers/go/src/limit.mjs); агентам страница и команда не видны.
import { esc, page } from "./html.mjs";

const at = (ms) => (ms ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Vienna", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(ms) : "");
/** Значение для поля datetime-local по Вене: «ГГГГ-ММ-ДДTЧЧ:ММ». */
const local = (ms) => {
  if (!ms) return "";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Vienna", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
const WINDOWS = [["five_hour", "Окно 5 часов"], ["seven_day", "Неделя"]];

export function limitPage({ d, msg, error = "" }) {
  const current = "/admin/limit/";
  const intro = `<h1>Стоп запусков</h1><p class="muted">Процент — из Claude Code (/usage) или claude.ai/settings/usage: сервер сам его не видит. При ${d?.stop_pct ?? 75} % и больше хотя бы одного окна будильник никого не будит, роль, пришедшая по расписанию, сразу заканчивает, тебе — одна задача. Время сброса прошло — работа продолжается сама.</p>`;
  if (!d) return page("Стоп запусков", `${intro}<p class="msg">${esc(error || "Состояние не получено.")}</p>`, { current, msg });
  const state = d.stop
    ? `<p class="down"><b>Запуски стоят</b>: ${d.stop.reason === "all" ? "отключены все — до снятия" : `${esc(WINDOWS.find(([k]) => k === d.stop.reason)?.[1] || d.stop.reason)}, до ${esc(at(d.stop.resets_at))} по Вене`}</p>`
    : `<p class="up"><b>Запуски идут</b></p>`;
  const fields = WINDOWS.map(([k, name]) => `<label>${name}, %<br><input type="number" name="${k}" min="0" max="100" step="1" inputmode="decimal" value="${d[k] ? esc(d[k].pct) : ""}"></label>
    <label>сброс (Вена)<br><input type="datetime-local" name="${k}_resets" value="${d[k] ? esc(local(d[k].resets_at)) : ""}"></label>`).join("");
  const form = `<form method="post" action="/admin/limit" class="card"><div class="limit-grid">${fields}</div>
    <p><button type="submit">Сохранить проценты</button></p></form>`;
  const all = `<form method="post" action="/admin/limit" class="card"><input type="hidden" name="only" value="stop_all"><input type="hidden" name="stop_all" value="${d.stop_all ? "0" : "1"}">
    <p><button type="submit"${d.stop_all ? ' class="light"' : ""}>${d.stop_all ? "Включить всех обратно" : "Отключить всех"}</button></p></form>`;
  const upd = d.updated_at ? `<p class="muted">Обновлено ${esc(at(Date.parse(d.updated_at)))}${d.by ? ` · ${esc(d.by)}` : ""}</p>` : "";
  const css = `<style>.limit-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.limit-grid input{width:100%;box-sizing:border-box;font-size:16px}@media (max-width:600px){.limit-grid{grid-template-columns:1fr}}</style>`;
  return page("Стоп запусков", `${css}${intro}${state}${form}${all}${upd}`, { current, msg });
}

/** Форма → вход команды: кнопка «отключить всех» шлёт только флаг; форма процентов — оба окна (пустое поле — окно убрано). */
export function limitInput(f) {
  if (f?.get("only") === "stop_all") return { stop_all: f.get("stop_all") === "1" };
  const out = {};
  for (const [k] of WINDOWS) { out[k] = f?.get(k) ?? ""; out[`${k}_resets`] = f?.get(`${k}_resets`) ?? ""; }
  return out;
}
