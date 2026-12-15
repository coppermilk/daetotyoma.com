// Today (/admin/today/) is the first screen of the admin: answer in ten seconds what needs Tyoma, what is broken and whether the goals
// move. Four blocks: «Waits for Tyoma» (his tasks, acceptance, approvals), «Broken or about to break» (networks, sign-in expiry,
// deploy, publications), «Goals over 30 days» (mail and clicks to Telegram — large; followers and views — small, that is «the road»),
// «Out and coming» (the last five sketches against the year median and the nearest publications).
// No new commands: the page gathers existing ones (board, team, connections, feeds, versions, autopost_queue, post_drafts, site,
// links_stats, growth) and the build snapshot /admin/videos.json. Each block fetches its own: a failure or slow answer of one does not
// bring down the page — the block says the reason and offers «Retry». «Acknowledge» on an alert is a kind mark for a day
// in the site KV (ADMIN_KV, key today:acks): if the cause remains, the alert lights up again.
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
import { t } from "../../shared/phrases/admin.mjs";

export { ACKS_KEY, ACK_MS, pruneAcks, readAcks } from "./acks.mjs";
/** How many alerts are visible at once; the rest behind «N more». */
export const ALERTS_SHOWN = 3;
/** How many handed-in works awaiting acceptance are visible at once. */
export const REVIEW_SHOWN = 3;
const SOFT_MS = 9_000;
const HM = { hour: "2-digit", minute: "2-digit" },
  DM = { day: "2-digit", month: "2-digit", year: "numeric" },
  DMHM = { ...DM, ...HM }; // one date format: html.mjs
const fmtMin = (m) =>
  m < 60
    ? t("today.minutes", { m })
    : m % 60
      ? t("today.hoursMinutes", { h: Math.floor(m / 60), m: m % 60 })
      : t("today.hours", { h: Math.floor(m / 60) });
/** A number for a human: 25 400 → «25,4 тыс.», 1 200 000 → «1,2 млн»; small ones as is. */
export const short = (n) =>
  n == null
    ? "—"
    : n >= 1e6
      ? t("today.millions", { value: (n / 1e6).toFixed(1).replace(".", ",") })
      : n >= 1e4
        ? t("today.thousands", { value: (n / 1e3).toFixed(1).replace(".", ",").replace(",0", "") })
        : fmtN(n);
export const median = (list) => {
  const a = list.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  return a.length
    ? a.length % 2
      ? a[(a.length - 1) / 2]
      : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2)
    : null;
};

// ---------- model ----------

/** «Waits for Tyoma»: his tasks to act on (urgent first), work awaiting acceptance (handed in by those only he accepts), post approvals. */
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
  // acceptance: a handed-in task (done) of a role that reports directly to the owner — only he can accept or return it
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

