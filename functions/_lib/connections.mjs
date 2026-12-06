// «Фиды» → «Подключения» (/admin/system/connections/, просьба Тёмы №275, задача №329): все внешние приложения одной таблицей —
// подключено ли, последняя удачная синхронизация, когда войти заново; сломалось — красным. Представление команды connections реестра
// (functions/_lib/commands.mjs), правило состояний — shared/connections.mjs. Задачу Тёме ставит крон воркера go, не эта страница.
import { esc, plain, when, page } from "./html.mjs";
import { NETWORK, capabilities } from "../../shared/networks.mjs";
import { pageHead, jsonLink, st, alertBox } from "./components.mjs";

const STATE = {
  ok: ["ok", "работает"], soon: ["warn", "скоро войти заново"], expired: ["bad", "срок входа прошёл"],
  failing: ["bad", "ломается"], off: ["bad", "не подключено"], planned: ["off", "не подключено"],
};
const day = (iso) => when(iso, { day: "2-digit", month: "2-digit", year: "numeric" });

function deadline(r) {
  if (r.state === "planned") return "—";
  if (r.token?.never) return "не истекает";
  if (r.relogin_by) return `${day(r.relogin_by)}${r.days_left != null && r.days_left >= 0 ? `<div class="muted">через ${r.days_left} дн.</div>` : ""}`;
  return r.login ? '<span class="muted">срок неизвестен</span>' : '<span class="muted">без токена</span>';
}

function row(r) {
  const [tone, label] = STATE[r.state] || ["off", r.state];
  // кнопка у каждой сети со входом (просьба Тёмы 06.12): «Подключить» — входа не было, «Переподключить» — войти заново; сломанной — главная кнопка, рабочей — контур
  const enter = r.login_url ? `<div class="conn-act"><a class="btn${r.state === "ok" ? " ghost" : ""}" href="${esc(r.login_url)}">${r.state === "off" ? "Подключить" : "Переподключить"}</a></div>` : "";
  const why = r.reason && !["planned", "ok"].includes(r.state) ? `<div class="muted">${esc(plain(r.reason))}</div>` : "";
  const warn = r.last_sync?.warning ? `<div class="muted">предупреждение: ${esc(plain(r.last_sync.warning))}</div>` : "";
  const sync = r.state === "planned" ? "—" : r.last_ok_at ? when(r.last_ok_at) : '<span class="down">нет в журнале</span>';
  // на телефоне (≤600) две колонки: синхронизация и срок входа — строкой под состоянием
  const phone = r.state === "planned" ? "" : `<div class="muted m-only">синхронизация: ${sync} · войти до: ${r.relogin_by ? day(r.relogin_by) : deadline(r)}</div>`;
  const can = NETWORK[r.id] ? capabilities(NETWORK[r.id]).join(", ") : "";
  return `<tr><td><b>${esc(r.name)}</b>${can ? `<div class="muted">${esc(can)}</div>` : ""}</td><td>${st(label, tone)}${why}${warn}${phone}${enter}</td><td class="m-hide">${sync}</td><td class="m-hide">${deadline(r)}</td></tr>`;
}

export function connectionsPage({ c, msg, error = "" }) {
  const current = "/admin/system/connections/";
  const intro = pageHead({ title: "Подключения", lead: 'Справочник сетей: что каждая умеет (лента, аудитория, публикация), работает ли, когда последний раз удачно синхронизировалось и до какого дня войти заново. Красное — сломано; на такую сеть ставится задача на доске (одна на сбой). Подробности сбоев — <a href="/admin/system/data/log/">Журнал</a>.', dev: `${jsonLink("connections")}.` });
  if (!c) return page("Подключения", `${intro}<p class="msg">${esc(error || "Состояние не получено.")}</p>`, { current, msg });
  const red = c.rows.filter((r) => ["expired", "failing", "off"].includes(r.state)).length;
  const head = red ? alertBox("bad", `Сломано: ${red}`, "Ниже — что именно и где войти заново.") : alertBox("ok", "Все подключённые работают");
  return page("Подключения", `${intro}${head}<div class="card"><table><tr><th>Приложение</th><th>Сейчас</th><th class="m-hide">Удачная синхронизация</th><th class="m-hide">Войти заново до</th></tr>${c.rows.map(row).join("")}</table></div>`, { current, msg });
}
