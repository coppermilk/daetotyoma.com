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
//   urgent       — срочное: тихие часы его не держат (если не quiet), пауза между запусками, «роль на связи» и потолки роли в час/сутки не глушат
//   quiet        — true: правило держит тихие часы, даже срочное
//   slaMin       — срок реакции в минутах: то, что замеряет метрика правила
//   followup     — null или { afterMin, unless, signal, wake, note_to }: через afterMin проверка unless (имя из DONE_CHECKS); дело не сделано —
//                  повторный сигнал signal ролям wake и заметка роли note_to
//   capHour, capDay — потолок срабатываний самого правила (сверх него событие записывается как capped и не будит)

import { NETWORKS } from "./networks.mjs";

/** Проверки «дело сделано» для followup.unless: реализует их движок (events.mjs, CHECKS); имена только здесь. */
export const DONE_CHECKS = ["tg_post_published"];
/** Сигналы будильника, которые умеют слать правила (тексты — EVENT_NAMES в shared/wake.mjs). */
export const SIGNALS = ["fresh_video", "fresh_video_late"];

const VIDEO_NETWORKS = NETWORKS.filter((n) => n.kind === "video" && n.feed).map((n) => n.id);

export const EVENT_RULES = [
  {
    id: "video-fresh", event: "video_fresh", implemented: true,
    when: { require: ["network", "id", "title", "published_at"], oneOf: { network: VIDEO_NETWORKS } },
    key: ["network", "id"], fresh: "published_at", maxAgeMin: 180,
    wake: ["audience-head"], signal: "fresh_video", urgent: true, quiet: false, slaMin: 10,
    followup: { afterMin: 10, unless: "tg_post_published", signal: "fresh_video_late", wake: ["audience-head", "strateg"], note_to: "site-lead" },
    capHour: 12, capDay: 60,
  },
  // Только в схеме: срабатывать не умеют, пока их не реализуют (эпик №595, шаг 5)
  {
    id: "network-sync-error", event: "network_sync_error", implemented: false,
    when: { require: ["network"], oneOf: { network: VIDEO_NETWORKS } },
    key: ["network"], fresh: null, maxAgeMin: null,
    wake: ["site-lead"], signal: "fresh_video", urgent: false, quiet: true, slaMin: 60,
    followup: null, capHour: 2, capDay: 6,
  },
  {
    id: "urgent-task-overdue", event: "urgent_task_overdue", implemented: false,
    when: { require: ["no"] },
    key: ["no"], fresh: null, maxAgeMin: null,
    wake: ["ceo"], signal: "fresh_video", urgent: false, quiet: true, slaMin: 60,
    followup: null, capHour: 2, capDay: 6,
  },
];

const ID = /^[a-z][a-z0-9-]{1,39}$/, FIELD = /^[a-z_]{1,30}$/;

/** Проверка схемы реестра → список ошибок словами (пустой — схема верна). */
export function validateRules(rules = EVENT_RULES) {
  const errs = [], ids = new Set(), events = new Set();
  const bad = (r, why) => errs.push(`правило ${r?.id ?? "?"}: ${why}`);
  const fields = (v) => Array.isArray(v) && v.length > 0 && v.every((f) => FIELD.test(f));
  const roleIds = (v) => Array.isArray(v) && v.length > 0 && v.length <= 5 && v.every((x) => /^[a-z][a-z0-9_-]{1,31}$/.test(x));
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!Array.isArray(rules) || !rules.length) return ["реестр пуст"];
  for (const r of rules) {
    if (!ID.test(r?.id ?? "")) { bad(r, "id — латиница, цифры и дефис"); continue; }
    if (ids.has(r.id)) bad(r, "id повторяется");
    ids.add(r.id);
    if (!/^[a-z][a-z_]{2,39}$/.test(r.event ?? "")) bad(r, "event — латиница и подчёркивание");
    if (events.has(r.event)) bad(r, "событие уже занято другим правилом");
    events.add(r.event);
    if (typeof r.implemented !== "boolean") bad(r, "implemented — true или false");
    if (!fields(r.when?.require)) bad(r, "when.require — непустой список полей");
    for (const [f, list] of Object.entries(r.when?.oneOf ?? {})) if (!(r.when.require || []).includes(f) || !Array.isArray(list) || !list.length) bad(r, `when.oneOf.${f}: поле должно быть в require, значения — непустой список`);
    if (!fields(r.key) || !r.key.every((f) => (r.when?.require || []).includes(f))) bad(r, "key — поля из when.require");
    if (r.fresh !== null && !(FIELD.test(r.fresh ?? "") && (r.when?.require || []).includes(r.fresh))) bad(r, "fresh — поле из when.require или null");
    if (r.maxAgeMin !== null && !(int(r.maxAgeMin, 1, 10_080) && r.fresh)) bad(r, "maxAgeMin — минуты (1–10080) и только вместе с fresh, или null");
    if (!roleIds(r.wake)) bad(r, "wake — от одного до пяти id ролей");
    if (!SIGNALS.includes(r.signal)) bad(r, `signal — один из ${SIGNALS.join(", ")}`);
    if (typeof r.urgent !== "boolean" || typeof r.quiet !== "boolean") bad(r, "urgent и quiet — true или false");
    if (!int(r.slaMin, 1, 1440)) bad(r, "slaMin — минуты, 1–1440");
    if (!int(r.capHour, 1, 60) || !int(r.capDay, 1, 500) || r.capHour > r.capDay) bad(r, "capHour (1–60) и capDay (1–500): в сутки не меньше, чем в час");
    const f = r.followup;
    if (f !== null) {
      if (!f || !int(f.afterMin, 1, 1440)) bad(r, "followup.afterMin — минуты, 1–1440");
      else if (f.afterMin > r.slaMin) bad(r, "followup.afterMin не больше slaMin: контроль должен успеть до конца срока реакции");
      if (!DONE_CHECKS.includes(f?.unless)) bad(r, `followup.unless — одна из проверок ${DONE_CHECKS.join(", ")}`);
      if (!SIGNALS.includes(f?.signal)) bad(r, `followup.signal — один из ${SIGNALS.join(", ")}`);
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

/** Проверка нагрузки по when: null — подходит, иначе причина словами. */
export function whyNotMatch(rule, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "нагрузка — объект";
  for (const f of rule.when.require) if (typeof payload[f] !== "string" || !payload[f].trim() || payload[f].length > 2000) return `поле ${f}: нужна непустая строка до 2000 знаков`;
  for (const [f, list] of Object.entries(rule.when.oneOf || {})) if (!list.includes(payload[f])) return `поле ${f}: допустимо ${list.join(", ")}`;
  if (rule.fresh && !Number.isFinite(Date.parse(payload[rule.fresh]))) return `поле ${rule.fresh}: нужно время в формате ISO`;
  return null;
}
