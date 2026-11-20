// Раздел «Ленты» админки: все ленты системы с адресами и цепочками «откуда берётся» (просьба Тёмы: чтобы сразу было понятно,
// что откуда). Три блока: сети (живое состояние из воркера social, первоисточник, что лежит в сборке, приросты, кнопки),
// что идёт по расписанию (свежие ролики, ночная синхронизация, архив посещаемости Cloudflare) и что сборка отдаёт наружу
// (посты для постера, бэкап ссылок, ролики, медиакит, llms.txt, карта сайта…). Данные — команда feeds реестра
// (functions/_lib/commands.mjs); подраздел «Посты» — статическая страница сборки с деталями ленты постов.
import { esc, fmtN, when, page, ARROW } from "./html.mjs";
import { delta } from "./ui.mjs";

const ext = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)} ${ARROW}</a>`;
const AUTH = { password: "пароль админки", public: "открыто" };

/** Сети: состояние, цепочка «первоисточник → воркер → файл сборки → сайт», что в сборке, подписчики, просмотры, история, кнопки. */
function networkRows(f) {
  return (f.networks || []).map((x) => {
    const st = x.status;
    const live = !f.worker_alive ? '<span class="muted">воркер не ответил</span>'
      : !st ? '<span class="muted">статуса нет</span>'
      : st.ok ? `ок · ${when(st.at)}${st.items != null ? ` · ${fmtN(st.items)} эл.` : ""}` : `<span class="down">${esc(st.error || "ошибка")}</span>`;
    const connect = x.login_url && !x.connected ? ` <a href="${esc(x.login_url)}">Подключить ${ARROW}</a>` : "";
    const origin = `${x.origin?.url ? ext(x.origin.url, x.origin.name || "первоисточник") : esc(x.origin?.name || "первоисточник")} → ${ext(x.feed_url, "воркер social")} → <code>${esc(x.built_file)}</code> → сайт`;
    const links = x.links ? `<div class="muted">ссылок в постах ${fmtN(x.links.total)}, не трекабельных ${fmtN(x.links.untracked)}</div>` : "";
    return `<tr><td><b>${esc(x.name)}</b><div class="muted">${live}${connect}</div><div class="muted m-only">${origin}</div></td>
<td class="m-hide wrap">${origin}</td>
<td class="m-hide wrap">${esc(x.summary || "в сборке данных нет")}${links}${x.built_from ? `<div class="muted">данные от ${when(x.built_from)}</div>` : ""}</td>
<td class="num">${x.followers != null ? `<b>${fmtN(x.followers)}</b><div class="muted">${delta(x.growth7, "за 7 дней")} · ${delta(x.growth30, "за 30 дней")}</div>` : '<span class="muted">—</span>'}</td>
<td class="num m-hide">${x.views_total != null ? `${fmtN(x.views_total)}<div class="muted">${delta(x.views_growth7, "за 7 дней")} · ${delta(x.views_growth30, "за 30 дней")}</div>` : '<span class="muted">—</span>'}</td>
<td class="m-hide muted">${x.history_points ? `${fmtN(x.history_points)} дн. с ${esc(x.history_since)}` : "ещё нет"}</td>
<td><form method="post" action="/admin/refresh" class="act"><button name="platform" value="${esc(x.id)}">Обновить</button></form><div class="muted"><a href="${esc(x.feed_url)}" target="_blank" rel="noopener">лента JSON ${ARROW}</a></div></td></tr>`;
  }).join("");
}

/** По расписанию: свежие ролики, ночная синхронизация, архив посещаемости — когда было в последний раз и что вышло. */
function sourceRows(f) {
  return (f.sources || []).map((s) => {
    let last = '<span class="muted">ещё не было</span>', note = "";
    if (s.id === "fresh" && s.last) last = `${when(s.last.at)} (${s.last.reason === "slot" ? "окно публикаций" : "ежечасная"})${s.last.found?.length ? `, нашлись новые: ${esc(s.last.found.join(", "))}` : ", новых не было"}${s.last.deployed ? ", сайт пересобран" : ""}`;
    if (s.id === "nightly") last = s.last ? when(s.last) : s.last_any ? `ночной отметки нет: последняя синхронизация ${when(s.last_any.at)} (${{ manual: "вручную", login: "при входе", fresh: "по свежему ролику" }[s.last_any.source] || esc(s.last_any.source)}) перекрыла её` : '<span class="muted">ещё не было</span>';
    if (s.id === "traffic") {
      const st = s.status;
      last = s.error ? `<span class="down">${esc(s.error)}</span>`
        : !s.configured ? '<span class="down">архив не настроен</span>'
        : st ? `${st.ok ? "" : '<span class="down">с ошибкой</span> '}${when(st.at)}: сеть — ${fmtN(st.zone ?? 0)} дн., Web Analytics — ${fmtN(st.rum ?? 0)} дн.${st.error ? ` — <span class="down">${esc(st.error)}</span>` : ""}${st.warning ? ` — <span class="down">${esc(st.warning)}</span>` : ""}`
        : "сбор ещё не запускался";
      note = s.archive?.days ? `в архиве ${fmtN(s.archive.days)} дн. с ${esc(s.archive.first)}` : "";
    }
    const action = s.id === "traffic" ? `<form method="post" action="/admin/feeds/traffic-sync" class="act"><button type="submit">Собрать архив</button></form>` : "";
    const json = s.url.startsWith("http") ? ext(s.url, "JSON") : `<a href="${esc(s.url)}">JSON ${ARROW}</a>`;
    return `<tr><td><b>${esc(s.name)}</b><div class="muted m-only">${esc(s.schedule)}</div><div class="muted m-only">${esc(s.chain)}</div></td>
