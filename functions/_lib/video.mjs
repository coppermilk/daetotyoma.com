// Страница скетча (/admin/content/video/<id>/) — любой вопрос о ролике закрывается на одной странице (план рефакторинга, этап 5): раньше
// ответ был разбросан по «Роликам», «Постам», «Ссылкам» и субтитрам. Скетч — центральная сущность: все списки ведут сюда.
// Шапка — название, дата, длительность, рубрика, хештеги, просмотры против медианы года; вкладки (?tab=) — «Сети» (копии и цифры),
// «Ссылки» (короткие ссылки ролика и переходы), «Telegram» (готовый пост и согласование), «Текст» (субтитры), «Очередь»
// (запланированные публикации). Действия: «Поставить в очередь», «Создать ссылку», «Склеить с…», «Разделить». Данные — команды
// video (скетч по всем сетям, имена ссылок, текст, ручные решения по склейке), links, post_drafts, autopost_queue и снимки сборки
// /admin/videos.json и /admin/posts.json; записи склейки — команда video_merge (формы — в роутере).
import { esc, fmtN, fmtDur, when, page, ARROW } from "./html.mjs";
import { href } from "./nav.mjs";
import { pageHead, tabs, alertBox, empty, st, blockError } from "./components.mjs";
import { short } from "./today.mjs";
import { yearMedian } from "../../shared/metrics.mjs";
import { publications, STATUSES } from "./publish.mjs";
import { networkName, NETWORKS } from "../../shared/networks.mjs";
import { sketchId, findSketch } from "../../shared/sketch.mjs";
import { t } from "../../shared/phrases/admin.mjs";

// [id, name]: the name is a phrase read each time it is asked for (the language of the request)
const tab = (id, key) => Object.defineProperty([id], 1, { get: () => t(key), enumerable: true, configurable: true });
export const TABS = [
  tab("nets", "video.tabNets"),
  tab("links", "video.tabLinks"),
  tab("telegram", "video.tabTelegram"),
  tab("text", "video.tabText"),
  tab("queue", "video.tabQueue"),
];
/** Сети, где у скетча бывает копия, — видеосети справочника с лентой. */
const VIDEO_NETS = NETWORKS.filter((n) => n.feed && n.kind === "video").map((n) => n.id);
const dmy = (iso) => when(iso, { day: "2-digit", month: "2-digit", year: "numeric" });
const fold = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** Адрес страницы скетча по строке videos.json; у строки без копий — библиотека. */
export const sketchHref = (row) => {
  const id = sketchId(row);
  return id ? `${href("content.video")}${encodeURIComponent(id)}/` : href("content.video");
};
/** Код короткой ссылки копии: «tiktok/n23x885» → «n23x885». */
const codeOf = (link) => String(link || "").split("/")[1] || "";
const post = (action, inner, cls = "") =>
  `<form method="post" action="${esc(action)}"${cls ? ` class="${cls}"` : ""}>${inner}</form>`;

// ---------- вкладки ----------

function netsTab(v) {
  const row = (net) => {
    const b = v.by?.[net];
    if (!b)
      return `<tr class="vd-none"><td><b>${esc(networkName(net))}</b></td><td colspan="6" class="muted">${t("video.noCopy")}</td></tr>`;
    const pin = net === "pinterest";
    const views = b.views != null ? fmtN(b.views) : "—";
    const extra =
      pin && b.stats
        ? `<div class="muted">${t("video.pinStats", { impressions: fmtN(b.stats.impressions), saves: fmtN(b.stats.saves), days: b.stats.days })}</div>`
        : "";
    const phone = `<div class="muted m-only">${b.likes != null ? `${t("video.likesN", { count: fmtN(b.likes) })} · ` : ""}${b.comments != null ? `${t("video.commentsN", { count: fmtN(b.comments) })} · ` : ""}${b.published ? dmy(b.published) : ""}</div>`;
    return `<tr><td><b>${esc(networkName(net))}</b>${net === v.best ? ` ${st(t("video.most"), "ok")}` : ""}${extra}${phone}</td><td class="num"><b>${views}</b>${pin ? `<div class="muted">${t("video.pinViews")}</div>` : ""}</td><td class="num m-hide">${b.likes != null ? fmtN(b.likes) : "—"}</td><td class="num m-hide">${b.comments != null ? fmtN(b.comments) : "—"}</td><td class="num m-hide">${b.shares != null ? fmtN(b.shares) : "—"}</td><td class="m-hide">${b.published ? dmy(b.published) : "—"}</td><td><a href="${esc(b.url)}" target="_blank" rel="noopener">${t("video.original")} ${ARROW}</a></td></tr>`;
  };
  const copies = VIDEO_NETS.filter((n) => v.by?.[n]).length;
  return `<div class="card"><table class="vd-nets"><tr><th>${t("video.network")}</th><th class="num">${t("video.views")}</th><th class="num m-hide">${t("video.likes")}</th><th class="num m-hide">${t("video.comments")}</th><th class="num m-hide">${t("video.shares")}</th><th class="m-hide">${t("video.published")}</th><th></th></tr>${VIDEO_NETS.map(row).join("")}</table></div>
<p class="muted">${t("video.copiesNote", { copies, total: VIDEO_NETS.length })}</p>`;
}

