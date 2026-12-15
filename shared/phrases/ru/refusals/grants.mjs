// Refusals of grants — permissions of a role on top of the default rights (shared/grants.mjs, workers/go/src/grants.mjs):
// code → phrase. Phrases only — see ../../refusals.mjs. denied_* and request_* — the refusal of an action by a grant and the
// text of the ready request (refusal() in shared/grants.mjs, the answer of POST /api/tg-edits), one pair per reason.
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
  denied_forbidden:
    "{name} не может {action} ({scope}): причина — запретное. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_forbidden:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: запретное. Что мешает работе — допиши одной строкой.",
  denied_paused:
    "{name} не может {action} ({scope}): причина — пауза. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_paused:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: пауза. Что мешает работе — допиши одной строкой.",
  denied_turned_off:
    "{name} не может {action} ({scope}): причина — правка Тёмы. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_turned_off:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: правка Тёмы. Что мешает работе — допиши одной строкой.",
  denied_no_grant:
    "{name} не может {action} ({scope}): причина — нет grant. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_no_grant:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: нет grant. Что мешает работе — допиши одной строкой.",
  denied_scope:
    "{name} не может {action} ({scope}): причина — область. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_scope:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: область. Что мешает работе — допиши одной строкой.",
  denied_expired:
    "{name} не может {action} ({scope}): причина — истёк. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_expired:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: истёк. Что мешает работе — допиши одной строкой.",
  denied_no_role:
    "{name} не может {action} ({scope}): причина — нет такой роли. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_no_role:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: нет такой роли. Что мешает работе — допиши одной строкой.",
};
