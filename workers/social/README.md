# Воркер social.daetotyoma.com

Cloudflare Worker, который подключает аккаунты Тёмы в TikTok, YouTube, Instagram и Pinterest, хранит токены в KV, каждую ночь
продлевает их и обновляет фиды, а публичный канал Telegram читает без входа. Сайт при сборке забирает фиды шагом
`scripts/fetch-feeds.mjs` (`docs/FEEDS.md`). Код — `src/index.mjs` и `src/lib.mjs`, без зависимостей; вход воркера — `src/main.mjs`.

| Адрес | Что делает |
| --- | --- |
| `/login/tiktok`, `/login/youtube`, `/login/instagram`, `/login/pinterest` (пароль) | вход через сеть (один раз, нажать «Разрешить»); без пароля админки вход не начинается. Когда пароль у воркера выключен (`API_PASSWORD=off` или секрета нет) — перенаправление на адрес входа в админке (`loginUrl` в `shared/connections.mjs`) |
| `/login/drive` (пароль) | вход Google для документов команды (№720): один scope `drive.file`, токен — KV `drive:tokens`; итог на странице — «Право на Диск: есть, запись: есть». Открывается так же, как другие входы: `/admin/settings/connections/login/drive` |
| `POST /login/start` (только внутренний вход) | начало входа для админки: `{ network, query }` → `{ location, state, max_age }` — адрес сети, куда отправить браузер, и состояние для куки; из интернета адреса нет (`404`). Флаги входа в `query` — только `comments`, `drive`, `upload`, `publish`; `network` — сети с лентой, `threads` и `drive` |
| `/login/threads` (пароль), `/callback/threads` | вход Threads — только для публикации из очереди автопостинга (`src/threads.mjs`): ленты у сети нет, в `/status` и «Подключениях» её строки нет; есть ли вход — поле `publish.access.threads` очереди; итог входа — в журнал (`platform: threads`) |
| `/callback/<сеть>` | возврат от сети; эти адреса регистрируются в приложениях |
| `/tiktok/feed.json`, `/youtube/feed.json`, `/instagram/feed.json`, `/pinterest/feed.json`, `/telegram/feed.json` | фиды для сборки (без токенов — «not connected»; Telegram без входа). Pinterest: профиль (`monthly_views` — показы за 30 дней), все доски и все пины по страницам `bookmark` (по 250, до 20 страниц на список) с `pin_metrics` (90 дней и `lifetime`), `pins/{id}/analytics` за 90 дней — 80 пинов за прогон (лимит API trial access Pinterest; на «exceeded your rate limit» прогон останавливается, `pinAnalyticsStop`) по очереди `pinAnalyticsQueue` (сначала без цифр, потом свежие, потом с самыми старыми цифрами; KV `pinterest:analytics`, `as_of` — день замера), у остальных — `pin_metrics` списка; итог в `analytics`: `asked`, `got`, `pins`, `pages`, `more`, `with_stats`, `from_analytics`, `from_list`, `with_lifetime`, `errors` (и 200 без цифр — с формой ответа) |
| `/status` | итог последней синхронизации по всем сетям (`ok`, `at`, `source`, `items`, `ms`, `warning`/`error`), последняя проверка свежих роликов (`fresh`), последнее обновление кнопкой (`refresh`: когда, какие сети, результаты, пересобран ли сайт; `results: null` — ещё идёт) у каждой сети со входом — `token`: только даты токена без самого токена (`expires_at`, `refresh_expires_at`, `relogin_by` — когда войти заново, `null` — срок неизвестен, как у YouTube; `never` — системный токен Instagram не истекает; `updated_at`), их читает «Фиды → Подключения» (`shared/connections.mjs`); и `metrics` — подписчики `n` и просмотры `v` каждого фида по формулам `shared/metrics.mjs` (те же, что на сайте) |
| `/log.json?days=7&platform=instagram&limit=100` | журнал синхронизаций (KV `sync:log`, кольцо на 300 событий): каждая синхронизация сети с итогом, временем, числом элементов, ошибкой или предупреждением; проверки свежих роликов, когда что-то нашлось или сломалось (`fresh`); пересборки сайта (`deploy`). Новые сверху; `days` до 90, `limit` до 300. Тот же доступ, что у `/status`; в админке сайта — «Фиды → Журнал» и команда `feeds_log` |
| `POST /refresh` (пароль) | синхронизировать сеть (`platform`) или все и запустить пересборку сайта через `DEPLOY_HOOK_URL`; ответ JSON |
| `/youtube/analytics.json` (пароль) | закрытая аналитика канала YouTube (для команд `audience`, `youtube_analytics`) |
| `/youtube/captions.json` | субтитры публичных роликов YouTube для сайта (`docs/SUBTITLES.md`): `{ fetched_at, status, items: { <id>: { track_id, kind: standard \| asr, language, updated, checked_at, vtt } } }`; доступ как у фидов |
| `/instagram/account.json` (пароль) | закрытые инсайты аккаунта Instagram: демография подписчиков, охват, клики по ссылке в био (для команд `growth`, `audience`, `site`, `instagram_account`) |
| `GET /autopost/queue.json`, `POST /autopost/add`, `POST /autopost/cancel` (пароль) | автопостинг, этап 1 (`src/autopost.mjs`): очередь (KV `autopost:queue`, до 200 записей: `id`, `status` copying · ready · publishing · published · error · cancelled, `at`, `networks`, `caption`, `captions` — своя подпись для сети `{ сеть: текст }`, `drive_id`, `name`, `size`, `key`, `error`), настройки выбора файла (`picker`: ключ `GOOGLE_PICKER_KEY`, клиент `YOUTUBE_CLIENT_ID`, номер проекта) и `storage` — есть ли R2. `add` — JSON `{ file_id, access_token, networks, at, caption, captions }` (сети — из справочника `shared/networks.mjs`; `captions` необязательно: только выбранным сетям, обрезается по пределу сети `caption_limit`): метаданные файла с Диска (только видео, до 1 ГБ), поток в R2 `AUTOPOST` (`autopost/<id>/<имя>`), токен не сохраняется; `cancel` — `{ id }`, файл из R2 удаляется; ролик, который публикуется или уже вышел, не снимается (409). Запись — только сервер-сервер или same-origin, тело JSON. Публикация — строкой ниже |
| `POST /autopost/check`, `POST /autopost/settings` (пароль) | автопостинг, подхват с Диска (№426, `src/autopost.mjs`, правило слотов — `shared/slots.mjs`). `settings` — JSON `{ folder, days, from, to, networks, publish }`: папка Google Диска ссылкой или id (пусто — подхват выключен), дни недели (0 — вс), окно слота по Вене, сети, `publish` — публиковать ли в сети (`true` · `false`; не передано — как было, по умолчанию выключено); хранится в KV `autopost:settings`; новая папка ставит точку отсчёта `since` — в очередь идут только файлы, появившиеся после неё. `check` — проверить папку сейчас; то же делает cron `0 * * * *` раз в час после проверки свежих роликов. Проверка: список видео папки новее `since` (до 100 самых новых) → файлы, которых нет в очереди и в памяти опроса (KV `autopost:drive`: `seen` — до 1000 id, `last` — итог `{ at, reason hourly \| manual, ok, found, added, error }`), не больше 5 за раз → запись очереди `source: drive`, `file_at` (когда файл появился на Диске), подпись — имя файла без расширения видео, сети — из настроек → копия в R2 как есть. Время таким записям ставит `planSlots`: один ролик на слот, новый файл — в ближайший; слот с роликом, поставленным вручную, и слот ролика, который вышел или выходит, заняты; пересчёт — после проверки, отмены и смены настроек. Доступ к Диску — вход Google воркера (тот же, что у YouTube) с правом `drive.readonly`: его даёт `/login/youtube?drive=1`; право `drive.file` выбора файла папку не читает. Отказ Drive (401/403/404) воркер читает по телу ответа Google и называет причину словами: Drive API выключен в проекте Google Cloud (`accessNotConfigured`, `SERVICE_DISABLED`) · у входа нет права (`insufficientPermissions`, `ACCESS_TOKEN_SCOPE_INSUFFICIENT`) · 401 · папка или файл не открыты аккаунту (404); прочее — код, причина и сообщение Google до 200 знаков без токенов; «войдите заново» — только для права и 401. Итог входа `?drive=1` пишет «Право на Диск: есть / нет» по scope из ответа Google. В `queue.json` — `schedule` (`days`, `from`, `to`, `tz`) и `drive` (`folder_id`, `since`, `networks`, `access`, `last`). В журнал (`platform: autopost`) проверка пишет, когда что-то пришло или сломалось по-новому |
| публикация в сети (cron `0 * * * *`), `GET /autopost/file/<id>/<ключ>` (без пароля) | автопостинг, этап 2 (№427, `src/publish.mjs`). Раз в час, после проверки Диска: записи `ready` и `publishing`, чьё время пришло, — в сети; работает только при `publish: true` в настройках (слияние кода само ничего не публикует). По каждой сети записи — `posts[сеть]`: `status` pending · processing · published · error · skipped, `tries`, `ref` (id ролика на стороне сети, пока она его обрабатывает), `url` поста, `error`. **YouTube** — одна загрузка (resumable): публично, категория Entertainment (id 24), заголовок — первая строка подписи до 100 знаков, описание — подпись; Shorts сеть определяет сама. Нужно право `youtube.upload` — вход `/login/youtube?upload=1`. **Instagram** — контейнер `media_type=REELS`, `share_to_feed=true`, без `trial_params` (обычный Reel в ленту) → ждём `status_code=FINISHED` → `media_publish` → `permalink`; право `instagram_content_publish`. **Facebook** — Reel страницы: `video_reels` start → файл по адресу (`file_url`) → finish `video_state=PUBLISHED` с подписью → ждём `publishing_phase`; права страницы `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` в той же конфигурации входа Meta, что у Instagram (отдельного входа Facebook нет: id страницы — из прав токена, токен страницы — у неё самой). **Threads** — видеопост аккаунта: контейнер `media_type=VIDEO` с `video_url` и подписью в `text` → ждём `status=FINISHED` → `threads_publish` → `permalink`; свой вход `/login/threads` (`src/threads.mjs`, права `threads_basic`, `threads_content_publish`). Пределы сетей — в справочнике `shared/networks.mjs`: `publish_daily` (постов в сутки) и `max_seconds` (Facebook — 90, Threads — 300: длиннее — ошибка в очереди словами; длину воркер читает из MP4/MOV сам, у другого формата её оценит сеть). Meta забирает файл сама: `/autopost/file/<id>/<ключ>` отдаёт его из R2 (с `Range`) по случайному ключу записи и только пока она публикуется. Обработку воркер ждёт до 6 минут (опрос раз в 15 с), дольше — доводит следующий запуск без новой загрузки. Ошибка — повтор следующим запуском, до 3 попыток; что повтором не лечится (нет права, ролик длиннее предела, 401/403) — ошибка сразу. Сбой во время ожидания ролик не перезапускает (иначе вышел бы дважды); заново — только если сеть его забраковала. Итог записи: `published` (все сети, в которые воркер умеет, вышли; остальные — `skipped`) или `error` с перечнем «сеть: причина», ссылки вышедших сетей остаются; файл из R2 после итога удаляется. Два запуска разом разводит замок в KV (`autopost:publishing`, 15 минут). В `queue.json` — `publish` (`enabled`, `networks`, `access` — есть ли у входа сети право публикации: из прав токена Google и из `scopes` статуса Instagram; у Threads — жив ли вход). В журнал (`platform: autopost`, `source: publish`) — что вышло со ссылками и что не вышло |
| `POST /docs/put`, `POST /docs/get`, `POST /docs/list` (пароль, только сервер-сервер или same-origin, тело JSON) | документы команды на Google Диске (№714, часть №701; `src/docs.mjs`; ходят реестр команд сайта и тесты). `put` — `{ name, text \| content_base64, note_id, doc_id? }`: создаёт файл в папке «Документы команды» (имя папки — `data/docs.json`; её id — KV `docs:folder`, папку воркер создаёт при первой записи) или, с `doc_id`, правит тот же файл (`files.update`, история версий остаётся в Диске); у имени без `.md`, `.txt`, `.csv` дописывается `.md`; содержимое — только текст UTF-8, до 10 МБ; `note_id` — номер заметки доски, пишется в `appProperties` файла. Ответ: `{ doc_id, name, mimeType, webViewLink, modifiedTime }` (`201` при создании). `get` — `{ doc_id }` → то же и `text` (документ Google — `files.export` в `text/plain`, таблица — в `text/csv`, md/txt/csv — `alt=media`; до 10 МБ). `list` — `{ limit }` (до 100, по умолчанию 50) → `{ files: [...] }`, новые сверху. Токен документов — отдельный вход `/login/drive` (KV `drive:tokens`: refresh, scope, expires_at; воркер продлевает его сам); токен YouTube (`youtube:tokens`) документы не читают и вход Диска его не трогает. `get` и `list` ограничены дважды: только файлы папки команды и только id, которые воркер записал сам (KV `docs:files`, до 500 последних); чужой id — отказ кодом `docs.not_registered`, без запроса в Диск. Доступ по ссылке (`permissions`) воркер не выдаёт никогда: открыть файл может тот, кому его открыл Диск. Запись требует права `drive.file`: его даёт только `/login/drive` (scope — один `drive.file`, `include_granted_scopes=false`, `prompt=consent`, `access_type=offline`; адрес возврата `…/callback/drive` в клиенте Google). Google отказывает `invalid_request`, если просить `drive.file` вместе с уже выданными правами YouTube, поэтому вход отдельный. Текст документа — данные для вызывающего, воркер его не исполняет. Папки ролей (№754): `put` и `list` принимают `folder` — id роли; подпапка «<id роли>» создаётся внутри папки команды при первой записи (id — KV `docs:folders`), `put` с `doc_id` правит только файл своей папки или оставшийся в корне; `get` принимает `allow: { roles: [id…] }` — папки, которые разрешил реестр (корень папки команды читается всегда). `POST /docs/drive_search` — `{ query, limit?, allow }` и `POST /docs/drive_read` — `{ doc_id, allow }`: только чтение, с токеном входа YouTube и правом `drive.readonly` (`/login/youtube?drive=1`; токен `/login/drive` — только `drive.file`, он видит одни файлы приложения); `allow.roles` — `"*"` (весь Диск) или список id ролей (поиск и чтение только внутри их папок). Кто что читает, решает не воркер: реестр берёт область у воркера go (`GET /api/grants?drive=<роль>`) на каждый вызов. Ошибки — `{ error: "docs.<имя>", params }` (каталог `shared/phrases/ru/refusals/docs.mjs`), ответ Google отдаёт только статус |
| `/autocomment.json?log=1` (пароль) | автокомментарий канала: рамки и банк, флаги `enabled`, есть ли у токена право на комментарий, память сети (очередь своих текстов `queue`, тексты роликов `custom`, ждущие ролики `waiting`) и пробное решение по последнему ролику — какой текст был бы выбран и откуда; `log=1` пишет это решение в журнал (`platform: autocomment`). Никогда не публикует |
| `POST /autocomment/text` (пароль или привязка, тело JSON `{ network, text, video_id? }`) | свой текст автокомментария (команда реестра `autocomment_text`): без `video_id` — в очередь «следующий ролик сети» (до 5), с `video_id` — для названного ролика, пока под ним нет комментария. Ответ `{ ok, network, where: queue \| video, video_id, queued, max, text }`; отказы — кодом `socialcomment.text_*` (пуст, длиннее 500 знаков, управляющие символы, id ролика, уже есть комментарий, очередь полна, сеть не подключена). В журнал — строка `source: text`. Никогда не публикует: публикует проверка свежих роликов |

