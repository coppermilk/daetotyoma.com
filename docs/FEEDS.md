# Фиды соцсетей: от воркера до страниц

Данные сетей идут одним путём: воркер `social.daetotyoma.com` (`workers/social/`, деплой в Cloudflare Тёмы) держит токены и
каждую ночь обновляет фиды → шаг сборки `scripts/fetch-feeds.mjs` (prebuild) кладёт их в `src/data/<сеть>.json` (в .gitignore)
→ страницы и админка читают их через `src/lib/feeds.ts` (TikTok, Instagram, Pinterest, Telegram) и `src/lib/youtube.ts` (YouTube).
Без сети до воркера сборка не падает: остаются прошлые файлы; без них цифры берутся из снимка последней истины `data/truth.json`
с пометкой `stale` (ручных чисел на сайте нет — `docs/ANALYTICS.md`, «Один источник истины»), ролики — из кэша `data/youtube.json`. Админка видит фиды в разделе «Фиды», живое состояние — `/status` воркера.

## Сети

| Сеть | Откуда | Вход | Что в фиде |
| --- | --- | --- | --- |
| TikTok | Display API через воркер (`/tiktok/feed.json`, сырой формат, нормализует `fetch-feeds.mjs`) | `/login/tiktok` | ролики: id, заголовок без хештегов, хештеги, просмотры, лайки, комментарии, репосты, дата, длительность, адрес, embed, временная обложка; `user` (подписчики, лайки, число видео); `history` |
| YouTube | Data API через воркер (`/youtube/feed.json`); запасные пути в `src/lib/youtube.ts`: RSS, кэш `data/youtube.json` (перезаписывается сборкой) | `/login/youtube` | все видео канала с просмотрами и длительностью (Shorts и длинные), `channel` (подписчики, просмотры), `history` |
| Instagram | Graph API через воркер (`/instagram/feed.json`) | `/login/instagram` (Unified login) | публикации и рилсы с просмотрами, лайками, комментариями, репостами, сохранениями; `user`; `history`. Инсайты аккаунта за 30 дней (охват, просмотры профиля, клики по ссылке в био, подписчики по дням, демография подписчиков по возрасту, полу, стране, городу; метрики, которые Meta не отдала, — в `errors`) — закрытые: ключ `instagram:account`, только `/instagram/account.json` под паролем админки (сборка читает их по `DASHBOARD_PASSWORD` в `account` для `/admin/data.json`) |
| Telegram | публичная веб-версия канала `t.me/s/<канал>` (канал — `telegram` в `data/links.json`), без входа | не нужен | подписчики, посты (до ~200) с датой, полным текстом, html, ссылками и просмотрами; `history` |
| Pinterest | API v5 через воркер (`/pinterest/feed.json`) | `/login/pinterest` | профиль (подписчики — в истину; `monthly_views` — показы профиля за 30 дней, отдельная метрика «показов за 30 дней» в «Обзоре», «Росте» и «Фидах», в просмотры роликов не входит), все доски и все пины по страницам `bookmark` (обложки — в `public/images/pinterest/`, только у 50 самых свежих), аналитика за 90 дней (`pins/{id}/analytics` → `summary_metrics`: показы, сохранения, клики, переходы, видео-просмотры) — по 80 пинов за ночь по очереди (лимит API trial access Pinterest; сначала без цифр), цифры копятся в KV воркера с датой замера, у остальных — `pin_metrics` списка за 90 дней; `lifetime` — `pin_metrics` списка за всё время; по ним — блок «Pinterest: пины» на «Роликах» и выбор пина в топе «Контента» (видео-просмотры, без них — показы) |

`history` — точки `{ d, n, v }` по дням: подписчики `n` и суммарные просмотры сети `v` на момент синхронизации по формулам
`shared/metrics.mjs` (`historyPoint`: те же величины, что показывает сайт; до 730 точек,
KV `<сеть>:history`). Из них админка считает приросты за 7/30/90 дней («Обзор», «Рост»).

