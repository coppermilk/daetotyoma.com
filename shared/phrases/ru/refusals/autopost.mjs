// Отказы автопостинга (workers/social/src/autopost.mjs: очередь, копия с Google Диска, подхват папки): код → фраза.
// Только фразы — см. ../../refusals.mjs.
export default {
  file_id_required: "Нужен id файла Google Диска (file_id) — его даёт выбор файла на странице «Автопостинг»",
  access_token_required:
    "Нужен токен доступа Google с правом drive.file (access_token): его даёт выбор файла в админке",
  networks_unknown: "Неизвестные сети: {bad}; можно: {allowed}",
  networks_required: "Выберите хотя бы одну сеть",
  at_required: "Нужно время публикации (at) — дата и время, например 2026-12-04T17:00:00+01:00",
  at_past: "Время публикации уже прошло",
  at_too_far: "Время публикации — не дальше года вперёд",
  file_meta_missing: "Google Диск не отдал сведения о файле",
  not_video: "Это не видео ({mime})",
  not_video_type_unknown: "Это не видео (тип неизвестен)",
  file_size_missing: "У файла нет размера: это ярлык или документ Google, а не загруженное видео",
  file_too_big: "Файл больше {gb} ГБ",
  folder_invalid: "Нужна ссылка на папку Google Диска (drive.google.com/drive/folders/…) или её id",
  copy_timed_out: "Копия не закончилась за {minutes} минут: запуск оборвался. Файл подхватится следующей проверкой",
  queue_full: "В очереди уже {max} роликов — отмените лишние",
  drive_api_disabled:
    "Google Drive API выключен в проекте Google Cloud: его включает Тёма в консоли проекта приложения входа",
  drive_read_denied: "У входа нет права читать Диск: войдите в Google заново и оставьте галочку Диска",
  google_token_rejected: "Google не принял токен входа (401): войдите в Google заново",
  file_not_shared: "Файл не открыт аккаунту Google, которым вошёл воркер",
  folder_not_shared: "Папка не открыта аккаунту Google, которым вошёл воркер: проверьте ссылку и доступ",
  drive_answered: "Google Диск ответил {status}",
  drive_answered_reason: "Google Диск ответил {status} ({reason})",
  drive_answered_message: "Google Диск ответил {status}: {message}",
  drive_answered_reason_message: "Google Диск ответил {status} ({reason}): {message}",
  drive_list_missing: "Google Диск не отдал список файлов",
  file_not_found:
    "Файл не найден: выберите его ещё раз через «Выбрать на Диске» (право drive.file видит только выбранные файлы)",
  google_token_expired: "Токен Google истёк — выберите файл ещё раз",
  download_failed: "Скачать с Диска не вышло: {status}",
  folder_not_set: "Папка Google Диска не задана — укажите её в настройках подхвата",
  storage_missing: "У воркера social нет хранилища R2 (привязка AUTOPOST)",
  google_not_connected: "Google не подключён: войдите через /login/youtube?drive=1",
  drive_scope_missing:
    "У входа Google нет права читать Диск: войдите через /login/youtube?drive=1 и оставьте галочку Диска",
  copy_failed: "Копия не удалась: {message}",
  copy_failed_no_reason: "Копия не удалась",
  json_content_type_required: "Нужно тело JSON (Content-Type: application/json)",
  json_body_required: "Нужно тело JSON",
  storage_not_set_up:
    "У воркера social нет хранилища R2 (привязка AUTOPOST): PR этапа 1 ещё не слит или бакет не создан — docs/DEPLOY.md",
  not_found: "Нет такой записи в очереди",
  already_published: "Ролик уже вышел: посты удаляются в самих сетях",
  publishing_now: "Ролик публикуется прямо сейчас — дождитесь итога",
  // the line about the Drive right on the page of a Google login with ?drive=1 (driveLine)
  drive_right_granted: "Право на Диск: есть.",
  drive_right_missing:
    "Право на Диск: нет (галочку не поставили): войдите ещё раз по /login/youtube?drive=1 и оставьте галочку Диска.",
};
