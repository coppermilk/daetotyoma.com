// Why the spend of the AI gateway was not read (workers/go/src/gateway.mjs): code → phrase. Phrases only — see
// ../../refusals.mjs. The code is kept in the saved state and comes back in the answer of /api/limit (gateway.error).
export default {
  not_configured: "не настроено: нужны CF_API_TOKEN и CF_ACCOUNT_ID",
  no_data: "в ответе нет данных шлюза (аккаунт или право токена)",
};
