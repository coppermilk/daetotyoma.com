// Refusals of grants — permissions of a role on top of the default rights (shared/grants.mjs, workers/go/src/grants.mjs):
// code → phrase. Phrases only — see ../../refusals.mjs.
export default {
  role_id_invalid: "role_id: id роли штата",
  action_forbidden:
    "«{action}» выдать нельзя никому: это запретный список (права, токены, найм, бриф, доступы, приёмка)",
  action_unknown: "нет такого действия «{action}»: {actions}",
  scope_invalid: "область «{scope}» для «{action}» недопустима: {scopes}",
  expires_invalid: "expires_at: дата в будущем (ISO) или пусто",
  grant_denied: "выдаёт права только Тёма со страницы «Матрица прав» («Команда» → «Команды»)",
  role_missing: "нет роли {role_id}",
  owner_has_all: "владельцу выдавать нечего: у него и так всё, кроме запретного списка",
  reason_required: "reason: зачем выдаём — одной строкой (идёт в журнал)",
  revoke_denied: "снимает права только Тёма со страницы «Матрица прав» («Команда» → «Команды»)",
  not_granted: "у {role_id} нет выданного «{action}»",
  op_invalid: "op: grant или revoke",
};
