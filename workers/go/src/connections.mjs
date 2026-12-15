// Задача Тёме, когда подключение сети сломалось или скоро истечёт (просьба Тёмы №275, задача №329): раз в час (крон будильника воркера go,
// отдельного крона нет) воркер читает /status и /log.json воркера social, считает состояния по правилу shared/connections.mjs и на каждую
// строку с alert кладёт на доску задачу Тёме (assignee admin, уровень из правила) с готовым адресом входа. Один раз на сбой: ref задачи
// из правила (срок входа или последняя удачная синхронизация) под уникальным индексом board_notes_ref. Тёма не агент — будильник не нужен.
import { SITE_URL, SOCIAL_URL } from "../../../shared/site.mjs";
import { connectionsModel, alertTask } from "../../../shared/connections.mjs";
import { insertSystemNote } from "./board.mjs";
// The worker social refuses with codes (shared/refusal.mjs); the reason of a failed sync goes into the text of a task Тёма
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

/** Обход: статусы → задачи (INSERT OR IGNORE по ref). Возвращает id созданных задач. Никогда не бросает. */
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
      // the rule says its reason with a code; the task is text for Тёма, so the phrase is put in here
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
