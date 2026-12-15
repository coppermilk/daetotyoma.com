// «Настройки» → «Состояние» (/admin/settings/status/; план упрощения админки 08.12.2026, шаг 8): три прежние страницы — «Версии»,
// «Журнал» синхронизаций и «Правки канала» — одной. Сверху проекты и их версии (последний снимок: живой опрос — кнопкой
// «Опросить сейчас», шаг 3), ниже единый журнал с фильтром: синхронизации сетей, правки канала, пересборки и деплои; порциями
// по 50 строк. Счётчики самой админки и кода (бывшее «Использование») — в свёрнутом «Для разработчика».
// Данные — команды реестра versions, feeds_log, tgedit и usage; отрисовщик версий — прежний (versions.mjs).
import { periodList } from "./ui.mjs";
import { esc, fmtN, when, page, plain } from "./html.mjs";
import { block, bodyOf, mergedBody, staleNote, tabs } from "./components.mjs";
import { href, navName } from "./nav.mjs";
import { versionsPage, eventName } from "./versions.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import { WHO, sourceOf } from "./feeds.mjs";
import { usageBody } from "./usage.mjs";

export const LOG_DAYS = periodList([1, 7, 30, 90]);
/** Виды журнала: что показать — [id, ключ названия]. */
export const LOG_KINDS = [
  ["all", "status.kindAll"],
  ["sync", "status.kindSync"],
  ["edits", "status.kindEdits"],
  ["deploys", "status.kindDeploys"],
];
export const LOG_STEP = 50;
/** What a channel edit changed: the key of its name. */
const ACTION_KEYS = {
  edit: "status.actionEdit",
  link: "status.actionLink",
  delete: "status.actionDelete",
  desc: "status.actionDesc",
  pin_new: "status.actionPinNew",
};

/**
 * Строки единого журнала, новые сверху: { at, kind, what, from, ok, outcome, details }. kind — sync · edits · deploys.
 * log — ответ feeds_log (events), tgedit — ответ tgedit (archive, skipped), versions — сводка versions (последний деплой проекта).
 */
export function logRows({ log = null, tgedit = null, versions = null, since = 0 } = {}) {
  const rows = [];
  for (const e of log?.events || []) {
    const deploy = e.platform === "deploy";
    rows.push({
      at: e.at,
      kind: deploy ? "deploys" : "sync",
      what: WHO[e.platform] || e.platform,
      from: sourceOf(e),
      ok: !!e.ok,
      outcome: e.ok
        ? `${t("status.ok")}${e.items != null ? ` · ${e.platform === "fresh" ? t("status.itemsNew", { count: fmtN(e.items) }) : t("status.items", { count: fmtN(e.items) })}` : ""}${e.ms != null ? ` · ${t("status.seconds", { s: (e.ms / 1000).toFixed(1).replace(".", ",") })}` : ""}`
        : t("status.error"),
      details: [
        e.error ? `<span class="down">${esc(plain(e.error))}</span>` : "",
        e.warning ? `<span class="warn">${esc(plain(e.warning))}</span>` : "",
        e.note ? esc(e.note) : "",
      ]
        .filter(Boolean)
        .join("<br>"),
    });
  }
  const edit = (r, done) => ({
    at: r.at || null,
    kind: "edits",
    what: t("status.channelEdit"),
    from: esc(r.package || ""),
    ok: done,
    outcome: done ? t("status.done") : esc(r.status || t("status.skipped")),
    details: `${esc(r.post === 0 ? t("status.channel") : t("status.post", { post: r.post }))} · ${esc(ACTION_KEYS[r.action] ? t(ACTION_KEYS[r.action]) : r.action || "")}${!done && r.reason ? `<br><span class="down">${esc(r.reason)}</span>` : ""}${r.old ? `<div class="muted">${t("status.before", { text: esc(r.old) })}</div>` : ""}${r.new ? `<div>${t("status.after", { text: esc(r.new) })}</div>` : ""}`,
  });
  for (const r of tgedit?.archive || []) rows.push(edit(r, true));
  for (const r of tgedit?.skipped || []) rows.push(edit(r, false));
  for (const p of versions?.projects || []) {
    const d = p.last?.last_deploy;
    if (d)
      rows.push({
        at: d.reported_at,
        kind: "deploys",
        what: p.name,
        from: esc(p.where || ""),
        ok: !!d.ok,
        outcome: d.ok ? t("status.deployOk") : esc(eventName(d.event) || t("versions.deployFailed")),
        details: `${d.commit ? `<code>${esc(String(d.commit).slice(0, 7))}</code>` : ""}${d.message ? ` ${esc(d.message)}` : ""} · <a href="${href("settings.status")}${esc(p.id)}/">${t("status.history")}</a>`,
      });
  }
  const time = (r) => (r.at ? Date.parse(r.at) || 0 : 0);
  return rows.filter((r) => !since || !r.at || time(r) >= since).sort((a, b) => time(b) - time(a));
}

