// «Команда» → «Расход», блок «Лимиты и стоп запусков» (/admin/team/spend/#limit): процент лимита плана Claude и «отключить всех» — представление команды team_limit
// реестра (commands.mjs, задача №345). Решает код воркера go (workers/go/src/limit.mjs); агентам страница и команда не видны.
import { esc, page } from "./html.mjs";
import { pageHead, alertBox } from "./components.mjs";
import { href } from "./nav.mjs";

const at = (ms) =>
  ms
    ? new Intl.DateTimeFormat("ru-RU", {
        timeZone: "Europe/Vienna",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(ms)
    : "";
/** Значение для поля datetime-local по Вене: «ГГГГ-ММ-ДДTЧЧ:ММ». */
const local = (ms) => {
  if (!ms) return "";
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Vienna",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ms)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
const WEEKDAYS = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
const WINDOWS = [
  ["five_hour", "Окно 5 часов"],
  ["seven_day", "Неделя"],
  ["gateway", "Шлюз AI"],
];
const pct = (w) => (Number.isFinite(w?.pct) ? w.pct : 0);

export function limitPage({ d, msg, error = "", now = Date.now(), wrap = page }) {
  const current = href("team.spend");
  const intro = pageHead({
    title: "Стоп запусков",
    lead: "Процент лимита Claude сервер сам не видит: его показывает только Claude Code. Пока он открыт в терминале в папке сайта, процент приходит сюда сам; иначе его вводят из /usage. Ещё сервер сам узнаёт, что сессия роли упёрлась в лимит: тогда окно встаёт на 100 % до сброса. Для каждого окна свой порог: расход его достиг — запуски приостанавливаются. После сброса расход неизвестен, пока его не ввели. Третья строка — расход Cloudflare AI Gateway за месяц: его воркер читает сам.",
  });
  if (!d)
    return wrap("Стоп запусков", `${intro}<p class="msg">${esc(error || "Состояние не получено.")}</p>`, {
      current,
      msg,
    });
  const until =
    d.stop?.reason === "all"
      ? "Отключены все — до снятия."
      : d.stop
        ? `${esc(WINDOWS.find(([k]) => k === d.stop.reason)?.[1] || d.stop.reason)}, до ${esc(at(d.stop.resets_at))} по Вене.`
        : "";
  const state = error
    ? alertBox("bad", "Не сохранено", error)
    : msg
      ? alertBox("ok", msg)
      : d.stop
        ? alertBox("warn", "Запуски стоят", until)
        : alertBox("ok", "Запуски идут");
  const five = d.five_hour,
    week = d.seven_day;
  // known — число окна введено или пришло от сессии и окно ещё идёт; иначе расход неизвестен: поле пустое, 0 % не показываем
  const knownOf = (key, value) => !!value && value.resets_at > now && (key !== "seven_day" || value.known !== false);
  const sourceOf = (value) => {
    const when = value.at ? ` ${esc(at(value.at))} по Вене` : "";
    return value.src === "status"
      ? `из Claude Code в терминале${when}`
      : value.src === "session"
        ? `сессия роли упёрлась в лимит${when}${value.probe ? "; время сброса из текста ошибки не разобрано — после него одна роль попробует снова" : ""}`
        : `введено вручную${when}`;
  };
  const slider = (key, title, value, caption, resets) => {
    const known = knownOf(key, value),
      used = known ? pct(value) : 0,
      threshold = Number.isFinite(value?.stop_pct) ? value.stop_pct : 75;
    const usage = known
      ? `<p><strong id="${key}-value">использовано ${used} %</strong> <span id="${key}-remaining">· осталось ${100 - used} %</span></p><p class="muted">${sourceOf(value)}</p>`
      : `<p><strong id="${key}-value">расход неизвестен</strong> <span id="${key}-remaining"></span></p><p class="muted">Нет данных${value && value.resets_at > 0 && value.resets_at <= now ? " после сброса" : ""}: посмотри /usage в Claude Code и введи процент.</p>`;
    return `<section class="limit-window"><h2>${title}</h2><label for="${key}">Сейчас использовано, %</label><input id="${key}" class="limit-used" type="number" name="${key}" min="0" max="100" step="0.1" value="${known ? used : ""}" placeholder="нет данных" aria-describedby="${key}-value ${key}-remaining"><label for="${key}-range">Порог остановки, ${threshold} %</label><div class="limit-track"><progress id="${key}-progress" class="limit-progress" max="100" value="${used}" aria-hidden="true"></progress><input id="${key}-range" class="limit-range" type="range" name="${key}_stop_pct" min="0" max="100" step="1" value="${threshold}" aria-describedby="${key}-threshold"></div><div class="limit-scale"><span>0 %</span><span id="${key}-threshold">стоп: ${threshold} %</span><span>100 %</span></div>${usage}${resets}</section>`;
  };
  const fiveReset =
    five?.resets_at > now
      ? `<p class="muted">Разовое, до ${esc(at(five.resets_at))} по Вене</p><label>Время сброса (Вена)<input type="datetime-local" name="five_hour_resets" value="${esc(local(five.resets_at))}"></label>`
      : `<p class="muted">${five?.resets_at > 0 ? "Сброшено" : "Укажи время сброса для окна 5 часов"}</p><label>Разовое, до <input type="datetime-local" name="five_hour_resets" value=""></label>`;
  const weeklyRule = d.weekly_rule || { weekday: 2, time: "04:00" };
  const g = d.gateway || { cap_usd: 20, stop_pct: 75, spend_usd: null, pct: null };
  const gUsed = Number.isFinite(g.pct) ? Math.min(100, g.pct) : 0;
  const gState = g.error
    ? `<p class="muted">Не удалось прочитать расход${Number.isFinite(g.spend_usd) ? " — показано прежнее число" : ""}: ${esc(g.error)}</p>`
    : "";
  const gStamp = g.fetched_at
    ? `Обновлено ${esc(at(Date.parse(g.fetched_at)))} по Вене`
    : "Расход ещё не прочитан (воркер читает раз в час)";
  const gateway = `<section class="limit-window"><h2>Шлюз AI (Cloudflare)</h2><label for="gateway_cap_usd">Потолок за месяц, $</label><input id="gateway_cap_usd" class="limit-cap" type="number" name="gateway_cap_usd" min="1" max="100000" step="1" value="${esc(String(g.cap_usd))}"><label for="gateway-range">Порог остановки, ${esc(String(g.stop_pct))} %</label><div class="limit-track"><progress id="gateway-progress" class="limit-progress" max="100" value="${gUsed}" aria-hidden="true"></progress><input id="gateway-range" class="limit-range" type="range" name="gateway_stop_pct" min="0" max="100" step="1" value="${esc(String(g.stop_pct))}" aria-describedby="gateway-threshold"></div><div class="limit-scale"><span>0 %</span><span id="gateway-threshold">стоп: ${esc(String(g.stop_pct))} %</span><span>100 %</span></div><p><strong>${Number.isFinite(g.spend_usd) ? `шлюз: ${esc(g.spend_usd.toFixed(2))} $ из ${esc(String(g.cap_usd))} $` : `шлюз: нет данных (потолок ${esc(String(g.cap_usd))} $)`}</strong>${Number.isFinite(g.pct) ? ` · ${esc(String(Math.round(g.pct * 10) / 10))} %` : ""}</p><p class="muted">${gStamp}. Оценка Cloudflare по токенам за месяц (UTC), не счёт провайдера; обнуляется ${esc(at(g.resets_at))} по Вене.</p>${gState}</section>`;
  const fields = `${slider("five_hour", "Окно 5 часов", five, "Израсходовано", fiveReset)}${slider("seven_day", "Неделя", week, "Израсходовано", `<p class="muted">Повторяется каждую неделю</p><div class="grid"><label>День недели<select name="seven_day_weekday">${WEEKDAYS.map((day, i) => `<option value="${i}"${Number(weeklyRule.weekday) === i ? " selected" : ""}>${day}</option>`).join("")}</select></label><label>Время (Вена)<input type="time" name="seven_day_time" value="${esc(weeklyRule.time)}"></label></div><p class="muted">Следующий сброс: ${esc(at(week?.resets_at))} по Вене</p>`)}${gateway}`;
  const form = `<form method="post" action="/admin/limit" class="card limit-form" data-limit-form><div class="grid">${fields}</div><p><button type="submit">Сохранить</button><span class="muted" data-limit-status aria-live="polite"></span></p></form><script src="/admin/limit.js" defer></script>`;
  const all = `<form method="post" action="/admin/limit" class="card"><input type="hidden" name="only" value="stop_all"><input type="hidden" name="stop_all" value="${d.stop_all ? "0" : "1"}">
    <p><button type="submit"${d.stop_all ? ' class="light"' : ""}>${d.stop_all ? "Включить всех обратно" : "Отключить всех"}</button></p></form>`;
  const upd = !msg && d.updated_at ? `<p class="muted">Сохранено ${esc(at(Date.parse(d.updated_at)))}</p>` : "";
  return wrap("Стоп запусков", `${intro}${state}${form}${all}${upd}`, { current, msg });
}

/** Форма → вход команды: кнопка «отключить всех» шлёт только флаг; форма процентов — оба окна (пустое поле — окно убрано). */
export function limitInput(f) {
  if (f?.get("only") === "stop_all") return { stop_all: f.get("stop_all") === "1" };
  // строка состояния Claude Code (scripts/limit-status.mjs) шлёт только то, что прочла: чего в форме нет, то остаётся прежним
  if (f?.get("src") === "status") {
    const out = { src: "status" };
    for (const k of ["five_hour", "five_hour_resets", "seven_day", "seven_day_weekday", "seven_day_time"])
      if (f.has(k)) out[k] = k === "seven_day_weekday" ? Number(f.get(k)) : f.get(k);
    return out;
  }
  const out = {};
  for (const k of ["five_hour", "seven_day"]) {
    out[k] = f?.get(k) ?? "0";
    out[`${k}_stop_pct`] = f?.get(`${k}_stop_pct`) ?? "75";
  }
  out.five_hour_resets = f?.get("five_hour_resets") ?? "";
  out.seven_day_weekday = f?.get("seven_day_weekday") ?? "2";
  out.seven_day_time = f?.get("seven_day_time") ?? "04:00";
  if (f?.has?.("gateway_cap_usd")) out.gateway_cap_usd = f.get("gateway_cap_usd");
  if (f?.has?.("gateway_stop_pct")) out.gateway_stop_pct = f.get("gateway_stop_pct");
  return out;
}
