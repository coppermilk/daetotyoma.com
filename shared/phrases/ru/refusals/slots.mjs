// Отказы расписания слотов публикаций (shared/slots.mjs, parseSchedule): код → фраза. Только фразы — см. ../../refusals.mjs.
export default {
  days_required: "Выберите хотя бы один день недели",
  days_invalid: "Дни недели — числа от 0 (вс) до 6 (сб)",
  time_invalid: "Время слота — ЧЧ:ММ, например 17:00 и 19:00",
  end_before_start: "Конец слота должен быть позже начала",
};
