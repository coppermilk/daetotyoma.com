// «Сегодня» (/admin/today/) — первый экран админки (план рефакторинга, этап 3; решение Тёмы 01.12.2026): за десять секунд ответить,
// что требует Тёму, что сломано и движутся ли цели. Четыре блока: «Ждёт Тёму» (его задачи, приёмка, согласования), «Сломалось или
// скоро сломается» (сети, сроки входа, деплой, публикации), «Цели за 30 дней» (письма и переходы в Telegram — крупно; подписчики и
// просмотры — мелко, это «дорога»), «Что вышло и что выйдет» (пять последних скетчей против медианы года и ближайшие публикации).
// Новых команд нет: страница собирает существующие (board, team, connections, feeds, versions, autopost_queue, post_drafts, site,
// links_stats, growth) и снимок сборки /admin/videos.json. Каждый блок получает своё сам: сбой или долгий ответ одного не роняет
// страницу — блок говорит причину и предлагает «Повторить». «Принять к сведению» у тревоги — отметка вида на сутки в KV сайта
// (ADMIN_KV, ключ today:acks): причина осталась — тревога загорается снова.
import { esc, plain, fmtN, when, page, ARROW } from "./html.mjs";
import { href, viewHref, taskPage } from "./nav.mjs";
import { yearMedian } from "../../shared/metrics.mjs";
import { pageHead, alertBox, empty, blockError, st, staleNote } from "./components.mjs";
import { kanban, estimateMinutes, titleOf, PRIORITY_NAMES, tomorrowOf, awaitingOwner } from "./kanban.mjs";
import { taskNo, STEP_LABELS } from "./board.mjs";
import { chip, look, guestLook } from "./tchip.mjs";
import { networkName } from "../../shared/networks.mjs";
import { sketchId } from "../../shared/sketch.mjs";
import { cachedRun, timed, serverTiming } from "./cache.mjs";
import { publications, countByStatus, applyClosed } from "./publish.mjs";
import { ACKS_KEY, isHidden, readAcks, setMark } from "./acks.mjs";

export { ACKS_KEY, ACK_MS, pruneAcks, readAcks } from "./acks.mjs";
/** Сколько тревог видно сразу; остальные — за «ещё N». */
export const ALERTS_SHOWN = 3;
/** Сколько сданных работ на приёмке видно сразу. */
export const REVIEW_SHOWN = 3;
const SOFT_MS = 9_000;
const HM = { hour: "2-digit", minute: "2-digit" },
  DM = { day: "2-digit", month: "2-digit", year: "numeric" },
  DMHM = { ...DM, ...HM }; // один формат даты: html.mjs
const plural = (k, one, few, many) => {
  const a = k % 10,
    b = k % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
};
const fmtMin = (m) => (m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ""}`);
/** Число для человека: 25 400 → «25,4 тыс.», 1 200 000 → «1,2 млн»; мелкие — как есть. */
export const short = (n) =>
  n == null
    ? "—"
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1).replace(".", ",")} млн`
      : n >= 1e4
        ? `${(n / 1e3).toFixed(1).replace(".", ",").replace(",0", "")} тыс.`
        : fmtN(n);
export const median = (list) => {
  const a = list.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  return a.length
    ? a.length % 2
      ? a[(a.length - 1) / 2]
      : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2)
    : null;
};

// ---------- модель ----------

/** «Ждёт Тёму»: его задачи к действию (срочные сверху), работа на приёмке (сдали те, кого принимает только он), согласования постов. */
export function waitingModel({ tasks = [], roles = [], drafts = null, now = Date.now() } = {}) {
  const k = kanban(tasks, { roles, scope: "me", now, doneLimit: Infinity });
  const mineCards = k.columns.filter((c) => c.id === "backlog" || c.id === "doing").flatMap((c) => c.cards);
  const todo = mineCards
    .filter((c) => !c.waits)
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        Number(b.overdue) - Number(a.overdue) ||
        String(a.due || "9999").localeCompare(String(b.due || "9999")) ||
        a.id - b.id,
    );
  const snoozed = mineCards.filter((c) => c.waits);
  // приёмка: сданная задача (done) роли, которая подчиняется прямо владельцу, — принять или вернуть может только он
  const review = awaitingOwner(tasks, roles)
    .map((n) => ({
      id: n.id,
      no: taskNo(n) || null,
      title: titleOf(n.text),
      assignee: n.assignee,
      assignee_name: roles.find((r) => r.id === n.assignee)?.name || n.assignee,
      expect: n.expect || null,
      updated_at: n.updated_at,
    }))
    .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)));
  const minutes = todo.reduce((s, c) => s + (estimateMinutes(c.estimate) ?? 0), 0),
    unestimated = todo.filter((c) => estimateMinutes(c.estimate) == null).length;
  const pending = drafts?.counts?.pending ?? 0;
  return {
    today: k.today,
    todo,
    snoozed,
    review,
    minutes,
    unestimated,
    urgent: todo.filter((c) => c.priority === 1).length,
    overdue: todo.filter((c) => c.overdue).length,
    drafts: pending,
    count: todo.length + review.length + pending,
  };
}

