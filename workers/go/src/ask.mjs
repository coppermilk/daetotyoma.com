// Ask: agents can clarify things with each other on the fly. A role in the middle of a run asks
// another role and waits for the answer in the same call (the ask command; the Pages wrapper waits, functions/_lib/commands.mjs). Here is what keeps
// order: a question is a note kind=question with the tags «заявка», «для-<id>», «на-лету»; the addressee is woken at once, without the pause between runs
// (waiting POLICY.cooldownMs is pointless — the asker waits minutes, not hours), but with the wake's quiet hours and ceilings; the answer is
// the addressee's first note in the question's thread after it. Loop protection: a role that is itself being waited for does not ask on the fly (answer
// first), and at most ASK.perHour asks per hour from one role — above that the question goes as an ordinary request.
// If the addressee is working now (walked on its token less than POLICY.runningMs ago) it is not woken in a second session: the question is shown to the running
// session in the site's answer to its next call (Pages calls POST /api/board/ask/seen on every tool call of the role; the log says "inflight",
// then "shown"). Not shown within ASK.deliverMs — the session has probably ended: the waiting ask wakes the addressee again (nudge, force).
// HTTP (under the password, like all of /api/board): POST /api/board/ask, GET /api/board/ask/<id>, POST /api/board/ask/<id>/nudge,
// POST /api/board/ask/seen, GET /api/board/ask/pending?role=<id>.
import { createNote, roleGate, getNote } from "./board.mjs";
import { getRole, listRoles, unreachableProblem } from "./team.mjs";
import { eventsFor, dispatch, canWake } from "./wake.mjs";
import { viennaDay } from "../../../shared/days.mjs";
import { markRead } from "./catchup.mjs";
import { refuse, asText } from "../../../shared/refusal.mjs";

/** The ask tag: by it the question is visible on the board and in "who is waiting". */
export const ASK_TAG = "на-лету";
/** perHour — asks per hour from one role; windowMs — how long a question "waits" (the asker does not wait longer: the answer comes in catchup);
 *  waitMaxS / waitDefaultS — how long the Pages wrapper holds the call (less than the client timeout: scripts/routine-setup.mjs, 600 s);
 *  deliverMs — how long to wait for the addressee's running session to see the question before waking a new one. */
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
/** To whom the question goes: the id from the «для-<id>» tag. */
export const askedRole = (tags = []) =>
  (tags.map((t) => String(t).match(/^для-([a-z][a-z0-9_-]{1,31})$/)).find(Boolean) || [])[1] || null;

/** How the question reached the addressee, by the wake log: shown — shown to its session (in the site's answer or in catchup), woken — woken
 *  in a new session, inflight — waiting to be shown to the running session (at — since when), none — not yet (quiet hours, ceiling, failure). */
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

/** The answer to a question: the addressee's first note in the question's thread after the question itself (replies go to the thread root). delivery — how the question arrived;
 *  nudge_due — the addressee's running session did not see the question within ASK.deliverMs: time to wake a new one (POST …/nudge). */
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

/** Show a role who is waiting for it: asks without its answer (with the start of the text) and a "shown" mark in the log — once per question.
 *  Pages calls it on every tool call of the role and on catchup: this way the running session learns of the question, and the asker that it need not be woken. */
export async function seenAsks(env, roleId, now = Date.now()) {
  const asks = await pendingAsks(env, roleId, now);
  for (const a of asks) {
    const d = await deliveryOf(env, roleId, a.id);
    if (d.state !== "shown")
      await env.DB.prepare(
        "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES (?1, 'ask', ?2, ?3, 'shown', NULL, ?4)",
      )
        .bind(roleId, a.id, now, asText(refuse("ask.shown")))
        .run();
  }
  return asks;
}

/** Wake the addressee in a new session: its running session did not see the question within ASK.deliverMs. Only the asker or Tyoma; an unanswered ask
 *  waiting to be shown (inflight). The wake uses force: "online" does not hold it. */
export async function nudgeAsk(env, qid, body, { dispatchFn = dispatch, now = Date.now() } = {}) {
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const a = await askAnswer(env, qid, now);
  if (!a) return { status: 404, body: refuse("ask.not_found") };
  if (gate.actor.kind !== "owner" && a.question.role !== gate.actor.id)
    return { status: 403, body: refuse("ask.nudge_denied") };
  if (a.answered || a.delivery !== "inflight")
    return { status: 200, body: { nudged: false, delivery: a.delivery, answered: a.answered } };
  const roles = await listRoles(env),
    byId = new Map(roles.map((x) => [x.id, x]));
  const sent = await dispatchFn(
    env,
    [{ role: a.to, event: "ask", note: a.question.id, from: a.question.role, urgent: false, live: true, force: true }],
    { roles, byId, now },
  );
  const w = (sent || []).find((x) => x.role === a.to) || { state: "skipped", detail: refuse("ask.wake_off") };
  return { status: 200, body: { nudged: true, wake: { state: w.state, detail: w.detail || null } } };
}

