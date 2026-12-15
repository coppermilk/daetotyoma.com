// Раздел «Версии» админки (просьба Тёмы 23.11.2026): какая версия где стоит, прошёл ли последний деплой, свежа ли информация.
// Данные — команды versions / version_history / version_report реестра (commands.mjs): отчёты проектов из воркера go (D1) и живой
// опрос /version.json сайта и воркеров. Чистые функции оценки (assess) — здесь же, их проверяет tests/versions.test.mjs.
import { esc, fmtN, when, page, ARROW, CF_MENU } from "./html.mjs";
import { pageHead, jsonLink } from "./components.mjs";
import { navName } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";

// Список проектов — data/projects.json, в функции попадает через сборку (/admin/data.json → projects), как остальные данные админки
export const DEFAULT_HEARTBEAT_HOURS = 36;
/** Events of a project's report: the key of each one's name. */
const EVENT_KEYS = {
  deploy: "versions.eventDeploy",
  rollback: "versions.eventRollback",
  heartbeat: "versions.eventHeartbeat",
  start: "versions.eventStart",
  stop: "versions.eventStop",
  error: "versions.eventError",
  heal: "versions.eventHeal",
};
/** The name of a report's event in the language of the request; an event without a name — undefined. */
export const eventName = (event) => (Object.hasOwn(EVENT_KEYS, event) ? t(EVENT_KEYS[event]) : undefined);

const short = (sha) => (sha ? String(sha).slice(0, 7) : "—");
const hours = (iso, now) => (iso ? (now - Date.parse(iso)) / 3_600_000 : Infinity);

/**
 * Оценка проекта: state — ok | failed (последний деплой не удался или откат) | stale (отчётов нет дольше heartbeat_hours) |
 * mismatch (живая версия ≠ последней отчётной) | behind (в main на GitHub есть коммит новее того, что стоит: сборка упала или
 * деплой ещё не прошёл) | unknown (ни отчётов, ни живого ответа); note — словами. upstream — { sha, date } последнего коммита
 * ветки деплоя на GitHub (null — не узнали).
 */
export function assess(project, last, live, now = Date.now(), upstream = null) {
  const limit = (project.heartbeat_hours ?? DEFAULT_HEARTBEAT_HOURS) * 3_600_000;
  const deploy = last?.last_deploy ?? null;
  const behind = (sha) =>
    upstream?.sha && sha && !sameCommit(upstream.sha, sha)
      ? {
          state: "behind",
          note: upstream.date
            ? t("versions.behindAt", { head: short(upstream.sha), at: when(upstream.date), sha: short(sha) })
            : t("versions.behind", { head: short(upstream.sha), sha: short(sha) }),
        }
      : null;
  if (project.live) {
    if (!live) return { state: "unknown", note: t("versions.liveSilent") };
    if (last?.commit && live.commit && !sameCommit(last.commit, live.commit))
      return {
        state: "mismatch",
        note: t("versions.mismatch", { live: short(live.commit), last: short(last.commit) }),
      };
    return (
      behind(live.commit) || {
        state: "ok",
        note: live.built_at
          ? t("versions.liveAt", { commit: short(live.commit), at: when(live.built_at) })
          : t("versions.live", { commit: short(live.commit) }),
      }
    );
  }
  // проект заведён, но ни разу не отчитался — он не настроен, а не сломан: тревоги по нему нет (шаг 7 плана упрощения админки)
  if (!last) return { state: "unset", note: t("versions.unsetNote") };
  if (deploy && !deploy.ok)
    return {
      state: "failed",
      note: `${eventName(deploy.event) || deploy.event} ${when(deploy.reported_at)}: ${deploy.message || t("versions.deployFailed")}`,
    };
  if (limit > 0 && now - Date.parse(last.reported_at) > limit)
    return { state: "stale", note: t("versions.staleNote", { at: when(last.reported_at) }) };
  if (!last.ok)
    return {
      state: "failed",
      note: `${eventName(last.event) || last.event} ${when(last.reported_at)}: ${last.message || t("versions.error")}`,
    };
  return (
    behind(last.commit) || {
      state: "ok",
      note: `${eventName(last.event) || last.event} ${when(last.reported_at)}${last.message ? `: ${last.message}` : ""}`,
    }
  );
}
/** Один и тот же коммит, даже если одна сторона прислала короткий sha. */
const sameCommit = (a, b) => {
  const x = String(a).toLowerCase(),
    y = String(b).toLowerCase();
  return x === y || x.startsWith(y) || y.startsWith(x);
};

/**
 * Сводка по всем проектам (projects — из data/projects.json): last — отчёт из D1, live — ответ /version.json. Ретранслятор
 * (relay: true) не деплоится, его отчёт несёт коммит последней пересылки — с вершиной main его не сверяем, иначе любой коммит
 * в репозитории зажигает ложный behind.
 */
