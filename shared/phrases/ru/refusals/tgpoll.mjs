// Отказы правил опроса канала (shared/tgpoll.mjs): код → фраза. Только фразы — см. ../../refusals.mjs.
export default {
  quiz: "quiz: викторины в канале не ставим — только обычный опрос без правильного ответа",
  multiple_choice: "multiple_choice: множественного выбора нет — один ответ на человека",
  question_multiline: "question: одна строка, без переносов",
  question_required: "question: вопрос опроса, не пустой",
  question_too_long: "question: не длиннее {max} знаков (сейчас {now})",
  emoji:
    "{field}: эмодзи в опросе нельзя — вопрос и варианты идут простым текстом, премиум-эмодзи в нём не рисуются, а обычные вне набора в канале запрещены",
  options_required: "options: список из {min}–{max} вариантов ответа",
  options_count: "options: от {min} до {max} вариантов, сейчас {now}",
  option_empty: "options[{index}]: вариант — непустая строка",
  option_multiline: "options[{index}]: одна строка, без переносов",
  option_too_long: "options[{index}]: не длиннее {max} знаков (сейчас {now})",
  option_repeated:
    "options[{index}]: повторяет вариант {first} («{text}») — варианты без повторов, регистр не различаем",
};
