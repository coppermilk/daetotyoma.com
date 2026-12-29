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
  ceo_has_all: "ceo выдавать нечего: у него и так все действия, он спускает их вниз по цепочке",
  boss_lacks:
    "у {boss}, начальника {role_id}, нет «{action}» в области {scope}: права идут сверху вниз — сначала выдайте его {boss}",
  boss_shorter: "у {boss} «{action}» действует до {until}: подчинённому — не дольше, укажите срок не позже этой даты",
  reason_required: "reason: зачем выдаём — одной строкой (идёт в журнал)",
  revoke_denied: "снимает права только Тёма со страницы «Матрица прав» («Команда» → «Команды»)",
  not_granted: "у {role_id} нет выданного «{action}»",
  op_invalid: "op: grant, revoke, give или take",
  give_giver_inactive: "выдавать и снимать права может только роль на связи: пауза или «в плане» закрывают и это",
  give_giver_unknown: "actor_id: роль штата, выдающая права",
  give_self: "себе права не выдают: их выдаёт начальник",
  give_days_invalid: "days: целое число дней от 1 до {max}",
  give_not_below: "{role_id} не в вашей ветке: выдавать можно только своим подчинённым, вверх и вбок — нельзя",
  give_no_regrant:
    "передавать права дальше у вас не вправе: нужно действие grant_give (руководитель отдела и ceo имеют его сами)",
  give_not_held: "у вас нет «{action}»: выдать можно только то, что есть у самого",
  give_wider: "у вас «{action}» только в области {scope}: шире выдать нельзя",
  give_longer: "срок длиннее вашего: ваше право действует до {until}",
  give_taken: "у {role_id} уже есть «{action}», выданное {by}: заменить может только тот, кто вправе его снять",
  revoke_not_yours: "«{action}» у {role_id} выдал {by}: снять может он, его начальник или Тёма",
  log_lifted: "правило «сверху вниз»: право уже было у подчинённого, выдано и его начальнику",
  log_cascade: "каскад: снято вместе с правом №{grant}, на основе которого выдано",
  note_given: "Права: {by} выдал роли {role_id} «{action}» (область {scope}, до {until}). Основание: {reason}",
  note_revoked: "Права: {by} снял у роли {role_id} «{action}». Основание: {reason}",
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
  denied_boss:
    "{name} не может {action} ({scope}): причина — у начальника этого права нет. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_boss:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: у начальника этого права нет. Что мешает работе — допиши одной строкой.",
  denied_no_role:
    "{name} не может {action} ({scope}): причина — нет такой роли. Заявка: Выдать «{action}, {scope}» роли {role_id}.",
  request_no_role:
    "Нужно право: Выдать «{action}, {scope}» роли {role_id}. Причина отказа: нет такой роли. Что мешает работе — допиши одной строкой.",
};
