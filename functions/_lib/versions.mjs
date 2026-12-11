// Раздел «Версии» админки (просьба Тёмы 23.11.2026): какая версия где стоит, прошёл ли последний деплой, свежа ли информация.
// Данные — команды versions / version_history / version_report реестра (commands.mjs): отчёты проектов из воркера go (D1) и живой
// опрос /version.json сайта и воркеров. Чистые функции оценки (assess) — здесь же, их проверяет tests/versions.test.mjs.
import { esc, fmtN, when, page, ARROW } from "./html.mjs";
import { pageHead, jsonLink } from "./components.mjs";

// Список проектов — data/projects.json, в функции попадает через сборку (/admin/data.json → projects), как остальные данные админки
export const DEFAULT_HEARTBEAT_HOURS = 36;
const EVENT_NAMES = {
  deploy: "деплой",
  rollback: "откат",
  heartbeat: "жив",
  start: "запуск",
  stop: "остановка",
  error: "ошибка",
  heal: "самолечение",
};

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
          note: `в main уже ${short(upstream.sha)}${upstream.date ? ` от ${when(upstream.date)}` : ""}, а стоит ${short(sha)} — сборка не прошла или деплой ещё идёт`,
        }
      : null;
  if (project.live) {
    if (!live) return { state: "unknown", note: "живой опрос не ответил" };
    if (last?.commit && live.commit && !sameCommit(last.commit, live.commit))
      return { state: "mismatch", note: `живьём стоит ${short(live.commit)}, последний отчёт о ${short(last.commit)}` };
    return (
      behind(live.commit) || {
        state: "ok",
        note: `живьём: ${short(live.commit)}${live.built_at ? ` от ${when(live.built_at)}` : ""}`,
      }
    );
  }
  // проект заведён, но ни разу не отчитался — он не настроен, а не сломан: тревоги по нему нет (шаг 7 плана упрощения админки)
  if (!last) return { state: "unset", note: "отчётов ещё не было: скрипт отчёта на машине не настроен" };
  if (deploy && !deploy.ok)
    return {
      state: "failed",
      note: `${EVENT_NAMES[deploy.event] || deploy.event} ${when(deploy.reported_at)}: ${deploy.message || "не удался"}`,
    };
  if (limit > 0 && now - Date.parse(last.reported_at) > limit)
    return { state: "stale", note: `последний отчёт ${when(last.reported_at)} — давно, проект молчит` };
  if (!last.ok)
    return {
      state: "failed",
      note: `${EVENT_NAMES[last.event] || last.event} ${when(last.reported_at)}: ${last.message || "ошибка"}`,
    };
  return (
    behind(last.commit) || {
      state: "ok",
      note: `${EVENT_NAMES[last.event] || last.event} ${when(last.reported_at)}${last.message ? `: ${last.message}` : ""}`,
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

const STATE = {
  ok: ["в порядке", "up"],
  failed: ["не удался", "down"],
  stale: ["устарело", "down"],
  mismatch: ["расходится", "down"],
  behind: ["отстаёт от main", "down"],
  unknown: ["нет данных", "muted"],
  unset: ["не настроен", "muted"],
};
const commitLink = (p, sha) =>
  sha && p.repo
    ? `<a href="https://github.com/${esc(p.repo)}/commit/${esc(sha)}" target="_blank" rel="noopener">${esc(short(sha))} ${ARROW}</a>`
    : esc(short(sha));

/** Строка для «Обзора»: «версии: 5 проектов в порядке» или «версии: minion2 на NAS — откат 22.11.2026, 10:44 …». */
/** Пометка о ключе отчётов: v.report_key === false — секрет VERSIONS_KEY в Pages не задан, отчёты NAS и Windows отвергаются (401). */
export const KEY_MISSING =
  "секрет VERSIONS_KEY в Pages не задан — отчёты NAS и Windows отвергаются (401): Cloudflare → Workers & Pages → проект сайта → Settings → Variables and Secrets → Production → VERSIONS_KEY (Secret, то же значение, что в key_file на NAS и VERSIONS_KEY на Windows), затем Deployments → Retry deployment";
export const keyNote = (v) => (v && v.report_key === false ? KEY_MISSING : "");
/** Как сайт ходит в сервисы (поле transport команды versions): по привязке или по адресу с паролем. Строка — в «Для разработчика». */
const TRANSPORT_NAMES = { binding: "по привязке сервиса, без пароля", http: "по адресу с паролем" };
export const transportNote = (v) =>
  v?.transport
    ? ` Связь сайта с сервисами: ${Object.entries(v.transport)
        .map(([name, t]) => `${name} — ${TRANSPORT_NAMES[t] || t}`)
        .join("; ")}.`
    : "";

export function versionsPage({ v, msg, error = "", wrap = page }) {
  const current = "/admin/settings/status/";
  const intro = pageHead({
    title: "Версии",
    lead: "Какая версия где стоит и прошёл ли последний деплой. Страница показывает последний снимок; сайт и сервисы опрашиваются кнопкой «Опросить сейчас»; NAS и Windows присылают отчёты сами после деплоя, отката и раз в день — если отчёта нет дольше положенного, проект помечается «устарело».",
    dev: `Живой опрос — <code>/version.json</code> проекта. ${jsonLink("versions")}, то же — команда MCP <code>versions</code>.${esc(transportNote(v))}`,
  });
  if (!v) return wrap("Версии", `${intro}<p class="msg">${esc(error || "Сводка не получена.")}</p>`, { current, msg });
  const cards = v.projects
    .map((p) => {
      const [label, cls] = STATE[p.state] || STATE.unknown;
      const d = p.last?.last_deploy;
      const live = p.live
        ? `<div class="muted">живьём: ${commitLink(p, p.live.commit)}${p.live.branch ? ` · ${esc(p.live.branch)}` : ""}${p.live.built_at ? ` · собрано ${when(p.live.built_at)}` : ""}</div>`
        : "";
      const last = p.last
        ? `<div class="muted">последний отчёт: ${when(p.last.reported_at)} · ${esc(EVENT_NAMES[p.last.event] || p.last.event)}${p.last.host ? ` · ${esc(p.last.host)}` : ""}${p.last.message ? `<br>${esc(p.last.message)}` : ""}</div>`
        : p.live
          ? ""
          : '<div class="muted">отчётов ещё не было</div>';
      const deploy = d
        ? `<div class="muted">последний деплой: ${when(d.reported_at)} — <span class="${d.ok ? "up" : "down"}">${esc(d.ok ? "удался" : EVENT_NAMES[d.event] || "не удался")}</span>${d.commit ? ` · ${commitLink(p, d.commit)}` : ""}${d.prev_commit && d.prev_commit !== d.commit ? ` (было ${esc(short(d.prev_commit))})` : ""}</div>`
        : "";
      return `<div class="card"><h2 class="first">${esc(p.name)} <span class="${cls}">· ${esc(label)}</span></h2>
<p><b>${commitLink(p, p.commit)}</b>${p.deployed_at ? ` <span class="muted">· ${when(p.deployed_at)}</span>` : ""} <span class="muted">· ${esc(p.where || "")}${p.deploy ? ` · ${esc(p.deploy)}` : ""}</span></p>
<p class="${cls}">${esc(p.note)}</p>${live}${deploy}${last}
${p.upstream?.sha ? `<div class="muted">в main на GitHub: ${commitLink(p, p.upstream.sha)}${p.upstream.date ? ` от ${when(p.upstream.date)}` : ""}</div>` : p.relay ? `<div class="muted">не деплоится — с main не сверяется</div>` : p.repo ? `<div class="muted">с main не сверено</div>` : ""}
<p class="muted"><a href="/admin/settings/status/${esc(p.id)}/">История ${ARROW}</a></p></div>`;
    })
    .join("");
  const key = keyNote(v) ? `<p class="msg down">${esc(keyNote(v))}</p>` : "";
  // одно предупреждение на страницу, а не в каждой карточке: main на GitHub не прочитан у всех проектов с репозиторием сразу
  const blind = v.projects.filter((p) => p.repo && !p.relay && !p.upstream?.sha);
  const github = blind.length
    ? `<p class="muted">Main на GitHub не прочитан у ${fmtN(blind.length)} ${blind.length === 1 ? "проекта" : "проектов"} (${blind.map((p) => esc(p.name)).join(", ")}): у ключа GitHub сервиса ссылок нет права читать приватный репозиторий или кончился лимит запросов — отставание от main у них не проверяется.</p>`
    : "";
  const totals = `${key}<p class="muted">${fmtN(v.total)} проектов, в порядке ${fmtN(v.ok)}${v.problems.length ? `, <span class="down">с вопросами ${fmtN(v.problems.length)}</span>` : ""}${v.unset ? `, не настроено ${fmtN(v.unset)}` : ""} · снимок от ${when(v.generated_at)} · <a class="btn ghost" href="/admin/settings/status/?fresh=1">Опросить сейчас</a></p>${github}`;
  return wrap(
    "Версии",
    `${intro}${totals}<div class="grid">${cards}</div>
<p class="muted">Как присылать отчёт: <code>PUT /admin/versions/&lt;проект&gt;</code> с заголовком <code>X-Board-Key</code> и JSON <code>{"event": "deploy|rollback|heartbeat|start|error", "ok": true, "commit": "…", "message": "…"}</code> — скрипты <code>deploy/report-version.sh</code> и <code>deploy/windows/report-version.ps1</code> в minion2 делают это сами.</p>`,
    { current, msg },
  );
}

export function historyPage({ h, project, projects = [], msg, error = "" }) {
  const current = "/admin/settings/status/";
  const p = projects.find((x) => x.id === project) || { id: project, name: project };
  const intro = `<h1>${esc(p.name)}: история</h1><p class="muted"><a href="/admin/settings/status/">← Состояние</a> · JSON — <a href="/admin/api/version_history?project=${esc(project)}">/admin/api/version_history</a></p>`;
  if (!h)
    return page("История версий", `${intro}<p class="msg">${esc(error || "История не получена.")}</p>`, {
      current,
      msg,
    });
  const rows = (h.history || [])
    .map(
      (r) =>
        `<tr><td class="when">${when(r.reported_at)}</td><td><b>${esc(EVENT_NAMES[r.event] || r.event)}</b> <span class="${r.ok ? "up" : "down"}">${r.ok ? "ок" : "ошибка"}</span><div class="muted m-only">${commitLink(p, r.commit)}${r.host ? ` · ${esc(r.host)}` : ""}</div></td><td class="m-hide">${commitLink(p, r.commit)}${r.prev_commit && r.prev_commit !== r.commit ? ` <span class="muted">(было ${esc(short(r.prev_commit))})</span>` : ""}</td><td class="m-hide muted">${esc(r.host || "")}</td><td class="wrap">${esc(r.message || "")}${r.details ? `<div class="muted"><code>${esc(typeof r.details === "string" ? r.details : JSON.stringify(r.details)).slice(0, 600)}</code></div>` : ""}</td></tr>`,
    )
    .join("");
  const table = rows
    ? `<div class="card"><table><tr><th>Когда</th><th>Событие</th><th class="m-hide">Коммит</th><th class="m-hide">Хост</th><th>Сообщение</th></tr>${rows}</table></div>`
    : '<div class="card"><p class="muted">Отчётов ещё не было.</p></div>';
  return page("История версий", `${intro}${table}`, { current, msg });
}
