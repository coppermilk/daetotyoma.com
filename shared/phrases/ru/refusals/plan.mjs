// Отказы правки контент-плана (shared/plan.mjs, PlanError): код → фраза. Только фразы — см. ../../refusals.mjs.
export default {
  pile_full: "В куче уже {max} бумажек — приклейте или уберите лишние",
  rev_changed:
    "План изменился после того, как вы его открыли (другая вкладка или сессия). Обновите страницу и повторите правку.",
  sheets_full: "В папке уже {max} листов",
  start_invalid: "start: дата в виде ГГГГ-ММ-ДД",
  sheet_missing: "Нет листа «{sheet}»: список — в content_plan",
  no_sheets: "Листов ещё нет: заведите первый — sheet: new",
  goal_invalid: "goal: целое число от 0 до {max}",
  weeks_invalid: "weeks: массив до {max} недель, по порядку (пропуск — {})",
  week_date_invalid: "weeks[{week}].date: дата в виде ГГГГ-ММ-ДД",
  week_slots_invalid: "weeks[{week}].slots: массив до {max} видео, по порядку",
  energy_invalid: "weeks[{week}].slots[{slot}].energy: 0, 1 или 2 закрашенных кружка",
  pile_invalid: "pile: массив бумажек { id?, text }",
  stick_no_sheet: "stick: сначала нужен лист (sheet)",
  stick_cell_invalid: "stick: week 1–{weeks} и slot 1–{slots}",
  stick_note_missing: "stick: в куче нет бумажки «{note}»",
};