/** Тревоги: то, что сломано или скоро сломается. key — постоянное имя причины: по нему тревогу принимают к сведению. */
export function alertsModel({
  connections = null,
  feeds = null,
  versions = null,
  autopost = null,
  now = Date.now(),
} = {}) {
  const list = [];
  const push = (a) => list.push(a);
  if (connections) {
    if (connections.worker_alive === false)
      push({
        key: "worker:social",
        tone: "bad",
        title: "Сервис данных сетей не отвечает",
        text: "Состояние подключений неизвестно: подписчики и ролики не обновляются.",
        to: [href("settings.connections"), "Подключения"],
      });
    for (const r of connections.rows || []) {
      if (r.state === "expired" || r.state === "failing" || r.state === "off") {
        push({
          key: `conn:${r.id}:${r.state}`,
          tone: "bad",
          title: `${r.name}: ${r.state === "expired" ? "срок входа прошёл" : r.state === "off" ? "вход не выполнен" : "синхронизация ломается"}`,
          text: r.state === "failing" ? esc(plain(r.reason || "")) : "Сеть не обновляется, пока не войти заново.",
          to: r.login_url ? [r.login_url, "Войти заново", true] : [href("settings.connections"), "Подключения"],
        });
      } else if (r.state === "soon") {
        push({
          key: `conn:${r.id}:soon:${String(r.relogin_by || "").slice(0, 10)}`,
          tone: "warn",
          title: `${r.name}: войти заново до ${when(r.relogin_by, { day: "2-digit", month: "2-digit", year: "numeric" })}`,
          text: `Осталось ${r.days_left} ${plural(r.days_left, "день", "дня", "дней")}: после срока сеть перестанет обновляться.`,
          to: r.login_url ? [r.login_url, "Войти заново", true] : [href("settings.connections"), "Подключения"],
        });
      }
    }
  }
  const ls = feeds?.log_summary;
  if (ls?.open)
    push({
      key: `feed:${ls.open.platform}`,
      sig: ls.open.at,
      tone: "bad",
      title: `Синхронизация: ${FEED_WHO[ls.open.platform] || networkName(ls.open.platform)} с ошибкой`,
      text: `${when(ls.open.at)} — ${esc(plain(ls.open.error || "без текста"))}`,
      to: [`${href("settings.status")}#log`, "Журнал"],
    });
  for (const p of versions?.problems || []) {
    const failed = p.state === "failed";
    push({
      key: `version:${p.id}:${p.state}`,
      sig: p.commit || p.at || "",
      tone: failed ? "bad" : "warn",
      title: `${p.name}: ${failed ? "деплой не удался" : p.state === "unknown" ? "нет отчёта" : p.state === "stale" ? "отчёт устарел" : p.state === "behind" ? "стоит не последняя версия" : "версии расходятся"}`,
      text: esc(plain(p.note || "")),
      to: [href("settings.status"), "Состояние"],
    });
  }
  for (const x of autopost?.items || []) {
    if (x.status === "error")
      push({
        key: `publish:${x.id}`,
        sig: x.error || "",
        tone: "bad",
        title: `Публикация «${x.name || x.drive_id || x.id}»: ошибка`,
        text: esc(plain(x.error || "причина не названа")),
        to: [href("content.queue"), "Очередь"],
      });
  }
  const order = { bad: 0, warn: 1 };
  return list.sort((a, b) => order[a.tone] - order[b.tone]);
}
const FEED_WHO = { fresh: "свежие ролики", deploy: "пересборка сайта", traffic: "архив посещаемости" };
/** Разложить тревоги по отметкам Тёмы: live — горят, acked — закрыты (пока причина та же) или приняты на сутки. */
export function splitAcks(alerts, acks = {}, now = Date.now()) {
  const live = [],
    acked = [];
  for (const a of alerts) {
    const mark = acks?.[a.key];
    if (isHidden(mark, a.sig, now))
      acked.push(typeof mark === "number" ? { ...a, until: mark } : { ...a, closed: mark.closed });
    else live.push(a);
  }
  return { live, acked };
}