Вход начинается только с паролем админки; возврат от сети (`/callback/<сеть>`) принимается по одноразовой куке состояния, которую
выдаёт этот вход. Первый вошедший аккаунт становится владельцем (ключ `<platform>:owner` в KV), чужой вход отклоняется.

**Кто входит на адреса с пометкой «пароль»** (`docs/ARCHITECTURE.md`, фаза 1; проверка — `shared/auth.mjs`, та же, что у сайта и go):

- **Сайт и воркер go** — по привязке сервиса `SOCIAL_API` на именованную точку входа `Internal` (`src/main.mjs`). Адреса в интернете
  у неё нет, пароль ей не нужен. Наружу воркер ходит так же: события в go — по привязке `GO_API`.
- **Человек** — из админки, под её входом: кнопка «Войти» ведёт на адрес сайта, сайт по привязке берёт начало входа
  (`POST /login/start`) и сам отправляет браузер в сеть с кукой состояния (`Domain` — домен сайта, `Path=/callback`), поэтому
  пароль у воркера человек не вводит. Пока воркер пароль ещё принимает, `/login/<сеть>` и `/login/threads` работают и с ним.
- **Сборка сайта** — ключом `BUILD_KEY` (`Authorization: Bearer …`), только `GET /instagram/account.json`.
- **Остальные закрытые адреса** (`/refresh`, `/autopost/**`, `/autocomment.json`, `/youtube/analytics.json`,
  `/instagram/account.json`) принимают пароль из интернета только на время перехода: переменная `API_PASSWORD=off` его выключает,
  и они отвечают `401` всем, кроме привязки и ключа сборки; `/login/<сеть>` с этого момента отправляет в админку.
  Каждый вход по паролю воркер пишет в лог строкой `auth: password <метод> <путь>` (`shared/auth.mjs`): неделя без таких
  строк — основание выключить пароль (`docs/DEPLOY.md`, «Trust boundaries», шаг 5).

