// Отказы документов команды на Google Диске (workers/social/src/docs.mjs): код → фраза.
// Только фразы — см. ../../refusals.mjs.
export default {
  json_body_required: "Нужно тело запроса — JSON-объект",
  google_not_connected: "Google не подключён: войдите через /admin/settings/connections/login/drive",
  drive_scope_missing:
    "У входа Google нет права на Диск: войдите через /admin/settings/connections/login/drive и оставьте галочку Диска",
  write_scope_missing:
    "У входа Google нет права записи на Диск (drive.file): войдите заново через /admin/settings/connections/login/drive и оставьте галочку Диска",
  // the line of the /login/drive page (docsLine)
  login_granted: "Право на Диск: есть, запись: есть.",
  login_missing:
    "Право на Диск: нет (галочку не поставили): войдите ещё раз по /admin/settings/connections/login/drive и оставьте галочку Диска.",
  note_id_required: "Нужен номер заметки доски (note_id), к которой относится документ",
  name_required: "Нужно имя документа (name)",
  content_required: "Нужен ровно один из двух: text (строка) или content_base64",
  content_not_text: "Содержимое не читается как текст UTF-8",
  doc_id_invalid: "Это не id документа Диска (doc_id)",
  not_registered: "Этого документа нет среди документов команды: читать можно только то, что записал doc_put",
  folder_missing: "Папка «Документы команды» ещё не создана: она появится при первой записи (doc_put)",
  not_found: "Документ не найден в папке «Документы команды» (удалён или перенесён)",
  type_unsupported: "Этот тип файла читать нельзя ({mime}): только документы Google, таблицы Google, md, txt и csv",
  folder_invalid: "Папка — это id роли: буквы, цифры, «_» и «-»",
  not_in_folder: "Документ лежит в чужой папке: править можно только файл своей папки",
  allow_invalid: "Список папок для чтения неверен",
  read_not_connected:
    "Google не подключён для чтения Диска: войдите через /admin/settings/connections/login/youtube?drive=1",
  read_scope_missing:
    "У входа YouTube нет права читать Диск (drive.readonly): войдите заново через /admin/settings/connections/login/youtube?drive=1 и оставьте галочку Диска",
  query_required: "Нужен запрос (query)",
  too_big: "Документ больше {mb} МБ",
  brief_role_invalid: "Бриф — у роли: нужен id роли (role)",
  brief_too_big: "Текст брифа больше {kb} КБ",
  skill_name_invalid: "Имя скилла — строчные латинские буквы, цифры и дефис, до 64 знаков",
  skill_too_big: "Текст скилла больше {kb} КБ",
  text_name_invalid: "Имя текста команды — строчные латинские буквы, цифры и дефис, до 64 знаков",
  text_too_big: "Текст команды больше {kb} КБ",
  google_token_rejected: "Google не принял токен входа (401): войдите в Google заново",
  drive_answered: "Google Диск ответил {status}",
};
