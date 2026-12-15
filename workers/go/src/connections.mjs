// A task for Tyoma when a network connection broke or expires soon: once an hour (the go worker's wake cron,
// no separate cron) the worker reads /status and /log.json of the social worker, computes states by the rule in shared/connections.mjs and for each
// row with an alert puts a task for Tyoma on the board (assignee admin, level from the rule) with a ready sign-in address. Once per failure: the task ref
// from the rule (sign-in expiry or the last successful sync) under the unique index board_notes_ref. Tyoma is not an agent — no wake needed.
import { SITE_URL, SOCIAL_URL } from "../../../shared/site.mjs";
import { connectionsModel, alertTask } from "../../../shared/connections.mjs";
import { insertSystemNote } from "./board.mjs";
// The worker social refuses with codes (shared/refusal.mjs); the reason of a failed sync goes into the text of a task Tyoma
// reads, so here — an edge — its answers get the phrases, as at the site's call(). The author and the estimate of the task
// are words too (say): the author is the one of the notes of events.mjs.
import { spoken, say } from "../../../shared/phrases/refusals.mjs";

export const CONN_ALERT = {
  voter: "system:board",
  author: say("board.author"),
  tags: "подключения",
  estimate: say("connections.task_estimate"),
  page: `${SITE_URL}/admin/feeds/connections/`,
};

/** Pass: statuses → tasks (INSERT OR IGNORE by ref). Returns the ids of created tasks. Never throws. */
export async function checkConnections(env, o = {}) {
  try {
    const fetchFn = o.fetchFn || fetch,
      now = o.now ?? Date.now();
    const get = (path) =>
      fetchFn(`${SOCIAL_URL}${path}`, { signal: AbortSignal.timeout(15_000) })
        .then((r) => (r.ok ? r.json().then(spoken) : null))
        .catch(() => null);
    const [statuses, log] = await Promise.all([get("/status"), get("/log.json?days=90&limit=300")]);
    if (!statuses) {
      console.error("go: подключения: /status воркера social не ответил");
      return [];
    }
    const created = [];
    for (const row of connectionsModel(statuses, log, now).rows) {
      if (!row.alert) continue;
      // the rule says its reason with a code; the task is text for Tyoma, so the phrase is put in here
      const { text, expect } = alertTask(spoken(row), `${SOCIAL_URL}/login/${row.id}`, CONN_ALERT.page);
      const at = new Date(now).toISOString();
      const id = await insertSystemNote(env, {
        kind: "task",
        status: "open",
        author: CONN_ALERT.author,
        text,
        tags: `${CONN_ALERT.tags},${row.id}`,
        voter: CONN_ALERT.voter,
        ref: row.alert.ref,
        at,
        assignee: "admin",
        level: row.alert.level,
        expect,
        estimate: CONN_ALERT.estimate,
      });
      if (id) created.push(id);
    }
    return created;
  } catch (err) {
    console.error(`go: подключения: ${err?.message || err}`);
    return [];
  }
}
