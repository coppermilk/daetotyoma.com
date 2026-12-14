// Notes the team worker posts on the board itself (workers/go/src/team.mjs): people read them as they are, so the worker is an
// edge here (tests/refusals.test.mjs, WORKER_EDGES). Phrases only, with {placeholders} filled by fill() from shared/i18n.mjs.
export default {
  model_changed: "Модель роли {name} ({id}): {was} → {now}. Причина: {reason}",
  reason_missing: "не указана",
};
