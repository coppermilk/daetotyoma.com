// Отказы воркера social (workers/social/src/index.mjs и lib.mjs): входы и токены сетей, синхронизация фидов, субтитры YouTube,
// Telegram, страница Facebook для публикации, пересборка, кнопка «Обновить», начало входа, статус.
// Только фразы — см. ../../refusals.mjs. {message} — слова самой сети.
export default {
  tiktok_invalid_client:
    "{message} Проверьте, что ключ и секрет приложения TikTok в настройках воркера из одного окружения (Sandbox или Production).",
  tiktok_token_expired: "Токен TikTok истёк: откройте /login/tiktok ещё раз",
  instagram_token_expired: "Токен Instagram истёк: откройте /login/instagram ещё раз",
  pinterest_token_expired: "Токен Pinterest истёк: откройте /login/pinterest ещё раз",
  google_no_refresh_token: "Google не выдал постоянный доступ (refresh-токен): откройте /login/youtube ещё раз",
  youtube_no_channel:
    "У этого аккаунта Google нет канала YouTube: при входе выберите аккаунт или бренд-аккаунт канала Тёмы",
  youtube_access_revoked: "Доступ к YouTube отозван или истёк: откройте /login/youtube ещё раз",
  youtube_channel_not_found: "Канал YouTube не найден",
  youtube_not_connected: "YouTube не подключён: откройте /login/youtube",
  captions_scope_missing:
    "Нет права на субтитры (youtube.force-ssl): откройте /login/youtube?comments=1 и разрешите доступ",
  captions_download_closed: "captions.download 403 (дорожка закрыта для скачивания)",
  telegram_channel_missing: "В data/links.json не задан адрес канала Telegram (поле telegram)",
  telegram_answered: "t.me ответил {status}",
  not_connected: "Не подключено: откройте /login/{platform}",
  telegram_not_synced: "Ещё не синхронизировано (ночью или кнопкой «Обновить»)",
  insights_none: "insights: просмотров нет ни у одного из {asked} роликов",
  insights_none_errors: "insights: просмотров нет ни у одного из {asked} роликов — {errors}",
  preview_no_post: "просмотр: всё включено, здесь не публикуем",
  facebook_page_scope_missing:
    "У входа Meta нет права публиковать на странице Facebook ({scope}): добавьте права страницы в конфигурацию входа и войдите через /login/instagram, отметив страницу",
  facebook_page_token_missing:
    "Meta не выдала токен страницы Facebook: войдите через /login/instagram и отметьте страницу",
  deploy_hook_answered: "deploy hook ответил {status}",
  refresh_locked: "слишком много неверных попыток входа с этого адреса, час отказа",
  refresh_password_rejected: "пароль сайта не принят (DASHBOARD_PASSWORD воркера и проекта Pages должны совпадать)",
  threads_not_configured: "В воркере нет ключей приложения Threads",
  no_login_network: "Нет такой сети со входом",

  // the pages the worker renders itself: a login's result (title, text with markup; {message} and {username} come escaped),
  // the answer of a closed address without the password
  page_to_site: "На сайт",
  password_needed: "Нужен пароль",
  password_not_set: "Задайте секрет DASHBOARD_PASSWORD в настройках воркера",
  access_denied_title: "Доступ не выдан",
  access_denied: 'Сервис ответил: {message}. Можно попробовать ещё раз: <a href="{login}">войти снова</a>.',
  link_stale_title: "Ссылка устарела",
  link_stale: 'Начните заново: <a href="{login}">войти снова</a>.',
  login_failed_title: "Не получилось",
  other_account_title: "Это другой аккаунт",
  other_account: "Сайт уже подключён к аккаунту Тёмы. Как сменить аккаунт — в README воркера.",
  connected_title: "Готово ✅",
  threads_connected: "Threads подключён: @{username}. Ролики из очереди автопостинга будут выходить и туда.",
  threads_connected_anonymous: "Threads подключён. Ролики из очереди автопостинга будут выходить и туда.",
  scope_missing_title: "Не хватает разрешения",
  scope_missing:
    'Сервис не выдал доступ к списку публикаций. <a href="{login}">Войдите ещё раз</a> и оставьте все галочки.',
  feed_missing_title: "Подключено, но фид не получена",
  feed_missing: "{reason}. Токен сохранён, попробуем снова ночью.",
  // the text of a network's login result: these two sentences, the line about the Drive right between them when it was asked
  connected_items: "{network} подключён, элементов в фиде: {items}.",
  connected_rebuild: "Сайт пересоберётся сам, если настроен deploy hook; дальше фид обновляется каждое утро.",
  login_off_title: "Вход не настроен",
  login_off:
    "У сайта нет привязки к этому воркеру, а пароль здесь выключен: вход начать некому. Порядок включения — в docs/DEPLOY.md (раздел о границах доверия).",
  threads_off_title: "Threads не настроен",
  threads_off: "В воркере нет ключей приложения Threads: их список — в docs/SECRETS.md, раздел воркера social.",
  // an Instagram login that found no account: {details} — what the token holds (token_diag…) and what the attempts answered
  instagram_account_not_found:
    "Не нашёл аккаунт Instagram в выданном доступе ({details}). Войдите ещё раз и отметьте аккаунт Instagram; он должен быть в бизнес-портфолио приложения",
  instagram_account_not_chosen:
    "Не нашёл аккаунт Instagram в выданном доступе (аккаунт не выбран). Войдите ещё раз и отметьте аккаунт Instagram; он должен быть в бизнес-портфолио приложения",
  token_diag: "токен {type}, права: {scopes}, активы: {assets}",
  token_diag_no_scopes: "токен {type}, права: нет, активы: {assets}",
  token_diag_no_assets: "токен {type}, права: {scopes}, активы: нет",
  token_diag_empty: "токен {type}, права: нет, активы: нет",

  // errors of a feed (feed.insights.errors of Instagram, feed.analytics.errors of Pinterest): a list; equal ones are counted
  // (…_times). {message} — the network's words; {path} — the address asked
  insights_batch_failed: "пакет {batch}: {message}",
  insights_unnamed: "{status} ошибка insights",
  insights_unnamed_times: "{status} ошибка insights ×{times}",
  pin_analytics_empty: "{path}: 200 без чисел: пустой ответ",
  pin_analytics_empty_times: "{path}: 200 без чисел: пустой ответ ×{times}",
  pin_analytics_keys: "{path}: 200 без чисел: ключи ответа {keys}",
  pin_analytics_keys_times: "{path}: 200 без чисел: ключи ответа {keys} ×{times}",
  pin_analytics_shape: "{path}: 200 без чисел: summary {summary}, lifetime {lifetime}, дней {days}",
  pin_analytics_shape_times: "{path}: 200 без чисел: summary {summary}, lifetime {lifetime}, дней {days} ×{times}",
  pin_analytics_shape_statuses:
    "{path}: 200 без чисел: summary {summary}, lifetime {lifetime}, дней {days} ({statuses})",
  pin_analytics_shape_statuses_times:
    "{path}: 200 без чисел: summary {summary}, lifetime {lifetime}, дней {days} ({statuses}) ×{times}",

  // the `warning` of a network's status; {errors} — the errors of the feed joined by "; "
  insights_some: "insights: просмотры есть у {got} из {asked} роликов",
  insights_some_errors: "insights: просмотры есть у {got} из {asked} роликов — {errors}",
  insights_errors: "insights: {errors}",
  pins_no_numbers: "аналитика пинов: ни у одного из {asked} нет цифр",
  pins_no_numbers_errors: "аналитика пинов: ни у одного из {asked} нет цифр — {errors}",
  account_insights_failed: "инсайты аккаунта: {errors}",
  token_scopes: "права токена: {scopes}",
  token_scopes_no_insights: "права токена: {scopes} — нет права на insights, нужен вход заново: /login/instagram",
  token_scopes_none: "права токена: нет — нет права на insights, нужен вход заново: /login/instagram",

  // the journal of syncs: the `note` of an event, and the lines the worker puts together from several reasons ({reason},
  // {errors} — their phrases)
  fresh_found: "новые: {found}",
  fresh_events_undelivered: "событие «ролик вышел» не дошло до go, повторю в следующем запуске: {errors}",
  events_tick_failed: "контроль событий: {reason}",
  autocomment_failed: "{network} автокомментарий: {reason}",
  drive_queued: "с Диска в очередь: {files}",
  published: "вышло: {posts}",

  // the button «Обновить»: the answer while the same networks synced less than a minute ago, and the parts of its message
  refresh_busy: "Обновление уже запускали меньше минуты назад ({at}) — подождите; итог будет в журнале.",
  refresh_synced: "{network}: ок ({items})",
  refresh_synced_warning: "{network}: ок ({items}) — {warning}",
  refresh_deploying: "Сайт пересобирается.",
  refresh_not_started: "Пересборка не запущена: ни одна сеть не обновилась.",
  refresh_no_hook: "Пересборка не настроена: нет секрета DEPLOY_HOOK_URL.",
};