## Расписание

Ночью один запуск `0 3 * * *` (03:00 UTC): TikTok, Instagram, Telegram, Pinterest, YouTube по очереди, затем субтитры YouTube
(`ytCaptionsSync`, ниже). Аккаунт на платном плане Workers: 10 000 подзапросов на запуск и 15 минут на ночной крон. После синхронизации — точка истории подписчиков и просмотров (`<platform>:history`, до 730
точек, в фиде `history`) и deploy hook сайта. Свежие ролики: Тёма выкладывает по понедельникам и четвергам с 17 до 18 по Вене
(`FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS`), поэтому cron `*/5 15-20 * * MON,THU` в окне и три часа после спрашивает у каждой сети
первую страницу (только id), cron `0 * * * *` — раз в час; новый id → синхронизация сети → пересборка сайта. Тот же часовой cron после этого проверяет папку Google Диска автопостинга (`/autopost/check` ниже) и публикует ролики очереди, чьё время пришло. Аккаунт на платном
плане Workers — до 1000 кронов на аккаунт (`docs/DEPLOY.md`).

## Автокомментарий под новым роликом

Проверка свежих роликов нашла новый ролик YouTube или рилс Instagram → после синхронизации сети воркер решает по каждому
(`src/autocomment.mjs`, тесты — `tests/autocomment.test.mjs`): один комментарий от аккаунта канала. Текст берётся по порядку: **свой текст ролика** → **очередь «следующий ролик»** → банк.
Свой текст задаёт команда реестра `autocomment_text` (audience-head, smm, Тёма; `POST /autocomment/text`, только машинный вход, как
`/autopost/*`): `{ network, text, video_id? }`. Без `video_id` текст встаёт в очередь сети (KV `autocomment:<сеть>`, поле `queue`, до 5 текстов:
id ролика, который ещё не вышел, неизвестен; ролику достаётся первый, он уходит из очереди); с `video_id` — текст названного ролика
(`custom`, до 20, пока под роликом нет комментария канала; второй текст заменяет первый). Текст проверяет воркер, в память и журнал
идёт только проверенный: одна строка, до 500 знаков, без управляющих символов (перенос строки и табуляция — тоже), без невидимых
знаков (нулевая ширина, BOM, смена направления); склейка эмодзи (ZWJ) остаётся.
Запасной вариант — банк (`data/comment-bank.json`, утверждён Тёмой: `frames`, `questions`): рамка по кругу (`last_frame` в памяти сети,
одна рамка два раза подряд не выходит), вопрос не повторяется в сети чаще раза в `repeat_days` дней (`done` — ролики с комментарием и
откуда текст, `used` — когда был каждый вопрос). **Банковский текст ждёт свой:** пока с выхода ролика (`published_at`) нет 30 минут
(`HOLD_MINUTES`), а своего текста нет, решение — «ждёт» (`waiting` в памяти сети; в журнал — одна строка, повторы молчат); каждая проверка
свежих роликов (`*/5` в окне публикаций, иначе раз в час) решает такой ролик заново, поэтому своего крона нет. Своя строка выходит
сразу, банк — через 30 минут после выхода ролика (а если ролик найден позже — сразу, как раньше). Ролики старше 72 часов не комментируются.
Каждое решение — строка журнала `platform: autocomment` (`feeds_log`): ролик, текст и откуда он (свой текст · очередь · номер вопроса банка),
режим (опубликовано · пробный режим · ждём свой текст · пропуск) и причина; приём своего текста — строка с `source: text`.

