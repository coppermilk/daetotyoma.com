// Refusals of the shortener's own API (workers/go/src/index.mjs): code → phrase. Phrases only — see ../../refusals.mjs.
// link_* are the `why` of a link the hourly check found broken. The phrase of `unavailable` must not hold "D1", "limit" or
// "exceeded": the admin would take such an answer for a limit of Cloudflare (platformLimit in functions/_lib/html.mjs).
export default {
  go_host_address:
    "Адрес на служебном хосте go. не заводим: короткая ссылка не начинается с go. — укажите адрес, куда она ведёт (ролик, страница, профиль), а не адрес сокращателя",
  url_invalid: "Нужен адрес вида https://…",
  slug_invalid: "Имя — латиница, цифры и дефис, до 40 знаков (api и _admin заняты)",
  not_configured: "Воркер не настроен: нет пароля для входа (где он задаётся — в README воркера)",
  links_body_required: 'Нужен JSON {"links": [{slug, url, note?, source?, created_at?}]}',
  link_body_required: 'Нужен JSON: {"url": "https://…", "slug"?: "имя", "note"?: "заметка", "reuse"?: false}',
  unavailable: "Временный сбой воркера: повторите через несколько секунд, причина записана в Workers Logs воркера.",
  link_unparsable: "адрес не разбирается",
  link_wrong_video: "адрес ведёт не на свой ролик",
  link_wrong_name: "имя выведено не из этого ролика",
  // the `warning` of /api/behavior and /api/stats when the worker has no VISITOR_SALT
  salt_missing:
    "Секрет VISITOR_SALT не задан: коды людей не считаются (переходы и события пишутся без них, доска не принимает заметки). Задайте длинную случайную строку в настройках воркера.",
};
