// Причины решений автокомментария (workers/social/src/autocomment.mjs: пропуск, пробный режим, публикация); область —
// socialcomment: «autocomment.json» — адрес воркера social.
// Только фразы — см. ../../refusals.mjs.
export default {
  network_unsupported: "сеть {network} без автокомментария",
  no_video_id: "нет id ролика",
  already_commented: "уже был комментарий {at} (один на ролик)",
  no_published_at: "нет даты публикации (published_at: {published_at}) — возраст не проверить",
  too_old: "ролик старше {hours} ч",
  bank_empty: "банк пуст (data/comment-bank.json) и своего текста нет",
  questions_used: "все вопросы банка были за последние {days} дней",
  disabled: "выключено: enabled.{network} = false в data/comment-bank.json",
  no_scope: "нет права {scope}: вход заново {login}",
  post_ready: "включено, право есть",
  waiting_text:
    "ждём свой текст роли до {minutes} мин после выхода ролика (осталось {left} мин), потом — запасной из банка",
  // own text of a role (autocomment_text): the refusals of the entry /autocomment/text
  text_empty: "текст пуст",
  text_chars: "в тексте управляющие или невидимые символы (перенос строки, табуляция, нулевая ширина)",
  text_too_long: "текст длиннее {max} знаков",
  text_video_id: "id ролика: буквы, цифры, дефис и подчёркивание, до 64 знаков",
  text_commented: "под этим роликом комментарий уже есть ({at}) — один на ролик",
  text_queue_full: "очередь «следующий ролик» полна ({max} текстов): дождись выхода ролика или назови ролик по id",
  text_duplicate: "такой текст уже стоит в очереди",
  text_not_connected: "сеть {network} не подключена",
  text_method: "нужен POST",
  text_bad_body: "тело запроса — не JSON",
  text_added: "{network} · свой текст {where}: «{text}»",
  where_queue: "в очереди «следующий ролик» ({queued} из {max})",
  where_video: "для ролика {video}",
  // the line of the journal: «network · video · mode · «text» (вопрос N) · reason», put together by the worker
  mode_error: "ошибка",
  mode_posted: "опубликовано",
  mode_dry_run: "пробный режим",
  mode_skipped: "пропуск",
  mode_waiting: "ждём свой текст",
  source_video: "свой текст ролика",
  source_queue: "свой текст, очередь «следующий ролик»",
  source_bank: "из банка",
  note_question: "«{text}» (вопрос {question})",
  note_own: "«{text}» ({source})",
};
