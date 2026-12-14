// The note on a post of the channel with no reactions a day after it came out (workers/go/src/tgreact.mjs): the worker posts it
// on the board itself (the board speaks Russian) and says it with its author. Phrases only — see ../../refusals.mjs.
export default {
  note_author: "Доска",
  note_zero_reactions:
    "Пост {id} в канале — 0 реакций через 24 ч (правило канала: 0 реакций — плохой пост).\n{url}\nВышел: {date}. Просмотры: {views}. Реакции: 0. Снимок фида: {fetched_at} (инструмент telegram).\nРазбор — ответом в этот тред.",
};
