// Причины решений автокомментария (workers/social/src/autocomment.mjs: пропуск, пробный режим, публикация); область —
// socialcomment: «autocomment.json» — адрес воркера social.
// Только фразы — см. ../../refusals.mjs.
export default {
  network_unsupported: "сеть {network} без автокомментария",
  no_video_id: "нет id ролика",
  already_commented: "уже был комментарий {at} (один на ролик)",
  no_published_at: "нет даты публикации (published_at: {published_at}) — возраст не проверить",
  too_old: "ролик старше {hours} ч",
  bank_empty: "банк пуст (data/comment-bank.json)",
  questions_used: "все вопросы банка были за последние {days} дней",
  disabled: "выключено: enabled.{network} = false в data/comment-bank.json",
  no_scope: "нет права {scope}: вход заново {login}",
  post_ready: "включено, право есть",
  // the line of the journal: «network · video · mode · «text» (вопрос N) · reason», put together by the worker
  mode_error: "ошибка",
  mode_posted: "опубликовано",
  mode_dry_run: "пробный режим",
  mode_skipped: "пропуск",
  note_question: "«{text}» (вопрос {question})",
};
