// Отказы постов канала (workers/go/src/tgposts.mjs, shared/schedule.mjs): код → фраза. Только фразы — см. ../../refusals.mjs.
export default {
  publish_at_invalid:
    "publish_at: дата и время выхода по Вене — ГГГГ-ММ-ДДTЧЧ:ММ, например 2026-12-20T18:00 (или с поясом: 2026-12-20T17:00Z)",
  publish_at_gap: "publish_at: {time} по Вене не бывает — в этот час переводят часы, возьми другое время",
  publish_at_past: "publish_at: это время уже прошло — выход назначается не раньше «сейчас»",
  publish_at_far: "publish_at: не дальше {days} дней вперёд (до {until} по Вене)",
  publish_at_needs_yes: "publish_at: назначается только вместе с verdict yes",
  day_taken: "не больше {max} текстового поста в сутки: на {day} (по Вене) уже стоит {id}",
};
