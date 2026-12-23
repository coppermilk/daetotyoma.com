// Project versions: which version is deployed where and whether the deploy went through. The cloud cannot reach the NAS and Windows,
// so they send reports themselves (deploy/report-version.sh and report-version.ps1 in minion2), while the site and workers are polled
// live (/version.json). Here is the D1 storage: the latest record per project and history (HISTORY_PER_PROJECT), routes
// GET /api/versions (latest for all projects), GET /api/versions/<project> (history), PUT|POST /api/versions/<project> (report).
// The way in from outside is the site function /admin/versions/<project> with the VERSIONS_KEY key (registry, the version_report command).

import { refuse } from "../../../shared/refusal.mjs";

export const VERSIONS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, host TEXT, event TEXT NOT NULL DEFAULT 'heartbeat',
    ok INTEGER NOT NULL DEFAULT 1, commit_sha TEXT, prev_commit TEXT, image TEXT, version TEXT, branch TEXT, message TEXT, details TEXT,
    started_at TEXT, finished_at TEXT, reported_at TEXT NOT NULL, client_ip TEXT)`,
  "CREATE INDEX IF NOT EXISTS versions_project ON versions (project, id)",
];
export const EVENTS = ["deploy", "rollback", "heartbeat", "start", "stop", "error", "heal"]; // heal — containers crashed and were brought up again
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
/** Parse a report from any input (JSON or form): { ok: true, report } or { ok: false, error }. project — from the path or the body. */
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

/** Write a report: insert and trim the project history to HISTORY_PER_PROJECT. */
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

/** The latest record per project plus the latest deploy/rollback (to see how the last deploy ended even if heartbeats came after it). */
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

/** Routes /api/versions*: parts = ["api", "versions", project?]. Access was checked by the caller (the worker's api()). */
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

// ---------- latest main commit on GitHub ----------

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,79}$/;
/** The latest commit of a branch on GitHub → { sha, date, message } or null (the repository is closed to the token, rate limit, network). The token is the worker's GITHUB_TOKEN
 *  secret (the same that runs agents; reading needs Contents: Read); without a token only public repositories are read. */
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

/** GET /api/upstream?repo=owner/name&branch=main → { sha, date, message } (sha: null in the answer — could not read). Read by the site's versions command. */
export async function handleUpstream(request, env, url, fetchFn = fetch) {
  if (request.method !== "GET") return json({ error: "method" }, 405);
  const repo = String(url.searchParams.get("repo") || ""),
    branch = String(url.searchParams.get("branch") || "main");
  if (!REPO_RE.test(repo) || !BRANCH_RE.test(branch)) return json(refuse("versions.repo_invalid"), 400);
  return json((await upstreamCommit(env, repo, branch, fetchFn)) || { sha: null });
}
