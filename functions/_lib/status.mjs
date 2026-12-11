// «Настройки» → «Состояние» (/admin/settings/status/; план упрощения админки 08.12.2026, шаг 8): три прежние страницы — «Версии»,
// «Журнал» синхронизаций и «Правки канала» — одной. Сверху проекты и их версии (последний снимок: живой опрос — кнопкой
// «Опросить сейчас», шаг 3), ниже единый журнал с фильтром: синхронизации сетей, правки канала, пересборки и деплои; порциями
// по 50 строк. Счётчики самой админки и кода (бывшее «Использование») — в свёрнутом «Для разработчика».
// Данные — команды реестра versions, feeds_log, tgedit и usage; отрисовщик версий — прежний (versions.mjs).
import { periodList } from "./ui.mjs";
import { esc, fmtN, when, page, plain } from "./html.mjs";
import { block, bodyOf, mergedBody, staleNote, tabs } from "./components.mjs";
import { href } from "./nav.mjs";
import { versionsPage } from "./versions.mjs";
import { WHO, sourceOf } from "./feeds.mjs";
import { usageBody } from "./usage.mjs";

export const LOG_DAYS = periodList([1, 7, 30, 90]);
/** Виды журнала: что показать. */
export const LOG_KINDS = [
  ["all", "Всё"],
  ["sync", "Синхронизации"],
  ["edits", "Правки канала"],
  ["deploys", "Пересборки и деплои"],
];
export const LOG_STEP = 50;
const ACTION_NAMES = {
  edit: "правка текста",
  link: "адрес ссылки",
  delete: "удаление",
  desc: "описание канала",
  pin_new: "новый закреп",
};
const EVENT_NAMES = {
  deploy: "деплой",
  rollback: "откат",
  heartbeat: "жив",
  start: "запуск",
  stop: "остановка",
  error: "ошибка",
  heal: "самолечение",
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
        ? `ок${e.items != null ? ` · ${fmtN(e.items)}${e.platform === "fresh" ? " нов." : " эл."}` : ""}${e.ms != null ? ` · ${(e.ms / 1000).toFixed(1).replace(".", ",")} с` : ""}`
        : "ошибка",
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
    what: "Правка канала",
    from: esc(r.package || ""),
    ok: done,
    outcome: done ? "выполнено" : esc(r.status || "пропущено"),
    details: `${esc(r.post === 0 ? "канал" : `пост ${r.post}`)} · ${esc(ACTION_NAMES[r.action] || r.action || "")}${!done && r.reason ? `<br><span class="down">${esc(r.reason)}</span>` : ""}${r.old ? `<div class="muted">было: ${esc(r.old)}</div>` : ""}${r.new ? `<div>стало: ${esc(r.new)}</div>` : ""}`,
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
        outcome: d.ok ? "деплой удался" : esc(EVENT_NAMES[d.event] || "не удался"),
        details: `${d.commit ? `<code>${esc(String(d.commit).slice(0, 7))}</code>` : ""}${d.message ? ` ${esc(d.message)}` : ""} · <a href="${href("settings.status")}${esc(p.id)}/">история</a>`,
      });
  }
  const t = (r) => (r.at ? Date.parse(r.at) || 0 : 0);
  return rows.filter((r) => !since || !r.at || t(r) >= since).sort((a, b) => t(b) - t(a));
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
    LOG_KINDS.map(([id, name]) => [q({ log: id }), name, of(id).length]),
    q({}),
    "Что показать в журнале",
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
    ? `<div class="card scroll wide" tabindex="0"><table class="log-table"><tr><th>Когда</th><th>Что</th><th class="m-hide">Откуда</th><th class="m-hide">Итог</th><th>Подробности</th></tr>${body}</table></div>`
    : '<div class="card"><p class="muted">За этот период и по этому фильтру событий нет.</p></div>';
  const more =
    list.length > shown
      ? `<p class="more"><a class="btn ghost" href="${q({ n: shown + LOG_STEP })}">Показать ещё ${Math.min(LOG_STEP, list.length - shown)}</a> <span class="muted">показано ${part.length} из ${fmtN(list.length)}</span></p>`
      : "";
  const totals = `<p class="muted">${fmtN(list.length)} событий${bad ? `, <span class="down">с ошибкой или пропуском ${fmtN(bad)}</span>` : ", без ошибок"}. Новые сверху; правки канала, к которым движок не вернётся, поправляются новым пакетом.</p>`;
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
    [v, "версии"],
    [lg, "журнал синхронизаций"],
    [te, "правки канала"],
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
    [lg, "Журнал синхронизаций"],
    [te, "Правки канала"],
  ]
    .filter(([r]) => !r.ok)
    .map(([r, name]) => `${name}: ${r.error}`);
  const waiting = te.ok ? te.data.feed?.packages?.length || 0 : 0;
  const versions = block(
    "versions",
    "Проекты и версии",
    versionsPage({ v: v.ok ? v.data : null, error: v.ok ? "" : v.error, wrap: bodyOf }),
    { note: v.ok ? `${fmtN(v.data.ok)} из ${fmtN(v.data.total)} в порядке` : "" },
  );
  const log = block(
    "log",
    "Журнал",
    logBlock({ rows, kind, days, shown, errors }) +
      (waiting ? `<p class="muted">Ждут движка правок: ${fmtN(waiting)} пакетов.</p>` : ""),
  );
  const usage = withDev
    ? `<div id="usage">${us?.ok ? usageBody({ d: us.data, part: "dev" }) : `<p class="msg">Счётчики не получены: ${esc(us?.error || "нет ответа")}</p>`}</div>`
    : `<p id="usage"><a href="${href("settings.status")}?dev=1#usage">Показать счётчики админки и кода</a> — что открывают в админке, страницы и кнопки сайта без нажатий, функции без вызовов (30 дней).</p>`;
  const merged = mergedBody({
    title: "Состояние",
    lead: "Что где стоит и что происходило: версии проектов, синхронизации сетей, правки канала и деплои — в одном журнале.",
    top: staleNote(stale, `${href("settings.status")}?fresh=1`),
    blocks: [versions, log],
    dev: `Версии — команда <code>versions</code> (<a href="/admin/api/versions">JSON</a>), журнал — <code>feeds_log</code> и <code>tgedit</code> (<a href="/admin/api/feeds_log">JSON</a>, <a href="/admin/api/tgedit">JSON</a>; фид движка — <a href="/tgedit.json">/tgedit.json</a>).${usage}`,
  });
  const body = withDev ? merged.replace('<details class="dev">', '<details class="dev" open>') : merged;
  return page("Состояние", body, { current: "settings.status", msg, status: !v.ok && !lg.ok ? 503 : 200 });
}