/** Alerts: what is broken or will break soon. key — the permanent name of the cause: an alert is acknowledged by it. */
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
        title: t("today.socialDown"),
        text: t("today.socialDownText"),
        to: [href("settings.connections"), t("today.toConnections")],
      });
    for (const r of connections.rows || []) {
      if (r.state === "expired" || r.state === "failing" || r.state === "off") {
        push({
          key: `conn:${r.id}:${r.state}`,
          tone: "bad",
          title:
            r.state === "expired"
              ? t("today.connExpired", { name: r.name })
              : r.state === "off"
                ? t("today.connOff", { name: r.name })
                : t("today.connFailing", { name: r.name }),
          text: r.state === "failing" ? esc(plain(r.reason || "")) : t("today.connStaleText"),
          to: r.login_url
            ? [r.login_url, t("today.relogin"), true]
            : [href("settings.connections"), t("today.toConnections")],
        });
      } else if (r.state === "soon") {
        push({
          key: `conn:${r.id}:soon:${String(r.relogin_by || "").slice(0, 10)}`,
          tone: "warn",
          title: t("today.connSoon", {
            name: r.name,
            date: when(r.relogin_by, { day: "2-digit", month: "2-digit", year: "numeric" }),
          }),
          text: t("today.connDaysLeft", { n: r.days_left }),
          to: r.login_url
            ? [r.login_url, t("today.relogin"), true]
            : [href("settings.connections"), t("today.toConnections")],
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
      title: t("today.feedFailed", {
        who: FEED_WHO[ls.open.platform] ? t(FEED_WHO[ls.open.platform]) : networkName(ls.open.platform),
      }),
      text: `${when(ls.open.at)} — ${esc(plain(ls.open.error || t("today.noText")))}`,
      to: [`${href("settings.status")}#log`, t("today.toLog")],
    });
  for (const p of versions?.problems || []) {
    const failed = p.state === "failed";
    push({
      key: `version:${p.id}:${p.state}`,
      sig: p.commit || p.at || "",
      tone: failed ? "bad" : "warn",
      title: failed
        ? t("today.versionFailed", { name: p.name })
        : p.state === "unknown"
          ? t("today.versionUnknown", { name: p.name })
          : p.state === "stale"
            ? t("today.versionStale", { name: p.name })
            : p.state === "behind"
              ? t("today.versionBehind", { name: p.name })
              : t("today.versionMismatch", { name: p.name }),
      text: esc(plain(p.note || "")),
      to: [href("settings.status"), t("today.toStatus")],
    });
  }
  for (const x of autopost?.items || []) {
    if (x.status === "error")
      push({
        key: `publish:${x.id}`,
        sig: x.error || "",
        tone: "bad",
        title: t("today.publishFailed", { name: x.name || x.drive_id || x.id }),
        text: esc(plain(x.error || t("today.noReason"))),
        to: [href("content.queue"), t("today.toQueue")],
      });
  }
  const order = { bad: 0, warn: 1 };
  return list.sort((a, b) => order[a.tone] - order[b.tone]);
}
// what a sync of the build's own feeds is called: phrase keys, read when the alert is drawn
const FEED_WHO = { fresh: "today.feedFresh", deploy: "today.feedDeploy", traffic: "today.feedTraffic" };
/** Split alerts by Tyoma's marks: live — burning, acked — closed (while the cause is the same) or acknowledged for a day. */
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

/** Goals over 30 days: mail from the site and clicks to Telegram (the result per the team rules), next to them short links; followers and views are «the road». */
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

/** What came out: the last five sketches with views and their ratio to the median of sketches over the year. What will come out: the three nearest queue publications. */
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
  // the year median — the same definition and the same reference moment (data build) as on the «Videos» page: shared/metrics.mjs
  const year = yearMedian(videos, asOf),
    med = year.median;
  const recent = dated.slice(0, 5).map((v) => ({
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
  // queue counters — the same rows and the same counting as on the Queue page (publications + countByStatus): videos, Telegram posts,
  // auto-comments and channel edits, so Today and Queue never disagree
  const queue = countByStatus(applyClosed(publications({ autopost, drafts, autocomment, tgedit, now }), acks, now));
  return { median: med, year_count: year.count, recent, upcoming, queue };
}

// ---------- markup ----------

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
    c.from ? t("today.from", { who: who ? chip(look(who), who.name) : chip(guestLook(c.from), c.from) }) : "",
    c.replies ? t("today.replies", { n: c.replies }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const tomorrow = tomorrowOf(today),
    due = c.due && c.due > tomorrow ? c.due : tomorrow;
  const more =
    c.details || c.expect
      ? `<details class="td-more"><summary>${t("today.details")}</summary>${c.details ? `<p class="td-text">${esc(c.details)}</p>` : ""}${c.expect ? `<p class="td-text"><b>${t("today.doneWhen")}</b> ${esc(c.expect)}</p>` : ""}<p><a href="${to}">${t("today.openThread")} ${ARROW}</a></p></details>`
      : "";
  return `<li class="td-task${c.priority === 1 ? " urgent" : ""}${c.overdue ? " late" : ""}"><div class="td-main"><a class="td-title" href="${to}"><span class="mono">${no}</span> ${esc(c.title)}</a><div class="td-facts muted">${facts}</div>${more}</div>
<div class="td-act">${post(`/admin/dashboard/${c.id}/status/done${BACK}`, `<button type="submit" title="${t("today.doneHint")}">${STEP_LABELS.done}</button>`)}
<details class="td-reply"><summary class="btn ghost">${t("today.reply")}</summary>${post(`/admin/dashboard/${c.id}/reply${BACK}`, `<label class="fld"><span>${t("today.replyTo", { no })}</span><textarea name="text" rows="3" required maxlength="4000"></textarea></label><button type="submit">${t("today.send")}</button>`)}</details>
${post(`/admin/dashboard/${c.id}/plan${BACK}`, `<input type="hidden" name="start" value="${esc(tomorrow)}"><input type="hidden" name="due" value="${esc(due)}"><button type="submit" class="ghost" title="${t("today.snoozeHint")}">${t("today.snooze")}</button>`)}</div></li>`;
}
function reviewRow(r, { roles }) {
  const no = r.no ? `№${r.no}` : `#${r.id}`,
    to = r.no ? `${taskPage(r.no)}` : `/admin/dashboard/${r.id}`;
  const who = roles.find((x) => x.id === r.assignee);
  return `<li class="td-task"><div class="td-main"><a class="td-title" href="${to}"><span class="mono">${no}</span> ${esc(r.title)}</a><div class="td-facts muted">${t("today.handedIn", { who: who ? chip(look(who), who.name) : esc(r.assignee_name) })} · ${when(r.updated_at, DMHM)}${r.expect ? ` · ${t("today.readyWhen", { expect: esc(r.expect) })}` : ""}</div></div>
<div class="td-act">${post(`/admin/dashboard/${r.id}/status/approved${BACK}`, `<button type="submit" class="ghost">${STEP_LABELS.approved}</button>`)}${post(`/admin/dashboard/${r.id}/status/rejected${BACK}`, `<button type="submit" class="ghost">${STEP_LABELS.rejected}</button>`)}</div></li>`;
}
export function waitingBlock(w, { roles = [], error = "" } = {}) {
  if (!w) return section("wait", t("today.waiting"), "", blockError(t("today.tasksBlock"), error, href("today")));
  const note = w.count
    ? `${w.todo.length ? `${t("today.tasks", { n: w.todo.length })}${w.minutes ? `, ≈ ${fmtMin(w.minutes)}` : ""}${w.unestimated && w.minutes ? ` ${t("today.unestimated", { count: w.unestimated })}` : ""}` : ""}${w.review.length ? `${w.todo.length ? " · " : ""}${t("today.inReview", { count: w.review.length })}` : ""}${w.drafts ? ` · ${t("today.toApprove", { count: w.drafts })}` : ""}${w.urgent ? ` · <span class="down">${t("today.urgent", { count: w.urgent })}</span>` : ""}${w.overdue ? ` · <span class="down">${t("today.overdue", { count: w.overdue })}</span>` : ""}`
    : "";
  const tasks = w.todo.length
    ? `<ul class="td-list">${w.todo.map((c) => taskRow(c, { roles, today: w.today })).join("")}</ul>`
    : "";
  // acceptance: the first REVIEW_SHOWN (the oldest), the rest behind «N more»: a long tail must not push away alerts and goals
  const rv = w.review.slice(0, REVIEW_SHOWN),
    rvRest = w.review.slice(REVIEW_SHOWN);
  const review = w.review.length
    ? `<h3>${t("today.reviewHeading")}${w.review.length > 1 ? ` · ${w.review.length}` : ""}</h3><ul class="td-list">${rv.map((r) => reviewRow(r, { roles })).join("")}</ul>${rvRest.length ? `<details class="td-rest"><summary>${t("today.moreN", { count: rvRest.length })}</summary><ul class="td-list">${rvRest.map((r) => reviewRow(r, { roles })).join("")}</ul></details>` : ""}`
    : "";
  const drafts = w.drafts
    ? alertBox(
        "info",
        t("today.draftsWait", { count: w.drafts }),
        t("today.draftsText"),
        `<a class="btn ghost" href="${href("content.queue")}?status=approval">${t("today.open")}</a>`,
      )
    : "";
  const snoozed = w.snoozed.length
    ? `<p class="muted">${t("today.snoozedHtml", { count: w.snoozed.length, href: viewHref("board", { scope: "me" }) })}</p>`
    : "";
  const body = w.count
    ? `${tasks}${review}${drafts}`
    : alertBox("ok", t("today.nothing"), t("today.nothingTextHtml", { href: viewHref("board", { scope: "agents" }) }));
  return section("wait", t("today.waiting"), note, `${body}${snoozed}`);
}

function alertRow(a, { acked = false } = {}) {
  const link = a.to
    ? `<a class="btn ghost" href="${esc(a.to[0])}"${a.to[2] ? ' target="_blank" rel="noopener"' : ""}>${esc(a.to[1])}${a.to[2] ? ` ${ARROW}` : ""}</a>`
    : "";
  const ack = acked
    ? post(
        `/admin/today/unack`,
        `<input type="hidden" name="key" value="${esc(a.key)}"><button type="submit" class="light">${t("today.unack")}</button>`,
      )
    : post(
        `/admin/today/close`,
        `<input type="hidden" name="key" value="${esc(a.key)}"><input type="hidden" name="sig" value="${esc(a.sig || "")}"><button type="submit" class="light" title="${t("today.closeHint")}">${t("today.close")}</button>`,
      );
  return alertBox(
    acked ? "info" : a.tone,
    a.title,
    `${a.text || ""}${acked ? ` <span class="muted">· ${a.until ? t("today.ackedUntil", { date: when(a.until, DMHM) }) : t("today.closedAt", { date: when(a.closed, DMHM) })}</span>` : ""}`,
    `${link}${ack}`,
  );
}
export function alertsBlock(al, { now = Date.now(), errors = [] } = {}) {
  const failed = errors.length
    ? alertBox(
        "warn",
        t("today.checksFailed"),
        `${errors.map((e) => esc(e)).join("; ")}. <a href="${href("today")}">${t("today.retry")}</a>`,
      )
    : "";
  if (!al)
    return section(
      "broken",
      t("today.broken"),
      "",
      failed || blockError(t("today.checksBlock"), t("today.noAnswer"), href("today")),
    );
  const { live, acked } = al;
  const shown = live.slice(0, ALERTS_SHOWN),
    rest = live.slice(ALERTS_SHOWN);
  const ok =
    !live.length && !errors.length
      ? alertBox("ok", t("today.allOk"), t("today.allOkText", { time: when(now, HM) }))
      : "";
  const more = rest.length
    ? `<details class="td-rest"><summary>${t("today.moreN", { count: rest.length })}</summary>${rest.map((a) => alertRow(a)).join("")}</details>`
    : "";
  const accepted = acked.length
    ? `<details class="td-rest"><summary>${t("today.closedN", { count: acked.length })}</summary>${acked.map((a) => alertRow(a, { acked: true })).join("")}</details>`
    : "";
  const bad = live.filter((a) => a.tone === "bad").length;
  return section(
    "broken",
    t("today.broken"),
    live.length
      ? `${bad ? `<span class="down">${t("today.brokenN", { count: bad })}</span>` : ""}${bad && live.length - bad ? " · " : ""}${live.length - bad ? t("today.soonN", { count: live.length - bad }) : ""}`
      : "",
    `${ok}${shown.map((a) => alertRow(a)).join("")}${more}${failed}${accepted}`,
  );
}

export function goalsBlock(g, { errors = [] } = {}) {
  const failed = errors.length
    ? alertBox(
        "warn",
        t("today.numbersFailed"),
        `${errors.map((e) => esc(e)).join("; ")}. <a href="${href("today")}">${t("today.retry")}</a>`,
      )
    : "";
  if (!g)
    return section(
      "goals",
      t("today.goals", { days: 30 }),
      "",
      failed || blockError(t("today.goalsBlock"), t("today.noAnswer"), href("today")),
    );
  const big = (n, label, note, to) =>
    `<a class="card kpi big td-goal" href="${to}"><b>${n == null ? "—" : fmtN(n)}</b><span>${label}</span><small>${note}</small></a>`;
  const since =
    g.letters_since && Date.parse(g.letters_since) > Date.now() - g.days * 86_400_000
      ? t("today.countedSince", { date: when(g.letters_since, DM) })
      : t("today.forDays", { days: g.days });
  const cards = `<div class="td-goals">
${big(g.letters, t("today.letters"), `${since}${g.contact_clicks != null ? ` · ${t("today.contactClicks", { count: fmtN(g.contact_clicks) })}` : ""}`, `${href("analytics.site")}#goals`)}
${big(g.telegram, t("today.toTelegram"), `${t("today.peopleForDays", { days: g.days })}${g.telegram_clicks != null ? ` · ${t("today.clicks", { count: fmtN(g.telegram_clicks) })}` : ""}`, `${href("analytics.site")}#goals`)}
<a class="card kpi td-goal" href="${href("analytics.links")}"><b>${g.link_clicks == null ? "—" : fmtN(g.link_clicks)}</b><span>${t("today.linkClicks")}</span><small>${g.link_people != null ? t("today.people", { count: fmtN(g.link_people) }) : ""}${g.links_used != null ? ` · ${t("today.linksUsed", { count: fmtN(g.links_used) })}` : ""}</small></a>
</div>`;
  const road = `<p class="muted td-road">${t("today.roadFollowersHtml", { followers: short(g.followers) })}${g.followers_30 != null ? ` ${t("today.delta30", { delta: `${g.followers_30 >= 0 ? "+" : ""}${fmtN(g.followers_30)}` })}` : g.followers_7 != null ? ` ${t("today.delta7", { delta: `${g.followers_7 >= 0 ? "+" : ""}${fmtN(g.followers_7)}` })}` : ""} · ${t("today.roadViewsHtml", { views: short(g.views) })}${g.as_of ? ` · ${t("today.dataFrom", { date: when(g.as_of) })}` : ""} · <a href="${href("analytics.growth")}">${t("today.growth")}</a></p>`;
  return section("goals", t("today.goals", { days: g.days }), t("today.goalsNote"), `${cards}${road}${failed}`);
}

export function shippedBlock(s, { error = "" } = {}) {
  if (!s) return section("shipped", t("today.shipped"), "", blockError(t("today.sketchesBlock"), error, href("today")));
  const vs = (r) =>
    r == null
      ? ""
      : r >= 1
        ? `<span class="delta up">${t("today.timesMedian", { ratio: (Math.round(r * 10) / 10).toString().replace(".", ",") })}</span>`
        : `<span class="${r < 0.5 ? "delta down" : "muted"}">${t("today.pctMedian", { pct: Math.round(r * 100) })}</span>`;
  const rows = s.recent
    .map(
      (v) =>
        `<li><div class="td-main"><a class="td-title" href="${v.id ? `${href("content.video")}${encodeURIComponent(v.id)}/` : href("content.video")}">${esc(v.title)}</a><div class="td-facts muted">${when(v.published, { day: "2-digit", month: "2-digit", year: "numeric" })} · ${v.platforms.map(networkName).map(esc).join(", ")}</div></div><div class="td-num"><b class="mono">${short(v.views)}</b><small>${vs(v.ratio)}</small><span class="td-bar" aria-hidden="true"><i style="width:${Math.max(3, Math.min(100, Math.round((v.ratio ?? 0) * 50)))}%"></i></span></div></li>`,
    )
    .join("");
  const out = s.recent.length
    ? `<ul class="td-list td-vids">${rows}</ul>`
    : empty(t("today.noSketches"), t("today.noSketchesText"), [
        href("settings.connections.sources"),
        t("today.toSources"),
      ]);
  // the queue in one line — the numbers of the Queue page tabs, each leads to its filter
  const q = s.queue || {},
    qHref = (status) => `${href("content.queue")}?status=${status}`;
  const qParts = [
    ["queued", "today.qQueued"],
    ["approval", "today.qApproval"],
    ["error", "today.qError"],
  ]
    .filter(([k]) => q[k] > 0)
    .map(([k, label]) => `<a href="${qHref(k)}">${t(label)} — ${q[k]}</a>`);
  const qLine = qParts.length ? `<p class="td-queue">${qParts.join(" · ")}</p>` : "";
  const up = s.upcoming.length
    ? `<ul class="td-list">${s.upcoming.map((x) => `<li><div class="td-main"><b>${esc(x.name)}</b><div class="td-facts muted">${x.networks.map(networkName).map(esc).join(", ") || t("today.noNetworks")}</div></div><div class="td-num"><b class="mono">${when(x.at, DMHM)}</b><small>${t("today.vienna")} · ${x.status === "ready" ? st(t("today.queued"), "info") : st(t("today.copying"), "warn")}</small></div></li>`).join("")}</ul>${qLine}`
    : qParts.length
      ? `<p class="muted">${t("today.noDriveVideos")}</p>${qLine}`
      : empty(t("today.queueEmpty"), t("today.queueEmptyText"), [
          `${href("content.queue")}#new`,
          t("today.addPublication"),
        ]);
  return section(
    "shipped",
    t("today.shipped"),
    s.median != null ? t("today.yearMedian", { median: short(s.median), n: s.year_count }) : "",
    `<div class="td-cols"><div><h3>${t("today.recentSketches")}</h3>${out}<p><a href="${href("content.video")}">${t("today.allSketches")}</a></p></div><div><h3>${t("today.upcoming")}</h3>${up}<p><a href="${href("content.queue")}">${t("today.toQueue")}</a></p></div></div>`,
  );
}

/** «Undo» after an action from the page: undo=<id>:status:<to> or <id>:start. Other values are not accepted. */
export function undoForm(undo) {
  const m = String(undo || "").match(/^(\d{1,9}):(?:status:(open|doing|done)|(start))$/);
  if (!m) return "";
  const action = m[3] ? `/admin/dashboard/${m[1]}/plan${BACK}` : `/admin/dashboard/${m[1]}/status/${m[2]}${BACK}`;
  return post(
    action,
    `${m[3] ? '<input type="hidden" name="start" value="">' : ""}<button type="submit" class="ghost">${t("today.undo")}</button>`,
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
    title: t("today.title"),
    lead: t("today.lead", { weekday: when(now, { weekday: "long" }), date: when(now, DMHM) }),
    dev: t("today.devHtml", { key: ACKS_KEY }),
  });
  // on a wide screen three answers are visible at once: left — what waits, right — what is broken and the goals; on a phone — one column, «Waits for Tyoma» first
  return `${said}${head}<div class="td"><div class="td-a">${waitingBlock(waiting, { roles, error: errors.waiting })}</div><div class="td-b">${alertsBlock(alerts, { now, errors: errors.alerts || [] })}${goalsBlock(goals, { errors: errors.goals || [] })}</div><div class="td-c">${shippedBlock(shipped, { error: errors.shipped })}</div></div>`;
}