- **Выключено по умолчанию.** Публикует только при трёх условиях: `enabled.<сеть>` = `true` в `data/comment-bank.json`, банк не пуст,
  у токена есть право на комментарий. Иначе — пробный режим: решение в журнал, в сеть ничего не уходит.
- **Сейчас включено в обеих сетях**: `enabled.youtube` и `enabled.instagram` = `true` в `data/comment-bank.json`;
  выключить — `false` там же (PR, слияние в `main` = деплой). Пока у токена нет права — пробный режим. Убрать вопрос — удалить
  его строку; номера `n` не менять (ротация идёт по номерам). Рамки — `frames` (без «закреплю»: закрепа через API нет).
- **Право YouTube** — `youtube.force-ssl`, его даёт вход `/login/youtube?comments=1` (тот же вход плюс одна галочка). Проверка прав фида
  (`scopeOk`) его не требует: без него фид работает, автокомментарий — пробный режим.
- **Право Instagram** — `instagram_manage_comments` в конфигурации Facebook Login for Business (`INSTAGRAM_CONFIG_ID`) и вход заново
  `/login/instagram`; проверяется по `debug_token`. Комментарий — `POST /{media-id}/comments` от аккаунта.
- **Закреп** — руками: у YouTube Data API (`commentThreads`, `comments`) и Instagram Graph API метода закрепа нет. TikTok — без
  автокомментария (у API нет записи комментариев).

