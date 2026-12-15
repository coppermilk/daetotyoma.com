// Старт запуска роли без листания доски (№151): памятка роли и «что изменилось для меня с прошлого запуска» одним ответом.
// Роль читала team целиком (~41 КБ у ceo) и листала доску, чтобы найти, что изменилось; теперь — GET /api/board/catchup:
// памятка, моя очередь, сданное мне на приёмку, новые ответы в моих тредах, события будильника, просрочки. Без списка ролей.
// «Прочитано до» (team_roles.read_until) сдвигается, когда роль после catchup делает первое действие на доске (markRead),
// а не самим чтением: запуск, который упал на чтении, при следующем увидит то же самое. Ответы и события идут от старых к новым;
// не влезло в лимит — отметка встаёт перед первым непоказанным (readCursor), и хвост приходит следующим catchup, а не теряется.
// Памятка — одна заметка роли (kind=note, ref memo:<id>, теги «памятка» и «памятка-<id>»): пишет только сама роль, до MEMO_MAX знаков.
// Устройство — docs/BOARD.md («Памятка и catchup»), API — workers/go/README.md.
import { listRoles, getBrief } from "./team.mjs";
import { acceptorOf, viennaDate } from "./wake.mjs";
import { cleanText } from "./board.mjs";
import { grantsForRole } from "./grants.mjs";
import { isService } from "../../../shared/org.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { pendingAsks } from "./ask.mjs";

export const MEMO_MAX = 1500;
/** Сколько строк каждого списка отдаёт catchup: остальное — числом (more), чтобы ответ ceo держался в ≤8 КБ. */
export const CATCHUP_LIMITS = { queue: 20, review: 10, replies: 15, events: 20, snippet: 120, title: 90 };
/** Потолок ответа в байтах UTF-8 (цель №151 — ≤8 КБ на старте запуска): не влезло — последние строки длинных списков уходят в more. */
export const CATCHUP_BUDGET = 8000;
/** Bytes the edge adds to the answer when it says the coded note: its phrase and note_code instead of { error, params }
 *  (catchup.note_partial, the longer one, adds 264). The budget counts what the agent reads. */
export const NOTE_SPOKEN = 300;
/** Первый catchup роли (read_until ещё нет) смотрит назад на сутки; дальше — с отметки «прочитано до». */
const FIRST_LOOK_MS = 86_400_000;
const THREAD_DAYS = 30; // свои корневые заметки (вопросы, отчёты) — как треды «моих» за 30 дней
const EVENT_ROWS = 200; // строк журнала будильника за один catchup: дальше — следующим (readCursor)
const CHUNK = 90; // у D1 не больше 100 параметров в запросе
const ROLE_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;
export const MEMO_REF = (id) => `memo:${id}`;
export const MEMO_TAG = "памятка";
const iso = (ms) => new Date(ms).toISOString();
const chars = (s) => [...String(s ?? "")].length;
const cut = (s, n) => {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return chars(t) > n ? `${[...t].slice(0, n - 1).join("")}…` : t;
};
const firstLine = (s, n) =>
  cut(
    String(s ?? "")
      .split("\n")
      .find((x) => x.trim()) || "",
    n,
  );

/** Теги памятки: общий «памятка» и личный «памятка-<id>», если он влезает в 24 знака тега доски. */
export const memoTags = (id) =>
  [MEMO_TAG, ...(TAG_RE.test(`${MEMO_TAG}-${id}`) ? [`${MEMO_TAG}-${id}`] : [])].join(",");

export async function getMemo(env, id) {
  const m = await env.DB.prepare("SELECT id, text, updated_at FROM board_notes WHERE ref = ?")
    .bind(MEMO_REF(id))
    .first();
  return m ? { id: m.id, text: m.text, updated_at: m.updated_at } : null;
}