<td class="m-hide wrap muted">${esc(s.schedule)}</td>
<td class="wrap">${last}${note ? `<div class="muted">${note}</div>` : ""}</td>
<td class="m-hide wrap muted">${esc(s.chain)}</td>
<td>${action}<div class="muted">${json}${s.page && s.page !== "/admin/feeds/" ? ` · <a href="${esc(s.page)}">подробнее</a>` : ""}</div></td></tr>`;
  }).join("");
}

/** Что отдаём: исходящие ленты сборки — адрес, из чего, для кого, сколько в ней, когда собрана, доступ. */
function outputRows(f) {
  return (f.outputs || []).map((o) => {
    const name = o.page ? `<a href="${esc(o.page)}"><b>${esc(o.name)}</b></a>` : `<b>${esc(o.name)}</b>`;
    const addr = `<a href="${esc(o.path)}">${esc(o.path)}</a>${o.alt ? ` · <a href="${esc(o.alt)}">${esc(o.alt.split(".").pop().toUpperCase())}</a>` : ""}`;
    const count = o.count != null ? `${fmtN(o.count)} ${esc(o.unit || "")}` : "";
    const inside = `${count}${o.note ? `<div class="muted">${esc(o.note)}</div>` : ""}`;
    return `<tr><td>${name}<div class="muted m-only">${addr}</div><div class="muted m-only">${esc(o.for)}</div>${inside ? `<div class="m-only">${inside}</div>` : ""}</td>
<td class="m-hide wrap">${addr}</td>
<td class="m-hide wrap muted">${esc(o.made_from)}</td>
<td class="m-hide wrap muted">${esc(o.for)}</td>
<td class="num m-hide">${inside}</td>
<td class="m-hide muted">${o.built_at ? when(o.built_at) : "—"}</td>
<td class="muted">${esc(AUTH[o.auth] || o.auth || "")}</td></tr>`;
  }).join("");
}

export function feedsPage({ f, msg, socialUrl, error = "" }) {
  const current = "/admin/feeds/";
  const intro = `<h1>Ленты</h1>
<p class="muted">Все ленты системы и откуда они берутся: сети, которые читает воркер лент; что идёт по расписанию; что сборка отдаёт наружу. У каждой строки — адреса ссылками и цепочка «первоисточник → воркер → файл сборки → сайт». Состояние сетей — живое, из воркера лент; цифры «в сборке» — из последней сборки сайта${f?.built_at ? ` от ${when(f.built_at)} (Вена)` : ""}. Кнопка «Обновить» забирает свежую ленту и запускает пересборку: через 1–3 минуты обновятся и сайт, и цифры здесь. JSON — <a href="/admin/api/feeds">/admin/api/feeds</a>.</p>`;
  if (!f) return page("Ленты", `${intro}<p class="msg">${esc(error || "Не удалось получить ленты.")}</p>`, { current, msg });
  return page("Ленты", `${intro}
<h2>Сети</h2>
<div class="card"><div class="scroll wide"><table><tr><th>Сеть · состояние</th><th class="m-hide">Откуда</th><th class="m-hide">В сборке</th><th class="num">Подписчики · +7 д · +30 д</th><th class="num m-hide">Просмотров всего · +7 д · +30 д</th><th class="m-hide">История</th><th></th></tr>${networkRows(f)}</table></div>
<form method="post" action="/admin/refresh" class="act"><button name="platform" value="all">Обновить всё и пересобрать сайт</button><span class="muted">все сети по очереди, потом одна пересборка. Воркер лент: <code>${esc(socialUrl)}</code>; Telegram читается без входа (публичный канал), Pinterest остаётся в спящем виде, пока не понадобится.</span></form></div>
<h2>По расписанию</h2>
<div class="card"><div class="scroll wide"><table><tr><th>Источник</th><th class="m-hide">Расписание</th><th>Последний запуск</th><th class="m-hide">Откуда → куда</th><th></th></tr>${sourceRows(f)}</table></div></div>
<h2>Что отдаём</h2>
<div class="card"><div class="scroll wide"><table><tr><th>Лента</th><th class="m-hide">Адрес</th><th class="m-hide">Из чего</th><th class="m-hide">Для кого</th><th class="num m-hide">В ней</th><th class="m-hide">Собрано</th><th>Доступ</th></tr>${outputRows(f)}</table></div>
<p class="muted">Лента постов для постера подробно — в подразделе <a href="/admin/feeds/posts/">Посты</a>; подписчики и инсайты сетей — в «Аналитике»: <a href="/admin/analytics/">Рост</a>, <a href="/admin/analytics/audience/">Аудитория</a>; архив посещаемости и поведение людей — в <a href="/admin/analytics/site/">Сайте</a>.</p></div>`, { current, msg });
}