function linksTab(v, { links = null, error = "" } = {}) {
  const bySource = new Map((links || []).filter((l) => l.source).map((l) => [l.slug, l]));
  const rows = VIDEO_NETS.filter((n) => v.by?.[n] && v.links?.[n]).map((net) => {
    const slug = v.links[net],
      live = bySource.get(slug),
      b = v.by[net];
    const shortUrl = live?.short || b.short || slug;
    const clicks = live ? live.clicks : b.short_clicks;
    return `<tr><td><b>${esc(networkName(net))}</b></td><td class="wrap"><a class="short" href="${esc(href("analytics.links"))}${esc(slug)}">${esc(String(shortUrl).replace(/^https?:\/\//, ""))}</a>${live ? "" : `<div class="muted">${t("video.linkPending")}</div>`}</td><td class="num"><b>${clicks != null ? fmtN(clicks) : "—"}</b></td><td class="num m-hide">${live ? fmtN(live.week || 0) : "—"}</td><td class="num m-hide">${live ? fmtN(live.today || 0) : "—"}</td><td class="m-hide">${live?.last ? when(live.last) : "—"}</td></tr>`;
  });
  const note = error ? blockError(t("video.clicksBlock"), error) : "";
  const table = rows.length
    ? `<div class="card"><table><tr><th>${t("video.network")}</th><th>${t("video.shortLink")}</th><th class="num">${t("video.clicks")}</th><th class="num m-hide">${t("video.days7")}</th><th class="num m-hide">${t("video.today")}</th><th class="m-hide">${t("video.last")}</th></tr>${rows.join("")}</table></div>`
    : empty(t("video.noLinks"), t("video.noLinksText"), [`${href("analytics.links")}#new`, t("video.createLink")]);
  return `${note}${table}<p class="muted">${t("video.linksNoteHtml", { href: `${esc(href("analytics.links"))}?url=${encodeURIComponent(v.by?.[v.best]?.url || "")}#new` })}</p>`;
}