/** Цели за 30 дней: письма с сайта и переходы в Telegram (результат по регламенту), рядом — короткие ссылки; подписчики и просмотры — «дорога». */
export function goalsModel({ site = null, links = null, growth = null } = {}) {
  const goals = site?.behavior?.goals || [];
  const tg = goals.find((g) => g.key === "telegram") || null,
    contact = goals.find((g) => g.key === "contact") || null;
  return {
    days: site?.days ?? 30,
    letters: site?.mail?.letters ?? null,
    letters_since: site?.mail?.counted_since ?? null,
    contact_clicks: contact?.clicks ?? null,
    telegram: tg ? (tg.visitors ?? tg.clicks) : null,
    telegram_clicks: tg?.clicks ?? null,
    link_clicks: links?.totals?.clicks ?? null,
    link_people: links?.totals?.uniques ?? null,
    links_used: links?.totals?.links ?? null,
    followers: growth?.totals?.followers ?? null,
    followers_30: growth?.totals?.growth?.[30]?.followers ?? null,
    followers_7: growth?.totals?.growth?.[7]?.followers ?? null,
    views: growth?.totals?.views ?? null,
    as_of: growth?.totals?.as_of ?? null,
  };
}

/** Что вышло: пять последних скетчей с просмотрами и отношением к медиане скетчей за год. Что выйдет: три ближайшие публикации очереди. */
export function shippedModel({
  videos = [],
  autopost = null,
  autocomment = null,
  drafts = null,
  tgedit = null,
  acks = {},
  now = Date.now(),
  asOf = now,
} = {}) {
  const dated = (videos || [])
    .filter((v) => v.published)
    .sort((a, b) => String(b.published).localeCompare(String(a.published)));
  // медиана за год — то же определение и тот же момент отсчёта (сборка данных), что на странице «Видео»: shared/metrics.mjs
  const year = yearMedian(videos, asOf),
    med = year.median;
  const recent = dated
    .slice(0, 5)
    .map((v) => ({
      key: v.key,
      id: sketchId(v),
      title: v.title,
      published: v.published,
      views: v.views,
      platforms: v.platforms || [],
      ratio: med ? v.views / med : null,
    }));
  const upcoming = (autopost?.items || [])
    .filter((x) => (x.status === "ready" || x.status === "copying") && Date.parse(x.at) >= now)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))
    .slice(0, 3)
    .map((x) => ({
      id: x.id,
      name: x.name || x.drive_id || x.id,
      at: x.at,
      networks: x.networks || [],
      status: x.status,
    }));
  // счётчики очереди — те же строки и тот же подсчёт, что на странице «Очередь» (publications + countByStatus): ролики, посты
  // в Telegram, автокомментарии и правки канала. Раньше здесь считались только ролики: «Сегодня» писало «пусто», «Очередь» — «2»
  const queue = countByStatus(applyClosed(publications({ autopost, drafts, autocomment, tgedit, now }), acks, now));
  return { median: med, year_count: year.count, recent, upcoming, queue };
}

// ---------- разметка ----------

const section = (id, title, note, inner) =>
  `<section class="td-block" id="${id}" aria-labelledby="h-${id}"><div class="td-h"><h2 id="h-${id}">${title}</h2>${note ? `<span class="muted">${note}</span>` : ""}</div>${inner}</section>`;
const post = (action, inner, cls = "") =>
  `<form method="post" action="${esc(action)}"${cls ? ` class="${cls}"` : ""}>${inner}</form>`;
const BACK = "?back=today";