## Деплой

```bash
cd workers/social
npx wrangler login
npx wrangler kv namespace create SOCIAL      # id → wrangler.toml [[kv_namespaces]] (уже вписан)
npx wrangler secret put TIKTOK_CLIENT_KEY
npx wrangler secret put TIKTOK_CLIENT_SECRET
npx wrangler secret put YOUTUBE_CLIENT_ID
npx wrangler secret put YOUTUBE_CLIENT_SECRET
npx wrangler secret put INSTAGRAM_APP_ID
npx wrangler secret put INSTAGRAM_APP_SECRET
npx wrangler secret put PINTEREST_APP_ID
npx wrangler secret put PINTEREST_APP_SECRET
npx wrangler secret put THREADS_APP_ID          # необязательные: публикация в Threads
npx wrangler secret put THREADS_APP_SECRET
npx wrangler secret put DASHBOARD_PASSWORD     # тот же, что у проекта Pages и воркера go
npx wrangler secret put DEPLOY_HOOK_URL        # Pages → Settings → Builds & deployments → Deploy hooks
npx wrangler deploy
```

`PINTEREST_APP_ID` и `PINTEREST_APP_SECRET` нужны обе вместе. `routes` с `custom_domain = true` создаёт запись
`social.daetotyoma.com` в DNS. Проверка: `https://social.daetotyoma.com/status`. Без командной строки: Workers & Pages → Create →
Import a repository, корневая папка `workers/social`, deploy command `npx wrangler deploy`; секреты — Settings → Variables and Secrets.
Переменные `wrangler.toml`: `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_USER_ID`, `TELEGRAM_PAGES`, `FRESH_*`. Адрес сайта и воркера, домен ссылок и канал Telegram в переменные не выносятся: их выводит `shared/site.mjs` из `data/links.json`. Единый список секретов — `docs/SECRETS.md`.

