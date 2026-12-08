// Раздел «Фиды» админки: все фиды системы с адресами и цепочками «откуда берётся» (просьба Тёмы: чтобы сразу было понятно,
// что откуда). Три блока: сети (живое состояние из воркера social, первоисточник, что лежит в сборке, приросты, кнопки),
// что идёт по расписанию (свежие ролики, ночная синхронизация, архив посещаемости Cloudflare) и что сборка отдаёт наружу
// (посты для постера, бэкап ссылок, ролики, медиакит, llms.txt, карта сайта…). Данные — команда feeds реестра
// (functions/_lib/commands.mjs); подраздел «Посты» — статическая страница сборки с деталями фида постов; подраздел «Журнал» —
// журнал синхронизаций воркера (команда feeds_log): ошибки не глотаются молча, а видны (просьба Тёмы 23.11.2026).
import { plain, esc, fmtN, when, page, ARROW } from "./html.mjs";
import { delta, NET_NAMES, periodList } from "./ui.mjs";
import { pageHead, jsonLink } from "./components.mjs";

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
    const warn = `${x.warning ? `<div class="down">${esc(x.warning)}</div>` : ""}${x.hint ? `<div class="muted"><b>Что делать:</b> ${esc(x.hint)}${x.login_url ? ` <a href="${esc(x.login_url)}">Войти заново ${ARROW}</a>` : ""}</div>` : ""}`;
    const origin = `${x.origin?.url ? ext(x.origin.url, x.origin.name || "первоисточник") : esc(x.origin?.name || "первоисточник")} → ${ext(x.feed_url, "воркер social")} → <code>${esc(x.built_file)}</code> → сайт`;
    const links = x.links ? `<div class="muted">ссылок в постах ${fmtN(x.links.total)}, не трекабельных ${fmtN(x.links.untracked)}</div>` : "";
    return `<tr><td><b>${esc(x.name)}</b><div class="muted">${live}${connect}</div>${warn}<div class="muted m-only">${origin}</div></td>
<td class="m-hide wrap">${origin}</td>
<td class="m-hide wrap">${esc(x.summary || "в сборке данных нет")}${links}${x.built_from ? `<div class="muted">данные от ${when(x.built_from)}</div>` : ""}</td>
<td class="num">${x.followers != null ? `<b>${fmtN(x.followers)}</b><div class="muted">${delta(x.growth7, "за 7 дней")} · ${delta(x.growth30, "за 30 дней")}</div>` : '<span class="muted">—</span>'}</td>
<td class="num m-hide">${x.views_total != null ? `${fmtN(x.views_total)}<div class="muted">${delta(x.views_growth7, "за 7 дней")} · ${delta(x.views_growth30, "за 30 дней")}</div>` : x.monthly_views != null ? `${fmtN(x.monthly_views)}<div class="muted">показов за 30 дней</div>` : '<span class="muted">—</span>'}</td>
<td class="m-hide muted">${x.history_points ? `${fmtN(x.history_points)} дн. с ${esc(x.history_since)}` : "ещё нет"}</td>
<td><form method="post" action="/admin/refresh" class="act"><button name="platform" value="${esc(x.id)}">Обновить</button></form><div class="muted"><a class="tap" href="${esc(x.feed_url)}" target="_blank" rel="noopener">фид JSON ${ARROW}</a></div></td></tr>`;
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
    const action = s.id === "traffic" ? `<form method="post" action="/admin/feeds/traffic-sync" class="act"><button type="submit">Собрать архив</button><button type="submit" name="backfill" value="1" class="light">Перечитать 30 дней</button></form>` : "";
    const json = s.url.startsWith("http") ? ext(s.url, "JSON") : `<a href="${esc(s.url)}">JSON ${ARROW}</a>`;
    return `<tr${s.id === "traffic" ? ' id="traffic"' : ""}><td><b>${esc(s.name)}</b><div class="muted m-only">${esc(s.schedule)}</div><div class="muted m-only">${esc(s.chain)}</div></td>
<td class="m-hide wrap muted">${esc(s.schedule)}</td>
<td class="wrap">${last}${note ? `<div class="muted">${note}</div>` : ""}</td>
<td class="m-hide wrap muted">${esc(s.chain)}</td>
<td>${action}<div class="muted">${json}${s.page && s.page !== "/admin/settings/connections/sources/" ? ` · <a href="${esc(s.page)}">подробнее</a>` : ""}</div></td></tr>`;
  }).join("");
}

