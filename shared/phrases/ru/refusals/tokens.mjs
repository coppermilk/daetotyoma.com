// Refusals of the tokens of sessions (workers/go/src/tokens.mjs): code → phrase. Phrases only — see ../../refusals.mjs.
// estimate_basis — the field estimate of GET /api/tokens: what the dollars of the summary are.
export default {
  body_required:
    "Нужен JSON { session_id, actor, models: { модель: { turns, input, output, cache_read, cache_create } }, turns, effort?, ctx_max?, started_at?, ended_at? }",
  estimate_basis:
    "по прайсу API на 2026-11-03: подписка токены в доллары не переводит, это способ сравнить роли, модели и сессии",
};