## Что завести в сетях

| Сеть | Где | Redirect URI | Права |
| --- | --- | --- | --- |
| TikTok | developers.tiktok.com → приложение → Login Kit | `https://social.daetotyoma.com/callback/tiktok` | `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.list` |
| YouTube | console.cloud.google.com → OAuth client (Web) | `https://social.daetotyoma.com/callback/youtube` | YouTube Data API v3 (readonly), YouTube Analytics API; для субтитров — `youtube.force-ssl` (необязательное: без него фиды и аналитика работают, субтитров нет) |
| Instagram | developers.facebook.com → app → Use cases → «Manage messaging & content on Instagram» → **API setup with Unified login** (аккаунт профессиональный, в бизнес-портфолио Meta) → Facebook Login for Business → Configurations: System-user token, срок Never, актив Instagram accounts; Configuration ID → `INSTAGRAM_CONFIG_ID` | `https://social.daetotyoma.com/callback/instagram` | `instagram_basic`, `instagram_manage_insights`, `business_management` |
| Pinterest | developers.pinterest.com → My apps (бизнес-аккаунт, trial access) | `https://social.daetotyoma.com/callback/pinterest` | `user_accounts:read`, `boards:read`, `pins:read`; для публикации — ещё `pins:write` (вход `/login/pinterest?publish=1`, нужен Standard-доступ, чтобы пины видели все) |
| Threads | developers.facebook.com → приложение → Use cases → «Access the Threads API»; Threads App ID и Threads App Secret → секреты `THREADS_APP_ID`, `THREADS_APP_SECRET` | `https://social.daetotyoma.com/callback/threads` | `threads_basic`, `threads_content_publish` |
| Telegram | ничего: публичная страница `t.me/s/<канал>` | — | — |

