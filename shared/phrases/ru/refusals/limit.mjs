// Refusals of the stop of launches (workers/go/src/limit.mjs): code → phrase. Phrases only — see ../../refusals.mjs.
// The name of a window is part of the phrase, so each window has its own code. After the refusals — the words of the note
// about the stop the worker posts itself (ownerStopTask, say): its author, its text and the parts it is put together from.
export default {
  gateway_cap_invalid: "Шлюз: потолок — число долларов больше 0",
  gateway_stop_pct_invalid: "Шлюз: порог остановки должен быть от 0 до 100",
  weekly_rule_invalid: "Правило недели: выбери день и время",
  five_hour_pct_invalid: "5 часов: процент — число от 0 до 100",
  seven_day_pct_invalid: "неделя: процент — число от 0 до 100",
  five_hour_stop_pct_invalid: "5 часов: порог остановки должен быть от 0 до 100",
  seven_day_stop_pct_invalid: "неделя: порог остановки должен быть от 0 до 100",
  five_hour_reset_required: "5 часов: нужно время сброса окна (как в Claude Code: /usage)",
  seven_day_reset_required: "неделя: нужно время сброса окна (как в Claude Code: /usage)",
  five_hour_reset_passed: "5 часов: время сброса уже прошло",
  seven_day_reset_passed: "неделя: время сброса уже прошло",
  five_hour_reset_too_far: "5 часов: сброс дальше, чем длится окно",
  only_rate_limit: "Принимается только error = rate_limit",
  // what a role that comes during the stop gets (board.mjs, catchup with mark=1): no percent and no word «лимит»
  stopped:
    "Сейчас запуски команды приостановлены сервером. Заверши сессию без действий: памятку не пиши, на доску не пиши. Будильник позовёт, когда работа продолжится.",
  note_stop_author: "Стоп запусков",
  note_stop:
    "Стоп запусков агентов: {what}; {when}. Будильник никого не будит, роли, пришедшие по расписанию, получают отказ. Снять раньше — «Команда» → «Расход», блок «Лимиты и стоп запусков» (/admin/team/spend/#limit).",
  // {what}: why the launches stand
  stop_all: "«отключить всех»",
  stop_gateway: "{stop_pct} % потолка Cloudflare AI Gateway ({spend_usd} $ из {cap_usd} $ за месяц, оценка по токенам)",
  stop_hit_five_hour: "сессия роли упёрлась в лимит плана Claude, окно «5 часов»",
  stop_hit_seven_day: "сессия роли упёрлась в лимит плана Claude, окно «неделя»",
  stop_five_hour: "{stop_pct} % лимита плана Claude, окно «5 часов»",
  stop_seven_day: "{stop_pct} % лимита плана Claude, окно «неделя»",
  // {when}: till when
  stop_probe: "время сброса из текста ошибки не разобрано: стоим до {at} по Вене, потом одна роль попробует снова",
  stop_gateway_reset: "счётчик шлюза обнулится {at} по Вене — запуски продолжатся сами",
  stop_reset: "сброс {at} по Вене — запуски продолжатся сами",
  stop_manual: "до снятия в админке",
};