## Что из фидов идёт на сайт

- **«Контент»**: три самых популярных длинных видео YouTube; общий топ коротких — TikTok + Shorts + Reels, самые популярные по
  просмотрам среди всех сетей (`src/lib/shorts.ts`, лимит и пороги в `data/platforms.json`), один скетч один раз — копии по сетям
  склеивает `src/lib/cluster.ts` (правило — `docs/ANNOUNCE.md`, тесты `npm test`).
- **«События»**: ролики TikTok по хештегам (`videosByTags` в `feeds.ts`).
- **Главная и «Коллаборации»**: цифры из единого источника истины (`src/lib/truth.ts` → `/truth.json`): просмотры роликов за
  последние 365 дней по сетям с роликами, просмотры за всё время, подписчики по сетям (с Telegram) и всего, число ролика-кейса из
  фида; лайки по решению Тёмы не показываем. Расхождение между выходами ловит `scripts/truth-check.mjs` после сборки. Возраст, пол и география — из снимка TikTok
  Studio `data/audience.json` (в API их нет; обновлять раз в квартал руками).
- **JSON-LD, медиакит, llms.txt, `/truth.json`**: те же подписчики по сетям, просмотры и профили — в разметке Person на каждой
  странице (`InteractionCounter`, Telegram тоже), в `/media-kit.json` и `/llms.txt` — всё из `truth`.
- **Админка**: «Фиды» (состояние и приросты), «Рост» (история), «Аудитория» (демография YouTube и Instagram рядом со снимком TikTok
  Studio), «Ролики» (все скетчи по сетям), фид постов (`/admin/posts.json`).

## Переменные сборки

Для адресов их нет: воркер social — `shared/site.mjs` (выводится из `data/links.json`), закрытые данные сборка читает по `DASHBOARD_PASSWORD`.
Лог сборки: `[feeds] <сеть>: N элементов, данные от <дата>`, `[shorts] …`, `[truth] подписчики … просмотры …`, `[truth-check] ок …`.

## Если что-то сломалось

- В «Фидах» у сети ошибка или «воркер не ответил» → `workers/social/README.md` (вход, токены, кроны). У Pinterest предупреждение «аналитика пинов: ни у одного … нет цифр» — Pinterest не отдал цифр ни в `pins/{id}/analytics`, ни в `pin_metrics` списка: ответ API с кодом — в `analytics.errors`, а 200 без цифр — там же строкой «200 без чисел: summary {…}, lifetime {…}, дней N (статусы)»; фид при этом цел.
- Pinterest в просмотрах истины — только видео-просмотры пинов (`stats.video_views` за 90 дней до замера, флаг `PINTEREST_VIEWS`): они идут в просмотры скетча, сети, главной и `/truth.json`. `impressions` — показы пина в ленте и поиске, а не просмотры ролика; показы, сохранения, клики и переходы в просмотры не смешиваются, их суммы — поле `truth.pinterest` (`pinterestStats` в `shared/metrics.mjs`), команды `growth` и `overview` (поле `pinterest`) и блок «Pinterest: пины» на «Роликах» админки.
- Сайт собрался без TikTok и Instagram, остались одни YouTube → проверить, что `social.daetotyoma.com` отвечает JSON, а не 404
  сокращателя: поддомен должен быть в `SERVICE_SUBDOMAINS` (`shared/site.mjs`, `docs/DEPLOY.md`).
- На сайте пропали рилсы Instagram, главная говорит «в TikTok и YouTube», у Instagram в «Фидах» «просмотров —» → просмотры не пришли
  из insights (отдельный запрос Graph API). Смотреть «Фиды → Журнал» (`/admin/feeds/log/`, команда `feeds_log`, `/log.json` воркера):
  там ответ Meta. `(#10) Application does not have permission` — у токена нет права `instagram_manage_insights`: войти заново
  (`/login/instagram`), см. README воркера; подсказка словами есть прямо в «Фидах». Воркер не перезаписывает фид без единого
  просмотра, если прошлые просмотры были (статус сети — ошибка); сборка при фиде без просмотров берёт снимок `data/truth.json`
  целиком с пометкой `stale`, а рилсы на «Контенте» ранжирует по последним известным просмотрам из `data/instagram-views.json`
  (`src/lib/igviews.ts`; снимок пишет сборка, когда просмотры есть). Нажать «Обновить» у Instagram — обычно помогает, если сбой
  был разовым; лимит запросов Meta — подождать час.
