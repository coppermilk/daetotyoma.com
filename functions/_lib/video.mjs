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

export const TABS = [
  ["nets", "Сети"],
  ["links", "Ссылки"],
  ["telegram", "Telegram"],
  ["text", "Текст"],
  ["queue", "Очередь"],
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
      return `<tr class="vd-none"><td><b>${esc(networkName(net))}</b></td><td colspan="6" class="muted">копии нет</td></tr>`;
    const pin = net === "pinterest";
    const views = b.views != null ? fmtN(b.views) : "—";
    const extra =
      pin && b.stats
        ? `<div class="muted">показов ${fmtN(b.stats.impressions)} · сохранений ${fmtN(b.stats.saves)} · за ${b.stats.days} дн.</div>`
        : "";
    const phone = `<div class="muted m-only">${b.likes != null ? `лайков ${fmtN(b.likes)} · ` : ""}${b.comments != null ? `комментариев ${fmtN(b.comments)} · ` : ""}${b.published ? dmy(b.published) : ""}</div>`;
    return `<tr><td><b>${esc(networkName(net))}</b>${net === v.best ? ` ${st("больше всего", "ok")}` : ""}${extra}${phone}</td><td class="num"><b>${views}</b>${pin ? '<div class="muted">видео за 90 дн.</div>' : ""}</td><td class="num m-hide">${b.likes != null ? fmtN(b.likes) : "—"}</td><td class="num m-hide">${b.comments != null ? fmtN(b.comments) : "—"}</td><td class="num m-hide">${b.shares != null ? fmtN(b.shares) : "—"}</td><td class="m-hide">${b.published ? dmy(b.published) : "—"}</td><td><a href="${esc(b.url)}" target="_blank" rel="noopener">оригинал ${ARROW}</a></td></tr>`;
  };
  const copies = VIDEO_NETS.filter((n) => v.by?.[n]).length;
  return `<div class="card"><table class="vd-nets"><tr><th>Сеть</th><th class="num">Просмотры</th><th class="num m-hide">Лайки</th><th class="num m-hide">Комментарии</th><th class="num m-hide">Репосты</th><th class="m-hide">Опубликовано</th><th></th></tr>${VIDEO_NETS.map(row).join("")}</table></div>
<p class="muted">Копий ${copies} из ${VIDEO_NETS.length}. Цифры — из сборки сайта; просмотры пина Pinterest — видео-просмотры за 90 дней.</p>`;
}

function linksTab(v, { links = null, error = "" } = {}) {
  const bySource = new Map((links || []).filter((l) => l.source).map((l) => [l.slug, l]));
  const rows = VIDEO_NETS.filter((n) => v.by?.[n] && v.links?.[n]).map((net) => {
    const slug = v.links[net],
      live = bySource.get(slug),
      b = v.by[net];
    const shortUrl = live?.short || b.short || slug;
    const clicks = live ? live.clicks : b.short_clicks;
    return `<tr><td><b>${esc(networkName(net))}</b></td><td class="wrap"><a class="short" href="${esc(href("analytics.links"))}${esc(slug)}">${esc(String(shortUrl).replace(/^https?:\/\//, ""))}</a>${live ? "" : '<div class="muted">ещё не заведена: появится после синхронизации ссылок</div>'}</td><td class="num"><b>${clicks != null ? fmtN(clicks) : "—"}</b></td><td class="num m-hide">${live ? fmtN(live.week || 0) : "—"}</td><td class="num m-hide">${live ? fmtN(live.today || 0) : "—"}</td><td class="m-hide">${live?.last ? when(live.last) : "—"}</td></tr>`;
  });
  const note = error ? blockError("Переходы по ссылкам", error) : "";
  const table = rows.length
    ? `<div class="card"><table><tr><th>Сеть</th><th>Короткая ссылка</th><th class="num">Переходов</th><th class="num m-hide">7 дней</th><th class="num m-hide">Сегодня</th><th class="m-hide">Последний</th></tr>${rows.join("")}</table></div>`
    : empty(
        "Коротких ссылок у ролика нет",
        "Ссылка на ролик заводится сама, когда он попадает в фид; свою — для сторис, афиши или другого канала — можно создать.",
        [`${href("analytics.links")}#new`, "Создать ссылку"],
      );
  return `${note}${table}<p class="muted">На один ролик в сети — одна ссылка. Отдельное место размещения считается своим именем: <a href="${esc(href("analytics.links"))}?url=${encodeURIComponent(v.by?.[v.best]?.url || "")}#new">создать ссылку на этот ролик</a>.</p>`;
}