/** Записать памятку роли (одна на роль, правка — та же заметка). Пишет только сама роль: role в теле, отличный от actor_id, — 403. */
export async function saveMemo(env, body, actor) {
  if (!actor) return { status: 403, body: refuse("board.role_required") };
  const want = String(body?.role ?? actor.id)
    .trim()
    .toLowerCase();
  if (want !== actor.id) return { status: 403, body: refuse("catchup.memo_own_only", { role: want }) };
  if (isService(actor)) return { status: 403, body: refuse("org.service_denied") };
  const full = cleanText(body?.text);
  if (chars(full) < 3) return { status: 400, body: refuse("catchup.memo_too_short") };
  // слишком длинная памятка не отказ: отказ стоил бы роли ещё один ход с переписыванием того же текста; хвост обрезается, ответ говорит сколько
  const over = chars(full) - MEMO_MAX,
    text =
      over > 0
        ? `${[...full]
            .slice(0, MEMO_MAX - 1)
            .join("")
            .trimEnd()}…`
        : full;
  const at = iso(Date.now()),
    cur = await getMemo(env, actor.id);
  if (cur)
    await env.DB.prepare("UPDATE board_notes SET text = ?, updated_at = ? WHERE id = ?").bind(text, at, cur.id).run();
  else {
    const human = actor.kind === "owner" || actor.kind === "human" ? 1 : 0;
    await env.DB.prepare(
      "INSERT INTO board_notes (board, parent_id, kind, status, author, text, tags, source, voter, ref, created_at, updated_at, role, human) VALUES ('admin', NULL, 'note', NULL, ?1, ?2, ?3, 'memo', ?4, ?5, ?6, ?6, ?7, ?8)",
    )
      .bind(actor.name, text, memoTags(actor.id), `agent:${actor.id}`, MEMO_REF(actor.id), at, actor.id, human)
      .run();
  }
  return {
    status: cur ? 200 : 201,
    body: {
      memo: await getMemo(env, actor.id),
      // the notice goes the way of a refusal: a code under its own field, the phrase is put in at the edge
      ...(over > 0
        ? { trimmed: over + 1, warning: refuse("catchup.memo_trimmed", { max: MEMO_MAX, cut: over + 1 }) }
        : {}),
    },
  };
}

/** Первое действие роли на доске после catchup: «прочитано до» = время того catchup. Один UPDATE; не было catchup — ничего. */
export async function markRead(env, roleId) {
  if (!roleId || !ROLE_RE.test(roleId)) return;
  await env.DB.prepare(
    "UPDATE team_roles SET read_until = catchup_at WHERE id = ? AND catchup_at IS NOT NULL AND (read_until IS NULL OR read_until < catchup_at)",
  )
    .bind(roleId)
    .run()
    .catch(() => {});
}

const inChunks = async (ids, run) => {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await run(ids.slice(i, i + CHUNK))));
  return out;
};
const qs = (n) => Array.from({ length: n }, () => "?").join(",");
const task = (t, today) => ({
  no: t.task_no,
  id: t.id,
  status: t.status,
  title: firstLine(t.text, CATCHUP_LIMITS.title),
  ...(t.due ? { due: t.due } : {}),
  ...(t.start ? { start: t.start } : {}),
  ...(t.level && t.level !== "normal" ? { level: t.level } : {}),
  ...(t.returns ? { returns: t.returns } : {}),
  from: t.role,
  ...(t.due && t.due < today && t.status !== "done" ? { overdue: true } : {}),
});
const list = (rows, n) => ({ items: rows.slice(0, n), more: Math.max(rows.length - n, 0) });

/** Что изменилось для роли с её «прочитано до»: памятка, очередь, приёмка, ответы, события будильника, просрочки.
 *  mark — отметить время этого catchup (зовёт сама роль; Тёма из карточки роли смотрит без отметки). */
