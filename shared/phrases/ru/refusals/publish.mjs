// Отказы публикации роликов очереди в сети (workers/social/src/publish.mjs): код → фраза. Только фразы — см. ../../refusals.mjs.
// {network} — название сети как есть (YouTube, Instagram, Facebook, Threads, Pinterest); {message} и {reason} — слова самой сети.
export default {
  // шаг сети не прошёл: сеть сказала почему (…_failed) или пришёл один статус ответа (…_status)
  upload_start_failed: "{network}, начало загрузки: {message}",
  upload_start_status: "{network}, начало загрузки: ответ {status}",
  upload_failed: "{network}, загрузка: {message}",
  upload_status: "{network}, загрузка: ответ {status}",
  container_failed: "{network}, контейнер: {message}",
  container_status: "{network}, контейнер: ответ {status}",
  processing_step_failed: "{network}, обработка: {message}",
  processing_step_status: "{network}, обработка: ответ {status}",
  publication_failed: "{network}, публикация: {message}",
  publication_status: "{network}, публикация: ответ {status}",
  link_failed: "{network}, ссылка: {message}",
  link_status: "{network}, ссылка: ответ {status}",
  boards_failed: "{network}, доски: {message}",
  boards_status: "{network}, доски: ответ {status}",
  pin_failed: "{network}, пин: {message}",
  pin_status: "{network}, пин: ответ {status}",
  too_long: "Ролик длиннее {limit} секунд ({seconds} с): {network} такой не берёт",
  file_gone: "Файл ролика пропал из хранилища",
  no_upload_url: "{network} не выдал адрес загрузки",
  no_container_id: "{network} не вернул id контейнера",
  no_post_id: "{network} не вернул id поста",
  processing_failed: "{network} не обработал ролик: {reason}",
  processing_failed_no_reason: "{network} не обработал ролик: причина не названа",
  youtube_not_connected: "YouTube не подключён: войдите через /login/youtube?upload=1",
  youtube_upload_scope_missing:
    "У входа YouTube нет права загружать видео: войдите через /login/youtube?upload=1 и оставьте все галочки",
  youtube_no_video_id: "YouTube не вернул id ролика",
  instagram_not_connected: "Instagram не подключён: войдите через /login/instagram",
  instagram_publish_scope_missing:
    "У входа Instagram нет права публикации (instagram_content_publish): добавьте его в конфигурацию входа Meta и войдите через /login/instagram",
  facebook_not_connected:
    "Facebook не подключён: добавьте права страницы в конфигурацию входа Meta и войдите через /login/instagram",
  threads_not_connected: "Threads не подключён: войдите через /login/threads",
  pinterest_not_connected: "Pinterest не подключён: войдите через /login/pinterest?publish=1",
  pinterest_write_scope_missing:
    "У входа Pinterest нет права создавать пины ({scope}): войдите через /login/pinterest?publish=1",
  pinterest_no_board: "На аккаунте Pinterest нет ни одной доски: создайте доску для роликов",
  pinterest_no_pin_id: "Pinterest не вернул id пина",
  no_network_supported: "Ни в одну из выбранных сетей сервис публиковать ещё не умеет",
  network_not_built: "публикация в эту сеть ещё не построена",
  daily_cap: "суточный предел сети ({cap}) — выйдет позже",
  held_before_publish: "создана до включения публикации, не публикуется",
};
