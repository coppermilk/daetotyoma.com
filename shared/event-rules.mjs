// The "event → role" registry: which event wakes whom, how urgently, and what to check if the job is not done.
// A new event is a line in EVENT_RULES, not code: the engine (workers/go/src/events.mjs) reads only this file, the docs/EVENTS.md
// document is built from it (npm run events:doc), and validateRules() checks the schema on worker load and in
// tests/events.test.mjs.
//
// Rule fields:
//   id           — rule name (Latin, hyphen), the event_log key together with key
//   event        — name of the incoming event (POST /api/events {event, payload})
//   implemented  — false: the rule is in the schema but cannot fire yet (the engine skips it until the code is written)
//   when         — condition on the payload: require — required string fields; oneOf — field → allowed values
//   key          — payload fields the idempotency key is built from (a repeat with the same key does not wake twice)
//   sketch       — true: the key is the sketch, not the copy. A copy of an already signalled sketch in ANOTHER network (the same
//                  merge rule as the site, src/lib/cluster.ts, over the rule's recent journal rows) takes the key of the earliest
//                  signalled copy, so it is a duplicate and wakes nobody again; no match — the key above (workers/go/src/events.mjs)
//   maxAgeMin    — an event about something older than this (the fresh field) does not wake: protection against an archive
//                  being forwarded after a failure; null — no check
//   fresh        — payload field with the time of the event itself (ISO)
//   wake         — ids of the roles the event wakes
//   signal       — wake event name (EVENT_NAMES in shared/wake.mjs) for the first signal
//   info         — template of the "what the signal is about" line the role sees in the wake text: {field} — a payload field,
//                  {field|time} — a time in Vienna
//   urgent       — urgent: quiet hours do not hold it (unless quiet), and the pause between runs, "role is active" and the
//                  role's hourly/daily caps do not mute it
//   quiet        — true: the rule respects quiet hours, even if urgent
//   slaMin       — reaction time in minutes: what the rule's metric measures
//   followup     — null or { afterMin, unless, signal, wake, note_to }: after afterMin the unless check (a name from DONE_CHECKS);
//                  job not done — a repeat signal `signal` to the `wake` roles and a note to role note_to; the note text is the
//                  note template: the same {fields}, plus {info}, {late} (minutes since the signal), {sla}, {wake}, {rule}
//   capHour, capDay — cap on the rule's own firings (above it the event is recorded as capped and does not wake; the first
//                  capped of the day — a note to role note_to or site-lead). Only the first signal counts: there are no more
//                  followups than first signals, so the worst case is 2 × capHour per hour per role against the platform cap
//                  of 30 (POLICY.platformRoleHour)

import { NETWORKS } from "./networks.mjs";
import { TIME_ZONE, dateFormat } from "./i18n.mjs";
import { refuse } from "./refusal.mjs";

/** "Job done" checks for followup.unless: the engine implements them (events.mjs, CHECKS); the names live only here. */
export const DONE_CHECKS = ["tg_post_published"];
/** Wake signals rules can send (texts — EVENT_NAMES in shared/wake.mjs). */
export const SIGNALS = ["fresh_video", "fresh_video_late", "new_tg_draft", "new_collab_request"];

const VIDEO_NETWORKS = NETWORKS.filter((n) => n.kind === "video" && n.feed).map((n) => n.id);

