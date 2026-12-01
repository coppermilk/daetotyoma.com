// Задача Тёме, когда подключение сети сломалось или скоро истечёт (просьба Тёмы №275, задача №329): раз в час (крон будильника воркера go,
// отдельного крона нет) воркер читает /status и /log.json воркера social, считает состояния по правилу shared/connections.mjs и на каждую
// строку с alert кладёт на доску задачу Тёме (assignee admin, уровень из правила) с готовым адресом входа. Один раз на сбой: ref задачи
// из правила (срок входа или последняя удачная синхронизация) под уникальным индексом board_notes_ref. Тёма не агент — будильник не нужен.
import { SITE_URL, SOCIAL_URL } from "../../../shared/site.mjs";
import { connectionsModel, alertTask } from "../../../shared/connections.mjs";

export const CONN_ALERT = { voter: "system:board", author: "Доска", tags: "подключения", estimate: "5 мин", page: `${SITE_URL}/admin/feeds/connections/` };

/** Обход: статусы → задачи (INSERT OR IGNORE по ref). Возвращает id созданных задач. Никогда не бросает. */
export async function checkConnections(env, o = {}) {
  try {
    const fetchFn = o.fetchFn || fetch, now = o.now ?? Date.now();
    const get = (path) => fetchFn(`${SOCIAL_URL}${path}`, { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [statuses, log] = await Promise.all([get("/status"), get("/log.json?days=90&limit=300")]);
    if (!statuses) {
      console.error("go: подключения: /status воркера social не ответил");
      return [];
    }
    const created = [];
    for (const row of connectionsModel(statuses, log, now).rows) {
      if (!row.alert) continue;
      const { text, expect } = alertTask(row, `${SOCIAL_URL}/login/${row.id}`, CONN_ALERT.page);
      const at = new Date(now).toISOString();
      // номер задачи — MAX+1 по доске в том же INSERT, как в createNote (board.mjs)
      const r = await env.DB.prepare("INSERT OR IGNORE INTO board_notes (board, kind, status, author, text, tags, source, voter, ref, created_at, updated_at, human, assignee, level, expect, estimate, task_no) VALUES ('admin', 'task', 'open', ?1, ?2, ?3, 'auto', ?4, ?5, ?6, ?6, 0, 'admin', ?7, ?8, ?9, (SELECT COALESCE(MAX(task_no), 0) + 1 FROM board_notes WHERE board = 'admin'))")
        .bind(CONN_ALERT.author, text, `${CONN_ALERT.tags},${row.id}`, CONN_ALERT.voter, row.alert.ref, at, row.alert.level, expect, CONN_ALERT.estimate).run();
      if (r.meta?.changes) created.push(r.meta.last_row_id);
    }
    return created;
  } catch (err) {
    console.error(`go: подключения: ${err?.message || err}`);
    return [];
  }
}