export async function catchup(env, roleId, { mark = false, now = Date.now() } = {}) {
  const me = await env.DB.prepare("SELECT id, name, kind, state, read_until, catchup_at FROM team_roles WHERE id = ?")
    .bind(roleId)
    .first();
  if (!me) return null;
  if (isService(me)) return { denied: refuse("org.service_denied") }; // запусков у служебной учётки нет: ни очереди, ни будильника, ни брифа
  const since = me.read_until || iso(now - FIRST_LOOK_MS),
    sinceMs = Date.parse(since),
    today = viennaDate(now);
  const roles = await listRoles(env),
    byId = new Map(roles.map((r) => [r.id, r]));
  const tasks = (
    await env.DB.prepare(
      "SELECT id, task_no, status, assignee, role, due, start, level, returns, text, updated_at FROM board_notes WHERE board = 'admin' AND kind = 'task' AND status IN ('open','doing','rejected','done') AND hidden = 0 AND archived_at IS NULL",
    ).all()
  ).results;
  const queue = tasks
    .filter((t) => t.assignee === roleId && t.status !== "done")
    .sort(
      (a, b) =>
        (a.status === "rejected" ? -1 : 0) - (b.status === "rejected" ? -1 : 0) ||
        String(a.due || "9").localeCompare(String(b.due || "9")),
    );
  const review = tasks.filter((t) => t.status === "done" && t.assignee !== roleId && acceptorOf(byId, t) === roleId);
  const handed = tasks.filter((t) => t.assignee === roleId && t.status === "done"); // сдано мной, ждёт приёмки
  // мои треды: задачи мне и от меня (любой статус, кроме архива), свои корневые заметки за THREAD_DAYS дней
  const mineTasks = (
    await env.DB.prepare(
      "SELECT id, task_no FROM board_notes WHERE board = 'admin' AND kind = 'task' AND status IN ('open','doing','done','rejected','approved') AND archived_at IS NULL AND (assignee = ?1 OR role = ?1)",
    )
      .bind(roleId)
      .all()
  ).results;
  const mineRoots = (
    await env.DB.prepare(
      "SELECT id, task_no FROM board_notes WHERE role = ? AND created_at >= ? AND parent_id IS NULL AND archived_at IS NULL",
    )
      .bind(roleId, iso(now - THREAD_DAYS * 86_400_000))
      .all()
  ).results;
  const threads = new Map([...mineTasks, ...mineRoots].map((t) => [t.id, t.task_no || null]));
  const replies = (
    await inChunks([...threads.keys()], (ids) =>
      env.DB.prepare(
        `SELECT id, parent_id, role, author, human, kind, created_at, text FROM board_notes WHERE board = 'admin' AND parent_id IN (${qs(ids.length)}) AND hidden = 0 AND created_at > ?`,
      )
        .bind(...ids, since)
        .all()
        .then((r) => r.results),
    )
  )
    .filter((r) => r.role !== roleId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((r) => ({
      id: r.id,
      thread: r.parent_id,
      ...(threads.get(r.parent_id) ? { no: threads.get(r.parent_id) } : {}),
      from: r.role || r.author,
      ...(r.human ? { human: true } : {}),
      kind: r.kind,
      at: r.created_at,
      text: cut(r.text, CATCHUP_LIMITS.snippet),
    }));
  const evRows = (
    await env.DB.prepare(
      `SELECT event, note_id, at, state FROM board_wakes WHERE role = ? AND at > ? ORDER BY at, id LIMIT ${EVENT_ROWS}`,
    )
      .bind(roleId, sinceMs)
      .all()
  ).results;
  const seen = new Set(),
    events = [];
  for (const e of evRows) {
    const k = `${e.event}|${e.note_id}`;
    if (e.event === "deferred" || seen.has(k)) continue;
    seen.add(k);
    events.push({ event: e.event, ...(e.note_id ? { id: e.note_id } : {}), at: iso(e.at) });
  }
  const nos = new Map(tasks.map((t) => [t.id, t.task_no]).concat([...threads].filter(([, no]) => no)));
  for (const e of events) if (e.id && nos.get(e.id)) e.no = nos.get(e.id);
  const q = queue.map((t) => task(t, today));
  // note и next_since — в бюджете с самого длинного варианта: их итог известен только после среза
  const out = fit({
    role: roleId,
    since,
    read_until: me.read_until || null,
    generated_at: iso(now),
    marked: !!mark,
    note: noteFor(now, now - 1),
    next_since: iso(now),
    memo: await getMemo(env, roleId),
    counts: {
      queue: queue.length,
      overdue: q.filter((t) => t.overdue).length,
      review: review.length,
      handed: handed.length,
      replies: replies.length,
      events: events.length,
    },
    queue: list(q, CATCHUP_LIMITS.queue),
    review: list(
      review.map((t) => task(t, today)),
      CATCHUP_LIMITS.review,
    ),
    handed: list(
      handed.map((t) => ({
        no: t.task_no,
        id: t.id,
        title: firstLine(t.text, CATCHUP_LIMITS.title),
        since: t.updated_at,
      })),
      CATCHUP_LIMITS.review,
    ),
    replies: list(replies, CATCHUP_LIMITS.replies),
    events: list(events, CATCHUP_LIMITS.events),
  });
  let until = readCursor({ replies, events }, out, now);
  if (evRows.length === EVENT_ROWS) until = Math.min(until, evRows[EVENT_ROWS - 1].at - 1); // журнал дальше не читали
  // срез в первой же миллисекунде после since (или бюджет срезал список до нуля) оставил бы отметку на месте — catchup зациклился бы;
  // шаг в 1 мс теряет только непоказанное этой миллисекунды
  until = Math.max(until, sinceMs + 1);
  if (mark && me.state === "active")
    await env.DB.prepare("UPDATE team_roles SET catchup_at = ? WHERE id = ?").bind(iso(until), roleId).run();
  out.note = noteFor(now, until);
  // бриф роли — её инструкция (зона, метрика, расписание; решение Тёмы 28.11.2026): вне бюджета ответа, он заменяет текст рутины
  out.brief = await getBrief(env, roleId);
  // выданные Тёмой разрешения (эпик №496): роль видит, чем располагает сверх прав по умолчанию; вне бюджета, их единицы
  const grants = await grantsForRole(env, roleId, now);
  if (grants.length) out.grants = grants;
  // вопросы на лету к этой роли без ответа (ask.mjs): спросивший ждёт — ответить первым; вне бюджета, их не больше двадцати
  const asks = await pendingAsks(env, roleId, now);
  if (asks.length) out.waiting_on_me = asks;
  if (until < now) out.next_since = iso(until);
  else delete out.next_since;
  return out;
}

// The hint for the role is a code (the edge gives the agent the line): partial — the answer was cut, the rest comes next time.
const noteFor = (now, until) =>
  until < now ? refuse("catchup.note_partial", { until: iso(until) }) : refuse("catchup.note_all");

/** До какого времени роль прочитала этот ответ: время вызова, а если ответы или события срезаны (лимит списка или бюджет) —
 *  на миллисекунду раньше первого непоказанного. Показанное с тем же временем придёт ещё раз — лучше повтор, чем потеря. */
export function readCursor(all, out, now) {
  let until = now;
  for (const key of ["replies", "events"]) {
    const hidden = all[key][out[key].items.length];
    if (hidden) until = Math.min(until, Date.parse(hidden.at) - 1);
  }
  return until;
}

const size = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
/** Ужать ответ до CATCHUP_BUDGET: срезать по строке с конца самого длинного списка (сначала ответы и события — их видно в тредах,
 *  очередь — последней), пока не влезет; срезанное считается в more. */
function fit(out) {
  const order = ["replies", "events", "handed", "review", "queue"];
  while (size(out) + NOTE_SPOKEN > CATCHUP_BUDGET) {
    const key = order.find((k) => out[k].items.length > 2) || order.find((k) => out[k].items.length);
    if (!key) break;
    out[key].items.pop();
    out[key].more++;
  }
  return out;
}
