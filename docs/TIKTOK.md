# TikTok → «Скетчи», автоматически

Тёма один раз нажимает «Разрешить» на сайте. Дальше Netlify каждое утро сам продлевает доступ, забирает свежие ролики
и цифры, пересобирает сайт; подборки на «Скетчах» собираются по правилам из `tiktok-rules.json`, обложки сжимаются в webp.
Локальных скриптов и копирования токенов нет. Набор файлов прислан Тёмой (tiktok-kit) и проверен перед коммитом,
см. `docs/SECURITY.md`.

## Что уже настроено на стороне TikTok (по словам из набора)

- TikTok for Developers: приложение **Tyoma Website**, песочница **site-build**, тестовый пользователь `da_eto_tyoma`,
  права `user.info.basic`, `user.info.stats`, `video.list`, редирект `https://daetotyoma.com/.netlify/functions/tiktok-callback`.
- Домен подтверждён TXT-записью в DNS (Hostinger), её не удалять.
- Client key публичный (он виден в ссылке входа) и записан в `netlify/lib/tiktok.mjs`; при смене приложения
  переопределяется переменной `TIKTOK_CLIENT_KEY`.

## Файлы

```
netlify/lib/tiktok.mjs                — общий код: токены, TikTok API, Netlify Blobs
netlify/functions/tiktok-login.mjs    — ссылка «войти через TikTok»
netlify/functions/tiktok-callback.mjs — принимает «Разрешить», сохраняет доступ, забирает ролики, запускает сборку
netlify/functions/tiktok-daily.mjs    — каждое утро 03:00 UTC: продлить токен, забрать ролики, пересобрать сайт
netlify/plugins/tiktok/               — плагин сборки: src/data/tiktok.json + webp-обложки в public/images/tiktok/
tiktok-rules.json                     — правила подборок (теги, сортировка, сколько показать)
src/lib/tiktok.ts                     — чтение tiktok.json на странице «Скетчи», ручной список data/videos.json как запасной
```

`src/data/tiktok.json` и `public/images/tiktok/` в `.gitignore`: их каждый раз пишет плагин на Netlify.
Локально файла нет, и «Скетчи» собираются из ручного списка `data/videos.json` — как и раньше.

## Переменные в Netlify

Site configuration → Environment variables, с галочкой «Contains secret values», область **Functions**
(сборке они не нужны: плагин читает только Blobs):

| Переменная | Где взять |
| --- | --- |
| `TIKTOK_CLIENT_KEY` | developers.tiktok.com → Tyoma Website → Sandbox → site-build → Credentials → Client key |
| `TIKTOK_CLIENT_SECRET` | там же, Client secret (значок глаза) — **с того же экрана, что и ключ** |
| `BUILD_HOOK_URL` | Site configuration → Build & deploy → Build hooks → создать хук, например `daily-refresh`, ветка `main` |

Ключ и секрет у Sandbox и Production разные; пара из разных окружений даёт ошибку `invalid_client` при входе.
Без `TIKTOK_CLIENT_KEY` берётся ключ, записанный в `netlify/lib/tiktok.mjs`. **После смены переменных нужен новый
деплой** (Deploys → Trigger deploy → Deploy site): функции получают переменные при деплое.

Netlify Blobs включать отдельно не нужно: хранилище `tiktok` создастся при первой записи.

## Запуск

1. Задеплоить `main` с этими файлами, дождаться окончания сборки.
2. Тёма открывает **https://daetotyoma.com/.netlify/functions/tiktok-login**, входит в TikTok, жмёт «Разрешить».
   Страница ответит «Готово, роликов: N» и запустит пересборку; через пару минут на «Скетчах» подборки из TikTok.
3. Проверить логи функции `tiktok-callback` и первой сборки: строка `[tiktok] роликов …, подборки: top=10`.

Если Тёма когда-нибудь отзовёт доступ в TikTok (Settings → Security → Manage app permissions) или сайт простоит
без сборок полгода — просто открыть ту же ссылку ещё раз.

## Как это устроено

- TikTok выдаёт access-токен на 24 часа и refresh-токен, который **меняется при каждом продлении** (старый сразу
  недействителен). Поэтому токены живут в Netlify Blobs (store `tiktok`, ключи `tokens`, `owner`, `feed`, `status`),
  куда их пишут функции, а не в переменных окружения.
