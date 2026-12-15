// Реестр «событие → роль» (эпик №595): какое событие кого будит, насколько срочно и что проверить, если дело не сделано.
// Новое событие — строка в EVENT_RULES, не код: движок (workers/go/src/events.mjs) читает только этот файл, документ docs/EVENTS.md строится
// из него же (npm run events:doc), схему проверяют validateRules() при загрузке воркера и tests/events.test.mjs.
//
// Поля правила:
//   id           — имя правила (латиница, дефис), ключ журнала event_log вместе с key
//   event        — имя входящего события (POST /api/events {event, payload})
//   implemented  — false: правило заведено в схеме, а срабатывать не умеет (движок его пропускает, пока код не написан)
//   when         — условие над полезной нагрузкой: require — обязательные строковые поля; oneOf — поле → допустимые значения
//   key          — поля нагрузки, из которых собирается ключ идемпотентности (повтор с тем же ключом второй раз не будит)
//   maxAgeMin    — событие о случившемся раньше этого срока (поле fresh) не будит: защита от пересылки архива после сбоя; null — не проверять
//   fresh        — поле нагрузки с временем самого события (ISO)
//   wake         — id ролей, которых будит событие
//   signal       — имя события будильника (EVENT_NAMES в shared/wake.mjs) для первого сигнала
//   info         — шаблон строки «о чём сигнал», которую роль видит в тексте будильника: {поле} — поле нагрузки, {поле|time} — время по Вене
//   urgent       — срочное: тихие часы его не держат (если не quiet), пауза между запусками, «роль на связи» и потолки роли в час/сутки не глушат
//   quiet        — true: правило держит тихие часы, даже срочное
//   slaMin       — срок реакции в минутах: то, что замеряет метрика правила
//   followup     — null или { afterMin, unless, signal, wake, note_to }: через afterMin проверка unless (имя из DONE_CHECKS); дело не сделано —
//                  повторный сигнал signal ролям wake и заметка роли note_to; текст заметки — шаблон note: те же {поля}, плюс {info}, {late} (минуты
//                  с сигнала), {sla}, {wake}, {rule}
//   capHour, capDay — потолок срабатываний самого правила (сверх него событие записывается как capped и не будит; первое capped за сутки —
//                  заметка роли note_to или site-lead). Считается только первый сигнал: повторных followup не больше, чем первых, так что
//                  худший случай — 2 × capHour в час на роль при потолке платформы 30 (POLICY.platformRoleHour)

import { NETWORKS } from "./networks.mjs";
import { TIME_ZONE, dateFormat } from "./i18n.mjs";
import { refuse } from "./refusal.mjs";

/** Проверки «дело сделано» для followup.unless: реализует их движок (events.mjs, CHECKS); имена только здесь. */
export const DONE_CHECKS = ["tg_post_published"];
/** Сигналы будильника, которые умеют слать правила (тексты — EVENT_NAMES в shared/wake.mjs). */
export const SIGNALS = ["fresh_video", "fresh_video_late", "new_tg_draft", "network_sync_error", "urgent_task_overdue"];

const VIDEO_NETWORKS = NETWORKS.filter((n) => n.kind === "video" && n.feed).map((n) => n.id);

export const EVENT_RULES = [
  {
    id: "video-fresh",
    event: "video_fresh",
    implemented: true,
    when: { require: ["network", "id", "title", "published_at"], oneOf: { network: VIDEO_NETWORKS } },
    key: ["network", "id"],
    fresh: "published_at",
    maxAgeMin: 180,
    wake: ["audience-head"],
    signal: "fresh_video",
    urgent: true,
    quiet: false,
    slaMin: 10,
    info: "ролик «{title}» ({network}, вышел {published_at|time})",
    followup: {
      afterMin: 10,
      unless: "tg_post_published",
      signal: "fresh_video_late",
      wake: ["audience-head", "strateg"],
      note_to: "site-lead",
      note:
        "Поста в Telegram по свежему {info} нет через {late} мин после сигнала (срок реакции — {sla} мин). Роль {wake} разбужена повторно.\n" +
        "Правило {rule} (docs/EVENTS.md). Нужно решение: почему пост не собран или не согласован (post_drafts, tg_posts), или сигнал не дошёл (журнал будильника).",
    },
    capHour: 6,
    capDay: 60,
  },
  // Новый черновик Тёмы в @draft_tg (№645): шлёт воркер go сам, когда во входящих приходит файл tg-drafts с сообщением, которого не было в прежнем
  // (workers/go/src/inbox.mjs, newDraftEvents). Ключ — msg_id первого сообщения (альбом — одно событие); событие о черновике старше суток
  // не будит: первый файл после перерыва не должен поднять роль по старым черновикам.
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
  // Только в схеме: срабатывать не умеют, пока их не реализуют (эпик №595, шаг 5)
  {
    id: "network-sync-error",
    event: "network_sync_error",
    implemented: false,
    when: { require: ["network"], oneOf: { network: VIDEO_NETWORKS } },
    key: ["network"],
    fresh: null,
    maxAgeMin: null,
    wake: ["site-lead"],
    signal: "network_sync_error",
    urgent: false,
    quiet: true,
    slaMin: 60,
    info: "сеть {network}",
    followup: null,
    capHour: 2,
    capDay: 6,
  },
  {
    id: "urgent-task-overdue",
    event: "urgent_task_overdue",
    implemented: false,
    when: { require: ["no"] },
    key: ["no"],
    fresh: null,
    maxAgeMin: null,
    wake: ["ceo"],
    signal: "urgent_task_overdue",
    urgent: false,
    quiet: true,
    slaMin: 60,
    info: "задача №{no}",
    followup: null,
    capHour: 2,
    capDay: 6,
  },
];