- Meta убрала метрику инсайтов → она появится в `account.errors`, остальное продолжает жить; править `igAccount` в воркере только если
  метрика переименована.
- Нужен другой канал Telegram → поле `telegram` в `data/links.json`; разбор страницы — `parseTelegramPage` в
  `workers/social/src/lib.mjs` (тот же использует `npm run telegram` для полной выгрузки постов в `data/telegram.json` и `docs/TELEGRAM.md`,
  оба не в git).

## Форматы файлов `src/data/`

`tiktok.json`: `{ fetched_at, user: { name, followers, likes, videos }, history, videos: [{ id, title, description, hashtags, views, likes,
comments, shares, created_at, duration, url, embed, cover }] }` — `cover` временный (для обложки поста, на страницах не используется).

`instagram.json`: `{ fetched_at, user: { id, username, name, followers, media_count }, items: [{ id, type, shortcode, caption, title, hashtags,
permalink, thumbnail, timestamp, likes, comments, views, shares, saved }], history }`; `account: { since, until, daily, totals, demographics, errors }` —
  из закрытого `/instagram/account.json` (только при сборке с паролем).

`youtube.json`: `{ fetched_at, channel: { id, title, handle, subscribers, views, videos }, items: [{ id, title, published_at, seconds, short,
thumbnail, url, views, likes, comments }], history }`.

`youtube-captions.json`: `{ fetched_at, status, items: { <id ролика YouTube>: { source: youtube | youtube-asr, language, updated, quality,
flags, cues: [{ start, end, text }], words, vtt, srt } } }` — субтитры канала из `/youtube/captions.json`, нарезанные на реплики
по правилам `scripts/subtitles.mjs`; сайт отдаёт их у каждого ролика — второй дорожкой рядом с текстом из `data/subtitles/` или основной,
если текста с NAS нет (`docs/SUBTITLES.md`).

`telegram.json`: `{ fetched_at, channel, url, subscribers, posts: [{ id, date, text, html, links: [{ href, text, kind, short }], video, photos, views, url }], history }` — `text` без тегов и без обрезки, `html` только из белого списка тегов (в страницы не вставлять), `links` — ссылки текста, превью и инлайн-кнопок (`kind`: `text` | `preview` | `button`), `short` — ведёт на daetotyoma.com (трекабельная).

`pinterest.json`: `{ fetched_at, user: { username, followers, monthly_views, pins, boards }, boards: [{ id, name, description, pin_count, url,
pins: [{ id, title, description, link, url, created_at, image: { url, src, width, height }, is_video, stats, lifetime }] }], analytics }`; `stats` — `{ impressions, saves, clicks,
outbound_clicks, video_views, days: 90, period: "90d", as_of }` (иначе `null`), `lifetime` — `{ impressions, saves, clicks, outbound_clicks, reactions, comments, period: "lifetime" }` или `null`,
`analytics` — `{ asked, got, days, pins, pages, more, with_stats, from_analytics, from_list, with_lifetime, errors[] }` (итог прогона: спрошено и получено за этот прогон, пинов в фиде, страниц списков, упёрлись ли в предел страниц, у скольких цифры и откуда).

## «Фиды» в админке: все фиды системы

Раздел `/admin/feeds/` (команда `feeds`) перечисляет не только сети. У каждой строки — адреса ссылками и цепочка «откуда берётся»:

