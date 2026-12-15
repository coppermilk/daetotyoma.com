// Версии проектов (просьба Тёмы 23.11.2026): «какая версия где стоит и прошёл ли деплой». Облако не достаёт до NAS и Windows,
// поэтому они сами присылают отчёты (deploy/report-version.sh и report-version.ps1 в minion2), а сайт и воркеры опрашиваются
// живьём (/version.json). Здесь — хранилище в D1: последняя запись на проект и история (HISTORY_PER_PROJECT), маршруты
// GET /api/versions (последние по всем проектам), GET /api/versions/<project> (история), PUT|POST /api/versions/<project> (отчёт).
// Вход снаружи — через функцию сайта /admin/versions/<project> по ключу VERSIONS_KEY (реестр, команда version_report).

import { refuse } from "../../../shared/refusal.mjs";

export const VERSIONS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, host TEXT, event TEXT NOT NULL DEFAULT 'heartbeat',
    ok INTEGER NOT NULL DEFAULT 1, commit_sha TEXT, prev_commit TEXT, image TEXT, version TEXT, branch TEXT, message TEXT, details TEXT,
    started_at TEXT, finished_at TEXT, reported_at TEXT NOT NULL, client_ip TEXT)`,
  "CREATE INDEX IF NOT EXISTS versions_project ON versions (project, id)",
];
export const EVENTS = ["deploy", "rollback", "heartbeat", "start", "stop", "error", "heal"]; // heal — контейнеры упали и подняты заново
export const HISTORY_PER_PROJECT = 50;
export const LIMITS = {
  project: 40,
  host: 60,
  commit: 64,
  image: 200,
  version: 60,
  branch: 80,
  message: 500,
  details: 4000,
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const line = (s, n) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n) || null;
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const isoOrNull = (v) => {
  if (v == null || v === "") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const truthy = (v) => v === true || v === 1 || v === "1" || v === "true" || v === "yes" || v === "ok";

// { ok: false, error, params } is a refusal with a code (shared/refusal.mjs): the edge puts the phrase in.
/** Разбор отчёта из любого входа (JSON или форма): { ok: true, report } или { ok: false, error }. project — из пути или тела. */
export function validateReport(input, projectFromPath = null) {
  const src = input && typeof input === "object" ? input : {};
  const project = line(projectFromPath || src.project, LIMITS.project)?.toLowerCase();
  if (!project || !PROJECT_RE.test(project)) return { ok: false, ...refuse("versions.project_invalid") };
  const event = line(src.event, 20)?.toLowerCase() || "heartbeat";
  if (!EVENTS.includes(event)) return { ok: false, ...refuse("versions.event_invalid", { events: EVENTS.join(", ") }) };
  const ok = src.ok == null ? !["rollback", "error"].includes(event) : truthy(src.ok);
  let details = null;
  if (src.details != null && src.details !== "") {
    details = typeof src.details === "string" ? src.details : JSON.stringify(src.details);
    if (details.length > LIMITS.details) details = details.slice(0, LIMITS.details);
  }
  const commit = line(src.commit ?? src.commit_sha ?? src.sha, LIMITS.commit);
  return {
    ok: true,
    report: {
      project,
      host: line(src.host, LIMITS.host),
      event,
      ok,
      commit: commit && /^[0-9a-f]{7,64}$/i.test(commit) ? commit.toLowerCase() : commit,
      prev_commit: line(src.prev_commit ?? src.previous ?? src.prev, LIMITS.commit),
      image: line(src.image, LIMITS.image),
      version: line(src.version, LIMITS.version),
      branch: line(src.branch, LIMITS.branch),
      message: line(src.message ?? src.text ?? src.note, LIMITS.message),
      details,
      started_at: isoOrNull(src.started_at),
      finished_at: isoOrNull(src.finished_at),
    },
  };
}

const row = (r) =>
  r && {
    id: r.id,
    project: r.project,
    host: r.host,
    event: r.event,
    ok: !!r.ok,
    commit: r.commit_sha,
    prev_commit: r.prev_commit,
    image: r.image,
    version: r.version,
    branch: r.branch,
    message: r.message,
    details: safeJson(r.details),
    started_at: r.started_at,
    finished_at: r.finished_at,
    reported_at: r.reported_at,
  };
const safeJson = (s) => {
  if (s == null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

/** Запись отчёта: вставка и обрезка истории проекта до HISTORY_PER_PROJECT. */
export async function recordVersion(env, report, clientIp = null) {
  const reported_at = new Date().toISOString();
  const r = await env.DB.prepare(
    `INSERT INTO versions (project, host, event, ok, commit_sha, prev_commit, image, version, branch, message, details, started_at, finished_at, reported_at, client_ip)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15) RETURNING *`,
  )
    .bind(
      report.project,
      report.host,
      report.event,
      report.ok ? 1 : 0,
      report.commit,
      report.prev_commit,
      report.image,
      report.version,
      report.branch,
      report.message,
      report.details,
      report.started_at,
      report.finished_at,
      reported_at,
      clientIp,
    )
    .first();
  await env.DB.prepare(
    `DELETE FROM versions WHERE project = ?1 AND id NOT IN (SELECT id FROM versions WHERE project = ?1 ORDER BY id DESC LIMIT ${HISTORY_PER_PROJECT})`,
  )
    .bind(report.project)
    .run();
  return row(r);
}

/** Последняя запись по каждому проекту плюс последний деплой/откат (чтобы видеть, чем кончился последний деплой, даже если потом были heartbeat). */
export async function latestVersions(env) {
  const last = (
    await env.DB.prepare(
      "SELECT v.* FROM versions v JOIN (SELECT project, MAX(id) AS id FROM versions /* scan: at most HISTORY_PER_PROJECT rows a project (a report deletes the rest), a handful of projects */ GROUP BY project) m ON m.id = v.id ORDER BY v.project",
    ).all()
  ).results.map(row);
  const deploys = (
    await env.DB.prepare(
      "SELECT v.* FROM versions v JOIN (SELECT project, MAX(id) AS id FROM versions /* scan: at most HISTORY_PER_PROJECT rows a project (a report deletes the rest), a handful of projects */ WHERE event IN ('deploy','rollback') GROUP BY project) m ON m.id = v.id",
    ).all()
  ).results.map(row);
  const byProject = Object.fromEntries(deploys.map((d) => [d.project, d]));
  return last.map((l) => ({ ...l, last_deploy: byProject[l.project] ?? null }));
}

export async function versionHistory(env, project, limit = 20) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), HISTORY_PER_PROJECT);
  return (
    await env.DB.prepare("SELECT * FROM versions WHERE project = ?1 ORDER BY id DESC LIMIT ?2").bind(project, n).all()
  ).results.map(row);
}

/** Маршруты /api/versions*: parts = ["api", "versions", project?]. Доступ проверил вызывающий (api() воркера). */
export async function handleVersions(request, env, url, parts) {
  const project = parts[2] ? String(parts[2]).toLowerCase() : null;
  if (parts.length > 3) return json({ error: "not found" }, 404);
  if (request.method === "GET") {
    if (!project) return json({ generated_at: new Date().toISOString(), projects: await latestVersions(env) });
    return json({ project, history: await versionHistory(env, project, url.searchParams.get("limit")) });
  }
  if (request.method !== "PUT" && request.method !== "POST") return json({ error: "method" }, 405);
  if (!project) return json(refuse("versions.project_required"), 400);
  const body = await request.json().catch(() => null);
  const v = validateReport(body || {}, project);
  if (!v.ok) return json(refuse(v.error, v.params), 400);
  const saved = await recordVersion(env, v.report, request.headers.get("cf-connecting-ip"));
  return json({ ok: true, report: saved }, 201);
}

// ---------- последний коммит main на GitHub ----------

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,79}$/;
/** Последний коммит ветки на GitHub → { sha, date, message } или null (репозиторий закрыт для токена, лимит запросов, сеть). Токен — секрет GITHUB_TOKEN
 *  воркера (тот же, что запускает агентов; для чтения нужно право Contents: Read); без токена читаются только публичные репозитории. */
export async function upstreamCommit(env, repo, branch = "main", fetchFn = fetch) {
  if (!REPO_RE.test(repo) || !BRANCH_RE.test(branch)) return null;
  const token = String(env?.GITHUB_TOKEN ?? "").trim();
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "daetotyoma-go",
        ...(token.length >= 20 ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    if (!j?.sha) return null;
    return {
      sha: String(j.sha),
      date: j.commit?.committer?.date ?? j.commit?.author?.date ?? null,
      message: String(j.commit?.message || "")
        .split("\n")[0]
        .slice(0, 120),
    };
  } catch {
    return null;
  }
}

/** GET /api/upstream?repo=owner/name&branch=main → { sha, date, message } (в ответе sha: null — прочитать не удалось). Читает команда versions сайта. */
export async function handleUpstream(request, env, url, fetchFn = fetch) {
  if (request.method !== "GET") return json({ error: "method" }, 405);
  const repo = String(url.searchParams.get("repo") || ""),
    branch = String(url.searchParams.get("branch") || "main");
  if (!REPO_RE.test(repo) || !BRANCH_RE.test(branch)) return json(refuse("versions.repo_invalid"), 400);
  return json((await upstreamCommit(env, repo, branch, fetchFn)) || { sha: null });
}