function taskRow(c, { roles, today }) {
  const no = c.no ? `№${c.no}` : `#${c.id}`,
    to = c.no ? `${taskPage(c.no)}` : `/admin/dashboard/${c.id}`;
  const min = estimateMinutes(c.estimate);
  const who = c.from_role ? roles.find((r) => r.id === c.from_role) : null;
  const facts = [
    `<span class="td-p p${c.priority}">P${c.priority} · ${esc(PRIORITY_NAMES[c.priority])}</span>`,
    c.due_text ? `<span class="${c.overdue ? "down" : ""}">${esc(c.due_text)}</span>` : "",
    min != null ? `≈ ${fmtMin(min)}` : "",
    c.from ? `от ${who ? chip(look(who), who.name) : chip(guestLook(c.from), c.from)}` : "",
    c.replies ? `${c.replies} ${plural(c.replies, "ответ", "ответа", "ответов")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const tomorrow = tomorrowOf(today),
    due = c.due && c.due > tomorrow ? c.due : tomorrow;
  const more =
    c.details || c.expect
      ? `<details class="td-more"><summary>подробнее</summary>${c.details ? `<p class="td-text">${esc(c.details)}</p>` : ""}${c.expect ? `<p class="td-text"><b>Готово, когда:</b> ${esc(c.expect)}</p>` : ""}<p><a href="${to}">Открыть тред ${ARROW}</a></p></details>`
      : "";
  return `<li class="td-task${c.priority === 1 ? " urgent" : ""}${c.overdue ? " late" : ""}"><div class="td-main"><a class="td-title" href="${to}"><span class="mono">${no}</span> ${esc(c.title)}</a><div class="td-facts muted">${facts}</div>${more}</div>
<div class="td-act">${post(`/admin/dashboard/${c.id}/status/done${BACK}`, `<button type="submit" title="Сделал: задача уходит на ревью тому, кто её поставил">${STEP_LABELS.done}</button>`)}
<details class="td-reply"><summary class="btn ghost">Ответить</summary>${post(`/admin/dashboard/${c.id}/reply${BACK}`, `<label class="fld"><span>Ответ в тред ${no}</span><textarea name="text" rows="3" required maxlength="4000"></textarea></label><button type="submit">Отправить</button>`)}</details>
${post(`/admin/dashboard/${c.id}/plan${BACK}`, `<input type="hidden" name="start" value="${esc(tomorrow)}"><input type="hidden" name="due" value="${esc(due)}"><button type="submit" class="ghost" title="Убрать из списка до завтра: задача вернётся утром">Отложить</button>`)}</div></li>`;
}
function reviewRow(r, { roles }) {
  const no = r.no ? `№${r.no}` : `#${r.id}`,
    to = r.no ? `${taskPage(r.no)}` : `/admin/dashboard/${r.id}`;
  const who = roles.find((x) => x.id === r.assignee);
  return `<li class="td-task"><div class="td-main"><a class="td-title" href="${to}"><span class="mono">${no}</span> ${esc(r.title)}</a><div class="td-facts muted">сдал ${who ? chip(look(who), who.name) : esc(r.assignee_name)} · ${when(r.updated_at, DMHM)}${r.expect ? ` · готово, когда: ${esc(r.expect)}` : ""}</div></div>
<div class="td-act">${post(`/admin/dashboard/${r.id}/status/approved${BACK}`, `<button type="submit" class="ghost">${STEP_LABELS.approved}</button>`)}${post(`/admin/dashboard/${r.id}/status/rejected${BACK}`, `<button type="submit" class="ghost">${STEP_LABELS.rejected}</button>`)}</div></li>`;
}
export function waitingBlock(w, { roles = [], error = "" } = {}) {
  if (!w) return section("wait", "Ждёт Тёму", "", blockError("Задачи", error, href("today")));
  const note = w.count
    ? `${w.todo.length ? `${w.todo.length} ${plural(w.todo.length, "задача", "задачи", "задач")}${w.minutes ? `, ≈ ${fmtMin(w.minutes)}` : ""}${w.unestimated && w.minutes ? ` (у ${w.unestimated} оценки нет)` : ""}` : ""}${w.review.length ? `${w.todo.length ? " · " : ""}на ревью ${w.review.length}` : ""}${w.drafts ? ` · согласовать постов: ${w.drafts}` : ""}${w.urgent ? ` · <span class="down">срочных ${w.urgent}</span>` : ""}${w.overdue ? ` · <span class="down">просрочено ${w.overdue}</span>` : ""}`
    : "";
  const tasks = w.todo.length
    ? `<ul class="td-list">${w.todo.map((c) => taskRow(c, { roles, today: w.today })).join("")}</ul>`
    : "";
  // приёмка: первые REVIEW_SHOWN (самые давние), остальные — за «ещё N»: длинный хвост не должен отодвигать тревоги и цели
  const rv = w.review.slice(0, REVIEW_SHOWN),
    rvRest = w.review.slice(REVIEW_SHOWN);
  const review = w.review.length
    ? `<h3>На ревью${w.review.length > 1 ? ` · ${w.review.length}` : ""}</h3><ul class="td-list">${rv.map((r) => reviewRow(r, { roles })).join("")}</ul>${rvRest.length ? `<details class="td-rest"><summary>ещё ${rvRest.length}</summary><ul class="td-list">${rvRest.map((r) => reviewRow(r, { roles })).join("")}</ul></details>` : ""}`
    : "";
  const drafts = w.drafts
    ? alertBox(
        "info",
        `Посты ждут согласования: ${w.drafts}`,
        "Черновики постов для Telegram-канала — одобрить или отклонить.",
        `<a class="btn ghost" href="${href("content.queue")}?status=approval">Открыть</a>`,
      )
    : "";
  const snoozed = w.snoozed.length
    ? `<p class="muted">Отложено до своего дня: ${w.snoozed.length} — <a href="${viewHref("board", { scope: "me" })}">на доске</a>.</p>`
    : "";
  const body = w.count
    ? `${tasks}${review}${drafts}`
    : alertBox(
        "ok",
        "Тебе сейчас ничего не нужно делать",
        `Задач на твоё имя, работ на ревью и согласований нет. <a href="${viewHref("board", { scope: "agents" })}">Что делает команда</a>`,
      );
  return section("wait", "Ждёт Тёму", note, `${body}${snoozed}`);
}

function alertRow(a, { acked = false } = {}) {
  const link = a.to
    ? `<a class="btn ghost" href="${esc(a.to[0])}"${a.to[2] ? ' target="_blank" rel="noopener"' : ""}>${esc(a.to[1])}${a.to[2] ? ` ${ARROW}` : ""}</a>`
    : "";
  const ack = acked
    ? post(
        `/admin/today/unack`,
        `<input type="hidden" name="key" value="${esc(a.key)}"><button type="submit" class="light">вернуть в тревоги</button>`,
      )
    : post(
        `/admin/today/close`,
        `<input type="hidden" name="key" value="${esc(a.key)}"><input type="hidden" name="sig" value="${esc(a.sig || "")}"><button type="submit" class="light" title="Тревога уйдёт в «Закрыто» и загорится снова сама, если причина изменится">закрыть</button>`,
      );
  return alertBox(
    acked ? "info" : a.tone,
    a.title,
    `${a.text || ""}${acked ? ` <span class="muted">· ${a.until ? `принято до ${when(a.until, DMHM)}` : `закрыто ${when(a.closed, DMHM)}`}</span>` : ""}`,
    `${link}${ack}`,
  );
}
export function alertsBlock(al, { now = Date.now(), errors = [] } = {}) {
  const failed = errors.length
    ? alertBox(
        "warn",
        "Часть проверок не ответила",
        `${errors.map((e) => esc(e)).join("; ")}. <a href="${href("today")}">Повторить</a>`,
      )
    : "";
  if (!al)
    return section(
      "broken",
      "Сломалось или скоро сломается",
      "",
      failed || blockError("Проверки", "нет ответа", href("today")),
    );
  const { live, acked } = al;
  const shown = live.slice(0, ALERTS_SHOWN),
    rest = live.slice(ALERTS_SHOWN);
  const ok =
    !live.length && !errors.length
      ? alertBox("ok", "Всё в порядке", `Сети, сроки входа, деплой и публикации проверены в ${when(now, HM)}.`)
      : "";
  const more = rest.length
    ? `<details class="td-rest"><summary>ещё ${rest.length}</summary>${rest.map((a) => alertRow(a)).join("")}</details>`
    : "";
  const accepted = acked.length
    ? `<details class="td-rest"><summary>Закрыто: ${acked.length}</summary>${acked.map((a) => alertRow(a, { acked: true })).join("")}</details>`
    : "";
  const bad = live.filter((a) => a.tone === "bad").length;
  return section(
    "broken",
    "Сломалось или скоро сломается",
    live.length
      ? `${bad ? `<span class="down">сломано ${bad}</span>` : ""}${bad && live.length - bad ? " · " : ""}${live.length - bad ? `скоро ${live.length - bad}` : ""}`
      : "",
    `${ok}${shown.map((a) => alertRow(a)).join("")}${more}${failed}${accepted}`,
  );
}

export function goalsBlock(g, { errors = [] } = {}) {
  const failed = errors.length
    ? alertBox(
        "warn",
        "Часть цифр не получена",
        `${errors.map((e) => esc(e)).join("; ")}. <a href="${href("today")}">Повторить</a>`,
      )
    : "";
  if (!g) return section("goals", "Цели за 30 дней", "", failed || blockError("Цели", "нет ответа", href("today")));
  const big = (n, label, note, to) =>
    `<a class="card kpi big td-goal" href="${to}"><b>${n == null ? "—" : fmtN(n)}</b><span>${label}</span><small>${note}</small></a>`;
  const since =
    g.letters_since && Date.parse(g.letters_since) > Date.now() - g.days * 86_400_000
      ? `считаются с ${when(g.letters_since, DM)}`
      : `за ${g.days} дней`;
  const cards = `<div class="td-goals">
${big(g.letters, "писем с сайта", `${since}${g.contact_clicks != null ? ` · нажатий «Написать»: ${fmtN(g.contact_clicks)}` : ""}`, `${href("analytics.site")}#goals`)}
${big(g.telegram, "переходов в Telegram", `человек за ${g.days} дней${g.telegram_clicks != null ? ` · нажатий: ${fmtN(g.telegram_clicks)}` : ""}`, `${href("analytics.site")}#goals`)}
<a class="card kpi td-goal" href="${href("analytics.links")}"><b>${g.link_clicks == null ? "—" : fmtN(g.link_clicks)}</b><span>переходов по коротким ссылкам</span><small>${g.link_people != null ? `${fmtN(g.link_people)} человек` : ""}${g.links_used != null ? ` · ссылок с переходами: ${fmtN(g.links_used)}` : ""}</small></a>
</div>`;
  const road = `<p class="muted td-road">Дорога к целям: подписчиков <b>${short(g.followers)}</b>${g.followers_30 != null ? ` (${g.followers_30 >= 0 ? "+" : ""}${fmtN(g.followers_30)} за 30 дней)` : g.followers_7 != null ? ` (${g.followers_7 >= 0 ? "+" : ""}${fmtN(g.followers_7)} за 7 дней)` : ""} · просмотров <b>${short(g.views)}</b>${g.as_of ? ` · данные от ${when(g.as_of)}` : ""} · <a href="${href("analytics.growth")}">Рост</a></p>`;
  return section(
    "goals",
    `Цели за ${g.days} дней`,
    "письма и переходы в Telegram — результат; подписчики и просмотры — дорога",
    `${cards}${road}${failed}`,
  );
}

export function shippedBlock(s, { error = "" } = {}) {
  if (!s) return section("shipped", "Что вышло и что выйдет", "", blockError("Скетчи", error, href("today")));
  const vs = (r) =>
    r == null
      ? ""
      : r >= 1
        ? `<span class="delta up">×${(Math.round(r * 10) / 10).toString().replace(".", ",")} медианы</span>`
        : `<span class="${r < 0.5 ? "delta down" : "muted"}">${Math.round(r * 100)}% медианы</span>`;
  const rows = s.recent
    .map(
      (v) =>
        `<li><div class="td-main"><a class="td-title" href="${v.id ? `${href("content.video")}${encodeURIComponent(v.id)}/` : href("content.video")}">${esc(v.title)}</a><div class="td-facts muted">${when(v.published, { day: "2-digit", month: "2-digit", year: "numeric" })} · ${v.platforms.map(networkName).map(esc).join(", ")}</div></div><div class="td-num"><b class="mono">${short(v.views)}</b><small>${vs(v.ratio)}</small><span class="td-bar" aria-hidden="true"><i style="width:${Math.max(3, Math.min(100, Math.round((v.ratio ?? 0) * 50)))}%"></i></span></div></li>`,
    )
    .join("");
  const out = s.recent.length
    ? `<ul class="td-list td-vids">${rows}</ul>`
    : empty("Скетчей в сборке нет", "Список появится после синхронизации сетей.", [
        href("settings.connections.sources"),
        "Источники данных",
      ]);
  // очередь одной строкой — числа вкладок страницы «Очередь», каждое ведёт на свой фильтр
  const q = s.queue || {},
    qHref = (status) => `${href("content.queue")}?status=${status}`;
  const qParts = [
    ["queued", "в очереди"],
    ["approval", "ждёт согласования"],
    ["error", "с ошибкой"],
  ]
    .filter(([k]) => q[k] > 0)
    .map(([k, label]) => `<a href="${qHref(k)}">${label} — ${q[k]}</a>`);
  const qLine = qParts.length ? `<p class="td-queue">${qParts.join(" · ")}</p>` : "";
  const up = s.upcoming.length
    ? `<ul class="td-list">${s.upcoming.map((x) => `<li><div class="td-main"><b>${esc(x.name)}</b><div class="td-facts muted">${x.networks.map(networkName).map(esc).join(", ") || "сети не выбраны"}</div></div><div class="td-num"><b class="mono">${when(x.at, DMHM)}</b><small>Вена · ${x.status === "ready" ? st("в очереди", "info") : st("копируется", "warn")}</small></div></li>`).join("")}</ul>${qLine}`
    : qParts.length
      ? `<p class="muted">Роликов с Диска по расписанию нет; в очереди — посты и комментарии:</p>${qLine}`
      : empty("В очереди публикаций пусто", "Поставьте ролик с Диска в очередь: сети, время, подпись.", [
          `${href("content.queue")}#new`,
          "Поставить публикацию",
        ]);
  return section(
    "shipped",
    "Что вышло и что выйдет",
    s.median != null
      ? `медиана скетчей за год — ${short(s.median)} просмотров (${s.year_count} ${plural(s.year_count, "скетч", "скетча", "скетчей")})`
      : "",
    `<div class="td-cols"><div><h3>Последние скетчи</h3>${out}<p><a href="${href("content.video")}">Все скетчи</a></p></div><div><h3>Ближайшие публикации</h3>${up}<p><a href="${href("content.queue")}">Очередь</a></p></div></div>`,
  );
}

