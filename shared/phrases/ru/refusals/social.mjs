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
};
