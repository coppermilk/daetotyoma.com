// Отказы автопоста канала (workers/go/src/tgposts.mjs; те же три первые фразы — у согласования черновиков юзербота,
// postreview.mjs): код → фраза. Только фразы — см. ../../refusals.mjs. {problems} — причины списком: каждая — свой отказ
// (правила текста — tgtext, опроса — tgpoll), край склеивает их фразы через «; ».
export default {
  approve_denied: "согласует пост только {first} или {second} (или роль с выданным «post_approve»)",
  verdict_invalid: "verdict: yes или no",
  reason_required: "reason: почему нет — одной строкой",
  not_pending: "поста {id} нет среди ждущих решения",
  already_decided: "по посту {id} уже решено: {status} ({by}, {at})",
  already_decided_yes: "по посту {id} уже решено: {status} ({by}, {at}): «да» до выхода поста снимает post_revoke",
  rev_mismatch: "текст поста {id} изменился или rev не передан: перечитай post_drafts и передай его rev",
  changed_while_deciding: "пост {id} изменился, пока шло решение: перечитай post_drafts",
  text_denied: "текст поста правит только {first} или {second} (или роль с выданным «post_text»)",
  text_required:
    "text: текст поста, не пустой (убрать текст у поста с фото — no_text: true); без текста правка идёт только с publish_at (перенос времени), draft_msg_id (фото) или comment (первый комментарий)",
  text_too_long: "text: не длиннее {max} знаков, сейчас {now}",
  text_too_many_lines: "text: не больше {max} строк вместе с пустыми",
  text_head_required: "text: первая строка — заголовок поста, она не пустая",
  text_rules: "text: {problems}",
  text_of_poll: "{id} — опрос: его текст не правится, отклони его (post_approve → no) и поставь новый командой poll",
  post_too_long: "text: пост целиком выходит {now} знаков, а подпись к обложке — не длиннее {max}: сократи текст",
  changed_while_editing: "пост {id} изменился, пока шла правка: перечитай post_drafts",
  posts_feed_status: "фид постов: ответ {status}",
  channel_feed_status: "фид канала: ответ {status}",
  revoke_denied: "отзывает «да» только {first} или {second} (или роль с выданным «post_approve»)",
  edited_in_telegram:
    "пост {id} правлен Тёмой в самом Telegram ({at}): правка на сайте в канал не уходит, пока Тёма сам не снимет признак (команда post_release или кнопка «Снять пометку» в очереди публикаций)",
  release_denied: "признак «правлен в Telegram» снимает только Тёма",
  not_edited_in_telegram: "у поста {id} нет признака «правлен в Telegram»",
  revoked_left_in_telegram:
    "пост {id} правлен Тёмой в Telegram, поэтому его сообщение осталось в «Отложенных» канала и выйдет в своё время: юзербот руку Тёмы не удаляет, убрать сообщение может только Тёма руками в Telegram",
  revoke_reason_required: "reason: почему отзываем — одной строкой",
  not_approved: "поста {id} нет среди согласованных",
  no_yes: "по посту {id} нет «да» (статус {status}): отзывать нечего",
  no_yes_pending: "по посту {id} нет «да» (статус {status}): отзывать нечего; «нет» ждущему ставит post_approve",
  already_published: "пост {id} уже вышел в канал: удаление — пакетом tgedit, не отзывом",
  already_published_as: "пост {id} уже вышел в канал: удаление — пакетом tgedit, не отзывом (пост канала {posts})",
  channel_down_revoke:
    "снимок канала недоступен ({message}): без него не проверить, что пост ещё не вышел — повтори позже",
  channel_down_revoke_status:
    "снимок канала недоступен (фид канала: ответ {status}): без него не проверить, что пост ещё не вышел — повтори позже",
  changed_while_revoking: "пост {id} изменился, пока шёл отзыв (возможно, уже вышел): перечитай post_drafts",
  poll_denied: "опрос ставит только {first}, {second} или роль с выданным правом poll",
  poll_rules: "{problems}",
  poll_duplicate:
    "такой вопрос уже ставили {date}: опрос {id} — повторять вопрос можно не раньше чем через {days} дней",
  polls_per_day: "не больше {max} опроса в сутки: следующий можно ставить через сутки после предыдущего",
  polls_per_week: "не больше {max} опросов за семь дней",
  poll_id_taken: "не удалось занять номер опроса: повтори вызов",
  own_denied: "текстовый пост кладёт только {first} или {second} (или роль с выданным «post_own»)",
  approve_own: "пост {id} положила эта же роль: «да» и «нет» по нему ставит другая — {first} или {second}",
  own_text_required:
    "text: пустой текст; без текста пост выходит только с фото — draft_msg_id сообщения из tg_drafts с фото или файлом",
  no_text_needs_photo:
    "без текста выходит только личный пост с фото или файлом из черновиков (draft_msg_id): у этого поста фото нет или он о ролике",
  no_text_with_text: "no_text и text вместе не ставятся: либо пост без текста, либо новый текст",
  // the title of a post that has no text: the site shows it in lists and notes, it does not go to the channel
  photo_title: "фото без текста",
  too_many_lines: "не больше {max} строк вместе с пустыми",
  own_too_long: "text: пост выходит {now} знаков, не длиннее {max}: сократи текст",
  comment_invalid: "comment: первый комментарий под постом — строка (пустая убирает его)",
  comment_draft_invalid:
    "comment_draft_msg_id: id сообщения в @draft_tg, целое число больше нуля (у post_text 0 — убрать)",
  comment_too_long: "comment: не длиннее {max} знаков, сейчас {now}",
  draft_msg_invalid: "draft_msg_id: id сообщения в @draft_tg, целое число больше нуля",
  draft_single_needs_media:
    "draft_single и draft_more: «только этот кадр» и «ещё кадры» ставятся посту с draft_msg_id сообщения, в котором есть фото или файл; у этого поста такого сообщения нет",
  draft_more_invalid:
    "draft_more: список id сообщений @draft_tg с фото или файлом, от 1 до {max}, без повторов и без самого draft_msg_id; [] у post_text — убрать лишние кадры",
  draft_frame_taken:
    "кадр {id} уже взят постом {post}: один кадр идёт в один пост. Возьми другой кадр альбома или сначала убери этот у поста {post} (post_text, draft_msg_id: 0)",
  draft_album_taken:
    "кадр {id} — из альбома, который целиком уходит с постом {post}. Чтобы разложить альбом по постам, поставь посту {post} draft_single: true (post_text) — тогда у него останется один его кадр",
  draft_frame_of_album_taken:
    "альбом с сообщением {id} целиком не уйдёт: его кадр {frame} уже взят отдельно постом {post}. Возьми один кадр — draft_single: true",
  skip_reason_required: "reason: причина пропуска одной строкой, не пустая",
  skip_reason_long: "reason: не длиннее {max} знаков",
  skip_msg_missing: "draft_msg_id {id}: такого сообщения нет в последнем файле @draft_tg (команда tg_drafts)",
  skip_taken: "черновик {id} уже взят постом или пропущен: ему ничего больше не нужно",
  own_per_day: "не больше {max} текстового поста в сутки: сегодня уже {id}",
  own_id_taken: "не удалось занять номер поста: повтори вызов",
  archive_denied: "черновик из архива собирает только {first} или {second}",
  archive_not_recorded: "ролика {id} нет среди записанных из фида (posts_feed)",
  archive_not_baseline: "{id} уже не из архива: статус {status} — черновик из архива собирается только для baseline",
  archive_per_day: "не больше {max} черновика из архива в сутки: сегодня уже {id}",
  posts_feed_down: "фид роликов сайта недоступен ({message}): повтори позже",
  posts_feed_down_status: "фид роликов сайта недоступен (фид постов: ответ {status}): повтори позже",
  archive_not_in_feed: "ролика {id} нет в фиде постов (posts_feed): собирать нечего",
  channel_down_archive: "снимок канала недоступен ({message}): без него нельзя проверить, что ролика там нет",
  channel_down_archive_status:
    "снимок канала недоступен (фид канала: ответ {status}): без него нельзя проверить, что ролика там нет",
  archive_in_channel_post: "ссылка ролика уже в посте канала {post}: {id} вышел, черновик не нужен",
  archive_in_channel: "ссылка ролика уже в посте канала: {id} вышел, черновик не нужен",
  archive_link_taken: "ссылка ролика уже в посте {post}: тот же ролик собран под другим id",
  changed_while_archiving: "{id} изменился, пока шла сборка: перечитай post_drafts",
  // the notes the worker posts on the board for the one who decides (their author is board.author)
  note_new:
    "Пост о новом ролике «{title}» собран и ждёт решения (id {id}).\nПрочитай его командой post_drafts и ответь post_approve: yes с rev поста — юзербот опубликует ровно этот текст один раз; no с причиной — пост не выйдет.",
  note_archive:
    "Пост об архивном ролике «{title}» собран и ждёт решения (id {id}).\nПрочитай его командой post_drafts и ответь post_approve: yes с rev поста — юзербот опубликует ровно этот текст один раз; no с причиной — пост не выйдет.",
  note_poll:
    "Опрос «{question}» собран и ждёт решения (id {id}, вариантов {options}).\nПрочитай его командой post_drafts и ответь post_approve: yes с rev опроса — юзербот опубликует ровно этот вопрос и эти варианты один раз; no с причиной — опрос не выйдет.",
  note_own:
    "Текстовый пост без ролика собран и ждёт решения (id {id}).\nПрочитай его командой post_drafts и ответь post_approve: yes с rev поста — юзербот опубликует ровно этот текст один раз, без обложки и ссылок; no с причиной — пост не выйдет.",
  markup_visible:
    "пост {id}: в тексте стоит тег {tag}, читатель увидит его буквами — «да» не принято: поправь текст (post_text), ссылки пиши «[подпись](адрес)»",
  note_markup:
    "пост «{title}» ({id}) вышел с видимым тегом {tag} (пост канала {post}): ссылки в нём не кликаются — поправь правкой tgedit_edit или сообщи Тёме",
  note_stuck:
    "Пост «{title}» (id {id}) согласован {decided_at}, но в канале его нет: снимок канала {fetched_at} (инструмент telegram).\nЮзербот его не опубликовал — проверить юзербота на NAS (лог userbot, строки poster). Статус в post_drafts — stuck.",
  note_stuck_removed:
    "Пост «{title}» (id {id}) не вышел: Тёма убрал его из «Отложенных» в Telegram (замечено {edited_at}), а сайт и юзербот такой пост не возвращают. В снимке канала {fetched_at} его нет.\nЭто не сбой юзербота. Статус в post_drafts — stuck: сними пост командой post_revoke; нужен снова — собери новый (post_own).",
  note_stuck_edited:
    "Пост «{title}» (id {id}) Тёма правил в Telegram (замечено {edited_at}); его время выхода — {hour}, но в снимке канала {fetched_at} рядом с этим временем постов нет (инструмент telegram).\nСайт и юзербот такой пост не трогают: посмотри «Отложенные» канала и сам канал. Статус в post_drafts — stuck.",
  note_revoked_left:
    "«Да» по посту «{title}» (id {id}) отозвано ({by}): {reason}.\nОн стоял согласованным с {decided_at}; теперь статус no, из /post-approvals.json ушёл.\nВнимание: пост правлен Тёмой в Telegram, поэтому его сообщение осталось в «Отложенных» канала и выйдет в своё время — юзербот руку Тёмы не удаляет. Убрать сообщение может только Тёма руками в Telegram; поставишь пост заново — в «Отложенных» будет дубль, пока Тёма не уберёт прежнее.",
  note_revoked:
    "«Да» по посту «{title}» (id {id}) отозвано ({by}): {reason}.\nОн стоял согласованным с {decided_at}; теперь статус no, из /post-approvals.json ушёл — юзербот его не опубликует.",
};