function telegramTab(v, { posts = null, drafts = null }) {
  const title = fold(v.title);
  const ready = (posts || []).find((p) => fold(p.title) === title) || null;
  const mine = publications({ drafts }).filter((r) => r.channel === "telegram" && fold(r.title) === title);
  const feed = ready
    ? `<div class="card"><h3 class="first">${t("video.readyPost")}</h3><p><b>${esc(ready.title)}</b></p><ul class="vd-plain">${Object.entries(
        ready.links || {},
      )
        .map(
          ([net, url]) =>
            `<li>${esc(networkName(net))}: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(String(url).replace(/^https?:\/\//, ""))}</a></li>`,
        )
        .join("")}</ul><p class="muted">${t("video.readyPostNote")}</p></div>`
    : alertBox("info", t("video.noPost"), t("video.noPostText"));
  const review = mine.length
    ? `<div class="card"><h3 class="first">${t("video.approval")}</h3><ul class="vd-plain">${mine.map((r) => `<li>${st(...STATUSES[r.status])} ${r.at ? `<span class="muted">${dmy(r.at)}</span> ` : ""}${esc(r.note || "")}</li>`).join("")}</ul><p><a href="${href("content.queue")}?status=approval">${t("video.openQueue")}</a></p></div>`
    : "";
  return `${feed}${review}<p class="muted">${t("video.allPostsHtml", { href: href("content.video.posts") })}</p>`;
}

function textTab(v) {
  const tr = v.transcript;
  if (!tr) return empty(t("video.noText"), t("video.noTextText"));
  const files = [tr.vtt && `<a href="${esc(tr.vtt)}">.vtt</a>`, tr.srt && `<a href="${esc(tr.srt)}">.srt</a>`]
    .filter(Boolean)
    .join(" · ");
  const other = (tr.other || []).length
    ? `<details class="vd-other"><summary>${t("video.otherTracks", { count: tr.other.length })}</summary>${tr.other.map((o) => `<h3>${esc(o.source)} · ${t("video.words", { count: fmtN(o.words || 0) })}</h3><p class="vd-text">${esc(o.text || "")}</p>`).join("")}</details>`
    : "";
  return `<div class="card"><p class="muted">${t("video.source", { source: esc(tr.source || "—") })}${tr.manual ? ` · ${t("video.manual")}` : ""} · ${t("video.quality", { quality: esc(tr.quality || "—") })} · ${t("video.words", { count: fmtN(tr.words || 0) })}${files ? ` · ${t("video.files", { files })}` : ""}</p><p class="vd-text">${esc(tr.text || "")}</p>${other}</div>`;
}

function queueTab(v, { autopost = null, error = "" }) {
  if (error && !autopost) return blockError(t("video.queueBlock"), error);
  const key = fold(v.title);
  // запись очереди — файл с Диска; к скетчу она привязана только названием: ищем его в имени файла и в подписи
  const mine = publications({ autopost }).filter(
    (r) => r.channel === "video" && key && (fold(r.title).includes(key) || fold(r.caption).includes(key)),
  );
  const list = mine.length
    ? `<div class="card"><table><tr><th>${t("video.video")}</th><th>${t("video.networks")}</th><th>${t("video.whenVienna")}</th><th>${t("video.status")}</th></tr>${mine.map((r) => `<tr><td class="wrap"><b>${esc(r.title)}</b>${r.note ? `<div class="muted">${esc(r.note)}</div>` : ""}</td><td>${r.networks.map(networkName).map(esc).join(", ")}</td><td class="mono">${r.at ? when(r.at) : "—"}</td><td>${st(...STATUSES[r.status])}</td></tr>`).join("")}</table></div>`
    : empty(t("video.noQueue"), t("video.noQueueText"), [`${href("content.queue")}#new`, t("video.enqueue")]);
  return `${list}<p class="muted">${t("video.wholeQueueHtml", { href: href("content.queue") })}</p>`;
}

// ---------- склейка ----------

/** Блок «Склейка»: ручные решения, которые касаются скетча, и формы «Склеить с…» и «Разделить». others — названия для подсказки. */
function mergeBlock(v, { base, others = [] }) {
  const copies = VIDEO_NETS.filter((n) => v.by?.[n] && v.links?.[n]);
  const netOfCode = Object.fromEntries(copies.map((n) => [codeOf(v.links[n]), networkName(n)]));
  const label = (names) =>
    names
      .map((c) => (netOfCode[c] ? `${netOfCode[c]} (${c})` : c))
      .map(esc)
      .join(" + ");
  const manual = (v.manual || [])
    .map(
      (d) =>
        `<li>${st(d.kind === "merge" ? t("video.merged") : t("video.split"), d.kind === "merge" ? "info" : "warn")} ${label(d.names)} <span class="muted">· ${d.from === "file" ? t("video.fromRepo") : d.at ? t("video.decidedAt", { date: dmy(d.at) }) : t("video.decided")}</span>${d.from === "site" ? post(`${base}unmerge`, `<input type="hidden" name="kind" value="${d.kind}"><input type="hidden" name="names" value="${esc(d.names.join(","))}"><button type="submit" class="light">${t("video.unmerge")}</button>`, "vd-inline") : ""}</li>`,
    )
    .join("");
  const mergeForm = `<details class="vd-do"><summary class="btn ghost">${t("video.mergeWith")}</summary>${post(`${base}merge`, `<label class="fld"><span>${t("video.otherSketch")} <b>*</b></span><input name="other" required maxlength="200" list="vd-others" autocomplete="off" placeholder="${t("video.otherPlaceholder")}"><small>${t("video.mergeHint")}</small></label><datalist id="vd-others">${others.map((title) => `<option value="${esc(title)}"></option>`).join("")}</datalist><button type="submit">${t("video.merge")}</button>`)}</details>`;
  const splitForm =
    copies.length > 1
      ? `<details class="vd-do"><summary class="btn ghost">${t("video.splitAction")}</summary>${post(`${base}split`, `<label class="fld"><span>${t("video.whichCopy")} <b>*</b></span><select name="copy" required>${copies.map((n) => `<option value="${n}">${esc(networkName(n))} — ${esc(v.by[n].title || v.title)}</option>`).join("")}</select><small>${t("video.splitHint")}</small></label><button type="submit">${t("video.splitAction")}</button>`)}</details>`
      : "";
  return `<section class="card vd-merge" id="merge" aria-labelledby="h-merge"><h2 class="first" id="h-merge">${t("video.mergeTitle")}</h2><p class="muted">${t("video.mergeNoteHtml", { href: href("settings.connections.sources") })}</p>${manual ? `<ul class="vd-plain">${manual}</ul>` : ""}<div class="vd-acts">${mergeForm}${splitForm}</div></section>`;
}

