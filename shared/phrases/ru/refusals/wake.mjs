// Refusals of the wake-up of roles (workers/go/src/wake.mjs) and of the rules it shares with the site (shared/wake.mjs: the
// routine address, the schedule and the model of a role card, the file of launch tokens): code → phrase. Phrases only — see
// ../../refusals.mjs. The tokens_* codes come back in the answer of GET /api/wake (file.error) and in npm run wake:tokens.
export default {
  role_id_invalid: "id роли: латиница, цифры, дефис",
  routine_invalid:
    "Адрес рутины: id вида trig_… или ссылка на неё (claude.ai/code/routines/trig_…); пустое поле — стартовый адрес",
  cron_fields: "Расписание — cron по Вене из пяти полей «минута час * * дни», например «0 9,15 * * 1-5»",
  cron_minute:
    "Минута — одно число из 0, 15, 30, 45: обход будильника идёт раз в {step} минут, плановый запуск — не чаще раза в час",
  cron_month: "День месяца и месяц — только *: расписание повторяется по часам и дням недели",
  cron_hours: "Часы — 0–23: *, число, диапазон 9-18, шаг */2 или список 9,13,17",
  cron_days: "Дни недели — 0–7 (0 и 7 — воскресенье): *, 1-5 или список 1,3,5",
  model_invalid:
    "Модель — название из селектора рутины или маршрут шлюза (провайдер/модель), до {max} знаков: буквы, цифры, пробел, точка, дефис, косая черта",
  tokens_not_json: 'не JSON: нужен объект {"id роли": "токен"} — проверьте запятые и кавычки',
  tokens_not_object: 'нужен объект {"id роли": "токен"}',
};
