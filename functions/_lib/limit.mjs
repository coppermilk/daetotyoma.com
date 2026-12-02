// «Команда» → «Стоп запусков» (/admin/team/limit/): процент лимита плана Claude и «отключить всех» — представление команды team_limit
// реестра (commands.mjs, задача №345). Решает код воркера go (workers/go/src/limit.mjs); агентам страница и команда не видны.
import { esc, page } from "./html.mjs";
import { pageHead, alertBox } from "./components.mjs";
import { href } from "./nav.mjs";

const at = (ms) => (ms ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Vienna", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(ms) : "");
/** Значение для поля datetime-local по Вене: «ГГГГ-ММ-ДДTЧЧ:ММ». */
const local = (ms) => {
  if (!ms) return "";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Vienna", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
const WEEKDAYS = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
const WINDOWS = [["five_hour", "Окно 5 часов"], ["seven_day", "Неделя"]];
const pct = (w) => Number.isFinite(w?.pct) ? w.pct : 0;

export function limitPage({ d, msg, error = "", now = Date.now() }) {
  const current = href("team.limit");
  const intro = pageHead({ title: "Стоп запусков", lead: "Введи текущий расход лимита Claude из /usage. Для каждого окна можно задать свой порог: когда расход его достигает, запуски приостанавливаются. После сброса расход снова 0 %." });
  if (!d) return page("Стоп запусков", `${intro}<p class="msg">${esc(error || "Состояние не получено.")}</p>`, { current, msg });
  const until = d.stop?.reason === "all" ? "Отключены все — до снятия." : d.stop ? `${esc(WINDOWS.find(([k]) => k === d.stop.reason)?.[1] || d.stop.reason)}, до ${esc(at(d.stop.resets_at))} по Вене.` : "";
  const state = error ? alertBox("bad", "Не сохранено", error) : msg ? alertBox("ok", msg) : d.stop ? alertBox("warn", "Запуски стоят", until) : alertBox("ok", "Запуски идут");
  const five = d.five_hour, week = d.seven_day;
  const slider = (key, title, value, caption, resets) => { const used = pct(value), threshold = Number.isFinite(value?.stop_pct) ? value.stop_pct : 75; return `<section class="limit-window"><h2>${title}</h2><label for="${key}">Сейчас использовано, %</label><input id="${key}" class="limit-used" type="number" name="${key}" min="0" max="100" step="1" value="${used}" aria-describedby="${key}-value ${key}-remaining"><label for="${key}-range">Порог остановки, ${threshold} %</label><div class="limit-track"><progress id="${key}-progress" class="limit-progress" max="100" value="${used}" aria-hidden="true"></progress><input id="${key}-range" class="limit-range" type="range" name="${key}_stop_pct" min="0" max="100" step="1" value="${threshold}" aria-describedby="${key}-threshold"></div><div class="limit-scale"><span>0 %</span><span id="${key}-threshold">стоп: ${threshold} %</span><span>100 %</span></div><p><strong id="${key}-value">использовано ${used} %</strong> · <span id="${key}-remaining">осталось ${100-used} %</span></p>${resets}</section>`; };
  const fiveReset = five?.resets_at > now ? `<p class="muted">Разовое, до ${esc(at(five.resets_at))} по Вене</p><label>Время сброса (Вена)<input type="datetime-local" name="five_hour_resets" value="${esc(local(five.resets_at))}"></label>` : `<p class="muted">${five ? "Сброшено" : "Укажи время сброса для окна 5 часов"}</p><label>Разовое, до <input type="datetime-local" name="five_hour_resets" value=""></label>`;
  const weeklyRule = d.weekly_rule || { weekday: 2, time: "04:00" };
  const fields = `${slider("five_hour", "Окно 5 часов", five, "Израсходовано", fiveReset)}${slider("seven_day", "Неделя", week, "Израсходовано", `<p class="muted">Повторяется каждую неделю</p><div class="grid"><label>День недели<select name="seven_day_weekday">${WEEKDAYS.map((day,i)=>`<option value="${i}"${Number(weeklyRule.weekday)===i?" selected":""}>${day}</option>`).join("")}</select></label><label>Время (Вена)<input type="time" name="seven_day_time" value="${esc(weeklyRule.time)}"></label></div><p class="muted">Следующий сброс: ${esc(at(week?.resets_at))} по Вене</p>` )}`;
  const form = `<form method="post" action="/admin/limit" class="card limit-form" data-limit-form><div class="grid">${fields}</div><p><button type="submit">Сохранить</button><span class="muted" data-limit-status aria-live="polite"></span></p></form><script src="/admin/limit.js" defer></script>`;
  const all = `<form method="post" action="/admin/limit" class="card"><input type="hidden" name="only" value="stop_all"><input type="hidden" name="stop_all" value="${d.stop_all ? "0" : "1"}">
    <p><button type="submit"${d.stop_all ? ' class="light"' : ""}>${d.stop_all ? "Включить всех обратно" : "Отключить всех"}</button></p></form>`;
  const upd = !msg && d.updated_at ? `<p class="muted">Сохранено ${esc(at(Date.parse(d.updated_at)))}</p>` : "";
  return page("Стоп запусков", `${intro}${state}${form}${all}${upd}`, { current, msg });
}

/** Форма → вход команды: кнопка «отключить всех» шлёт только флаг; форма процентов — оба окна (пустое поле — окно убрано). */
export function limitInput(f) {
  if (f?.get("only") === "stop_all") return { stop_all: f.get("stop_all") === "1" };
  const out = {};
  for (const k of ["five_hour", "seven_day"]) { out[k] = f?.get(k) ?? "0"; out[`${k}_stop_pct`] = f?.get(`${k}_stop_pct`) ?? "75"; }
  out.five_hour_resets = f?.get("five_hour_resets") ?? "";
  out.seven_day_weekday = f?.get("seven_day_weekday") ?? "2";
  out.seven_day_time = f?.get("seven_day_time") ?? "04:00";
  return out;
}
