// Events → roles: the rule registry is shared/event-rules.mjs, the engine is here. An event comes in through
// POST /api/signals {event, payload} (the social worker sends video_fresh the same minute it sees a video), the engine finds the rules, writes a row
// to the event_log journal and wakes the role at once, without waiting for the hourly cycle. POST /api/signals/tick (social calls it in the */5 window) runs the follow-up:
// the work not done within followup.afterMin — a repeat signal and a note to the boss.
// Idempotency is UNIQUE (rule, key): a repeat of the same video does not wake a second time, even with parallel calls (INSERT OR IGNORE).
import { EVENT_RULES, assertRules, keyOf, whyNotMatch, render } from "../../../shared/event-rules.mjs";
import { dispatch } from "./wake.mjs";
import { insertSystemNote } from "./board.mjs";
import { refuse, asText, fromText } from "../../../shared/refusal.mjs";
// The note to the head of a rule is written here for a person: its words come from the catalog (say); the reasons of the
// journal event_log are codes (asText in the column detail, fromText in GET /api/signals).
import { clusterItems } from "../../../src/lib/cluster.ts";
import { say } from "../../../shared/phrases/refusals.mjs";
import { channelSources } from "./tgposts.mjs";

export const EVENT_LOG_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, rule TEXT NOT NULL, event TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL,
    state TEXT NOT NULL, followup_at INTEGER, done_at INTEGER, payload TEXT NOT NULL DEFAULT '{}', detail TEXT NOT NULL DEFAULT '')`,
  "CREATE UNIQUE INDEX IF NOT EXISTS event_log_rule_key ON event_log (rule, key)",
  // follow-up: overdue followups — by state and due time; the rule ceiling — by rule and time
  "CREATE INDEX IF NOT EXISTS event_log_state_followup ON event_log (state, followup_at)",
  "CREATE INDEX IF NOT EXISTS event_log_rule_at ON event_log (rule, at)",
];

// Journal row states: woken — the signal went out (or went to the wake queue), the follow-up waits; done — the work is done; escalated — the follow-up
// fired; capped — the rule ceiling, not woken; stale — the event is older than maxAgeMin, not woken.
const SKETCH_DAYS = 3; // the merge window of cluster.ts (platforms.merge.days)
const MIN = 60_000,
  HOUR = 3_600_000,
  DAY = 86_400_000;
const RULES = assertRules(EVENT_RULES);
const oneLine = (s, n) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F«»]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
const parse = (s) => {
  try {
    return JSON.parse(s) ?? {};
  } catch {
    return {};
  }
};

/** followup.unless checks (names — DONE_CHECKS in shared/event-rules.mjs): true — the work is done. */
export const CHECKS = {
  // The video post went out to the channel: a published post (tg_posts.published_at) has this video among its links, or a post went out after the video —
  // a network that arrived later than the post about the same sketch must not raise a false alarm (the old post has no links for it).
  async tg_post_published(env, payload, o) {
    const rows = (
      await env.DB.prepare(
        "SELECT links, published_at FROM tg_posts WHERE published_at IS NOT NULL AND kind = 'post' ORDER BY published_at DESC LIMIT 30 /* scan: последние 30 вышедших постов, таблица — по строке на ролик */",
      ).all()
    ).results;
    const since = Date.parse(payload.published_at) || 0;
    const linked = (r) =>
      Object.values(parse(r.links)).some((u) =>
        String(u)
          .split(/[^A-Za-z0-9_-]/)
          .includes(payload.id),
      );
    if (rows.some((r) => Date.parse(r.published_at) >= since || linked(r))) return true;
    // A post Tyoma made by hand is not in tg_posts: the channel's public page is read once per due follow-up (one request, only when
    // the table has no match) and matched by the short links' video source, not by text. An unreadable page leaves the signal as it was.
    if (!o.sourceOf) return false;
    const announced = await channelSources(o);
    return Boolean(announced?.has(`${payload.network}:${payload.id}`));
  },
};

/**
 * Key of the sketch a copy belongs to. The site merges copies into sketches at build time (cluster.ts); the worker has no
 * build, so it runs the same merge over the rule's journal rows of the last SKETCH_DAYS days plus the new copy. A copy in
 * another network that merges with it lends its key (the earliest one), so the unique (rule, key) makes the second and third
 * network a duplicate. A same-network repeat is not a duplicate: it is a new upload. Journal rows hold only title and time
 * (no duration, no hashtags), and the worker uses the merge defaults (a test keeps them equal to data/platforms.json; manual
 * overrides are not applied here), so a copy whose title does not merge by text keeps its own key — one more signal, never a lost one.
 */
async function sketchKey(env, rule, payload, key, now) {
  const rows = (
    await env.DB.prepare(
      "SELECT key, payload FROM event_log WHERE rule = ?1 AND at >= ?2 ORDER BY at /* scan: event_log_rule_at, the rule's rows of the last days */",
    )
      .bind(rule.id, now - SKETCH_DAYS * DAY)
      .all()
  ).results;
  const items = rows.map((r) => ({ ...parse(r.payload), key: r.key })).filter((p) => p.network && p.id);
  if (!items.length) return key;
  const byId = new Map(items.map((p) => [`${p.network}:${p.id}`, p]));
  byId.set(`${payload.network}:${payload.id}`, { ...payload, key });
  const toItem = (p) => ({
    id: `${p.network}:${p.id}`,
    net: p.network,
    text: p.title ?? "",
    tags: [],
    published: p.published_at ?? null,
    duration: null,
  });
  const { groups } = clusterItems([...byId.values()].map(toItem));
  const self = `${payload.network}:${payload.id}`;
  const group = groups.find((g) => g.ids.includes(self));
  const other = group?.ids.map((id) => byId.get(id)).find((p) => p && p.network !== payload.network && p.key);
  return other ? other.key : key;
}

const infoOf = (rule, p) => render(rule.info, p, (v) => oneLine(v, 80));
const wakeEvents = (roles, signal, rule, key, p, now, extra = {}) =>
  roles.map((role) => ({
    role,
    event: signal,
    note: null,
    key: `${rule.id}:${key}`,
    info: infoOf(rule, p),
    at: now,
    from: null,
    urgent: rule.urgent && !rule.quiet,
    fresh: rule.urgent,
    ...extra,
  }));

// An unknown event is a refusal with a code (error, params); the detail of a rejected payload is a refusal object too
// (whyNotMatch), so the edge puts the phrase in there.
/**
 * Accept an event. → { event, results: [{ rule, key, state, detail? }] }; state: woken | duplicate | capped | stale | rejected | skipped.
 * A rule with implemented: false never fires (state skipped, not written to the journal).
 */
export async function emit(env, event, payload, o = {}) {
  const now = o.now ?? Date.now();
  const rules = RULES.filter((r) => r.event === event);
  if (!rules.length) return { event, results: [], ...refuse("events.unknown_event", { event: oneLine(event, 40) }) };
  const results = [];
  for (const rule of rules) {
    if (!rule.implemented) {
      results.push({ rule: rule.id, state: "skipped", detail: refuse("events.rule_not_implemented") });
      continue;
    }
    const why = whyNotMatch(rule, payload);
    if (why) {
      results.push({ rule: rule.id, state: "rejected", detail: why });
      continue;
    }
    const own = keyOf(rule, payload);
    const key = rule.sketch ? await sketchKey(env, rule, payload, own, now) : own;
    if (rule.maxAgeMin && now - Date.parse(payload[rule.fresh]) > rule.maxAgeMin * MIN) {
      await env.DB.prepare(
        "INSERT OR IGNORE INTO event_log (rule, event, key, at, state, payload, detail) VALUES (?1, ?2, ?3, ?4, 'stale', ?5, ?6)",
      )
        .bind(
          rule.id,
          event,
          key,
          now,
          JSON.stringify(slim(rule, payload)),
          asText(refuse("events.stale_row", { minutes: rule.maxAgeMin })),
        )
        .run();
      results.push({ rule: rule.id, key, state: "stale", detail: refuse("events.stale", { minutes: rule.maxAgeMin }) });
      continue;
    }
    // ceiling: SELECT, then INSERT — two parallel emits at the boundary can both pass (an overshoot of 1–2 is acceptable)
    const hour = (
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM event_log WHERE rule = ?1 AND at >= ?2 AND state IN ('woken', 'done', 'escalated')",
      )
        .bind(rule.id, now - HOUR)
        .first()
    ).n;
    const day = (
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM event_log WHERE rule = ?1 AND at >= ?2 AND state IN ('woken', 'done', 'escalated')",
      )
        .bind(rule.id, now - DAY)
        .first()
    ).n;
    const capped = hour >= rule.capHour || day >= rule.capDay;
    const ins = await env.DB.prepare(
      "INSERT OR IGNORE INTO event_log (rule, event, key, at, state, followup_at, payload, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )
      .bind(
        rule.id,
        event,
        key,
        now,
        capped ? "capped" : "woken",
        !capped && rule.followup ? now + rule.followup.afterMin * MIN : null,
        JSON.stringify(slim(rule, payload)),
        capped ? asText(refuse("events.capped_row", { hour, cap_hour: rule.capHour, day, cap_day: rule.capDay })) : "",
      )
      .run();
    if (!ins.meta?.changes) {
      results.push({ rule: rule.id, key, state: "duplicate" });
      continue;
    }
    if (capped) {
      await noteFirstCap(env, rule, key, hour, day, now);
      results.push({ rule: rule.id, key, state: "capped" });
      continue;
    }
    const sent = await dispatch(env, wakeEvents(rule.wake, rule.signal, rule, key, payload, now), {
      ...(o.wake || {}),
      now,
    });
    await env.DB.prepare("UPDATE event_log SET detail = ?2 WHERE id = ?1")
      .bind(
        Number(ins.meta.last_row_id),
        sent.some((s) => s.state === "deferred")
          ? asText(
              refuse("events.waiting_reset", {
                roles: sent
                  .filter((s) => s.state === "deferred")
                  .map((s) => s.role ?? "?")
                  .join(", "),
              }),
            )
          : sent
              .map((s) => `${s.role ?? "?"}:${s.state}`)
              .join(" ")
              .slice(0, 200),
      )
      .run();
    results.push({ rule: rule.id, key, state: "woken", wake: sent.map((s) => ({ role: s.role, state: s.state })) });
  }
  return { event, results };
}

/** A capped row is silent, so the first one of a day gets a note to the rule's boss: the stream hit the ceiling. */
async function noteFirstCap(env, rule, key, hour, day, now) {
  const n = (
    await env.DB.prepare("SELECT COUNT(*) AS n FROM event_log WHERE rule = ?1 AND at >= ?2 AND state = 'capped'")
      .bind(rule.id, now - DAY)
      .first()
  ).n;
  if (n !== 1) return;
  const to = rule.followup?.note_to ?? "site-lead";
  const note = await insertSystemNote(env, {
    author: say("board.author"),
    voter: "system:board",
    ref: `event-cap-${rule.id}-${new Date(now).toISOString().slice(0, 10)}`,
    at: new Date(now).toISOString(),
    tags: `для-${to},события`,
    text: say("events.note_capped", {
      rule: rule.id,
      hour,
      cap_hour: rule.capHour,
      day,
      cap_day: rule.capDay,
      key: oneLine(key, 80),
    }),
  });
  if (note) await dispatch(env, [{ role: to, event: "request", note, from: null, urgent: false }], { now });
}

/** The journal gets only the fields named by the rule: extra foreign text from the payload is not stored. */
const slim = (rule, p) => Object.fromEntries(rule.when.require.map((f) => [f, oneLine(p[f], 300)]));

/** Follow-up: woken rows whose followup_at has come. → { checked, done, escalated }. Called by social every 5 minutes (POST /api/signals/tick). */
export async function tick(env, o = {}) {
  const now = o.now ?? Date.now();
  const due = (
    await env.DB.prepare(
      "SELECT * FROM event_log WHERE state = 'woken' AND followup_at IS NOT NULL AND followup_at <= ?1 ORDER BY followup_at LIMIT 50",
    )
      .bind(now)
      .all()
  ).results;
  const out = { checked: due.length, done: 0, escalated: 0 };
  for (const row of due) {
    const rule = RULES.find((r) => r.id === row.rule);
    const f = rule?.followup;
    const p = parse(row.payload);
    if (!f || !CHECKS[f.unless]) {
      await env.DB.prepare(
        "UPDATE event_log SET state = 'done', done_at = ?2, detail = ?3 WHERE id = ?1 AND state = 'woken'",
      )
        .bind(row.id, now, asText(refuse("events.rule_gone")))
        .run();
      continue;
    }
    if (await CHECKS[f.unless](env, p, o)) {
      const r = await env.DB.prepare(
        "UPDATE event_log SET state = 'done', done_at = ?2 WHERE id = ?1 AND state = 'woken'",
      )
        .bind(row.id, now)
        .run();
      out.done += r.meta?.changes ? 1 : 0;
      continue;
    }
    // one tick call takes the place: a parallel one sees state already escalated
    const took = await env.DB.prepare(
      "UPDATE event_log SET state = 'escalated', done_at = ?2 WHERE id = ?1 AND state = 'woken'",
    )
      .bind(row.id, now)
      .run();
    if (!took.meta?.changes) continue;
    out.escalated++;
    const late = Math.round((now - row.at) / MIN);
    const note = await insertSystemNote(env, {
      author: say("board.author"),
      voter: "system:board",
      ref: `event-${rule.id}-${row.key}`,
      at: new Date(now).toISOString(),
      tags: `для-${f.note_to},события`,
      text: render(f.note, p, (v) => oneLine(v, 80), {
        info: infoOf(rule, p),
        late,
        sla: rule.slaMin,
        wake: f.wake.join(", "),
        rule: rule.id,
      }),
    });
    const evs = wakeEvents(f.wake, f.signal, rule, row.key, p, now);
    if (note) evs.push({ role: f.note_to, event: "request", note, from: null, urgent: false });
    await dispatch(env, evs, { ...(o.wake || {}), now });
    // Handed on: the follow-up signal went to the rule's on-duty roles (a deferred one waits for the reset itself, wake.mjs), the note — to the boss
    const handed = f.wake.filter((r) => !rule.wake.includes(r));
    if (handed.length)
      await env.DB.prepare("UPDATE event_log SET detail = ?2 WHERE id = ?1")
        .bind(row.id, asText(refuse("events.handed", { roles: handed.join(", ") })))
        .run();
  }
  return out;
}

/** Latest journal rows for the admin's triggers page, newest first: rule, key, state, time, what the engine did (detail —
 *  a code with parameters; rows from before codes — as text). The payload is not returned. */
export const LOG_LIMIT = 50;
export async function recentLog(env, limit = LOG_LIMIT) {
  const rows = (
    await env.DB.prepare(
      "SELECT rule, key, state, at, followup_at, done_at, detail FROM event_log ORDER BY id DESC LIMIT ?1 /* scan: reads the primary key from the end, at most LIMIT rows */",
    )
      .bind(limit)
      .all()
  ).results;
  return { rules: RULES.length, log: rows.map((r) => ({ ...r, detail: fromText(r.detail) })) };
}

/** Worker entry: GET /api/signals (journal), POST /api/signals, POST /api/signals/tick; auth is shared (gate in index.mjs: the password, as for social → go). */
export async function handleSignals(request, env, parts, json, opts = {}) {
  if (request.method === "GET" && parts.length === 2) return json(await recentLog(env));
  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (parts.length === 3 && parts[2] === "tick") return json(await tick(env, opts));
  if (parts.length !== 2) return json({ error: "not found" }, 404);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.event !== "string") return json(refuse("events.body_required"), 400);
  const res = await emit(env, body.event, body.payload);
  return json(res, res.error ? 400 : 200);
}
