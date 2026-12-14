// The status of a sync of the traffic archive (workers/go/src/traffic.mjs): code → phrase. Phrases only — see
// ../../refusals.mjs. A source that gave nothing: the network (zone), Web Analytics (rum) or both; "silent" — it failed
// without words. The last two are warnings (the field `warning` of the status).
export default {
  not_configured: "Не настроено: нужны CF_API_TOKEN, CF_ACCOUNT_ID, CF_ZONE_ID (и CF_SITE_TAG для Web Analytics)",
  zone_failed: "сеть: {message}",
  zone_failed_silent: "сеть: ошибка",
  rum_failed: "Web Analytics: {message}",
  rum_failed_silent: "Web Analytics: ошибка",
  both_failed: "сеть: {zone}; Web Analytics: {rum}",
  both_failed_zone_silent: "сеть: ошибка; Web Analytics: {rum}",
  both_failed_rum_silent: "сеть: {zone}; Web Analytics: ошибка",
  both_failed_silent: "сеть: ошибка; Web Analytics: ошибка",
  rum_skipped: "Web Analytics пропущен: у воркера нет CF_SITE_TAG",
  rum_empty:
    "Web Analytics не отдал ни одного дня при живой сети: проверьте CF_SITE_TAG (site tag сайта, не токен маячка) и право Account Analytics Read у CF_API_TOKEN",
};