export const EVENT_RULES = [
  {
    id: "video-fresh",
    event: "video_fresh",
    implemented: true,
    when: { require: ["network", "id", "title", "published_at"], oneOf: { network: VIDEO_NETWORKS } },
    key: ["network", "id"],
    sketch: true,
    fresh: "published_at",
    maxAgeMin: 180,
    wake: ["audience-head"],
    signal: "fresh_video",
    urgent: true,
    quiet: false,
    // audience-head handles it alone within slaMin; strateg is called by a note only when money, prices, terms or Tyoma's signature are needed
    slaMin: 10,
    info: "ролик «{title}» ({network}, вышел {published_at|time})",
    followup: {
      afterMin: 10,
      unless: "tg_post_published",
      signal: "fresh_video_late",
      wake: ["audience-head"],
      note_to: "site-lead",
      note:
        "Поста в Telegram по свежему {info} нет через {late} мин после сигнала (срок реакции — {sla} мин). Роль {wake} разбужена повторно.\n" +
        "Правило {rule} (docs/EVENTS.md). Нужно решение: почему пост не собран или не согласован (post_drafts, tg_posts), или сигнал не дошёл (журнал будильника).",
    },
    capHour: 6,
    capDay: 60,
  },
  // A new draft by Tyoma in @draft_tg: the go worker sends it itself when the inbox receives a tg-drafts file with a message
  // that was not in the previous one (workers/go/src/inbox.mjs, newDraftEvents). Key — the msg_id of the first message (an
  // album is one event); an event about a draft older than a day does not wake: the first file after a break must not raise
  // a role over old drafts.
  {
    id: "tg-draft-new",
    event: "tg_draft_new",
    implemented: true,
    when: { require: ["msg_id", "at"] },
    key: ["msg_id"],
    fresh: "at",
    maxAgeMin: 1440,
    wake: ["audience-head"],
    signal: "new_tg_draft",
    urgent: false,
    quiet: false,
    slaMin: 1440,
    info: "черновик Тёмы {msg_id} в @draft_tg (написан {at|time})",
    followup: null,
    capHour: 4,
    capDay: 20,
  },
  // A brand agent's request from the public MCP entry: the go worker sends the event itself when the inbox stores a
  // collab-request message (workers/go/src/collab.mjs) and, when the rule lets it through, posts a task for Tyoma. Key — the
  // id of the inbox message. The cap is the cap of the tasks too: the public entry takes up to 100 requests a day, the board
  // must not get that many urgent tasks from strangers.
  {
    id: "collab-request-new",
    event: "collab_request_new",
    implemented: true,
    when: { require: ["id", "brand", "contact", "at"] },
    key: ["id"],
    fresh: null,
    maxAgeMin: null,
    wake: ["revenue-head"],
    signal: "new_collab_request",
    urgent: false,
    quiet: false,
    slaMin: 1440,
    info: "заявка бренда «{brand}» (запись {id} во входящих, контакт {contact}, принята {at|time})",
    followup: null,
    capHour: 5,
    capDay: 20,
  },
];

/** How many minutes an urgent signal stays urgent in the wake buffer. The maxAgeMin window decides whether to wake about the
 *  event at all (emit); if the role missed the signal because of a run stop or the platform cap, after the reset the signal
 *  goes out like a fresh one — past quiet hours and the pause — within a day: a stop lasts hours, and a post about a
 *  released video is still needed five hours later. 0 — the signal is not urgent. */
export const URGENT_HELD_MIN = 1440;
export function urgentWindowMin(signal, rules = EVENT_RULES) {
  const r = rules.find((x) => x.signal === signal || x.followup?.signal === signal);
  return r && r.urgent && !r.quiet ? URGENT_HELD_MIN : 0;
}

const NOTE_VARS = ["info", "late", "sla", "wake", "rule"];
/** A template is a non-empty string in which every {name} or {name|time} is a payload field or a service name. */
const template = (t, fields = [], extra = [], max = 300) =>
  typeof t === "string" &&
  t.trim() !== "" &&
  t.length <= max &&
  [...t.matchAll(/\{([a-z_]+)(\|time)?\}/g)].every((m) => fields.includes(m[1]) || (!m[2] && extra.includes(m[1]))) &&
  !/\{(?![a-z_]+(\|time)?\})/.test(t);

const ID = /^[a-z][a-z0-9-]{1,39}$/,
  FIELD = /^[a-z_]{1,30}$/;