/** «Отменить» после действия со страницы: undo=<id>:status:<куда> или <id>:start. Чужие значения не принимаются. */
export function undoForm(undo) {
  const m = String(undo || "").match(/^(\d{1,9}):(?:status:(open|doing|done)|(start))$/);
  if (!m) return "";
  const action = m[3] ? `/admin/dashboard/${m[1]}/plan${BACK}` : `/admin/dashboard/${m[1]}/status/${m[2]}${BACK}`;
  return post(
    action,
    `${m[3] ? '<input type="hidden" name="start" value="">' : ""}<button type="submit" class="ghost">Отменить</button>`,
    "td-undo",
  );
}

export function todayBody({
  waiting,
  alerts,
  goals,
  shipped,
  roles = [],
  errors = {},
  stale = [],
  now = Date.now(),
  msg = "",
  undo = "",
}) {
  const said = `${msg ? `<div class="msg td-msg" role="status"><span>${esc(msg)}</span>${undoForm(undo)}</div>` : ""}${staleNote(stale, `${href("today")}?fresh=1`)}`;
  const head = pageHead({
    title: "Сегодня",
    lead: `Что требует тебя, что сломано и движутся ли цели. ${when(now, { weekday: "long" })}, ${when(now, DMHM)} по Вене.`,
    dev: `Страница собирает команды <code>board</code>, <code>team</code>, <code>connections</code>, <code>feeds</code>, <code>versions</code>, <code>autopost_queue</code>, <code>post_drafts</code>, <code>site</code>, <code>links_stats</code>, <code>growth</code> и снимок сборки <a href="/admin/videos.json">/admin/videos.json</a>; отметки «закрыто» — KV <code>ADMIN_KV</code>, ключ <code>${ACKS_KEY}</code>.`,
  });
  // на широком экране три ответа видны сразу: слева — что ждёт, справа — что сломано и цели; на телефоне — один столбец, «Ждёт Тёму» первым
  return `${said}${head}<div class="td"><div class="td-a">${waitingBlock(waiting, { roles, error: errors.waiting })}</div><div class="td-b">${alertsBlock(alerts, { now, errors: errors.alerts || [] })}${goalsBlock(goals, { errors: errors.goals || [] })}</div><div class="td-c">${shippedBlock(shipped, { error: errors.shipped })}</div></div>`;
}

