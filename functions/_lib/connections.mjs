// «Фиды» → «Подключения» (/admin/settings/connections/, просьба Тёмы №275, задача №329): все внешние приложения одной таблицей —
// подключено ли, последняя удачная синхронизация, когда войти заново; сломалось — красным. Представление команды connections реестра
// (functions/_lib/commands.mjs), правило состояний — shared/connections.mjs. Задачу Тёме ставит крон воркера go, не эта страница.
import { esc, plain, when, page } from "./html.mjs";
import { href } from "./nav.mjs";
import { SOCIAL_URL } from "../../shared/site.mjs";
import { driveHtml, driveLogin, driveNeed, driveWhy } from "./publish.mjs";
import { NETWORK, PUBLISH_IDS, networkName, capabilities } from "../../shared/networks.mjs";
import { pageHead, jsonLink, st, alertBox, block, mergedBody, staleNote } from "./components.mjs";

const STATE = {
  ok: ["ok", "работает"],
  soon: ["warn", "скоро войти заново"],
  expired: ["bad", "срок входа прошёл"],
  failing: ["bad", "ломается"],
  off: ["bad", "не подключено"],
  planned: ["off", "не подключено"],
};
const day = (iso) => when(iso, { day: "2-digit", month: "2-digit", year: "numeric" });

function deadline(r) {
  if (r.state === "planned") return "—";
  if (r.token?.never) return "не истекает";
  if (r.relogin_by)
    return `${day(r.relogin_by)}${r.days_left != null && r.days_left >= 0 ? `<div class="muted">через ${r.days_left} дн.</div>` : ""}`;
  return r.login ? '<span class="muted">срок неизвестен</span>' : '<span class="muted">без токена</span>';
}

const withParam = (url, param) => (url ? `${url}${url.includes("?") ? "&" : "?"}${param}` : "");
/** Вход с правом публикации для сети: YouTube — вход с правом загрузки, Instagram и Facebook — общий вход Meta, Pinterest — с правом записи. */
const publishLogin = (id, conn) =>
  ({
    youtube: withParam(conn.youtube?.login_url, "upload=1"),
    instagram: conn.instagram?.login_url || "",
    facebook: conn.instagram?.login_url || "",
    threads: `${SOCIAL_URL}/login/threads`,
    pinterest: withParam(conn.pinterest?.login_url, "publish=1"),
  })[id] || "";

/**
 * Одна строка на сеть (шаг 8 плана упрощения: раньше сеть жила на четырёх страницах — «Подключения», «Источники данных», «Очередь»,
 * «Журнал»): вход и срок, последняя синхронизация и «Обновить», право публикации и «Дать право публикации», последняя ошибка.
 * pub — { networks, access } из очереди публикаций (null — очередь не ответила), conn — строки по id.
 */
/**
 * Строка «Google Диск»: право читать Диск — такой же вход, как у сети, и кнопка его — здесь, а не только в блоке подхвата ниже.
 * d — поле drive очереди публикаций (access: true | false | null — не проверено; last — последняя проверка папки).
 */
function driveRow(r, d, conn) {
  const need = driveNeed(d),
    login = driveLogin(conn);
  const state = need
    ? st("нет права на Диск", "warn")
    : d.access === true
      ? st("право есть", "ok")
      : st("не проверено", "off");
  const enter = `<div class="conn-act"><a class="btn${need ? "" : " ghost"}" href="${esc(login)}">${need ? "Войти в Google для Диска" : "Войти заново"}</a></div>`;
  const term = '<div class="muted">вход: общий с YouTube, с галочкой «Просмотр файлов на Google Диске»</div>';
  const checked = d.last ? when(d.last.at) : '<span class="muted">ещё не проверялся</span>';
  const folder = `<a href="#drive">${d.folder_id ? "папка задана" : "папка не задана"}</a>`;
  const errors = d.last && !d.last.ok ? esc(driveWhy(d.last.error)) : "";
  return `<tr id="net-${esc(r.id)}"><td><b>${esc(r.name)}</b><div class="muted">файлы · ${folder}</div><div class="m-only">${state}${term}</div><div class="muted m-only">проверка папки: ${d.last ? when(d.last.at) : "—"}</div>${errors ? `<div class="down m-only">${errors}</div>` : ""}<div class="m-only">${enter}</div></td>
<td class="m-hide">${state}${term}${enter}</td><td class="m-hide">${checked}</td><td><span class="muted">—</span></td><td class="m-hide wrap${errors ? " down" : " muted"}">${errors || "—"}</td></tr>`;
}

