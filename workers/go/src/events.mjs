// События → роли (эпик №595, задача №597): реестр правил — shared/event-rules.mjs, здесь движок. Событие приходит входом
// POST /api/signals {event, payload} (воркер social шлёт video_fresh в ту же минуту, как увидел ролик), движок находит правила, пишет строку
// в журнал event_log и будит роль сразу, без ожидания часового цикла. POST /api/signals/tick (social зовёт его в окне */5) проверяет контроль:
// дело не сделано за followup.afterMin — повторный сигнал и заметка начальнику.
// Идемпотентность — UNIQUE (rule, key): повтор того же ролика не будит второй раз, даже при параллельных вызовах (INSERT OR IGNORE).
import { EVENT_RULES, assertRules, keyOf, whyNotMatch, render } from "../../../shared/event-rules.mjs";
import { dispatch } from "./wake.mjs";
import { insertSystemNote } from "./board.mjs";
import { refuse, asText, fromText } from "../../../shared/refusal.mjs";
// The note to the head of a rule is written here for a person: its words come from the catalog (say); the reasons of the
// journal event_log are codes (asText in the column detail, fromText in GET /api/signals).
import { say } from "../../../shared/phrases/refusals.mjs";

export const EVENT_LOG_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, rule TEXT NOT NULL, event TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL,
    state TEXT NOT NULL, followup_at INTEGER, done_at INTEGER, payload TEXT NOT NULL DEFAULT '{}', detail TEXT NOT NULL DEFAULT '')`,
  "CREATE UNIQUE INDEX IF NOT EXISTS event_log_rule_key ON event_log (rule, key)",
  // контроль: просроченные followup — по состоянию и сроку; потолок правила — по правилу и времени
  "CREATE INDEX IF NOT EXISTS event_log_state_followup ON event_log (state, followup_at)",
  "CREATE INDEX IF NOT EXISTS event_log_rule_at ON event_log (rule, at)",
];

// Состояния строки журнала: woken — сигнал ушёл (или ушёл в очередь будильника), контроль ждёт; done — дело сделано; escalated — контроль
// сработал; capped — потолок правила, не будили; stale — событие старше maxAgeMin, не будили.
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

/** Проверки followup.unless (имена — DONE_CHECKS в shared/event-rules.mjs): true — дело сделано. */
export const CHECKS = {
  // Пост о ролике вышел в канал: у вышедшего поста (tg_posts.published_at) среди ссылок есть этот ролик, либо пост вышел уже после ролика —
  // сеть, пришедшая позже поста о том же скетче, не должна поднимать ложную тревогу (ссылок в старом посте у неё нет).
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
    return rows.some((r) => Date.parse(r.published_at) >= since || linked(r));
  },
};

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
 * Принять событие. → { event, results: [{ rule, key, state, detail? }] }; state: woken | duplicate | capped | stale | rejected | skipped.
 * Правило с implemented: false не срабатывает вовсе (state skipped, в журнал не пишется).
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
    const key = keyOf(rule, payload);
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
    // потолок: SELECT, затем INSERT — два параллельных emit на границе могут оба пройти (перелёт на 1–2 допустим)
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

/** Строка capped тихая, поэтому первая за сутки — заметка начальнику правила: поток упёрся в потолок. */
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

/** В журнал — только поля, названные правилом: чужой лишний текст из нагрузки не хранится. */
const slim = (rule, p) => Object.fromEntries(rule.when.require.map((f) => [f, oneLine(p[f], 300)]));

/** Контроль: строки woken с наступившим followup_at. → { checked, done, escalated }. Вызывает social каждые 5 минут (POST /api/signals/tick). */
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
    // место берёт один вызов tick: параллельный увидит state уже escalated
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
    // Передано: контрольный сигнал ушёл дежурным ролям правила (отложенный — сам дождётся сброса, wake.mjs), заметка — начальнику
    const handed = f.wake.filter((r) => !rule.wake.includes(r));
    if (handed.length)
      await env.DB.prepare("UPDATE event_log SET detail = ?2 WHERE id = ?1")
        .bind(row.id, asText(refuse("events.handed", { roles: handed.join(", ") })))
        .run();
  }
  return out;
}

/** Последние строки журнала для админки «Триггеры», новые сверху: правило, ключ, состояние, время, что сделал движок (detail —
 *  код с параметрами; строки до кодов — текстом). Нагрузка не отдаётся. */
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

/** Вход воркера: GET /api/signals (журнал), POST /api/signals, POST /api/signals/tick; авторизация — общая (gate в index.mjs: пароль, как у social → go). */
export async function handleSignals(request, env, parts, json) {
  if (request.method === "GET" && parts.length === 2) return json(await recentLog(env));
  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (parts.length === 3 && parts[2] === "tick") return json(await tick(env));
  if (parts.length !== 2) return json({ error: "not found" }, 404);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.event !== "string") return json(refuse("events.body_required"), 400);
  const res = await emit(env, body.event, body.payload);
  return json(res, res.error ? 400 : 200);
}