/** Что отдаём: исходящие фиды сборки — адрес, из чего, для кого, сколько в нём, когда собран, доступ. */
function outputRows(f) {
  return (f.outputs || []).map((o) => {
    const name = o.page ? `<a class="tap" href="${esc(o.page)}"><b>${esc(o.name)}</b></a>` : `<b>${esc(o.name)}</b>`;
    const addr = `<a class="tap" href="${esc(o.path)}">${esc(o.path)}</a>${o.alt ? ` · <a class="tap" href="${esc(o.alt)}">${esc(o.alt.split(".").pop().toUpperCase())}</a>` : ""}`;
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
  const current = "/admin/settings/connections/sources/";
  const intro = pageHead({ title: "Цепочки данных", back: ["/admin/settings/connections/", "Подключения"], lead: `Откуда приходят данные и что из них получается: сети, расписание и то, что сайт отдаёт наружу. Состояние сетей — живое; цифры «в сборке» — из последней сборки сайта${f?.built_at ? ` от ${when(f.built_at)} (Вена)` : ""}. «Обновить» забирает свежие данные и запускает пересборку: сайт и цифры обновятся через 1–3 минуты.`, dev: `У каждой строки — адреса и цепочка «первоисточник → воркер фидов → файл сборки → сайт». ${jsonLink("feeds")}.` });
  if (!f) return page("Источники данных", `${intro}<p class="msg">${esc(error || "Не удалось получить фиды.")}</p>`, { current, msg });
  const log = f.log_summary ? `<p class="muted">Журнал синхронизаций${logLine(f.log_summary)} · <a href="/admin/settings/status/#log">Журнал</a></p>` : "";
  // последнее ручное обновление кнопкой: когда, что вышло (пока идёт — «ещё идёт»)
  const r = f.refresh;
  const manual = r ? `<p class="muted">Последнее обновление кнопкой: ${when(r.at)} (${esc((r.targets || []).join(", "))}) — ${r.results ? esc(r.message || r.results.join("; ")) : "ещё идёт, итог будет в журнале"}</p>` : "";
  return page("Источники данных", `${intro}${log}${manual}
<h2>Сети</h2>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>Сеть · состояние</th><th class="m-hide">Откуда</th><th class="m-hide">В сборке</th><th class="num">Подписчики · +7 д · +30 д</th><th class="num m-hide">Просмотров всего · +7 д · +30 д</th><th class="m-hide">История</th><th></th></tr>${networkRows(f)}</table></div>
<form method="post" action="/admin/refresh" class="act"><button name="platform" value="all">Обновить всё и пересобрать сайт</button><span class="muted">все сети по очереди, потом одна пересборка. Воркер фидов: <code>${esc(socialUrl)}</code>; Telegram читается без входа (публичный канал), Pinterest остаётся в спящем виде, пока не понадобится.</span></form></div>
<h2>По расписанию</h2>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>Источник</th><th class="m-hide">Расписание</th><th>Последний запуск</th><th class="m-hide">Откуда → куда</th><th></th></tr>${sourceRows(f)}</table></div></div>
<h2>Что отдаём</h2>
<div class="card"><div class="scroll wide" tabindex="0"><table><tr><th>Фид</th><th class="m-hide">Адрес</th><th class="m-hide">Из чего</th><th class="m-hide">Для кого</th><th class="num m-hide">В нём</th><th class="m-hide">Собрано</th><th>Доступ</th></tr>${outputRows(f)}</table></div>
<p class="muted">Фид постов для постера подробно — в подразделе <a href="/admin/content/video/posts/">Посты</a>; подписчики и инсайты сетей — в «Аналитике»: <a href="/admin/analytics/growth/">Рост</a> (там же аудитория); архив посещаемости и поведение людей — в <a href="/admin/analytics/site/">Сайте</a>.</p></div>`, { current, msg });
}

// ---------- журнал синхронизаций: «Фиды → Журнал» ----------

export const WHO = { ...NET_NAMES, fresh: "Свежие ролики", deploy: "Пересборка сайта", traffic: "Архив посещаемости" };
export const SOURCE = { daily: "ночью по расписанию", manual: "кнопка «Обновить»", login: "при входе в сеть", slot: "окно публикаций", hourly: "ежечасная проверка", fresh: "по свежему ролику", archive: "архив Cloudflare" };
const LOG_PERIODS = periodList([1, 7, 30, 90]);
const plural = (n, one, few, many) => `${fmtN(n)} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`;
export const sourceOf = (e) => SOURCE[e.source] || (e.platform === "deploy" ? esc(e.source || "") : esc(e.source || "—"));

/** Строка-сводка для «Обзора» и «Фидов»: «; за 7 дней без ошибок» или «; за 7 дней 2 ошибки, последняя: Instagram 23.11.2026, 04:01 — …». */
export function logLine(ls) {
  if (!ls) return "";
  if (!ls.errors) return `; за ${ls.days} дней без ошибок${ls.warnings ? ` (${plural(ls.warnings, "предупреждение", "предупреждения", "предупреждений")})` : ""}`;
  // красным — только то, что сломано сейчас; ошибка, после которой источник снова синхронизировался, — уже история
  const e = ls.open || ls.last_error, live = ls.open_errors ?? (ls.last_error && !ls.last_error.resolved ? 1 : 0);
  const what = e ? `${esc(WHO[e.platform] || e.platform)} ${when(e.at)} — ${esc(plain(e.error || ""))}` : "";
  if (!live) return `; за ${ls.days} дней ${plural(ls.errors, "ошибка", "ошибки", "ошибок")}, ${ls.errors === 1 ? "устранена" : "все устранены"}: после ${ls.errors === 1 ? "неё" : "них"} синхронизации прошли${what ? ` (последняя: ${what})` : ""}`;
  return `; <span class="down">сейчас сломано: ${what}</span>`;
}

function logRows(l) {
  return (l.events || []).map((e) => {
    const who = WHO[e.platform] || e.platform;
    const outcome = e.ok ? `ок${e.items != null ? ` · ${fmtN(e.items)}${e.platform === "fresh" ? " нов." : " эл."}` : ""}${e.ms != null ? ` · ${(e.ms / 1000).toFixed(1).replace(".", ",")} с` : ""}` : '<span class="down">ошибка</span>';
    const details = [e.error ? `<span class="down">${esc(plain(e.error))}</span>` : "", e.warning ? `<span class="warn">${esc(plain(e.warning))}</span>` : "", e.note ? esc(e.note) : ""].filter(Boolean).join("<br>");
    return `<tr><td class="when">${when(e.at)}<div class="muted m-only">${sourceOf(e)}</div></td>
<td><b>${esc(who)}</b><div class="m-only">${outcome}</div></td>
<td class="m-hide muted">${sourceOf(e)}</td>
<td class="m-hide">${outcome}</td>
<td class="wrap">${details || '<span class="muted">—</span>'}</td></tr>`;
  }).join("");
}

export function logPage({ l, days, platform, msg, error = "", wrap = page }) {
  const current = "/admin/settings/status/", base = "/admin/settings/status/";
  const intro = pageHead({ title: "Журнал синхронизаций", lead: "Каждая синхронизация сети с итогом, временем и ошибкой или предупреждением; проверки свежих роликов; пересборки сайта. Новые сверху.", dev: `Источник запуска — ночью, кнопкой, при входе, по свежему ролику. Ошибки не глохнут: «insights: просмотров нет ни у одного ролика» у Instagram значит, что Meta не отдала просмотры, фид не перезаписан и на сайте остались прошлые цифры. JSON — <a href="/admin/api/feeds_log?days=${days}${platform ? `&amp;platform=${esc(platform)}` : ""}">/admin/api/feeds_log</a>.` });
  if (!l) return wrap("Журнал", `${intro}<p class="msg">${esc(error || "Журнал не получен.")}</p>`, { current, msg });
  const extra = platform ? `&platform=${encodeURIComponent(platform)}` : "";
  const filters = [["", "все"], ...Object.entries(WHO)].map(([id, name]) => (id === platform ? `<b>${esc(name)}</b>` : `<a href="${base}?days=${days}${id ? `&platform=${encodeURIComponent(id)}` : ""}">${esc(name)}</a>`)).join(" · ");
  const totals = `<p class="muted">${plural(l.count, "событие", "события", "событий")} за ${days} дн.${l.errors ? `, <span class="down">${plural(l.errors, "ошибка", "ошибки", "ошибок")}</span>` : ", без ошибок"}${l.warnings ? `, ${plural(l.warnings, "предупреждение", "предупреждения", "предупреждений")}` : ""}</p>`;
  const table = l.events?.length
    ? `<div class="card"><table class="log-table"><tr><th>Когда</th><th>Что</th><th class="m-hide">Откуда</th><th class="m-hide">Итог</th><th>Подробности</th></tr>${logRows(l)}</table></div>`
    : `<div class="card"><p class="muted">За этот период событий нет${platform ? " по этому фильтру" : ""}. Журнал начал копиться, когда воркер получил эту возможность; дальше каждая синхронизация добавляет строку.</p></div>`;
  // свои ссылки периодов: фильтр по сети должен сохраняться при смене окна
  const periodLinks = `<p class="periods">${LOG_PERIODS.map(([n, name]) => `<a href="${base}?days=${n}${extra}"${n === days ? ' class="cur"' : ""}>${name}</a>`).join("")}</p>`;
  return wrap("Журнал", `${intro}${periodLinks}<p class="muted">${filters}</p>${totals}${table}`, { current, msg });
}
