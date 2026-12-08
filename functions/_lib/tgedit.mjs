// Раздел «Правки канала» админки (/admin/settings/status/?log=edits#log): архив выполненного движком и пропущенное с причиной — представление команды
// tgedit реестра (commands.mjs). Тексты пакетов — чужой ввод: на страницу только через esc.
import { esc, when, page } from "./html.mjs";
import { pageHead, jsonLink } from "./components.mjs";

const ACTION_NAMES = { edit: "правка текста", link: "адрес ссылки", delete: "удаление", desc: "описание канала", pin_new: "новый закреп" };
const where = (post) => (post === 0 ? "канал" : `пост ${post}`);
const texts = (r) => [r.old ? `<div class="muted">было: ${esc(r.old)}</div>` : "", r.new ? `<div>стало: ${esc(r.new)}</div>` : ""].join("");

function table(rows, withReason) {
  if (!rows.length) return `<p class="muted">Пусто.</p>`;
  const body = rows.map((r) => `<tr><td class="when">${r.at ? when(r.at) : "—"}</td><td><b>${esc(r.package)}</b><br>${esc(where(r.post))} · ${esc(ACTION_NAMES[r.action] || r.action)}${withReason ? `<br><span class="down">${esc(r.status)}${r.reason ? `: ${esc(r.reason)}` : ""}</span>` : ""}</td><td class="m-hide">${texts(r)}</td></tr>`).join("");
  return `<div class="card scroll wide"><table><tr><th>Когда</th><th>Что</th><th class="m-hide">Текст</th></tr>${body}</table></div>`;
}

export function tgeditPage({ t, msg, error = "", wrap = page }) {
  const current = "settings.status";
  const intro = pageHead({ title: "Правки канала", lead: "Что движок правок сделал с постами Telegram-канала: что ждёт очереди, что выполнено и что пропущено — с причиной.", dev: `Движок minion2 берёт пакеты из <a href="/tgedit.json">/tgedit.json</a> (там только невыполненное), итог приходит через nas-update. ${jsonLink("tgedit")}.` });
  if (!t) return wrap("Правки канала", `${intro}<p class="msg">${esc(error || "Итог не получен.")}</p>`, { current, msg });
  const head = `<p>Ждут движка: <b>${t.feed.packages.length}</b> пакетов · выполнено правок: <b>${t.archive.length}</b> · пропущено: <b>${t.skipped.length}</b> · итог движка: ${t.reported_at ? when(t.reported_at) : "ещё не приходил"}${t.lost ? ` · <span class="down">итог потерян: <b>${t.lost}</b></span>` : ""}</p>${t.lost ? `<p class="muted">Движок вытеснил старые пакеты из итога, а отчёты, где они были, ушли из истории версий (50 строк): эти пакеты снова в фиде, движок их не применит (apply_once), но в архиве их нет.</p>` : ""}`;
  const dry = t.dry.length ? `<h2>Только сухой прогон</h2><p class="muted">${t.dry.map((d) => esc(d.package)).join(", ")} — в фиде, движок применит их в режиме on.</p>` : "";
  return wrap("Правки канала", `${intro}${head}<h2>Пропущено и с ошибкой</h2><p class="muted">Движок к ним не вернётся: поправить — новым пакетом.</p>${table(t.skipped, true)}<h2>Выполнено</h2><p class="muted">«Было» — для отката; полный снимок поста до правки — в журнале движка на NAS.</p>${table(t.archive, false)}${dry}`, { current, msg });
}
