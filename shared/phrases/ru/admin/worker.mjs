// Why a worker did not answer as it should (workerProblem in functions/_lib/html.mjs): the names of the two workers, one
// phrase per reason, and the tail that tells what answered instead of JSON. {menu} is the Cloudflare dashboard's section
// as Cloudflare writes it (CF_MENU).
export default {
  goName: "Сокращатель go.daetotyoma.com (воркер daetotyoma-go)",
  socialName: "Воркер фидов social.daetotyoma.com (daetotyoma-social)",
  auth: "{worker} не принял пароль сайта: секрет DASHBOARD_PASSWORD у этого воркера не задан или отличается от пароля проекта Pages. Cloudflare → {menu} → воркер → Settings → Variables and Secrets → DASHBOARD_PASSWORD (Secret) — то же значение, что у сайта; затем Deploy.",
  locked:
    "{worker} временно не пускает этот адрес после неверных попыток входа (обычно это и есть несовпавший пароль DASHBOARD_PASSWORD). Исправьте секрет и подождите час.",
  rateLimited:
    "{worker}: ответило правило Rate limiting Cloudflare (код 1015), это не пароль — повтор через {seconds} с; пароль и секреты не трогать.",
  rateLimitedSoon:
    "{worker}: ответило правило Rate limiting Cloudflare (код 1015), это не пароль — повтор через несколько секунд; пароль и секреты не трогать.",
  platformLimit:
    "{worker}: упёрлись в лимит Cloudflare (запросы или чтение D1), это не пароль — ответ {status}. Лимит сбрасывается в 00:00 UTC; пароль и секреты не трогать.",
  platformLimitError:
    "{worker}: упёрлись в лимит Cloudflare (запросы или чтение D1), это не пароль — ответ {status}: {error}. Лимит сбрасывается в 00:00 UTC; пароль и секреты не трогать.",
  crashed:
    "{worker} упал с ошибкой {status}: обычно это сбой базы D1, в том числе исчерпанный лимит чтения, — это не пароль. Журнал — Cloudflare → {menu} → воркер → Logs.",
  notConfigured: "не настроен",
  stale: "{worker} отвечает, но такого пути у него нет: развёрнут старый код, нужен деплой из ветки main.",
  unreachableStatus: "{worker} не ответил ({status}).",
  unreachable:
    "{worker} не ответил ({error}): воркер не развёрнут или к нему не подключён домен, см. README рядом с его кодом.",
  offline: "нет связи",
  rawNotJson: "не JSON",
  rawEmpty: "тело пустое",
  rawRetryAfter: "retry-after: {seconds} с",
  rawCode: "код {code}",
};