function row(r, { pub = null, conn = {}, drive = null } = {}) {
  if (r.id === "gdrive" && drive) return driveRow(r, drive, conn);
  const [tone, label] = STATE[r.state] || ["off", r.state];
  // у сети два слова: «вход» и «право публикации» (словарь, шаг 6). «Войти» — входа не было, «Войти заново» — обновить вход
  const enter = r.login_url
    ? `<div class="conn-act"><a class="btn${r.state === "ok" ? " ghost" : ""}" href="${esc(r.login_url)}">${r.state === "off" ? "Войти" : "Войти заново"}</a></div>`
    : "";
  const can = NETWORK[r.id] ? capabilities(NETWORK[r.id]).join(", ") : "";
  const term =
    r.state === "planned"
      ? ""
      : `<div class="muted">вход: ${r.token?.never ? "не истекает" : r.relogin_by ? `до ${day(r.relogin_by)}${r.days_left != null && r.days_left >= 0 ? `, через ${r.days_left} дн.` : ""}` : r.login ? "срок неизвестен" : "не нужен"}</div>`;
  const sync =
    r.state === "planned"
      ? '<span class="muted">—</span>'
      : `${r.last_ok_at ? when(r.last_ok_at) : '<span class="down">нет в журнале</span>'}${NETWORK[r.id]?.feed === true && r.state !== "off" ? `<form method="post" action="/admin/refresh" class="conn-act"><input type="hidden" name="from" value="connections"><button class="ghost" name="platform" value="${esc(r.id)}">Обновить</button></form>` : ""}`;
  const has = pub?.access?.[r.id],
    publishes = pub?.networks?.includes(r.id);
  const right = !pub
    ? '<span class="muted">очередь не ответила</span>'
    : !publishes
      ? '<span class="muted">сервис не публикует</span>'
      : `${has === true ? st("право есть", "ok") : has === false ? st("права публикации нет", "warn") : st("не проверено", "off")}${has !== true && publishLogin(r.id, conn) ? `<div class="conn-act"><a class="btn ghost" href="${esc(publishLogin(r.id, conn))}">Дать право публикации</a></div>` : ""}`;
  const errors = [
    r.reason && !["planned", "ok"].includes(r.state) ? esc(plain(r.reason)) : "",
    r.last_sync?.warning ? `предупреждение: ${esc(plain(r.last_sync.warning))}` : "",
  ]
    .filter(Boolean)
    .join("<br>");
  return `<tr id="net-${esc(r.id)}"><td><b>${esc(r.name)}</b>${can ? `<div class="muted">${esc(can)}</div>` : ""}<div class="m-only">${st(label, tone)}${term}</div><div class="muted m-only">синхронизация: ${r.last_ok_at ? when(r.last_ok_at) : "—"}</div>${errors ? `<div class="down m-only">${errors}</div>` : ""}<div class="m-only">${enter}</div></td>
<td class="m-hide">${st(label, tone)}${term}${enter}</td><td class="m-hide">${sync}</td><td>${right}</td><td class="m-hide wrap${errors ? " down" : " muted"}">${errors || "—"}</td></tr>`;
}

/** Тело «Подключений»: c — ответ connections, q — ответ autopost_queue (подхват с Диска и права публикации), stale — копии. */
export function connectionsBody({ c, q = null, error = "", stale = [] }) {
  const lead =
    "Всё про сети в одном месте: вход и его срок, последняя синхронизация, право публикации и последняя ошибка — одной строкой на сеть.";
  const pub = q?.publish || null,
    conn = Object.fromEntries((c?.rows || []).map((r) => [r.id, r]));
  const red = (c?.rows || []).filter((r) => ["expired", "failing", "off"].includes(r.state)).length;
  const head = !c
    ? alertBox(
        "bad",
        "Состояние сетей не получено",
        esc(error || "нет ответа"),
        `<a class="btn ghost" href="${href("settings.connections")}?fresh=1">Повторить</a>`,
      )
    : red
      ? alertBox("bad", `Сломано: ${red}`, "Ниже — что именно и где войти заново.")
      : alertBox("ok", "Все подключённые работают");
  const table = c
    ? `<div class="card scroll wide" tabindex="0"><table class="conn"><tr><th>Сеть</th><th class="m-hide">Вход</th><th class="m-hide">Синхронизация</th><th>Публикация</th><th class="m-hide">Последняя ошибка</th></tr>${c.rows.map((r) => row(r, { pub, conn, drive: q?.drive || null })).join("")}</table></div>
<form method="post" action="/admin/refresh" class="act"><input type="hidden" name="from" value="connections"><button name="platform" value="all">Обновить всё и пересобрать сайт</button><span class="muted">все сети по очереди, потом одна пересборка</span></form>`
    : "";
  const unbuilt = q?.publish ? PUBLISH_IDS.filter((id) => !q.publish.networks.includes(id)).map(networkName) : [];
  const pubNote = q?.publish
    ? `<p class="muted">Публикация роликов в сети ${q.publish.enabled ? "включена: ролик выходит в начале своего слота, проверка — раз в час; не вышло — повтор через час, до трёх попыток" : "выключена: ролики копятся в очереди; включается галочкой в настройках подхвата ниже"}. Подпись — как у ролика в очереди, видео — без изменений.${unbuilt.length ? ` Ещё не построено: ${esc(unbuilt.join(", "))} — ролик в эти сети сервис пропустит и скажет об этом в строке очереди.` : ""}</p>`
    : "";
  const drive = q
    ? block("drive", "Подхват с Диска", driveHtml({ q, conn }), {
        open: !q.drive?.folder_id || (q.drive?.last && !q.drive.last.ok),
      })
    : { html: "", dev: "" };
  const more = `<p class="muted">Откуда берётся каждая цифра, расписание и фиды, которые сайт отдаёт наружу, — <a href="${href("settings.connections.sources")}">цепочки данных</a>; что происходило — <a href="${href("settings.status")}#log">журнал в «Состоянии»</a>.</p>`;
  return mergedBody({
    title: "Подключения",
    lead,
    top: `${staleNote(stale, `${href("settings.connections")}?fresh=1`)}${head}${table}${pubNote}`,
    blocks: [drive, { html: more, dev: "" }],
    dev: `${jsonLink("connections")}, ${jsonLink("autopost_queue")}, ${jsonLink("feeds")}.`,
  });
}
export function connectionsPage({ c, q = null, msg, error = "", stale = [], status = 200 }) {
  return page("Подключения", connectionsBody({ c, q, error, stale }), {
    current: "settings.connections",
    msg,
    status,
    head: `<script src="/admin/autopost.js" defer></script>`,
  });
}
