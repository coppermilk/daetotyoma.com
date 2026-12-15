// Отказы постов канала (workers/go/src/tgposts.mjs, shared/schedule.mjs): код → фраза. Только фразы — см. ../../refusals.mjs.
export default {
  publish_at_invalid:
    "publish_at: дата и время выхода по Вене — ГГГГ-ММ-ДДTЧЧ:ММ, например 2026-12-20T18:00 (или с поясом: 2026-12-20T17:00Z)",
  publish_at_gap: "publish_at: {time} по Вене не бывает — в этот час переводят часы, возьми другое время",
  publish_at_past: "publish_at: это время уже прошло — выход назначается не раньше «сейчас»",
  publish_at_far: "publish_at: не дальше {days} дней вперёд (до {until} по Вене)",
  publish_at_needs_yes: "publish_at: назначается только вместе с verdict yes",
  video_slot:
    "{day} ({weekday}, по Вене) — слот постов о роликах (пн и чт): личный пост клади на другой день, например publish_at на вторник, среду или пятницу",
  draft_pending:
    "в @draft_tg есть необработанные черновики Тёмы ({count}: {ids}): сначала возьми их в работу — post_own с draft_msg_id (список — tg_drafts), личный пост мимо них не уходит",
  drafts_unchecked:
    "черновики Тёмы не проверены: файла @draft_tg с NAS ещё не было (tg_drafts отвечает ошибкой) — пост принят, сверь tg_drafts, когда файл придёт",
  day_taken: "не больше {max} текстового поста в сутки: на {day} (по Вене) уже стоит {id}",
};