// ---------- страница ----------

/** Ответ команды не позже срока: долгий блок не держит страницу — он честно говорит «не успел ответить». */
const soft = (promise, ms = SOFT_MS) =>
  Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: "не успел ответить" }), ms)),
  ]).catch((e) => ({ ok: false, error: String(e?.message || e) }));
/** Принять тревогу на сутки (on === true), закрыть до смены причины (on === "close") или вернуть её. Итог — фраза для сообщения. */
export const setAck = (env, key, on, now = Date.now(), sig = "") =>
  setMark(env, key, on === "close" ? "close" : on ? "ack" : "open", { sig, now });

/** Сколько секунд свежа копия каждой команды страницы (cache.mjs): задачи и очередь — 30, версии — 5 минут (их опрос — самый долгий), остальное — минута. */
export const TODAY_TTL = {
  board: 30,
  team: 60,
  connections: 60,
  feeds: 60,
  versions: 300,
  autopost_queue: 30,
  autocomment: 30,
  post_drafts: 30,
  tgedit: 60,
  site: 60,
  links_stats: 60,
  growth: 60,
};

export async function todayPage({ ctx, run, url, env, now = Date.now() }) {
  const started = Date.now(),
    fresh = url.searchParams.get("fresh") === "1";
  const get = (name, input = {}) => soft(cachedRun(run, name, ctx, input, { ttl: TODAY_TTL[name] ?? 45, fresh, now }));
  const [board, team, conn, feeds, vers, queue, autoc, drafts, tged, site, links, growth, videos, acks] =
    await Promise.all([
      get("board", { kind: "task", limit: 500, all: true }),
      get("team", { days: 1 }),
      get("connections"),
      get("feeds"),
      get("versions"),
      get("autopost_queue"),
      get("autocomment"),
      get("post_drafts"),
      get("tgedit"),
      get("site", { days: 30 }),
      get("links_stats", { days: 30 }),
      get("growth", { days: 30 }),
      soft(
        timed(
          ctx,
          "videos_json",
          ctx
            .assets("/admin/videos.json")
            .then((j) => (j?.videos ? { ok: true, data: j } : { ok: false, error: "снимок сборки не открылся" })),
        ),
      ),
      timed(ctx, "acks", readAcks(env)),
    ]);
  const roles = team.ok ? team.data.roles || [] : [];
  const errors = {
    waiting: board.ok ? "" : board.error,
    alerts: [
      [conn, "подключения"],
      [feeds, "журнал синхронизаций"],
      [vers, "версии"],
      [queue, "очередь публикаций"],
    ]
      .filter(([r]) => !r.ok)
      .map(([r, name]) => `${name}: ${r.error}`),
    goals: [
      [site, "сайт"],
      [links, "ссылки"],
      [growth, "рост"],
    ]
      .filter(([r]) => !r.ok)
      .map(([r, name]) => `${name}: ${r.error}`),
    shipped: videos.ok ? "" : videos.error,
  };
  // что пришло не живьём, а последней удачной копией (сервис не ответил): страница честно говорит, от какого времени копия
  const stale = [
    [board, "задачи"],
    [team, "команда"],
    [conn, "подключения"],
    [feeds, "журнал синхронизаций"],
    [vers, "версии"],
    [queue, "очередь публикаций"],
    [drafts, "черновики постов"],
    [site, "сайт"],
    [links, "ссылки"],
    [growth, "рост"],
  ]
    .filter(([r]) => r.cache?.from === "stale")
    .map(([r, name]) => ({ name, at: r.cache.at, error: r.cache.error }));
  const anyAlerts = conn.ok || feeds.ok || vers.ok || queue.ok;
  const model = {
    waiting: board.ok
      ? waitingModel({ tasks: board.data.notes || [], roles, drafts: drafts.ok ? drafts.data : null, now })
      : null,
    alerts: anyAlerts
      ? splitAcks(
          alertsModel({
            connections: conn.ok ? conn.data : null,
            feeds: feeds.ok ? feeds.data : null,
            versions: vers.ok ? vers.data : null,
            autopost: queue.ok ? queue.data : null,
            now,
          }),
          acks,
          now,
        )
      : null,
    goals:
      site.ok || links.ok || growth.ok
        ? goalsModel({
            site: site.ok ? site.data : null,
            links: links.ok ? links.data : null,
            growth: growth.ok ? growth.data : null,
          })
        : null,
    shipped: videos.ok
      ? shippedModel({
          videos: videos.data.videos,
          autopost: queue.ok ? queue.data : null,
          autocomment: autoc.ok ? autoc.data : null,
          drafts: drafts.ok ? drafts.data : null,
          tgedit: tged.ok ? tged.data : null,
          acks,
          now,
          asOf: Date.parse(videos.data.generated_at) || now,
        })
      : null,
  };
  // сервис доски не ответил ни живьём, ни копией (нет ни задач, ни команды) — это отказ главного блока, а не страница: причины
  // на месте, но код ответа — ошибка, а не 200 (шаг 2 плана: так отказ видят и проверки, и журнал)
  const status = !board.ok && !team.ok ? 503 : 200;
  return page(
    "Сегодня",
    todayBody({
      ...model,
      roles,
      errors,
      stale,
      now,
      msg: url.searchParams.get("msg") || "",
      undo: url.searchParams.get("undo") || "",
    }),
    { current: "today", status, headers: { "Server-Timing": serverTiming(ctx, started) } },
  );
}