Политика конфиденциальности и условия для форм регистрации: `https://daetotyoma.com/privacy/`, `https://daetotyoma.com/terms/`.
Пока приложение Meta в режиме разработки, войти может только человек с ролью в приложении.

## Токены и данные

- TikTok: access на сутки, refresh на год, при каждом продлении новый refresh (сохраняется сразу); протух — снова `/login/tiktok`.
- YouTube: refresh-токен Google без срока, пока его не отозвать.
- Instagram: системный токен Unified login без срока; если Meta его отозвала — снова `/login/instagram`. Если профиль и публикации
  приходят, а на insights (просмотры рилсов, охват, демография) Meta отвечает `(#10) Application does not have permission for this
  action` — у токена нет права `instagram_manage_insights`: проверить права и уведомления приложения на
  developers.facebook.com (Data Use Checkup, конфигурация Unified login), снова `/login/instagram`, затем «Обновить». Права токена
  (`debug_token`) воркер кладёт в статус сети (`scopes`), подсказка словами — в «Фидах».
- Pinterest: access на 30 дней (продлевается), refresh на год. Публикация видеопина (`src/publish.mjs`): регистрация загрузки → файл на выданный адрес → пин на первой доске аккаунта; права токена — в `pinterest:tokens.scope`, без `pins:write` очередь пишет ошибку словами.
- Threads (KV `threads:tokens`): долгий токен на 60 дней; воркер продлевает его ещё на 60, когда осталось меньше 30 (при публикации и ночью); истёк — снова `/login/threads`.
- Сменить аккаунт: удалить ключ `<platform>:owner` в KV.
- **Инсайты аккаунта Instagram** (ключ `instagram:account`, наружу только `/instagram/account.json` под паролем; в открытой фиде их нет): охват, просмотры профиля, клики по ссылке в био и подписчики по дням за 30 дней,
  демография подписчиков (возраст, пол, страна, город). Каждая метрика — отдельным запросом; сбой одной — в `errors`, остальное живёт
  (Meta снимает метрики без предупреждения).
- **Telegram без входа**: `tgFeed` читает `TELEGRAM_PAGES` страниц `t.me/s/<канал>` (по умолчанию 10 ≈ 200 постов; подписчики, посты с
  просмотрами, старее — по `data-before` ссылки «ещё»); разбор — `parseTelegramPage` в `src/lib.mjs`, тот же у `scripts/telegram.mjs`
  сайта, тест — `tests/telegram.test.mjs` на снимке страницы; реакции поста — `parseTgReactions` в том же проходе (`reactions: { total, paid, by: [{ emoji, count, custom_emoji_id? }] }`, платные — в `paid` и `total`, без блока — нули), тест — `tests/telegram-reactions.test.mjs`; опрос поста — `parseTgPoll` (блок `tgme_widget_message_poll`): у поста с опросом появляется `poll: { question, options: [{ text, percent? }], total_votes }` (`percent` — доля, как её рисует страница, «<1%» — без поля; `total_votes` — из `tgme_widget_message_voters` или `null`; голосов по вариантам страница не отдаёт, из долей их не выводим), у остальных постов поля нет; тест — `tests/telegram-poll.test.mjs` (фикстура собрана по образцу разметки, не по живому опросу — заменить снимком после первого опроса); для тестов адрес подменяется `TELEGRAM_BASE`. У поста полный `text`
  (без тегов), `html` (только `a[href] b i u s code pre blockquote br`, никаких onclick/style — в страницы вставлять лишь
  экранированным) и `links`: `{ href, text, kind: text | preview | button, short }`, где `short` — ссылка ведёт на домен ссылок
  (`LINK_DOMAIN` в `shared/site.mjs`, `daetotyoma.com`) или его поддомен, то есть уже трекабельная. Упоминания `@имя` и хештеги в `links` не попадают.
