// MCP tasks on Cloudflare Workflows (the io.modelcontextprotocol/tasks extension of protocol 2026-07-28). A long site registry
// command (refresh, traffic_sync, sync_links — functions/_lib/commands.mjs, the task field) does not wait for the answer in the request for a client
// that declared tasks: the site creates a task here, the McpTaskFlow Workflow (flow.mjs) makes the same worker call
// as the ordinary command, and the client asks for the status (tasks/get) and gets the result. Formatting the result is the site's job (task.finish),
// here only the call and its raw answer { ok, status, data, error } — the same as the site's call().
// Someone else's task is invisible: the mcp_tasks row remembers who created it (a role or owner), status and cancel are for them only, others get "no such task".
// Only what is in CALLS can be called: a task does not run an arbitrary address. The lifetime is 3 days, like result storage in Workflows; cleanup is
// the nightly cron pass (index.mjs, purgeTasks). The module has no cloudflare:workers import: tests check it in Node (tests/mcp-tasks.test.mjs).
import { SOCIAL_URL, GO_URL } from "../../../shared/site.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const TASK_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const CALL_TIMEOUT_MS = 240_000; // a Workflow step waits longer than a site request (90 s): a step has no wall-time limit, only a CPU one
const ID_RE = /^t_[A-Za-z0-9_-]{20,40}$/;
const WHO_RE = /^[a-z][a-z0-9_-]{1,31}$/;

export const MCP_TASKS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS mcp_tasks (id TEXT PRIMARY KEY, who TEXT NOT NULL, command TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'working', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS mcp_tasks_expires ON mcp_tasks (expires_at)",
];

/**
 * What a task may call: worker, method, path and step retries. refresh rebuilds the site — a retry would rebuild it a second time,
 * so no retries; traffic collection and link creation can be retried.
 */
const CALLS = [
  { worker: "social", method: "POST", path: /^\/refresh$/, retries: 0 },
  { worker: "go", method: "POST", path: /^\/api\/sync$/, retries: 2 },
  { worker: "go", method: "POST", path: /^\/api\/traffic\/sync(\?backfill=1)?$/, retries: 2 },
];

/** A call from the site's request → a checked { worker, method, path, body, contentType, retries } or null (a task does not do that). */
export function checkCall(call) {
  if (!call || typeof call !== "object") return null;
  const rule = CALLS.find(
    (c) => c.worker === call.worker && c.method === call.method && c.path.test(String(call.path || "")),
  );
  if (!rule) return null;
  const body = call.body == null ? null : String(call.body).slice(0, 2000);
  return {
    worker: rule.worker,
    method: rule.method,
    path: String(call.path),
    body,
    contentType: body ? String(call.contentType || "application/x-www-form-urlencoded") : null,
    retries: rule.retries,
  };
}

const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const basic = (env) => `Basic ${b64(`admin:${env.DASHBOARD_PASSWORD}`)}`;

/** To the worker social: over the service binding when there is one, otherwise to its public address with the password. */
const socialFetch = (env, url, init, fetchFn) =>
  env.SOCIAL_API?.fetch
    ? env.SOCIAL_API.fetch(url, init)
    : fetchFn(url, { ...init, headers: { ...init.headers, Authorization: basic(env) } });

/**
 * Make a task's call: the go worker — through its own internal entry (goFetch, no network and no password), social — through the binding
 * (service binding), and while there is none — by the worker address with the password.
 * The answer is { ok, status, data } or { ok: false, status: 0, error }, like the site's call() (functions/_lib/html.mjs).
 */
export async function runCall(env, call, { goFetch, fetchFn = fetch } = {}) {
  const base = call.worker === "social" ? SOCIAL_URL : GO_URL;
  const init = {
    method: call.method,
    headers: call.contentType ? { "Content-Type": call.contentType } : {},
    ...(call.body ? { body: call.body } : {}),
  };
  try {
    const res =
      call.worker === "go"
        ? await goFetch(new Request(`${base}${call.path}`, init))
        : await socialFetch(
            env,
            `${base}${call.path}`,
            { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) },
            fetchFn,
          );
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: String(err?.message || err) };
  }
}

/** Whether to retry a step: only for calls with retries and only if the worker did not answer or answered 5xx (a 4xx answer is a result, not a failure). */
export const shouldRetry = (call, r) => call.retries > 0 && (!r.status || r.status >= 500);

/** Workflow status → MCP task status: completed, failed and cancelled are final, everything else is working. */
export function taskStatusOf(wf) {
  if (wf === "complete") return "completed";
  if (wf === "errored") return "failed";
  if (wf === "terminated") return "cancelled";
  return "working";
}

const newId = () =>
  `t_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")}`;
const row = (env, id, who) =>
  env.DB.prepare("SELECT * FROM mcp_tasks WHERE id = ?1 AND who = ?2 AND expires_at > ?3")
    .bind(id, who, Date.now())
    .first();
const view = (r, extra = {}) => ({
  id: r.id,
  command: r.command,
  status: r.status,
  created_at: r.created_at,
  updated_at: r.updated_at,
  expires_at: r.expires_at,
  ...extra,
});

/** Why a task failed: the words of the Workflow's error as they are, or our own reason as a code. */
const failure = (wf) => (wf.error?.message ? { error: wf.error.message } : refuse("tasks.step_failed"));