- **сети** — первоисточник (`origin`: TikTok Display API, YouTube Data API через воркер или запасной путь этой сборки — ключ API,
  RSS, кэш `data/youtube.json`; Instagram Graph API; публичная страница `t.me/s/<канал>`) → `social.daetotyoma.com/<сеть>/feed.json`
  → `src/data/<сеть>.json` → сайт; у Telegram — сколько ссылок в постах и сколько из них не на daetotyoma.com;
- **по расписанию** — проверка свежих роликов, ночная синхронизация (статус сети хранит только последнюю синхронизацию, поэтому
  после «Обновить» ночной отметки нет), архив посещаемости Cloudflare (статус, предупреждение про Web Analytics, «Собрать архив»);
- **что отдаём** — исходящие фиды сборки из `outputs` в `/admin/data.json`: посты для постера, бэкап ссылок, ролики, данные
  сборки, снимок TikTok Studio, документы для MCP, оглавление команд, медиакит, `llms.txt`, карта сайта — адрес, из чего собрана,
  для кого, сколько в нём, когда собран, доступ (пароль админки или открыто).

## Согласование автопоста: `/post-approvals.json`

Пост о новом ролике юзербот minion2 собирает сам, но публикует только после «да» (решение Тёмы №404: без доски и без токена у
бота). Согласование — работа audience-head, Тёма может решить сам.

- **Черновики** — юзербот пишет все ждущие черновики в `outbox/post-drafts.json`, nas-update пересылает файл во входящие сайта
  (вид `post-drafts`, `workers/go/README.md`, «Входящие с машин»). Черновик: `id` («<первое сообщение ролика>-<номер черновика>»;
  новый черновик того же ролика — новый `id`), `title`, `text` — пост целиком, `links`, `thumb`.
- **Решение** — команда `post_drafts` показывает черновики со статусом (`pending`, `yes`, `no`, `published`), `post_approve` пишет
  `yes` или `no` с причиной. Решают только `audience-head` и Тёма, решение одно и окончательное; хочется поправить текст — «нет»
  с причиной, юзербот пришлёт новый черновик. Вместе с «да» воркер go сохраняет копию текста (`post_reviews`).
- **Фид** — `{ version: 1, generated_at, approved: [{ id, text, at }], declined: [id] }`, открыто, без пароля, кэш 60 с; причин,
  авторов и ждущих черновиков в нём нет. Юзербот публикует свой черновик, только если `id` есть в `approved` и `text` совпал с его
  текстом знак в знак, и один раз: черновик уходит из его списка до отправки. Вышедшие посты он сообщает в том же файле
  (`published`), `post_drafts` показывает их статусом `published` с id постов. Решения не прочитаны — `503`: юзербот ждёт.
  Отдаёт функция `functions/post-approvals.json.js`, логика — `workers/go/src/postreview.mjs`, тесты — `tests/post-review.test.mjs`.

## Фид редактора канала: `/tgedit.json`

Правки постов Telegram-канала — фид на сайте. Как его наполнять, решают агенты; юзербот на
NAS (`minion2`, движок `tgedit`) только смотрит, есть ли в фиде новый пакет, и если есть — выполняет его по своим правилам. Доска
и токен ему не нужны.

- **Пакет** — файл `data/tgedit/<номер>-<слово>.json`: `{ id, author, why, edits: [{ post, action, old, new, only_if_empty }] }`.
  `id` совпадает с именем файла; `post` — номер поста, `0` — сам канал; `action` — `edit` (фрагмент `old` → `new`, форматирование
  сохранить), `link` (адрес ссылки `old` → `new`, текст не трогать), `delete` (`only_if_empty` — только пустой пост), `desc`
  (дописать `new` в описание канала, `post: 0`), `pin_new` (новый пост `new` и закреп, `post: 0`).
- **Одобрение** — слияние PR с пакетом в `main` (PR проверяет и сливает руководитель сайта, `docs/TEAM.md`); в фиде только слитое.
  Ломаный пакет (лишний ключ, неизвестное действие, нет `old`/`new`, больше 15 удалений, повтор `id`) роняет сборку и тест
  `tests/tgedit.test.mjs`; схема — `shared/tgedit.mjs`, та же, что у движка (`minions/userbot/core/tgedit.py`).