export function summarize(projects, reports, lives, now = Date.now(), upstreams = {}) {
  const PROJECTS = projects || [];
  const byId = Object.fromEntries((reports || []).map((r) => [r.project, r]));
  const rows = PROJECTS.map((p) => {
    const last = byId[p.id] ?? null,
      live = lives?.[p.id] ?? null,
      upstream = p.repo && !p.relay ? (upstreams?.[p.repo] ?? null) : null;
    const a = assess(p, last, live, now, upstream);
    return {
      ...p,
      last,
      live,
      upstream,
      ...a,
      commit: live?.commit ?? last?.commit ?? null,
      deployed_at: live?.built_at ?? last?.last_deploy?.reported_at ?? last?.reported_at ?? null,
    };
  });
  const extra = (reports || [])
    .filter((r) => !PROJECTS.some((p) => p.id === r.project))
    .map((r) => ({
      id: r.project,
      name: r.project,
      where: r.host || "",
      deploy: "",
      last: r,
      live: null,
      ...assess({ id: r.project }, r, null, now),
      commit: r.commit,
      deployed_at: r.reported_at,
    }));
  const all = [...rows, ...extra];
  return {
    generated_at: new Date(now).toISOString(),
    total: all.length,
    ok: all.filter((x) => x.state === "ok").length,
    unset: all.filter((x) => x.state === "unset").length,
    problems: all
      .filter((x) => x.state !== "ok" && x.state !== "unset")
      .map((x) => ({ id: x.id, name: x.name, state: x.state, note: x.note })),
    projects: all,
  };
}

/** A project's state: [key of its word, class of its color]. */
const STATE = {
  ok: ["versions.stateOk", "up"],
  failed: ["versions.stateFailed", "down"],
  stale: ["versions.stateStale", "down"],
  mismatch: ["versions.stateMismatch", "down"],
  behind: ["versions.stateBehind", "down"],
  unknown: ["versions.stateUnknown", "muted"],
  unset: ["versions.stateUnset", "muted"],
};
const commitLink = (p, sha) =>
  sha && p.repo
    ? `<a href="https://github.com/${esc(p.repo)}/commit/${esc(sha)}" target="_blank" rel="noopener">${esc(short(sha))} ${ARROW}</a>`
    : esc(short(sha));

/** Строка для «Обзора»: «версии: 5 проектов в порядке» или «версии: minion2 на NAS — откат 22.11.2026, 10:44 …». */
/** Пометка о ключе отчётов: v.report_key === false — секрет VERSIONS_KEY в Pages не задан, отчёты NAS и Windows отвергаются (401). */
export const keyNote = (v) => (v && v.report_key === false ? t("versions.keyMissing", { menu: CF_MENU }) : "");
/** Как сайт ходит в сервисы (поле transport команды versions): по привязке или по адресу с паролем. Строка — в «Для разработчика». */
const TRANSPORT_KEYS = { binding: "versions.transportBinding", http: "versions.transportHttp" };
export const transportNote = (v) =>
  v?.transport
    ? ` ${t("versions.transport", {
        list: Object.entries(v.transport)
          .map(([name, kind]) => `${name} — ${TRANSPORT_KEYS[kind] ? t(TRANSPORT_KEYS[kind]) : kind}`)
          .join("; "),
      })}`
    : "";