// ---------- page ----------

/** A command answer within a deadline: a slow block does not hold the page — it honestly says «did not answer in time». */
const soft = (promise, ms = SOFT_MS) =>
  Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: t("today.timeout") }), ms)),
  ]).catch((e) => ({ ok: false, error: String(e?.message || e) }));
/** Acknowledge an alert for a day (on === true), close it until the cause changes (on === "close") or bring it back. The result is a phrase for the message. */
export const setAck = (env, key, on, now = Date.now(), sig = "") =>
  setMark(env, key, on === "close" ? "close" : on ? "ack" : "open", { sig, now });

/** How many seconds the copy of each page command stays fresh (cache.mjs): tasks and queue — 30, versions — 5 minutes (their poll is the longest), the rest — a minute. */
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
            .then((j) => (j?.videos ? { ok: true, data: j } : { ok: false, error: t("today.noSnapshot") })),
        ),
      ),
      timed(ctx, "acks", readAcks(env)),
    ]);
  const roles = team.ok ? team.data.roles || [] : [];
  const errors = {
    waiting: board.ok ? "" : board.error,
    alerts: [
      [conn, "today.srcConnections"],
      [feeds, "today.srcFeeds"],
      [vers, "today.srcVersions"],
      [queue, "today.srcQueue"],
    ]
      .filter(([r]) => !r.ok)
      .map(([r, name]) => `${t(name)}: ${r.error}`),
    goals: [
      [site, "today.srcSite"],
      [links, "today.srcLinks"],
      [growth, "today.srcGrowth"],
    ]
      .filter(([r]) => !r.ok)
      .map(([r, name]) => `${t(name)}: ${r.error}`),
    shipped: videos.ok ? "" : videos.error,
  };
  // what came not live but as the last good copy (the service did not answer): the page honestly says how old the copy is
  const stale = [
    [board, "today.srcTasks"],
    [team, "today.srcTeam"],
    [conn, "today.srcConnections"],
    [feeds, "today.srcFeeds"],
    [vers, "today.srcVersions"],
    [queue, "today.srcQueue"],
    [drafts, "today.srcDrafts"],
    [site, "today.srcSite"],
    [links, "today.srcLinks"],
    [growth, "today.srcGrowth"],
  ]
    .filter(([r]) => r.cache?.from === "stale")
    .map(([r, name]) => ({ name: t(name), at: r.cache.at, error: r.cache.error }));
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
  // the board service answered neither live nor from a copy (no tasks and no team) — that is a failure of the main block, not of the
  // page: the reasons are in place, but the response code is an error, not 200 (so checks and the log see the failure)
  const status = !board.ok && !team.ok ? 503 : 200;
  return page(
    t("today.title"),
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
