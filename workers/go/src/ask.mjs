// Вопрос на лету (решение Тёмы 29.11.2026: «агенты должны уметь уточнять друг у друга на лету»). Роль посреди запуска спрашивает
// другую роль и ждёт ответа в том же вызове (команда ask; ждёт обёртка Pages, functions/_lib/commands.mjs). Здесь — то, что держит
// порядок: вопрос — заметка kind=question с тегами «заявка», «для-<id>», «на-лету»; адресат будится сразу, без паузы между запусками
// (POLICY.cooldownMs ждать бессмысленно — спросивший ждёт минуты, а не часы), но с тихими часами и потолками будильника; ответ —
// первая заметка адресата в треде вопроса после него. Защита от петель: роль, которую саму ждут, на лету не спрашивает (сначала
// ответь), и не больше ASK.perHour вопросов на лету в час от одной роли — сверх них вопрос уходит обычной заявкой.
// Адресат сейчас работает (ходил по токену меньше POLICY.runningMs назад) — второй сессией его не будят: вопрос показывают идущей сессии
// в ответе сайта на её следующий вызов (Pages зовёт POST /api/board/ask/seen на каждый вызов инструмента роли; журнал — «inflight»,
// потом «shown»). Не показали за ASK.deliverMs — сессия, видимо, уже закончилась: ожидающий ask будит адресата заново (nudge, force).
// HTTP (под паролем, как вся /api/board): POST /api/board/ask, GET /api/board/ask/<id>, POST /api/board/ask/<id>/nudge,
// POST /api/board/ask/seen, GET /api/board/ask/pending?role=<id>.
import { createNote, roleGate, getNote } from "./board.mjs";
import { getRole, listRoles, unreachableProblem } from "./team.mjs";
import { eventsFor, dispatch, canWake, viennaDate } from "./wake.mjs";
import { markRead } from "./catchup.mjs";

/** Тег вопроса на лету: по нему вопрос видно на доске и в «кого ждут». */
export const ASK_TAG = "на-лету";
/** perHour — вопросов на лету в час от одной роли; windowMs — сколько вопрос «ждёт» (дольше спросивший не ждёт: ответ — в catchup);
 *  waitMaxS / waitDefaultS — сколько обёртка Pages держит вызов (меньше таймаута клиента: scripts/routine-setup.mjs, 600 с);
 *  deliverMs — сколько ждать, что идущая сессия адресата увидит вопрос, прежде чем будить его новой. */
export const ASK = { perHour: 3, windowMs: 10 * 60_000, waitMaxS: 540, waitDefaultS: 300, deliverMs: 60_000 };
const ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const iso = (ms) => new Date(ms).toISOString();
const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const like = (tag) => `%,${tag.replace(/[\\%_]/g, "\\$&")},%`;
/** Кому вопрос: id из тега «для-<id>». */
export const askedRole = (tags = []) =>
  (tags.map((t) => String(t).match(/^для-([a-z][a-z0-9_-]{1,31})$/)).find(Boolean) || [])[1] || null;

/** Как вопрос дошёл до адресата, по журналу будильника: shown — показан его сессии (в ответе сайта или в catchup), woken — разбужен
 *  новой сессией, inflight — ждёт показа идущей сессии (at — с какого времени), none — ещё никак (тихие часы, потолок, сбой). */
export async function deliveryOf(env, to, qid) {
  const rows = (
    await env.DB.prepare(
      "SELECT state, at FROM board_wakes WHERE role = ? AND note_id = ? AND event = 'ask' ORDER BY id",
    )
      .bind(to, qid)
      .all()
  ).results;
  const has = (st) => rows.find((r) => st.includes(r.state));
  const shown = has(["shown"]),
    woken = has(["sent", "dry"]),
    inflight = has(["inflight"]);
  return shown
    ? { state: "shown", at: shown.at }
    : woken
      ? { state: "woken", at: woken.at }
      : inflight
        ? { state: "inflight", at: inflight.at }
        : { state: "none", at: null };
}

/** Ответ на вопрос: первая заметка адресата в треде вопроса после самого вопроса (ответы — в корень треда). delivery — как вопрос дошёл;
 *  nudge_due — идущая сессия адресата не увидела вопрос за ASK.deliverMs: пора будить его новой (POST …/nudge). */
export async function askAnswer(env, qid, now = Date.now()) {
  const q = await getNote(env, qid);
  if (!q || q.kind !== "question" || !q.tags.includes(ASK_TAG)) return null;
  const to = askedRole(q.tags),
    root = q.parent_id || q.id;
  const row = to
    ? await env.DB.prepare(
        "SELECT id FROM board_notes WHERE parent_id = ? AND hidden = 0 AND role = ? AND id > ? ORDER BY id LIMIT 1",
      )
        .bind(root, to, q.id)
        .first()
    : null;
  const delivery = to ? await deliveryOf(env, to, q.id) : { state: "none", at: null };
  const nudge_due =
    !row &&
    delivery.state === "inflight" &&
    now - delivery.at >= ASK.deliverMs &&
    Date.parse(q.created_at) >= now - ASK.windowMs;
  return {
    question: q,
    to,
    answered: !!row,
    answer: row ? await getNote(env, row.id) : null,
    delivery: delivery.state,
    nudge_due,
  };
}