export function versionsPage({ v, msg, error = "", wrap = page }) {
  const current = "/admin/settings/status/";
  const title = t("versions.title");
  const intro = pageHead({
    title,
    lead: t("versions.lead"),
    dev: `${t("versions.devHtml", { json: jsonLink("versions") })}${esc(transportNote(v))}`,
  });
  if (!v) return wrap(title, `${intro}<p class="msg">${esc(error || t("versions.noSummary"))}</p>`, { current, msg });
  const cards = v.projects
    .map((p) => {
      const [key, cls] = STATE[p.state] || STATE.unknown;
      const label = t(key);
      const d = p.last?.last_deploy;
      const live = p.live
        ? `<div class="muted">${t("versions.live", { commit: commitLink(p, p.live.commit) })}${p.live.branch ? ` · ${esc(p.live.branch)}` : ""}${p.live.built_at ? ` · ${t("versions.builtAt", { at: when(p.live.built_at) })}` : ""}</div>`
        : "";
      const last = p.last
        ? `<div class="muted">${t("versions.lastReport", { at: when(p.last.reported_at) })} · ${esc(eventName(p.last.event) || p.last.event)}${p.last.host ? ` · ${esc(p.last.host)}` : ""}${p.last.message ? `<br>${esc(p.last.message)}` : ""}</div>`
        : p.live
          ? ""
          : `<div class="muted">${t("versions.noReports")}</div>`;
      const deploy = d
        ? `<div class="muted">${t("versions.lastDeploy", { at: when(d.reported_at), outcome: `<span class="${d.ok ? "up" : "down"}">${esc(d.ok ? t("versions.deployOk") : eventName(d.event) || t("versions.deployFailed"))}</span>` })}${d.commit ? ` · ${commitLink(p, d.commit)}` : ""}${d.prev_commit && d.prev_commit !== d.commit ? ` ${t("versions.was", { sha: esc(short(d.prev_commit)) })}` : ""}</div>`
        : "";
      return `<div class="card"><h2 class="first">${esc(p.name)} <span class="${cls}">· ${esc(label)}</span></h2>
<p><b>${commitLink(p, p.commit)}</b>${p.deployed_at ? ` <span class="muted">· ${when(p.deployed_at)}</span>` : ""} <span class="muted">· ${esc(p.where || "")}${p.deploy ? ` · ${esc(p.deploy)}` : ""}</span></p>
<p class="${cls}">${esc(p.note)}</p>${live}${deploy}${last}
${p.upstream?.sha ? `<div class="muted">${p.upstream.date ? t("versions.upstreamAt", { commit: commitLink(p, p.upstream.sha), at: when(p.upstream.date) }) : t("versions.upstream", { commit: commitLink(p, p.upstream.sha) })}</div>` : p.relay ? `<div class="muted">${t("versions.relay")}</div>` : p.repo ? `<div class="muted">${t("versions.unchecked")}</div>` : ""}
<p class="muted"><a href="/admin/settings/status/${esc(p.id)}/">${t("versions.history")} ${ARROW}</a></p></div>`;
    })
    .join("");
  const key = keyNote(v) ? `<p class="msg down">${esc(keyNote(v))}</p>` : "";
  // одно предупреждение на страницу, а не в каждой карточке: main на GitHub не прочитан у всех проектов с репозиторием сразу
  const blind = v.projects.filter((p) => p.repo && !p.relay && !p.upstream?.sha);
  const count = fmtN(blind.length);
  const github = blind.length
    ? `<p class="muted">${t("versions.blind", { projects: blind.length === 1 ? t("versions.oneProject", { count }) : t("versions.projects", { count }), names: blind.map((p) => esc(p.name)).join(", ") })}</p>`
    : "";
  const totals = `${key}<p class="muted">${t("versions.totals", { total: fmtN(v.total), ok: fmtN(v.ok) })}${v.problems.length ? `, <span class="down">${t("versions.withQuestions", { count: fmtN(v.problems.length) })}</span>` : ""}${v.unset ? `, ${t("versions.unsetCount", { count: fmtN(v.unset) })}` : ""} · ${t("versions.snapshotAt", { at: when(v.generated_at) })} · <a class="btn ghost" href="/admin/settings/status/?fresh=1">${t("versions.pollNow")}</a></p>${github}`;
  return wrap(
    title,
    `${intro}${totals}<div class="grid">${cards}</div>
<p class="muted">${t("versions.reportHowHtml")}</p>`,
    { current, msg },
  );
}

export function historyPage({ h, project, projects = [], msg, error = "" }) {
  const current = "/admin/settings/status/";
  const p = projects.find((x) => x.id === project) || { id: project, name: project };
  const intro = `<h1>${t("versions.historyHeading", { name: esc(p.name) })}</h1><p class="muted"><a href="/admin/settings/status/">← ${navName("settings.status")}</a> · JSON — <a href="/admin/api/version_history?project=${esc(project)}">/admin/api/version_history</a></p>`;
  const title = t("versions.historyTitle");
  if (!h)
    return page(title, `${intro}<p class="msg">${esc(error || t("versions.historyMissing"))}</p>`, {
      current,
      msg,
    });
  const rows = (h.history || [])
    .map(
      (r) =>
        `<tr><td class="when">${when(r.reported_at)}</td><td><b>${esc(eventName(r.event) || r.event)}</b> <span class="${r.ok ? "up" : "down"}">${r.ok ? t("versions.ok") : t("versions.error")}</span><div class="muted m-only">${commitLink(p, r.commit)}${r.host ? ` · ${esc(r.host)}` : ""}</div></td><td class="m-hide">${commitLink(p, r.commit)}${r.prev_commit && r.prev_commit !== r.commit ? ` <span class="muted">${t("versions.was", { sha: esc(short(r.prev_commit)) })}</span>` : ""}</td><td class="m-hide muted">${esc(r.host || "")}</td><td class="wrap">${esc(r.message || "")}${r.details ? `<div class="muted"><code>${esc(typeof r.details === "string" ? r.details : JSON.stringify(r.details)).slice(0, 600)}</code></div>` : ""}</td></tr>`,
    )
    .join("");
  const table = rows
    ? `<div class="card"><table><tr><th>${t("versions.colWhen")}</th><th>${t("versions.colEvent")}</th><th class="m-hide">${t("versions.colCommit")}</th><th class="m-hide">${t("versions.colHost")}</th><th>${t("versions.colMessage")}</th></tr>${rows}</table></div>`
    : `<div class="card"><p class="muted">${t("versions.historyEmpty")}</p></div>`;
  return page(title, `${intro}${table}`, { current, msg });
}