- Сайт привязывается к первому аккаунту, нажавшему «Разрешить» (ключ `owner`); чужой вход отклоняется. Пока приложение
  в песочнице, войти вообще может только тестовый пользователь `da_eto_tyoma`. Сменить аккаунт: удалить ключ `owner`
  в Netlify → Blobs → tiktok.
- Плагин сборки читает ленту `feed`; если она старше суток, а access-токен ещё жив — берёт ролики напрямую.
  Обложки качает только для роликов из подборок (не для всей ленты), хранит в кэше сборки месяц.
- Если TikTok не ответил, сборка не падает: остаются прошлые данные, а без них — ручной список. Итог последней
  синхронизации — ключ `status` в Blobs и логи функции `tiktok-daily`.
- Ежедневная пересборка тратит минуты сборки Netlify (1–2 в день).

## Подборки (`tiktok-rules.json`)

Сейчас одна подборка `top`: все ролики аккаунта по просмотрам, на странице первые 10 (`limit`). Страница ждёт именно
id `top`; в подписи раздела показывается общее число роликов в ленте.

Если захочется подборок по темам: ролик попадает в подборку, если в описании есть хотя бы один тег из `any`, все теги
из `all` и ни одного из `none`; регистр и ё/е не важны. Подборка без `any` и `all` — все ролики минус `none`.
`sort`: `views` | `likes` | `date`. Теги у Тёмы в подписях такие: `#снейп #гарриПоттер #скетч #комедия`, `#дамблдор`,
`#сумерки`, `#пила` … Под новые подборки нужно добавить разделы на странице `src/pages/content.astro`.

Обложки, которые плагин кладёт в `public/images/tiktok/`, на странице сейчас не используются (плеер TikTok показывает
свой кадр); они остаются в `tiktok.json` на будущее.

## Данные для страниц

`src/data/tiktok.json`:

```json
{
  "fetched_at": "2026-11-19T03:00:12Z",
  "user": { "name": "…", "followers": 0, "likes": 0, "videos": 0 },
  "totals": { "views": 0, "likes": 0 },
  "collections": [ { "id": "snape", "title": "Снейп", "total": 31, "videos": [ … ] } ],
  "videos": [
    { "id": "7…", "title": "…", "description": "…", "hashtags": ["#снейп"],
      "views": 0, "likes": 0, "comments": 0, "shares": 0, "created_at": "…", "duration": 59,
      "url": "https://www.tiktok.com/@…/video/…", "embed": "…", "cover": "/images/tiktok/7….webp",
      "cover_width": 760, "cover_height": 1351 }
  ]
}
```

Цифры аккаунта (`user`, `totals`) на страницах пока не используются: главная и «Коллаборации» берут их из
`data/audience.json`.

## Позже: выход из песочницы

Для одного аккаунта Тёмы песочницы достаточно. Для production TikTok попросит демо-видео и описание использования
Display API; абзац про него уже есть в политике конфиденциальности (`/privacy/`).

## Переезд на Cloudflare Pages (MIGRATION-CLOUDFLARE.md от Тёмы)

На Cloudflare Pages нет функций и Blobs из `netlify/`, поэтому токены и лента живут в отдельном воркере
**tiktok.daetotyoma.com**: вход через TikTok — `https://tiktok.daetotyoma.com/login`, лента — `/feed.json`
(тот же формат, что ключ `feed` в Blobs). Сборка берёт ролики шагом `prebuild` (`scripts/fetch-tiktok.mjs`,
запускается сам перед `astro build`): скачивает ленту у воркера, собирает подборки по `tiktok-rules.json` через
`buildData` из `netlify/plugins/tiktok/lib.js` и пишет `src/data/tiktok.json` и обложки; если воркер недоступен,
остаются прошлые данные (или ручной список), сборка не падает. Адрес воркера можно подменить переменной
`TIKTOK_FEED_URL`. Заголовки и редиректы для Cloudflare — те же `public/_headers` и `public/_redirects`.
Папка `netlify/` и `netlify.toml` остаются до переключения домена.