/** Показать роли, кто её ждёт: вопросы на лету без её ответа (с началом текста) и пометка «показан» в журнале — один раз на вопрос.
 *  Зовёт Pages на каждый вызов инструмента роли и catchup: так идущая сессия узнаёт о вопросе, а спросивший — что будить её не надо. */
export async function seenAsks(env, roleId, now = Date.now()) {
  const asks = await pendingAsks(env, roleId, now);
  for (const a of asks) {
    const d = await deliveryOf(env, roleId, a.id);
    if (d.state !== "shown")
      await env.DB.prepare(
        "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES (?1, 'ask', ?2, ?3, 'shown', NULL, 'показан в ответе сайта')",
      )
        .bind(roleId, a.id, now)
        .run();
  }
  return asks;
}

/** Разбудить адресата новой сессией: его идущая сессия вопрос не увидела за ASK.deliverMs. Только спросивший или Тёма; вопрос на лету
 *  без ответа, ждёт показа (inflight). Будильник — с force: «на связи» не держит. */
export async function nudgeAsk(env, qid, body, { dispatchFn = dispatch, now = Date.now() } = {}) {
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const a = await askAnswer(env, qid, now);
  if (!a) return { status: 404, body: { error: "Нет вопроса на лету с таким номером" } };
  if (gate.actor.kind !== "owner" && a.question.role !== gate.actor.id)
    return { status: 403, body: { error: "Будить адресата заново может только тот, кто спросил" } };
  if (a.answered || a.delivery !== "inflight")
    return { status: 200, body: { nudged: false, delivery: a.delivery, answered: a.answered } };
  const roles = await listRoles(env),
    byId = new Map(roles.map((x) => [x.id, x]));
  const sent = await dispatchFn(
    env,
    [{ role: a.to, event: "ask", note: a.question.id, from: a.question.role, urgent: false, live: true, force: true }],
    { roles, byId, now },
  );
  const w = (sent || []).find((x) => x.role === a.to) || { state: "skipped", detail: "будильник выключен" };
  return { status: 200, body: { nudged: true, wake: { state: w.state, detail: w.detail || null } } };
}

/** Кого ждут на лету: вопросы роли roleId за последние ASK.windowMs, на которые она ещё не ответила, — старые первыми. */
export async function pendingAsks(env, roleId, now = Date.now()) {
  if (!ID_RE.test(String(roleId || ""))) return [];
  const rows = (
    await env.DB.prepare(
      "SELECT id, parent_id, role, created_at, text FROM board_notes WHERE board = 'admin' AND kind = 'question' AND hidden = 0 AND created_at >= ? AND (',' || tags || ',') LIKE ? ESCAPE '\\' AND (',' || tags || ',') LIKE ? ESCAPE '\\' ORDER BY id LIMIT 20",
    )
      .bind(iso(now - ASK.windowMs), like(ASK_TAG), like(`для-${roleId}`))
      .all()
  ).results;
  const out = [];
  for (const r of rows) {
    const done = await env.DB.prepare(
      "SELECT 1 AS x FROM board_notes WHERE parent_id = ? AND hidden = 0 AND role = ? AND id > ? LIMIT 1",
    )
      .bind(r.parent_id || r.id, roleId, r.id)
      .first();
    if (!done)
      out.push({
        id: r.id,
        from: r.role,
        at: r.created_at,
        ...(r.parent_id ? { thread: r.parent_id } : {}),
        text: String(r.text || "").slice(0, 300),
      });
  }
  return out;
}

/** Задать вопрос на лету: заметка-вопрос и будильник адресату сразу. Возвращает { status, body: { note, live, waitable, wake, reason } }:
 *  live — вопрос на лету (иначе обычная заявка, reason — почему); waitable — есть смысл ждать ответа сейчас (адресат разбужен или его
 *  сессия только что запущена другим сигналом). dispatchFn — для тестов. */