/** Who is waited for on the fly: questions to roleId within the last ASK.windowMs that it has not answered yet — oldest first. */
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

/** Ask on the fly: a question note and a wake for the addressee at once. Returns { status, body: { note, live, waitable, wake, reason } }:
 *  live — an ask (otherwise an ordinary request, reason — why); waitable — it makes sense to wait for the answer now (the addressee was woken or its
 *  session was just started by another signal). dispatchFn — for tests. */
export async function createAsk(env, body, client, { dispatchFn = dispatch, now = Date.now() } = {}) {
  const gate = await roleGate(env, body);
  if (gate.error) return gate.error;
  const actor = gate.actor;
  const to = String(body?.to ?? "")
    .trim()
    .toLowerCase()
    .replace(/^@/, "");
  if (!ID_RE.test(to)) return { status: 400, body: refuse("ask.to_invalid") };
  if (to === actor.id) return { status: 400, body: refuse("ask.self") };
  const unreachable = await unreachableProblem(env, actor, { assignee: to });
  if (unreachable) return { status: 422, body: unreachable };
  const target = await getRole(env, to);
  if (!target || target.state === "fired") return { status: 400, body: refuse("ask.role_missing", { to }) };
  if (target.kind === "owner") return { status: 400, body: refuse("ask.owner") };
  if (!canWake(target)) return { status: 400, body: refuse("ask.not_wakeable", { name: target.name, to }) };
  let live = true,
    reason = null;
  const waiting = actor.kind === "owner" ? [] : await pendingAsks(env, actor.id, now);
  if (waiting.length) {
    live = false;
    reason = refuse("ask.waiting_on_you", { id: waiting[0].id, from: waiting[0].from });
  } else if (actor.kind !== "owner") {
    const asked = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM board_notes WHERE role = ? AND created_at >= ? AND kind = 'question' AND (',' || tags || ',') LIKE ? ESCAPE '\\'",
    )
      .bind(actor.id, iso(now - 3_600_000), like(ASK_TAG))
      .first();
    if ((asked?.n || 0) >= ASK.perHour) {
      live = false;
      reason = refuse("ask.hour_limit", { max: ASK.perHour });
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
    // the same question within 10 minutes — no second wake; waiting makes sense if it is an ask and still unanswered
    const a = note.tags.includes(ASK_TAG) ? await askAnswer(env, note.id) : null;
    return {
      status: 200,
      body: {
        note,
        existing: true,
        live: !!a,
        waitable: !!a && !a.answered && Date.parse(note.created_at) >= now - ASK.windowMs,
        wake: null,
        reason: refuse("ask.already_asked"),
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
  let events = eventsFor({ action: "create", note, root, actor: actor.id, today: viennaDay(now) }, byId);
  // an ask gives the addressee one "ask" signal (the most important in the run text, without the pause between runs); others — as for any note
  if (live)
    events = [
      ...events.filter((e) => e.role !== to),
      { role: to, event: "ask", note: note.id, from: actor.id, urgent: false, live: true },
    ];
  const sent = await dispatchFn(env, events, { roles, byId, now });
  const w = (sent || []).find((x) => x.role === to) || { state: "skipped", detail: refuse("ask.wake_off") };
  // the addressee was just woken by a parallel signal (the wake-up deferred with this code): its session is starting anyway
  const waitable =
    live &&
    (w.state === "sent" || w.state === "dry" || w.state === "inflight" || w.detail?.error === "wake.parallel_signal");
  // why nobody was woken is the wake-up's own coded words (or its state): the edge reads their phrase into {problems}
  const why = w.detail || w.state;
  if (live && !waitable && !reason)
    reason = { ...refuse("ask.not_woken", { name: target.name, problems: why?.error ?? why }), problems: [why] };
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
    if (!body || typeof body !== "object") return json(refuse("ask.body_required"), 400);
    const r = await createAsk(env, body, client(body));
    return json(r.body, r.status);
  }
  if (parts.length === 4 && parts[3] === "seen") {
    // show a role who is waiting for it (Pages calls it on every tool call of the role)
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
  return a ? json(a) : json(refuse("ask.not_found"), 404);
}
