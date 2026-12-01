// «Фиды» → «Подключения» (/admin/feeds/connections/, просьба Тёмы №275, задача №329): все внешние приложения одной таблицей —
// подключено ли, последняя удачная синхронизация, когда войти заново; сломалось — красным. Представление команды connections реестра
// (functions/_lib/commands.mjs), правило состояний — shared/connections.mjs. Задачу Тёме ставит крон воркера go, не эта страница.
import { esc, when, page, ARROW } from "./html.mjs";

const STATE = {
  ok: ["up", "работает"], soon: ["warn", "скоро войти заново"], expired: ["down", "срок входа прошёл"],
  failing: ["down", "ломается"], off: ["down", "не подключено"], planned: ["muted", "не подключено"],
};
const day = (iso) => when(iso, { day: "2-digit", month: "2-digit", year: "numeric" });

function deadline(r) {
  if (r.state === "planned") return "—";
  if (r.token?.never) return "не истекает";
  if (r.relogin_by) return `${day(r.relogin_by)}${r.days_left != null && r.days_left >= 0 ? `<div class="muted">через ${r.days_left} дн.</div>` : ""}`;
  return r.login ? '<span class="muted">срок неизвестен</span>' : '<span class="muted">без токена</span>';
}

function row(r) {
  const [cls, label] = STATE[r.state] || ["muted", r.state];
  const enter = r.login_url && r.state !== "ok" ? `<div><a href="${esc(r.login_url)}">Войти заново ${ARROW}</a></div>` : "";
  const why = r.reason && !["planned", "ok"].includes(r.state) ? `<div class="muted">${esc(r.reason)}</div>` : "";
  const warn = r.last_sync?.warning ? `<div class="muted">предупреждение: ${esc(r.last_sync.warning)}</div>` : "";
  const sync = r.state === "planned" ? "—" : r.last_ok_at ? when(r.last_ok_at) : '<span class="down">нет в журнале</span>';
  // на телефоне (≤600) две колонки: синхронизация и срок входа — строкой под состоянием
  const phone = r.state === "planned" ? "" : `<div class="muted m-only">синхронизация: ${sync} · войти до: ${r.relogin_by ? day(r.relogin_by) : deadline(r)}</div>`;
  return `<tr><td><b>${esc(r.name)}</b></td><td><span class="${cls}">${esc(label)}</span>${why}${warn}${phone}${enter}</td><td class="m-hide">${sync}</td><td class="m-hide">${deadline(r)}</td></tr>`;
}

export function connectionsPage({ c, msg, error = "" }) {
  const current = "/admin/feeds/connections/";
  const intro = `<h1>Подключения</h1><p class="muted">Каждое приложение: работает ли, когда последний раз удачно синхронизировалось и до какого дня войти заново. Красное — сломано; на такую сеть крон ставит задачу на доске (одну на сбой). Подробности сбоев — <a href="/admin/feeds/log/">Журнал</a>, JSON — <a href="/admin/api/connections">/admin/api/connections</a>.</p>`;
  if (!c) return page("Подключения", `${intro}<p class="msg">${esc(error || "Состояние не получено.")}</p>`, { current, msg });
  const red = c.rows.filter((r) => ["expired", "failing", "off"].includes(r.state)).length;
  const head = red ? `<p class="msg down">Сломано: ${red}. Ниже — что именно и где войти заново.</p>` : `<p class="msg">Все подключённые работают.</p>`;
  return page("Подключения", `${intro}${head}<div class="card"><table><tr><th>Приложение</th><th>Сейчас</th><th class="m-hide">Удачная синхронизация</th><th class="m-hide">Войти заново до</th></tr>${c.rows.map(row).join("")}</table></div>`, { current, msg });
}