/** Блок журнала: фильтр вида, период, таблица порцией по 50 и «показать ещё». */
export function logBlock({ rows, kind = "all", days = 7, shown = LOG_STEP, errors = [] }) {
  const base = href("settings.status"),
    q = (o) => {
      const p = new URLSearchParams({ log: kind, days: String(days), ...o });
      return `${base}?${p}#log`;
    };
  const of = (id) => (id === "all" ? rows : rows.filter((r) => r.kind === id));
  const list = of(kind),
    part = list.slice(0, shown),
    bad = list.filter((r) => !r.ok).length;
  const filter = tabs(
    LOG_KINDS.map(([id, key]) => [q({ log: id }), t(key), of(id).length]),
    q({}),
    t("status.filterLabel"),
  );
  const period = `<p class="periods">${LOG_DAYS.map(([n, name]) => `<a href="${q({ days: n })}"${n === days ? ' class="cur"' : ""}>${name}</a>`).join("")}</p>`;
  const body = part
    .map(
      (r) => `<tr><td class="when">${r.at ? when(r.at) : "—"}<div class="muted m-only">${r.from}</div></td>
<td><b>${esc(r.what)}</b><div class="m-only ${r.ok ? "" : "down"}">${r.outcome}</div></td>
<td class="m-hide muted">${r.from}</td><td class="m-hide${r.ok ? "" : " down"}">${r.outcome}</td>
<td class="wrap">${r.details || '<span class="muted">—</span>'}</td></tr>`,
    )
    .join("");
  const table = part.length
    ? `<div class="card scroll wide" tabindex="0"><table class="log-table"><tr><th>${t("status.colWhen")}</th><th>${t("status.colWhat")}</th><th class="m-hide">${t("status.colFrom")}</th><th class="m-hide">${t("status.colOutcome")}</th><th>${t("status.colDetails")}</th></tr>${body}</table></div>`
    : `<div class="card"><p class="muted">${t("status.empty")}</p></div>`;
  const more =
    list.length > shown
      ? `<p class="more"><a class="btn ghost" href="${q({ n: shown + LOG_STEP })}">${t("status.showMore", { count: Math.min(LOG_STEP, list.length - shown) })}</a> <span class="muted">${t("status.shownOf", { shown: part.length, total: fmtN(list.length) })}</span></p>`
      : "";
  const totals = `<p class="muted">${t("status.events", { count: fmtN(list.length) })}${bad ? `, <span class="down">${t("status.withErrors", { count: fmtN(bad) })}</span>` : `, ${t("status.noErrors")}`}. ${t("status.totalsNote")}</p>`;
  return `${errors.map((e) => `<p class="msg">${esc(e)}</p>`).join("")}${filter}${period}${totals}${table}${more}`;
}

/** Страница: ctx и cached — реестр с коротким кэшем (cache.mjs), run — без кэша (счётчики для разработчика). */
export async function statusPage({ ctx, cached, url }) {
  const fresh = url.searchParams.get("fresh") === "1",
    msg = url.searchParams.get("msg") || "";
  const kind = LOG_KINDS.some(([id]) => id === url.searchParams.get("log")) ? url.searchParams.get("log") : "all";
  const days = LOG_DAYS.some(([n]) => n === Number(url.searchParams.get("days")))
    ? Number(url.searchParams.get("days"))
    : 7;
  const shown = Math.min(Math.max(Number(url.searchParams.get("n")) || LOG_STEP, LOG_STEP), 300);
  const withDev = url.searchParams.get("dev") === "1";
  // версии — последний снимок (час): живой опрос сайта, воркеров и GitHub идёт только по кнопке «Опросить сейчас» (?fresh=1)
  const [v, lg, te, us] = await Promise.all([
    cached("versions", ctx, {}, { ttl: 3600, fresh }),
    cached("feeds_log", ctx, { days, limit: 300 }, { ttl: 60, fresh }),
    cached("tgedit", ctx, {}, { ttl: 60, fresh }),
    withDev ? cached("usage", ctx, { days: 30 }, { ttl: 300, fresh }) : null,
  ]);
  const stale = [
    [v, t("status.srcVersions")],
    [lg, t("status.srcLog")],
    [te, t("status.srcEdits")],
  ]
    .filter(([r]) => r.cache?.from === "stale")
    .map(([r, name]) => ({ name, at: r.cache.at, error: r.cache.error }));
  const rows = logRows({
    log: lg.ok ? lg.data : null,
    tgedit: te.ok ? te.data : null,
    versions: v.ok ? v.data : null,
    since: Date.now() - days * 86_400_000,
  });
  const errors = [
    [lg, t("status.errLog")],
    [te, t("status.errEdits")],
  ]
    .filter(([r]) => !r.ok)
    .map(([r, name]) => `${name}: ${r.error}`);
  const waiting = te.ok ? te.data.feed?.packages?.length || 0 : 0;
  const versions = block(
    "versions",
    t("status.blockVersions"),
    versionsPage({ v: v.ok ? v.data : null, error: v.ok ? "" : v.error, wrap: bodyOf }),
    { note: v.ok ? t("status.okOf", { ok: fmtN(v.data.ok), total: fmtN(v.data.total) }) : "" },
  );
  const log = block(
    "log",
    t("status.blockLog"),
    logBlock({ rows, kind, days, shown, errors }) +
      (waiting ? `<p class="muted">${t("status.waiting", { count: fmtN(waiting) })}</p>` : ""),
  );
  const usage = withDev
    ? `<div id="usage">${us?.ok ? usageBody({ d: us.data, part: "dev" }) : `<p class="msg">${t("status.usageFailed", { error: esc(us?.error || t("components.noAnswer")) })}</p>`}</div>`
    : `<p id="usage">${t("status.usageLinkHtml", { href: `${href("settings.status")}?dev=1#usage` })}</p>`;
  const title = navName("settings.status");
  const merged = mergedBody({
    title,
    lead: t("status.lead"),
    top: staleNote(stale, `${href("settings.status")}?fresh=1`),
    blocks: [versions, log],
    dev: `${t("status.devHtml")}${usage}`,
  });
  const body = withDev ? merged.replace('<details class="dev">', '<details class="dev" open>') : merged;
  return page(title, body, { current: "settings.status", msg, status: !v.ok && !lg.ok ? 503 : 200 });
}