function telegramTab(v, { posts = null, drafts = null }) {
  const title = fold(v.title);
  const ready = (posts || []).find((p) => fold(p.title) === title) || null;
  const mine = publications({ drafts }).filter((r) => r.channel === "telegram" && fold(r.title) === title);
  const feed = ready
    ? `<div class="card"><h3 class="first">Готовый пост для канала</h3><p><b>${esc(ready.title)}</b></p><ul class="vd-plain">${Object.entries(
        ready.links || {},
      )
        .map(
          ([net, url]) =>
            `<li>${esc(networkName(net))}: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(String(url).replace(/^https?:\/\//, ""))}</a></li>`,
        )
        .join(
          "",
        )}</ul><p class="muted">Пост собран из коротких ссылок скетча: его читает постер и публикует те, которых ещё не было.</p></div>`
    : alertBox(
        "info",
        "Готового поста для канала пока нет",
        "Пост собирается, когда у скетча есть ссылки на копии в сетях (или прошло время ожидания недостающих).",
      );
  const review = mine.length
    ? `<div class="card"><h3 class="first">Согласование</h3><ul class="vd-plain">${mine.map((r) => `<li>${st(...STATUSES[r.status])} ${r.at ? `<span class="muted">${dmy(r.at)}</span> ` : ""}${esc(r.note || "")}</li>`).join("")}</ul><p><a href="${href("content.queue")}?status=approval">Открыть очередь</a></p></div>`
    : "";
  return `${feed}${review}<p class="muted">Все посты канала — <a href="${href("content.video.posts")}">Посты канала</a>.</p>`;
}

function textTab(v) {
  const t = v.transcript;
  if (!t)
    return empty(
      "Текста у ролика нет",
      "Расшифровка речи появляется после обработки ролика; о содержании по названию не судим.",
    );
  const files = [t.vtt && `<a href="${esc(t.vtt)}">.vtt</a>`, t.srt && `<a href="${esc(t.srt)}">.srt</a>`]
    .filter(Boolean)
    .join(" · ");
  const other = (t.other || []).length
    ? `<details class="vd-other"><summary>Другие дорожки: ${t.other.length}</summary>${t.other.map((o) => `<h3>${esc(o.source)} · ${fmtN(o.words || 0)} слов</h3><p class="vd-text">${esc(o.text || "")}</p>`).join("")}</details>`
    : "";
  return `<div class="card"><p class="muted">Источник: ${esc(t.source || "—")}${t.manual ? " · проверен вручную" : ""} · качество: ${esc(t.quality || "—")} · ${fmtN(t.words || 0)} слов${files ? ` · файлы: ${files}` : ""}</p><p class="vd-text">${esc(t.text || "")}</p>${other}</div>`;
}

function queueTab(v, { autopost = null, error = "" }) {
  if (error && !autopost) return blockError("Очередь публикаций", error);
  const key = fold(v.title);
  // запись очереди — файл с Диска; к скетчу она привязана только названием: ищем его в имени файла и в подписи
  const mine = publications({ autopost }).filter(
    (r) => r.channel === "video" && key && (fold(r.title).includes(key) || fold(r.caption).includes(key)),
  );
  const list = mine.length
    ? `<div class="card"><table><tr><th>Ролик</th><th>Сети</th><th>Когда (Вена)</th><th>Статус</th></tr>${mine.map((r) => `<tr><td class="wrap"><b>${esc(r.title)}</b>${r.note ? `<div class="muted">${esc(r.note)}</div>` : ""}</td><td>${r.networks.map(networkName).map(esc).join(", ")}</td><td class="mono">${r.at ? when(r.at) : "—"}</td><td>${st(...STATUSES[r.status])}</td></tr>`).join("")}</table></div>`
    : empty(
        "В очереди нет публикаций этого скетча",
        "Запись очереди находится по названию скетча в имени файла или в подписи.",
        [`${href("content.queue")}#new`, "Поставить в очередь"],
      );
  return `${list}<p class="muted">Вся очередь и неделя — <a href="${href("content.queue")}">Контент → Очередь</a>.</p>`;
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
        `<li>${st(d.kind === "merge" ? "склеено" : "разделено", d.kind === "merge" ? "info" : "warn")} ${label(d.names)} <span class="muted">${d.from === "file" ? "· из файла репозитория" : `· решено на сайте${d.at ? ` ${dmy(d.at)}` : ""}`}</span>${d.from === "site" ? post(`${base}unmerge`, `<input type="hidden" name="kind" value="${d.kind}"><input type="hidden" name="names" value="${esc(d.names.join(","))}"><button type="submit" class="light">убрать решение</button>`, "vd-inline") : ""}</li>`,
    )
    .join("");
  const mergeForm = `<details class="vd-do"><summary class="btn ghost">Склеить с…</summary>${post(`${base}merge`, `<label class="fld"><span>Другой скетч: название, код ссылки или id ролика <b>*</b></span><input name="other" required maxlength="200" list="vd-others" autocomplete="off" placeholder="например, n7su53s"><small>Копии обоих скетчей станут одним скетчем: цифры сложатся, в списках останется одна строка.</small></label><datalist id="vd-others">${others.map((t) => `<option value="${esc(t)}"></option>`).join("")}</datalist><button type="submit">Склеить</button>`)}</details>`;
  const splitForm =
    copies.length > 1
      ? `<details class="vd-do"><summary class="btn ghost">Разделить</summary>${post(`${base}split`, `<label class="fld"><span>Какая копия — другой ролик <b>*</b></span><select name="copy" required>${copies.map((n) => `<option value="${n}">${esc(networkName(n))} — ${esc(v.by[n].title || v.title)}</option>`).join("")}</select><small>Эта копия перестанет клеиться с остальными и станет отдельным скетчем.</small></label><button type="submit">Разделить</button>`)}</details>`
      : "";
  return `<section class="card vd-merge" id="merge" aria-labelledby="h-merge"><h2 class="first" id="h-merge">Склейка копий</h2><p class="muted">Ролики разных сетей склеиваются в скетч по названию, дате и длительности. Если правило ошиблось — поправьте здесь: решение главнее правила и применится при следующей сборке сайта (ночью или кнопкой «Обновить» в <a href="${href("settings.connections.sources")}">Источниках данных</a>).</p>${manual ? `<ul class="vd-plain">${manual}</ul>` : ""}<div class="vd-acts">${mergeForm}${splitForm}</div></section>`;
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
        ? `<span class="up">×${(Math.round(ratio * 10) / 10).toString().replace(".", ",")} медианы года</span>`
        : `<span class="${ratio < 0.5 ? "down" : "muted"}">${Math.round(ratio * 100)}% медианы года</span>`;
  const facts = [
    v.published ? dmy(v.published) : "",
    v.duration ? fmtDur(v.duration) : "",
    v.series ? `рубрика «${esc(v.series)}»` : "",
    v.kind === "long" ? "длинное видео" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const tags = (v.tags || []).length
    ? `<p class="vd-tags">${v.tags.map((t) => `<a class="chip" href="${href("content.video")}?q=${encodeURIComponent(`#${t}`)}">#${esc(t)}</a>`).join(" ")}</p>`
    : "";
  const head = pageHead({
    title: v.title,
    back: [href("content.video"), "Видео"],
    lead: facts,
    actions: `<a class="btn" href="${href("content.queue")}#new">Поставить в очередь</a><a class="btn ghost" href="${esc(href("analytics.links"))}?url=${encodeURIComponent(v.by?.[v.best]?.url || "")}#new">Создать ссылку</a><a class="btn ghost" href="#merge">Склейка</a>`,
    dev: `Скетч — строка <a href="/admin/videos.json">/admin/videos.json</a>, ключ <code>${esc(v.key)}</code>; JSON — <a href="/admin/api/video?id=${encodeURIComponent(sketchId(v) || v.title)}">/admin/api/video</a>; решения по склейке — команда <code>video_merge</code>, фид <a href="/merge-overrides.json">/merge-overrides.json</a>.`,
  });
  const kpis = `<div class="grid vd-kpis"><div class="card kpi"><b>${short(v.views)}</b><span>просмотров во всех сетях</span><small>${vs}${yearMedian ? ` · медиана ${short(yearMedian)}` : ""}</small></div><div class="card kpi"><b>${fmtN(v.likes ?? 0)}</b><span>лайков</span><small>комментариев ${fmtN(v.comments ?? 0)}${v.shares ? ` · репостов ${fmtN(v.shares)}` : ""}</small></div><div class="card kpi"><b>${esc(networkName(v.best))}</b><span>сильнее всего</span><small>${v.by?.[v.best]?.views != null ? `${fmtN(v.by[v.best].views)} просмотров` : ""}</small></div></div>`;
  const nav = tabs(
    TABS.map(([id, name]) => [id === "nets" ? base : `${base}?tab=${id}`, name]),
    active === "nets" ? base : `${base}?tab=${active}`,
    "Вкладки скетча",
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
  Promise.race([p, new Promise((res) => setTimeout(() => res({ ok: false, error: "не успел ответить" }), ms))]).catch(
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
      "Видео",
      `${pageHead({ title: "Такого скетча нет", back: [href("content.video"), "Видео"], lead: esc(r.error || "По этому id ролик не нашёлся: возможно, копию удалили из сети.") })}${empty("Поищите по названию", "Скетч открывается по id копии в любой сети, коду короткой ссылки или точному названию.", [href("content.video"), "Все скетчи"])}`,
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
  if (!me.ok || !me.data?.key) return "Такого скетча нет";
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
    if (!other) return "Укажите другой скетч: название, код ссылки или id ролика";
    const o = await run("video", ctx, { id: other });
    if (!o.ok || !o.data?.key) return `Скетч «${other}» не нашёлся: нужно точное название, код ссылки или id ролика`;
    if (o.data.key === v.key) return "Это тот же скетч: его копии уже вместе";
    const theirs = Object.values(o.data.links || {})
      .map(codeOf)
      .filter(Boolean);
    if (!mine.length || !theirs.length) return "У одного из скетчей нет копий со ссылками: склеить нечем";
    const r = await run("video_merge", ctx, { action: "merge", names: [mine[0], theirs[0]] });
    return r.ok ? `«${v.title}» и «${o.data.title}»: ${r.summary}` : r.error;
  }
  if (what === "split") {
    const net = String(form?.get("copy") || ""),
      code = codeOf(v.links?.[net]);
    const rest = Object.entries(v.links || {})
      .filter(([n]) => n !== net)
      .map(([, l]) => codeOf(l))
      .filter(Boolean);
    if (!code || !rest.length) return "Разделять нечего: у скетча одна копия или сеть не выбрана";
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
      error ||
      (done
        ? `Копия ${networkName(net)} отделена от скетча «${v.title}» — применится при следующей сборке сайта`
        : "Такое решение уже записано")
    );
  }
  return "Неизвестное действие";
}