/** Сколько минут срочный сигнал остаётся срочным в копилке будильника. Окно maxAgeMin решает, будить ли о событии вообще (emit); если
 *  роль не получила сигнал из-за стопа запусков или потолка платформы, то после сброса сигнал уходит так же, как свежий, — мимо тихих
 *  часов и паузы, — в течение суток: стоп длится часами, а пост о вышедшем ролике нужен и через пять часов. 0 — сигнал не срочный. */
export const URGENT_HELD_MIN = 1440;
export function urgentWindowMin(signal, rules = EVENT_RULES) {
  const r = rules.find((x) => x.signal === signal || x.followup?.signal === signal);
  return r && r.urgent && !r.quiet ? URGENT_HELD_MIN : 0;
}

const NOTE_VARS = ["info", "late", "sla", "wake", "rule"];
/** Шаблон — непустая строка, в которой каждый {имя} или {имя|time} — поле нагрузки или служебное имя. */
const template = (t, fields = [], extra = [], max = 300) =>
  typeof t === "string" &&
  t.trim() !== "" &&
  t.length <= max &&
  [...t.matchAll(/\{([a-z_]+)(\|time)?\}/g)].every((m) => fields.includes(m[1]) || (!m[2] && extra.includes(m[1]))) &&
  !/\{(?![a-z_]+(\|time)?\})/.test(t);

const ID = /^[a-z][a-z0-9-]{1,39}$/,
  FIELD = /^[a-z_]{1,30}$/;

/** Проверка схемы реестра → список ошибок словами (пустой — схема верна). */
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
      bad(r, "id — латиница, цифры и дефис");
      continue;
    }
    if (ids.has(r.id)) bad(r, "id повторяется");
    ids.add(r.id);
    if (!/^[a-z][a-z_]{2,39}$/.test(r.event ?? "")) bad(r, "event — латиница и подчёркивание");
    if (events.has(r.event)) bad(r, "событие уже занято другим правилом");
    events.add(r.event);
    if (typeof r.implemented !== "boolean") bad(r, "implemented — true или false");
    if (!fields(r.when?.require)) bad(r, "when.require — непустой список полей");
    for (const [f, list] of Object.entries(r.when?.oneOf ?? {}))
      if (!(r.when.require || []).includes(f) || !Array.isArray(list) || !list.length)
        bad(r, `when.oneOf.${f}: поле должно быть в require, значения — непустой список`);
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

/** Первая ошибка схемы выбрасывается при загрузке воркера: битый реестр не доезжает до боя. */
export function assertRules(rules = EVENT_RULES) {
  const errs = validateRules(rules);
  if (errs.length) throw new Error(`реестр событий (shared/event-rules.mjs): ${errs.join("; ")}`);
  return rules;
}

/** Ключ идемпотентности: значения полей key через «:». */
export const keyOf = (rule, payload) => rule.key.map((f) => String(payload[f])).join(":");

// The reason is a refusal with a code and parameters (shared/refusal.mjs), not words: the edge puts the phrase in.
/** Проверка нагрузки по when: null — подходит, иначе причина словами. */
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

/** Подставить в шаблон поля нагрузки (vars — значения служебных имён) и время; значения приходят уже очищенными (clean). */
export function render(tpl, payload, clean, vars = {}) {
  return tpl.replace(/\{([a-z_]+)(\|time)?\}/g, (_, name, time) => {
    if (name in vars) return String(vars[name]);
    const v = clean(payload[name]);
    return time ? viennaTime(payload[name]) : v;
  });
}
