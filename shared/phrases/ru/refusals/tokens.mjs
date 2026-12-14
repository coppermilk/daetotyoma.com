// Refusals of the tokens of sessions (workers/go/src/tokens.mjs): code → phrase. Phrases only — see ../../refusals.mjs.
export default {
  body_required:
    "Нужен JSON { session_id, actor, models: { модель: { turns, input, output, cache_read, cache_create } }, turns, effort?, ctx_max?, started_at?, ended_at? }",
};