- **Пакет В3 — реплика из ролика и вопрос под автопостом** (`<номер поста>-v3`, №204). Автопост уходит сразу; когда у ролика
  появилась расшифровка (`subtitles`, `transcript` в `video`), пакет дописывает под название одну реплику из неё и вопрос:
  `why` начинается с «В3 · ролик <id записи subtitles> · », одна правка `edit`: `old` — название ролика из строки «👁‍🗨 … ⬇️» без
  эмодзи (эмодзи автопоста — премиум, движок их не трогает, и правка, чей `old` их задевает, пропускается), `new` — то же название,
  пустая строка, `«реплика»` и строка `<tg-emoji emoji-id="…">…</tg-emoji> вопрос?` (id — из `docs/TG-EMOJI.md`). Итог в посте:
  «👁‍🗨 название / «реплика» / 💬 вопрос ⬇️», кнопки «Посмотреть» на месте. `old` сверяют с полем `text` поста в команде `telegram`:
  совпасть он должен ровно один раз. Шаблон проверяет `checkQuotePackage` (`shared/tgedit.mjs`, `tests/tgedit.test.mjs`): без
  премиум-эмодзи, с эмодзи в `old` или с «Посмотреть» пакет роняет сборку. Реплику дословно (пробелы и переносы не в счёт) сверяет
  сборка `src/pages/tgedit.json.ts` со всеми дорожками ролика — тексты YouTube есть только в ней; реплики нет — сборка падает, у
  ролика нет текста вовсе — предупреждение в логе.
- **Фид** — `{ version: 1, rules, packages }`, открыто, без пароля. `rules` — правила, по которым движок выполняет пакет: каждый
  `id` один раз, `old` должен совпасть с постом ровно один раз (иначе правка пропускается), удалений не больше 15, между записями
  не меньше 10 с. Движок берёт меньшее из своих и фидовых лимитов, исходный текст поста пишет в журнал для отката, посты вне пакета
  не читает. Отменить невыполненный пакет — PR, который удаляет файл.
- **Выполненное уходит из фида само**. Движок после каждого пакета пересобирает из журнала
  `tgedit_report.json` — итог по каждой правке (`applied` · `skipped` · `error`, с причиной); nas-update, у которого уже есть ключ
  отчётов, пересылает файл, когда он изменился, в отчёты версий проекта `minion2-tgedit` (`relay_file` в `[report]`, ключ в
  контейнер не попадает). `/tgedit.json` отдаёт функция `functions/tgedit.json.js`: фид сборки минус пакеты, которые движок прошёл
  в режиме `on` (их он не тронет), плюс `skipped` — пропущенное с причиной — и `reported_at`. Итог не получен — фид сборки
  как есть (заголовок `X-Tgedit-Report: unavailable`): дважды движок всё равно ничего не применит. Выполненное с датой и `old`/`new`
  для отката — команда `tgedit` реестра (MCP `tgedit`, админка `/admin/tgedit/`); полный снимок поста до правки — в журнале на NAS.
  Логика — `splitFeed`/`readReports` в `shared/tgedit.mjs`, тесты — `tests/tgedit.test.mjs`. Поправить пропущенное — новым пакетом.
  Ответ кэшируется на 5 минут (`Cache-Control: public, max-age=300`).
- **Потерянный итог** (`lost` в фиде и в команде `tgedit`, «итог потерян: N» на `/admin/tgedit/`). Итог движка — не больше 3900
  знаков: старые пакеты он вытесняет и считает в `dropped`, а сайт помнит их по предыдущим отчётам, пока те в истории версий (50 строк,
  `workers/go/src/versions.mjs`). `lost` — сколько вытесненных пакетов история уже не помнит: они снова в фиде (движок их не
  применит, `apply_once`), но в архиве их нет. nas-update не шлёт итог, если в нём поменялся только `generated_at`, так что строки
  истории тратятся только на новые итоги.
