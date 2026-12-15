// Who is a robot: one rule for short-link clicks (index.mjs) and beacon events (behavior.mjs).
// Test — tests/bots.test.mjs; the `bot` field is described in the worker README, section «Что записывается о переходе».
//
// 1. By User-Agent: preview robots, search engines, command-line tools and libraries.
// 2. By the Accept-Language header: a real browser (and the in-app browsers of TikTok, Instagram, Telegram) always sends it,
//    scanners and link fetchers that fake a Chrome User-Agent from hosting servers almost never do.
//    In one day's sample, 208 of 404 "human clicks" had no language; all from data-centre addresses and without a referrer.
export const BOT_RE =
  /bot\b|bot\/|crawler|spider|preview|facebookexternalhit|facebookcatalog|telegrambot|whatsapp|twitterbot|discordbot|slackbot|skypeuripreview|bytespider|yandexbot|googlebot|adsbot|bingbot|duckduckbot|applebot|curl\/|wget\/|python|java\/|okhttp|node-fetch|go-http-client|headlesschrome|lighthouse|pingdom|uptimerobot/i;

/** Languages from Accept-Language in order, without weights: "de-AT,de;q=0.9,en;q=0.8" → ["de-AT", "de", "en"]. */
export const acceptLanguages = (header) =>
  String(header || "")
    .split(",")
    .map((x) => x.split(";")[0].trim())
    .filter(Boolean);

/** 1 — robot, 0 — person. ua — User-Agent, acceptLanguage — the Accept-Language header (empty or missing = robot). */
export const botOf = (ua, acceptLanguage) =>
  BOT_RE.test(String(ua || "")) || acceptLanguages(acceptLanguage).length === 0 ? 1 : 0;