/** Create a task: a row in D1 (who, command), then a Workflow instance with the call. Without the MCP_TASKS binding — a refusal, the site runs the command at once. */
export async function createTask(env, { who, command, call }, now = Date.now()) {
  if (!env.MCP_TASKS) return { status: 503, body: refuse("tasks.not_connected") };
  if (!WHO_RE.test(String(who || ""))) return { status: 400, body: refuse("tasks.who_invalid") };
  if (!/^[a-z_]{2,40}$/.test(String(command || ""))) return { status: 400, body: refuse("tasks.command_invalid") };
  const checked = checkCall(call);
  if (!checked) return { status: 400, body: refuse("tasks.call_not_allowed") };
  const id = newId();
  await env.DB.prepare(
    "INSERT INTO mcp_tasks (id, who, command, status, created_at, updated_at, expires_at) VALUES (?1, ?2, ?3, 'working', ?4, ?4, ?5)",
  )
    .bind(id, who, command, now, now + TASK_TTL_MS)
    .run();
  try {
    await env.MCP_TASKS.create({ id, params: { call: checked } });
  } catch (err) {
    await env.DB.prepare("DELETE FROM mcp_tasks WHERE id = ?1").bind(id).run();
    return { status: 503, body: refuse("tasks.workflow_rejected", { message: String(err?.message || err) }) };
  }
  return {
    status: 201,
    body: {
      task: view({ id, command, status: "working", created_at: now, updated_at: now, expires_at: now + TASK_TTL_MS }),
    },
  };
}

/** Task status for its creator: the Workflow status, the raw result (output) or an error; a status change is remembered (updated_at). */
export async function getTask(env, id, who, now = Date.now()) {
  const r = ID_RE.test(String(id)) && WHO_RE.test(String(who || "")) ? await row(env, id, who) : null;
  if (!r) return { status: 404, body: refuse("tasks.not_found") };
  if (r.status !== "working") return { status: 200, body: { task: view(r, await finalOf(env, r)) } };
  let wf;
  try {
    wf = await (await env.MCP_TASKS.get(id)).status();
  } catch (err) {
    return { status: 503, body: refuse("tasks.workflow_unavailable", { message: String(err?.message || err) }) };
  }
  const status = taskStatusOf(wf.status);
  if (status !== r.status)
    await env.DB.prepare("UPDATE mcp_tasks SET status = ?2, updated_at = ?3 WHERE id = ?1").bind(id, status, now).run();
  const at = status !== r.status ? now : r.updated_at;
  return {
    status: 200,
    body: {
      task: view(
        { ...r, status, updated_at: at },
        status === "completed" ? { output: wf.output ?? null } : status === "failed" ? failure(wf) : {},
      ),
    },
  };
}

/** The result of an already final task: Workflow keeps it the same 3 days as the row. */
async function finalOf(env, r) {
  if (r.status === "cancelled") return {};
  try {
    const wf = await (await env.MCP_TASKS.get(r.id)).status();
    return r.status === "completed" ? { output: wf.output ?? null } : failure(wf);
  } catch {
    return r.status === "completed" ? { output: null } : refuse("tasks.result_unavailable");
  }
}

/** Cancel a task: the Workflow stops (if still running), the status becomes cancelled. Cancelling does not change a final task. */
export async function cancelTask(env, id, who, now = Date.now()) {
  const r = ID_RE.test(String(id)) && WHO_RE.test(String(who || "")) ? await row(env, id, who) : null;
  if (!r) return { status: 404, body: refuse("tasks.not_found") };
  if (r.status !== "working") return { status: 200, body: { task: view(r) } };
  try {
    await (await env.MCP_TASKS.get(id)).terminate();
  } catch {
    /* already finished — get will show the status */
  }
  await env.DB.prepare(
    "UPDATE mcp_tasks SET status = 'cancelled', updated_at = ?2 WHERE id = ?1 AND status = 'working'",
  )
    .bind(id, now)
    .run();
  return { status: 200, body: { task: view({ ...r, status: "cancelled", updated_at: now }) } };
}

/** Nightly cleanup: task rows past their lifetime (the result in Workflows is already deleted by then). */
export async function purgeTasks(env, now = Date.now()) {
  const r = await env.DB.prepare("DELETE FROM mcp_tasks WHERE expires_at <= ?1").bind(now).run();
  return r.meta?.changes ?? 0;
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

/**
 * HTTP (under the password, like all of /api): POST /api/mcp-tasks { who, command, call } → 201 { task }; GET /api/mcp-tasks/<id>?who= → { task }
 * (with output or error once finished); POST /api/mcp-tasks/<id>/cancel?who= → { task }. Someone else's or an expired task — 404.
 */
export async function handleMcpTasks(request, env, url, parts) {
  const id = parts[2] || null,
    action = parts[3] || null,
    who = url.searchParams.get("who");
  let r;
  if (!id && request.method === "POST") r = await createTask(env, (await request.json().catch(() => null)) || {});
  else if (id && !action && request.method === "GET") r = await getTask(env, id, who);
  else if (id && action === "cancel" && request.method === "POST") r = await cancelTask(env, id, who);
  else r = { status: 405, body: { error: "method" } };
  return json(r.body, r.status);
}