// ---------- страница ----------

export function sketchBody({
  v,
  tab = "nets",
  yearMedian = null,
  links = null,
  linksError = "",
  posts = null,
  drafts = null,
  autopost = null,
  queueError = "",
  others = [],
}) {
  const base = sketchHref(v),
    active = TABS.some(([id]) => id === tab) ? tab : "nets";
  const ratio = yearMedian ? v.views / yearMedian : null;
  const vs =
    ratio == null
      ? ""
      : ratio >= 1
        ? `<span class="up">${t("video.timesMedian", { ratio: (Math.round(ratio * 10) / 10).toString().replace(".", ",") })}</span>`
        : `<span class="${ratio < 0.5 ? "down" : "muted"}">${t("video.pctMedian", { pct: Math.round(ratio * 100) })}</span>`;
  const facts = [
    v.published ? dmy(v.published) : "",
    v.duration ? fmtDur(v.duration) : "",
    v.series ? t("video.series", { series: esc(v.series) }) : "",
    v.kind === "long" ? t("video.long") : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const tags = (v.tags || []).length
    ? `<p class="vd-tags">${v.tags.map((tag) => `<a class="chip" href="${href("content.video")}?q=${encodeURIComponent(`#${tag}`)}">#${esc(tag)}</a>`).join(" ")}</p>`
    : "";
  const head = pageHead({
    title: v.title,
    back: [href("content.video"), t("video.back")],
    lead: facts,
    actions: `<a class="btn" href="${href("content.queue")}#new">${t("video.enqueue")}</a><a class="btn ghost" href="${esc(href("analytics.links"))}?url=${encodeURIComponent(v.by?.[v.best]?.url || "")}#new">${t("video.createLink")}</a><a class="btn ghost" href="#merge">${t("video.mergeShort")}</a>`,
    dev: t("video.devHtml", {
      key: esc(v.key),
      api: `/admin/api/video?id=${encodeURIComponent(sketchId(v) || v.title)}`,
    }),
  });
  const kpis = `<div class="grid vd-kpis"><div class="card kpi"><b>${short(v.views)}</b><span>${t("video.viewsAll")}</span><small>${vs}${yearMedian ? ` · ${t("video.median", { value: short(yearMedian) })}` : ""}</small></div><div class="card kpi"><b>${fmtN(v.likes ?? 0)}</b><span>${t("video.likesLabel")}</span><small>${t("video.commentsN", { count: fmtN(v.comments ?? 0) })}${v.shares ? ` · ${t("video.sharesN", { count: fmtN(v.shares) })}` : ""}</small></div><div class="card kpi"><b>${esc(networkName(v.best))}</b><span>${t("video.strongest")}</span><small>${v.by?.[v.best]?.views != null ? t("video.viewsN", { count: fmtN(v.by[v.best].views) }) : ""}</small></div></div>`;
  const nav = tabs(
    TABS.map(([id, name]) => [id === "nets" ? base : `${base}?tab=${id}`, name]),
    active === "nets" ? base : `${base}?tab=${active}`,
    t("video.tabsLabel"),
  );
  const body =
    active === "links"
      ? linksTab(v, { links, error: linksError })
      : active === "telegram"
        ? telegramTab(v, { posts, drafts })
        : active === "text"
          ? textTab(v)
          : active === "queue"
            ? queueTab(v, { autopost, error: queueError })
            : netsTab(v);
  return `${head}${tags}${kpis}${nav}<div class="vd-tab">${body}</div>${mergeBlock(v, { base, others })}`;
}

const soft = (p, ms = 9_000) =>
  Promise.race([p, new Promise((res) => setTimeout(() => res({ ok: false, error: t("video.timeout") }), ms))]).catch(
    (e) => ({ ok: false, error: String(e?.message || e) }),
  );
/** Медиана просмотров скетчей, вышедших за последние 365 дней. */
export const yearMedianOf = (videos, asOf = Date.now()) => yearMedian(videos, asOf).median; // одно определение с «Видео» и «Сегодня»: shared/metrics.mjs

export async function sketchPage({ id, ctx, run, url }) {
  const tab = url.searchParams.get("tab") || "nets",
    msg = url.searchParams.get("msg") || "";
  const [r, all] = await Promise.all([run("video", ctx, { id }), ctx.assets("/admin/videos.json")]);
  if (!r.ok || !r.data?.key)
    return page(
      t("video.back"),
      `${pageHead({ title: t("video.notFound"), back: [href("content.video"), t("video.back")], lead: esc(r.error || t("video.notFoundText")) })}${empty(t("video.searchByTitle"), t("video.searchByTitleText"), [href("content.video"), t("video.allSketches")])}`,
      { current: "content.video", status: 404 },
    );
  const v = r.data;
  // нужное вкладке — отдельным запросом и только для неё: остальные вкладки не ждут
  const [links, drafts, posts, queue] = await Promise.all([
    tab === "links" ? soft(run("links", ctx)) : null,
    tab === "telegram" ? soft(run("post_drafts", ctx)) : null,
    tab === "telegram" ? ctx.assets("/admin/posts.json") : null,
    tab === "queue" ? soft(run("autopost_queue", ctx)) : null,
  ]);
  const others = (all?.videos || [])
    .filter((x) => x.key !== v.key && x.kind !== "long")
    .sort(
      (a, b) =>
        Math.abs(Date.parse(a.published || 0) - Date.parse(v.published || 0)) -
        Math.abs(Date.parse(b.published || 0) - Date.parse(v.published || 0)),
    )
    .slice(0, 30)
    .map((x) => x.title);
  return page(
    v.title,
    sketchBody({
      v,
      tab,
      yearMedian: yearMedianOf(all?.videos, Date.parse(all?.generated_at) || Date.now()),
      links: links?.ok ? links.data.links : null,
      linksError: links && !links.ok ? links.error : "",
      drafts: drafts?.ok ? drafts.data : null,
      posts: posts?.posts || null,
      autopost: queue?.ok ? queue.data : null,
      queueError: queue && !queue.ok ? queue.error : "",
      others,
    }),
    { current: "content.video", msg },
  );
}

/**
 * Запись склейки со страницы скетча: what — merge (поле other: название, код или id другого скетча), split (поле copy: сеть копии,
 * которая на самом деле другой ролик), unmerge (поля kind и names: убрать решение сайта). Возвращает фразу для сообщения.
 */
export async function sketchAction({ id, what, form, ctx, run }) {
  const me = await run("video", ctx, { id });
  if (!me.ok || !me.data?.key) return t("video.notFound");
  const v = me.data,
    mine = Object.values(v.links || {})
      .map(codeOf)
      .filter(Boolean);
  if (what === "unmerge") {
    const r = await run("video_merge", ctx, {
      action: "remove",
      kind: form?.get("kind"),
      names: String(form?.get("names") || "").split(","),
    });
    return r.ok ? r.summary : r.error;
  }
  if (what === "merge") {
    const other = String(form?.get("other") || "").trim();
    if (!other) return t("video.askOther");
    const o = await run("video", ctx, { id: other });
    if (!o.ok || !o.data?.key) return t("video.otherNotFound", { other });
    if (o.data.key === v.key) return t("video.sameSketch");
    const theirs = Object.values(o.data.links || {})
      .map(codeOf)
      .filter(Boolean);
    if (!mine.length || !theirs.length) return t("video.nothingToMerge");
    const r = await run("video_merge", ctx, { action: "merge", names: [mine[0], theirs[0]] });
    return r.ok ? t("video.mergedPair", { a: v.title, b: o.data.title, summary: r.summary }) : r.error;
  }
  if (what === "split") {
    const net = String(form?.get("copy") || ""),
      code = codeOf(v.links?.[net]);
    const rest = Object.entries(v.links || {})
      .filter(([n]) => n !== net)
      .map(([, l]) => codeOf(l))
      .filter(Boolean);
    if (!code || !rest.length) return t("video.nothingToSplit");
    // копию отделяем от каждой из остальных парой: остальные между собой остаются склеены
    let done = 0,
      error = "";
    for (const c of rest) {
      const r = await run("video_merge", ctx, { action: "split", names: [code, c] });
      if (r.ok) done += r.data.changed ? 1 : 0;
      else {
        error = r.error;
        break;
      }
    }
    return (
      error || (done ? t("video.splitDone", { network: networkName(net), title: v.title }) : t("video.alreadyDecided"))
    );
  }
  return t("video.unknownAction");
}
