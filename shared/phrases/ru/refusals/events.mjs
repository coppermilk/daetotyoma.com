// Refusals of the events → roles engine (workers/go/src/events.mjs, POST /api/signals): code → phrase. Phrases only — see
// ../../refusals.mjs. Then the reasons of its journal (event_log.detail, the detail of a result of POST /api/signals) and the
// words of the note it posts on the board itself (say): its author — the same for the tasks of connections.mjs — and its text.
export default {
  unknown_event: "неизвестное событие {event}",
  body_required: 'Нужен JSON {"event": "video_fresh", "payload": {…}}',
  rule_not_implemented: "правило только в схеме, не реализовано",
  stale: "событие старше {minutes} минут",
  stale_row: "старше {minutes} минут",
  capped_row: "потолок правила: {hour}/{cap_hour} в час, {day}/{cap_day} в сутки",
  waiting_reset: "ждёт сброса: {roles}",
  handed: "передано: {roles}",
  rule_gone: "правила или проверки больше нет",
  note_capped:
    "Правило {rule}: потолок {hour}/{cap_hour} в час, {day}/{cap_day} в сутки — событие {key} записано как capped и никого не разбудило. Это первое за сутки; следующие такие же без заметки.\nПроверь, не поток ли это ошибок (docs/EVENTS.md, журнал event_log) и нужен ли другой потолок.",
};