/** Registry schema check → a list of errors in words (empty — the schema is valid). */
export function validateRules(rules = EVENT_RULES) {
  const errs = [],
    ids = new Set(),
    events = new Set();
  const bad = (r, why) => errs.push(`правило ${r?.id ?? "?"}: ${why}`);
  const fields = (v) => Array.isArray(v) && v.length > 0 && v.every((f) => FIELD.test(f));
  const roleIds = (v) =>
    Array.isArray(v) && v.length > 0 && v.length <= 5 && v.every((x) => /^[a-z][a-z0-9_-]{1,31}$/.test(x));
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!Array.isArray(rules) || !rules.length) return ["реестр пуст"];
  for (const r of rules) {
    if (!ID.test(r?.id ?? "")) {
      bad(r, "id — Latin letters, digits and a hyphen");
      continue;
    }
    if (ids.has(r.id)) bad(r, "id повторяется");
    ids.add(r.id);
    if (!/^[a-z][a-z_]{2,39}$/.test(r.event ?? "")) bad(r, "event — Latin letters and an underscore");
    if (events.has(r.event)) bad(r, "событие уже занято другим правилом");
    events.add(r.event);
    if (typeof r.implemented !== "boolean") bad(r, "implemented — true or false");
    if (!fields(r.when?.require)) bad(r, "when.require — непустой список полей");
    for (const [f, list] of Object.entries(r.when?.oneOf ?? {}))
      if (!(r.when.require || []).includes(f) || !Array.isArray(list) || !list.length)
        bad(r, `when.oneOf.${f}: поле должно быть в require, значения — непустой список`);
    if (r.sketch !== undefined && typeof r.sketch !== "boolean") bad(r, "sketch must be true or false");
    if (!fields(r.key) || !r.key.every((f) => (r.when?.require || []).includes(f)))
      bad(r, "key — поля из when.require");
    if (r.fresh !== null && !(FIELD.test(r.fresh ?? "") && (r.when?.require || []).includes(r.fresh)))
      bad(r, "fresh — поле из when.require или null");
    if (r.maxAgeMin !== null && !(int(r.maxAgeMin, 1, 10_080) && r.fresh))
      bad(r, "maxAgeMin — минуты (1–10080) и только вместе с fresh, или null");
    if (!roleIds(r.wake)) bad(r, "wake — от одного до пяти id ролей");
    if (!template(r.info, r.when?.require)) bad(r, "info — шаблон со строкой до 300 знаков, поля {…} из when.require");
    if (!SIGNALS.includes(r.signal)) bad(r, `signal — один из ${SIGNALS.join(", ")}`);
    if (typeof r.urgent !== "boolean" || typeof r.quiet !== "boolean") bad(r, "urgent и quiet — true или false");
    if (!int(r.slaMin, 1, 1440)) bad(r, "slaMin — минуты, 1–1440");
    if (!int(r.capHour, 1, 60) || !int(r.capDay, 1, 500) || r.capHour > r.capDay)
      bad(r, "capHour (1–60) и capDay (1–500): в сутки не меньше, чем в час");
    const f = r.followup;
    if (f !== null) {
      if (!f || !int(f.afterMin, 1, 1440)) bad(r, "followup.afterMin — минуты, 1–1440");
      else if (f.afterMin > r.slaMin)
        bad(r, "followup.afterMin не больше slaMin: контроль должен успеть до конца срока реакции");
      if (!DONE_CHECKS.includes(f?.unless)) bad(r, `followup.unless — одна из проверок ${DONE_CHECKS.join(", ")}`);
      if (!SIGNALS.includes(f?.signal)) bad(r, `followup.signal — один из ${SIGNALS.join(", ")}`);
      if (!template(f?.note, r.when?.require, NOTE_VARS, 1000))
        bad(r, `followup.note — шаблон до 1000 знаков, поля {…} из when.require или ${NOTE_VARS.join(", ")}`);
      if (!roleIds(f?.wake)) bad(r, "followup.wake — от одного до пяти id ролей");
      if (!/^[a-z][a-z0-9_-]{1,31}$/.test(f?.note_to ?? "")) bad(r, "followup.note_to — id роли");
    }
  }
  return errs;
}

/** The first schema error is thrown on worker load: a broken registry never reaches production. */
export function assertRules(rules = EVENT_RULES) {
  const errs = validateRules(rules);
  if (errs.length) throw new Error(`реестр событий (shared/event-rules.mjs): ${errs.join("; ")}`);
  return rules;
}

/** Idempotency key: the values of the key fields joined by ":". */
export const keyOf = (rule, payload) => rule.key.map((f) => String(payload[f])).join(":");

// The reason is a refusal with a code and parameters (shared/refusal.mjs), not words: the edge puts the phrase in.
/** Payload check against when: null — it fits, otherwise the reason in words. */
export function whyNotMatch(rule, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return refuse("event_rules.payload_not_object");
  for (const f of rule.when.require)
    if (typeof payload[f] !== "string" || !payload[f].trim() || payload[f].length > 2000)
      return refuse("event_rules.field_not_string", { field: f });
  for (const [f, list] of Object.entries(rule.when.oneOf || {}))
    if (!list.includes(payload[f]))
      return refuse("event_rules.field_not_allowed", { field: f, values: list.join(", ") });
  if (rule.fresh && !Number.isFinite(Date.parse(payload[rule.fresh])))
    return refuse("event_rules.field_not_time", { field: rule.fresh });
  return null;
}

const viennaTime = (iso) =>
  dateFormat({ timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" }).format(Date.parse(iso) || 0);

/** Fill a template with payload fields (vars — values of service names) and the time; values arrive already cleaned (clean). */
export function render(tpl, payload, clean, vars = {}) {
  return tpl.replace(/\{([a-z_]+)(\|time)?\}/g, (_, name, time) => {
    if (name in vars) return String(vars[name]);
    const v = clean(payload[name]);
    return time ? viennaTime(payload[name]) : v;
  });
}
