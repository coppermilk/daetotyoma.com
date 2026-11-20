// Раздел «Ленты» админки: все ленты соцсетей одной таблицей — живое состояние из воркера social, что лежит в последней
// сборке сайта (элементы, подписчики, просмотры), приросты по истории, кнопки «Обновить» и «Подключить», проверка свежих
// роликов. Данные — команда feeds реестра (functions/_lib/commands.mjs). Подраздел «Посты» — статическая страница сборки.
import { esc, fmtN, when, page, ARROW } from "./html.mjs";
import { delta } from "./ui.mjs";

export function feedsPage({ f, msg, socialUrl, error = "" }) {
  const current = "/admin/feeds/";
  const intro = `<h1>Ленты</h1>
<p class="muted">Откуда сайт и админка берут данные. Состояние — живое, из воркера лент; цифры — из последней сборки сайта${f?.built_at ? ` от ${when(f.built_at)} (Вена)` : ""}. Кнопка «Обновить» забирает свежую ленту и запускает пересборку: через 1–3 минуты обновятся и сайт, и цифры здесь. Приросты — по истории синхронизаций (точка в день). JSON — <a href="/admin/api/feeds">/admin/api/feeds</a>.</p>`;
  if (!f) return page("Ленты", `${intro}<p class="msg">${esc(error || "Не удалось получить ленты.")}</p>`, { current, msg });
  const rows = (f.feeds || []).map((x) => {
    const st = x.status;
    const live = !f.worker_alive ? '<span class="muted">воркер не ответил</span>'
      : !st ? '<span class="muted">статуса нет</span>'
      : st.ok ? `ок · ${when(st.at)}${st.items != null ? ` · ${fmtN(st.items)} эл.` : ""}` : `<span class="down">${esc(st.error || "ошибка")}</span>`;
    const connect = x.login_url && !x.connected ? ` <a href="${esc(x.login_url)}">Подключить ${ARROW}</a>` : "";
    return `<tr><td><b>${esc(x.name)}</b><div class="muted">${live}${connect}</div></td>
<td class="m-hide wrap">${esc(x.summary || "в сборке данных нет")}${x.built_from ? `<div class="muted">данные от ${when(x.built_from)}</div>` : ""}</td>
<td class="num">${x.followers != null ? `<b>${fmtN(x.followers)}</b><div class="muted">${delta(x.growth7, "за 7 дней")} · ${delta(x.growth30, "за 30 дней")}</div>` : '<span class="muted">—</span>'}</td>
<td class="num m-hide">${x.views_total != null ? `${fmtN(x.views_total)}<div class="muted">${delta(x.views_growth7, "за 7 дней")} · ${delta(x.views_growth30, "за 30 дней")}</div>` : '<span class="muted">—</span>'}</td>
<td class="m-hide muted">${x.history_points ? `${fmtN(x.history_points)} дн. с ${esc(x.history_since)}` : "ещё нет"}</td>
<td><form method="post" action="/admin/refresh" class="act"><button name="platform" value="${esc(x.id)}">Обновить</button></form><div class="muted"><a href="${esc(x.feed_url)}" target="_blank" rel="noopener">лента JSON ${ARROW}</a></div></td></tr>`;
  }).join("");
  const fresh = f.fresh ? `<p class="muted">Свежие ролики: последняя проверка ${when(f.fresh.at)} (${f.fresh.reason === "slot" ? "окно публикаций" : "ежечасная"})${f.fresh.found?.length ? `, нашлись новые: ${esc(f.fresh.found.join(", "))}` : ", новых не было"}${f.fresh.deployed ? ", сайт пересобран" : ""}.</p>` : "";
  return page("Ленты", `${intro}
<div class="card"><div class="scroll wide"><table><tr><th>Сеть · состояние</th><th class="m-hide">В сборке</th><th class="num">Подписчики · +7 д · +30 д</th><th class="num m-hide">Просмотров всего · +7 д · +30 д</th><th class="m-hide">История</th><th></th></tr>${rows}</table></div>
${fresh}
<form method="post" action="/admin/refresh" class="act"><button name="platform" value="all">Обновить всё и пересобрать сайт</button><span class="muted">все сети по очереди, потом одна пересборка</span></form></div>
<p class="muted">Подробности о каждой сети, истории и инсайтах — в «Аналитике»: <a href="/admin/analytics/">Рост</a>, <a href="/admin/analytics/audience/">Аудитория</a>. Лента постов о новых роликах для постера — в подразделе <a href="/admin/feeds/posts/">Посты</a>. Telegram читается без входа (публичный канал), Pinterest остаётся в спящем виде, пока не понадобится. Воркер лент: <code>${esc(socialUrl)}</code>.</p>`, { current, msg });
}
