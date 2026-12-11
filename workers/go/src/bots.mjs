// Кто робот: одно правило для переходов по коротким ссылкам (index.mjs) и событий маячка (behavior.mjs).
// Тест — tests/bots.test.mjs; описание поля `bot` — README воркера, раздел «Что записывается о переходе».
//
// 1. По User-Agent: роботы предпросмотра, поисковики, инструменты командной строки и библиотеки.
// 2. По заголовку Accept-Language: настоящий браузер (и встроенные браузеры TikTok, Instagram, Telegram) шлёт его всегда,
//    сканеры и загрузчики ссылок, которые подделывают User-Agent под Chrome с серверов хостингов, — почти никогда.
//    20.11.2026 из 404 «переходов людей» за сутки у 208 не было языка; все — с адресов дата-центров и без referrer.
export const BOT_RE =
  /bot\b|bot\/|crawler|spider|preview|facebookexternalhit|facebookcatalog|telegrambot|whatsapp|twitterbot|discordbot|slackbot|skypeuripreview|bytespider|yandexbot|googlebot|adsbot|bingbot|duckduckbot|applebot|curl\/|wget\/|python|java\/|okhttp|node-fetch|go-http-client|headlesschrome|lighthouse|pingdom|uptimerobot/i;

/** Языки из Accept-Language по порядку, без весов: "ru-RU,ru;q=0.9,en;q=0.8" → ["ru-RU", "ru", "en"]. */
export const acceptLanguages = (header) =>
  String(header || "")
    .split(",")
    .map((x) => x.split(";")[0].trim())
    .filter(Boolean);

/** 1 — робот, 0 — человек. ua — User-Agent, acceptLanguage — заголовок Accept-Language (пустой или отсутствующий = робот). */
export const botOf = (ua, acceptLanguage) =>
  BOT_RE.test(String(ua || "")) || acceptLanguages(acceptLanguage).length === 0 ? 1 : 0;
