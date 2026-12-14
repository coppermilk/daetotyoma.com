// Refusals of a question on the fly (workers/go/src/ask.mjs): code → phrase. Phrases only — see ../../refusals.mjs.
// The four after body_required are the `reason` of an answer: why the question went as an ordinary request or nobody was
// woken; in not_woken {problems} is the reason of the wake-up (its code in the worker, its phrase after the edge). The last
// two — the reason in the journal of wake-ups and the detail of `wake` when the wake-up is off.
export default {
  not_found: "Нет вопроса на лету с таким номером",
  nudge_denied: "Будить адресата заново может только тот, кто спросил",
  to_invalid: "Кого спросить: to — id роли (например analyst)",
  self: "Себя на лету не спрашивают",
  role_missing: "Роли {to} нет в команде",
  owner: "Тёму не будят: вопрос ему — задачей (board_post kind=task assignee=admin)",
  not_wakeable:
    "«{name}» сейчас не будится (в плане, на паузе или человек): спроси обычной заявкой — kind=question с тегом для-{to}",
  body_required: 'Нужен JSON: {"to": "<id роли>", "text": "вопрос", "actor_id": "<id>"}',
  waiting_on_you: "тебя самого ждут на лету: сначала ответь на #{id} (роль {from}) — вопрос ушёл обычной заявкой",
  hour_limit: "не больше {max} вопросов на лету в час — этот ушёл обычной заявкой, ответ придёт в catchup",
  already_asked: "тот же вопрос уже задан — жду ответа на него",
  not_woken: "{name} сейчас не разбудить ({problems}) — ответ придёт в catchup",
  shown: "показан в ответе сайта",
  wake_off: "будильник выключен",
};