- **Субтитры YouTube** (`ytCaptionsSync`, ключ `youtube:captions`): текст роликов для сайта, когда его нет с NAS (`docs/SUBTITLES.md`).
  Раз в ночь (03:00, после синхронизации сетей) берёт из `youtube:feed` до `CAPTIONS_PER_RUN` роликов (по умолчанию 30, не больше 36:
  потолок держит квота YouTube Data API — 250 единиц на ролик, 36 роликов — 9 000 из дневных 10 000, остальное — фид и проверки свежих): сначала ни разу не проверенные, новые первыми, потом свежие (до 21 дня) без субтитров или с
  автоматическими — раз в сутки (`captionQueue` в `src/lib.mjs`). На ролик — `captions.list` (50 единиц квоты) и, если дорожка новая
  или изменилась, `captions.download?tfmt=vtt` (200 единиц): свои субтитры (`standard`) главнее автоматических (`asr`), русские —
  прочих, черновики мимо (`pickCaptionTrack`). Бекфил канала идёт сам примерно за неделю. Право `youtube.force-ssl` — то же, что у автокомментария: его даёт вход
  `/login/youtube?comments=1`; без него фиды и аналитика работают, а в `/status` (поле `captions`) — отказ `social.captions_scope_missing`. Ролики, пропавшие из публичного фида, удаляются из ключа. Ответ 403 на скачивание — дорожка закрыта
  для скачивания (пишется в `error` ролика, наружу не отдаётся).
- **История**: после каждой удачной синхронизации — `{ d, n, v }` (день, подписчики, сумма просмотров роликов фида) в `<platform>:history`; оба числа — `historyPoint` из `shared/metrics.mjs` в корне репозитория (единый источник истины: те же формулы у сайта и админки, `docs/ANALYTICS.md`).
- **Просмотры Instagram** приходят только из insights (`igInsights`: пакеты по 25 роликов, у 100 свежих, один повтор при сбое пакета). Итог — в фиде `insights: { asked, got, errors }`. Если просмотров нет ни у одного ролика, а в прошлом фиде они были, синхронизация считается неудачной: прошлый фид и история остаются, статус сети — `ok: false, error: "social.insights_none_errors"` с ответом Graph API в `params.errors` (есть в ответе и слова воркера — пакет не ответил, ошибка без имени — `error` строкой этой фразы), запись в журнале; при части роликов без просмотров или ошибках инсайтов аккаунта — `warning`. Первая синхронизация без просмотров сохраняется с предупреждением.
- **Журнал** (`sync:log`, `/log.json`): пишется в `setStatus` при каждой синхронизации, в `freshCheck` (только когда нашлись ролики или была ошибка) и в `triggerDeploy`; старые записи вытесняются после 300. Пустые ежечасные проверки журнал не засоряют.
- **Кнопка «Обновить»** (`POST /refresh`): синхронизация идёт под `ctx.waitUntil`, поэтому доходит до конца и записывает статус, журнал и `refresh:last`, даже если функция сайта перестала ждать ответа (у неё таймаут 90 с); отказы (пароль, origin, лимит попыток) тоже попадают в журнал как `refresh`. Замок: те же сети, что уже синхронизировали меньше минуты назад, не запускаются повторно («уже запускали»); другая сеть замок не ждёт — новые ролики YouTube и Instagram приходят от IFTTT с разницей в секунды (`refreshBusy` в `src/lib.mjs`).

## Защита

После 10 неверных паролей с одного IP `/login/*`, `/refresh`, `/youtube/analytics.json`, `/instagram/account.json` и `/autopost/*` отвечают 429 на час
(предел, срок и сам счётчик — `countedGate` из `shared/auth.mjs`, одни на сайт и оба воркера; вход по привязке сервиса счётчик не проходит).
Счётчик — в кэше Cloudflare дата-центра, а не в KV: перебор с пула адресов не тратит суточную квоту записей KV, от которой зависят
фиды и токены (сетевой лимит на 401 — правило WAF Rate limiting, `docs/SECURITY.md`). Фиды и `/status` открыты по решению Тёмы
(данные публичные; закрытое — только по паролю админки). Формы `/refresh` принимаются только от функции сайта (сервер-сервер) и same-origin; same-site (любой поддомен
зоны) не пускается. Страницы воркера — без скриптов (CSP `default-src 'none'`), `noindex`, `X-Frame-Options: DENY`.