export async function createAsk(env, body, client, { dispatchFn = dispatch, now = Date.now() } = {}) {
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const actor = gate.actor;
  const to = String(body?.to ?? "")
    .trim()
    .toLowerCase()
    .replace(/^@/, "");
  if (!ID_RE.test(to)) return { status: 400, body: { error: "Кого спросить: to — id роли (например analyst)" } };
  if (to === actor.id) return { status: 400, body: { error: "Себя на лету не спрашивают" } };
  const unreachable = await unreachableProblem(env, actor, { assignee: to });
  if (unreachable) return { status: 422, body: { error: unreachable } };
  const target = await getRole(env, to);
  if (!target || target.state === "fired") return { status: 400, body: { error: `Роли ${to} нет в команде` } };
  if (target.kind === "owner")
    return {
      status: 400,
      body: { error: "Тёму не будят: вопрос ему — задачей (board_post kind=task assignee=admin)" },
    };
  if (!canWake(target))
    return {
      status: 400,
      body: {
        error: `«${target.name}» сейчас не будится (в плане, на паузе или человек): спроси обычной заявкой — kind=question с тегом для-${to}`,
      },
    };
  let live = true,
    reason = null;
  const waiting = actor.kind === "owner" ? [] : await pendingAsks(env, actor.id, now);
  if (waiting.length) {
    live = false;
    reason = `тебя самого ждут на лету: сначала ответь на #${waiting[0].id} (роль ${waiting[0].from}) — вопрос ушёл обычной заявкой`;
  } else if (actor.kind !== "owner") {
    const asked = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM board_notes WHERE role = ? AND created_at >= ? AND kind = 'question' AND (',' || tags || ',') LIKE ? ESCAPE '\\'",
    )
      .bind(actor.id, iso(now - 3_600_000), like(ASK_TAG))
      .first();
    if ((asked?.n || 0) >= ASK.perHour) {
      live = false;
      reason = `не больше ${ASK.perHour} вопросов на лету в час — этот ушёл обычной заявкой, ответ придёт в catchup`;
    }
  }
  const input = {
    board: "admin",
    kind: "question",
    text: body?.text,
    parent: body?.parent,
    tags: ["заявка", `для-${to}`, ...(live ? [ASK_TAG] : [])],
    actor_id: actor.id,
    author: body?.author,
  };
  const r = await createNote(env, input, client);
  if (r.status >= 300) return r;
  const note = r.body.note;
  if (r.body.existing) {
    // тот же вопрос за 10 минут — второй раз не будим; ждать есть смысл, если он на лету и ещё без ответа
    const a = note.tags.includes(ASK_TAG) ? await askAnswer(env, note.id) : null;
    return {
      status: 200,
      body: {
        note,
        existing: true,
        live: !!a,
        waitable: !!a && !a.answered && Date.parse(note.created_at) >= now - ASK.windowMs,
        wake: null,
        reason: "тот же вопрос уже задан — жду ответа на него",
        wait_max_s: ASK.waitMaxS,
      },
    };
  }
  await markRead(env, actor.id);
  const roles = await listRoles(env),
    byId = new Map(roles.map((x) => [x.id, x]));
  const root = note.parent_id
    ? await env.DB.prepare("SELECT id, kind, role, assignee, level, task_no, start FROM board_notes WHERE id = ?")
        .bind(note.parent_id)
        .first()
    : null;
  let events = eventsFor({ action: "create", note, root, actor: actor.id, today: viennaDate(now) }, byId);
  // на лету адресату — один сигнал «ask» (самый важный в тексте запуска, без паузы между запусками); остальным — как у любой заметки
  if (live)
    events = [
      ...events.filter((e) => e.role !== to),
      { role: to, event: "ask", note: note.id, from: actor.id, urgent: false, live: true },
    ];
  const sent = await dispatchFn(env, events, { roles, byId, now });
  const w = (sent || []).find((x) => x.role === to) || { state: "skipped", detail: "будильник выключен" };
  const waitable =
    live &&
    (w.state === "sent" || w.state === "dry" || w.state === "inflight" || /параллельный сигнал/.test(w.detail || ""));
  if (live && !waitable && !reason)
    reason = `${target.name} сейчас не разбудить (${w.detail || w.state}) — ответ придёт в catchup`;
  return {
    status: 201,
    body: {
      note,
      live,
      waitable,
      wake: { state: w.state, detail: w.detail || null },
      reason,
      wait_max_s: ASK.waitMaxS,
    },
  };
}

/** /api/board/ask… (parts[2] === "ask"). */
export async function handleAsk(request, env, url, parts, client) {
  if (parts.length === 3) {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object")
      return json({ error: 'Нужен JSON: {"to": "<id роли>", "text": "вопрос", "actor_id": "<id>"}' }, 400);
    const r = await createAsk(env, body, client(body));
    return json(r.body, r.status);
  }
  if (parts.length === 4 && parts[3] === "seen") {
    // показать роли, кто её ждёт (зовёт Pages на каждый вызов инструмента роли)
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = (await request.json().catch(() => null)) || {};
    const gate = await roleGate(env, body);
    if (gate.error) return json(gate.error.body, gate.error.status);
    return json({ role: gate.actor.id, asks: await seenAsks(env, gate.actor.id) });
  }
  if (parts.length === 4 && parts[3] === "pending" && request.method === "GET")
    return json({
      role: url.searchParams.get("role") || null,
      asks: await pendingAsks(
        env,
        String(url.searchParams.get("role") || "")
          .trim()
          .toLowerCase(),
      ),
    });
  const id = Number(parts[3]);
  if (!Number.isInteger(id) || id <= 0) return json({ error: "not found" }, 404);
  if (parts.length === 5 && parts[4] === "nudge") {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const r = await nudgeAsk(env, id, (await request.json().catch(() => null)) || {});
    return json(r.body, r.status);
  }
  if (parts.length !== 4 || request.method !== "GET") return json({ error: "not found" }, 404);
  const a = await askAnswer(env, id);
  return a ? json(a) : json({ error: "Нет вопроса на лету с таким номером" }, 404);
}
