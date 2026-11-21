# Воркер social.daetotyoma.com

Cloudflare Worker, который подключает аккаунты Тёмы в TikTok, YouTube, Instagram и Pinterest, хранит токены в KV, каждую ночь
продлевает их и обновляет фиды, а публичный канал Telegram читает без входа. Сайт при сборке забирает фиды шагом
`scripts/fetch-feeds.mjs` (`docs/FEEDS.md`). Код — `src/index.mjs` и `src/lib.mjs`, без зависимостей.

| Адрес | Что делает |
| --- | --- |
| `/login/tiktok`, `/login/youtube`, `/login/instagram`, `/login/pinterest` (пароль) | вход через сеть (один раз, нажать «Разрешить»); без пароля админки вход не начинается |
| `/callback/<сеть>` | возврат от сети; эти адреса регистрируются в приложениях |
| `/tiktok/feed.json`, `/youtube/feed.json`, `/instagram/feed.json`, `/pinterest/feed.json`, `/telegram/feed.json` | фиды для сборки (без токенов — «not connected»; Telegram без входа) |
| `/status` | итог последней синхронизации по всем сетям, последняя проверка свежих роликов (`fresh`) и `metrics` — подписчики `n` и просмотры `v` каждого фида по формулам `shared/metrics.mjs` (те же, что на сайте) |
| `POST /refresh` (пароль) | синхронизировать сеть (`platform`) или все и запустить пересборку сайта через `DEPLOY_HOOK_URL`; ответ JSON |
| `/youtube/analytics.json` (пароль) | закрытая аналитика канала YouTube (для команд `audience`, `youtube_analytics`) |
| `/youtube/captions.json` | субтитры публичных роликов YouTube для сайта (`docs/SUBTITLES.md`): `{ fetched_at, status, items: { <id>: { track_id, kind: standard \| asr, language, updated, checked_at, vtt } } }`; доступ как у фидов |
| `/instagram/account.json` (пароль) | закрытые инсайты аккаунта Instagram: демография подписчиков, охват, клики по ссылке в био (для команд `growth`, `audience`, `site`, `instagram_account`) |

Вход начинается только с паролем админки; возврат от сети (`/callback/<сеть>`) принимается по одноразовой куке состояния, которую
выдаёт этот вход. Первый вошедший аккаунт становится владельцем (ключ `<platform>:owner` в KV), чужой вход отклоняется.

## Расписание

Ночью одним выражением `0,10,20 3 * * *`: 03:00 UTC — TikTok, Instagram, Telegram; 03:10 — Pinterest; 03:20 — YouTube (сети разнесены
из-за лимитов API, группу выбирает минута). В запуске 03:10 ещё и субтитры YouTube (`ytCaptionsSync`, ниже). После синхронизации — точка истории подписчиков и просмотров (`<platform>:history`, до 730
точек, в фиде `history`) и deploy hook сайта. Свежие ролики: Тёма выкладывает по понедельникам и четвергам с 17 до 18 по Вене
(`FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS`), поэтому cron `*/5 15-20 * * 1,4` в окне и три часа после спрашивает у каждой сети
первую страницу (только id), cron `0 * * * *` — раз в час; новый id → синхронизация сети → пересборка сайта. Бесплатный план —
5 кронов на аккаунт вместе с воркером go.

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
npx wrangler secret put DASHBOARD_PASSWORD     # тот же, что у проекта Pages и воркера go
npx wrangler secret put DEPLOY_HOOK_URL        # Pages → Settings → Builds & deployments → Deploy hooks
npx wrangler deploy
```

`PINTEREST_APP_ID` и `PINTEREST_APP_SECRET` — только если Pinterest понадобится. `routes` с `custom_domain = true` создаёт запись
`social.daetotyoma.com` в DNS. Проверка: `https://social.daetotyoma.com/status`. Без командной строки: Workers & Pages → Create →
Import a repository, корневая папка `workers/social`, deploy command `npx wrangler deploy`; секреты — Settings → Variables and Secrets.
Переменные `wrangler.toml`: `SITE_URL`, `SELF_URL`, `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_USER_ID`, `TELEGRAM_CHANNEL`, `FRESH_*`.

## Что завести в сетях

| Сеть | Где | Redirect URI | Права |
| --- | --- | --- | --- |
| TikTok | developers.tiktok.com → приложение → Login Kit | `https://social.daetotyoma.com/callback/tiktok` | `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.list` |
| YouTube | console.cloud.google.com → OAuth client (Web) | `https://social.daetotyoma.com/callback/youtube` | YouTube Data API v3 (readonly), YouTube Analytics API; для субтитров — `youtube.force-ssl` (необязательное: без него фиды и аналитика работают, субтитров нет) |
| Instagram | developers.facebook.com → app → Use cases → «Manage messaging & content on Instagram» → **API setup with Unified login** (аккаунт профессиональный, в бизнес-портфолио Meta) → Facebook Login for Business → Configurations: System-user token, срок Never, актив Instagram accounts; Configuration ID → `INSTAGRAM_CONFIG_ID` | `https://social.daetotyoma.com/callback/instagram` | `instagram_basic`, `instagram_manage_insights`, `business_management` |
| Pinterest | developers.pinterest.com → My apps (бизнес-аккаунт, trial access) | `https://social.daetotyoma.com/callback/pinterest` | `user_accounts:read`, `boards:read`, `pins:read` |
| Telegram | ничего: публичная страница `t.me/s/<канал>` | — | — |

Политика конфиденциальности и условия для форм регистрации: `https://daetotyoma.com/privacy/`, `https://daetotyoma.com/terms/`.
Пока приложение Meta в режиме разработки, войти может только человек с ролью в приложении.

## Токены и данные

- TikTok: access на сутки, refresh на год, при каждом продлении новый refresh (сохраняется сразу); протух — снова `/login/tiktok`.
- YouTube: refresh-токен Google без срока, пока его не отозвать.
- Instagram: системный токен Unified login без срока; если Meta его отозвала — снова `/login/instagram`.
- Pinterest: access на 30 дней (продлевается), refresh на год.
- Сменить аккаунт: удалить ключ `<platform>:owner` в KV.
- **Инсайты аккаунта Instagram** (ключ `instagram:account`, наружу только `/instagram/account.json` под паролем; в открытой фиде их нет): охват, просмотры профиля, клики по ссылке в био и подписчики по дням за 30 дней,
  демография подписчиков (возраст, пол, страна, город). Каждая метрика — отдельным запросом; сбой одной — в `errors`, остальное живёт
  (Meta снимает метрики без предупреждения).
- **Telegram без входа**: `tgFeed` читает `TELEGRAM_PAGES` страниц `t.me/s/<канал>` (по умолчанию 10 ≈ 200 постов; подписчики, посты с
  просмотрами, старее — по `data-before` ссылки «ещё»); разбор — `parseTelegramPage` в `src/lib.mjs`, тот же у `scripts/telegram.mjs`
  сайта, тест — `tests/telegram.test.mjs` на снимке страницы; для тестов адрес подменяется `TELEGRAM_BASE`. У поста полный `text`
  (без тегов), `html` (только `a[href] b i u s code pre blockquote br`, никаких onclick/style — в страницы вставлять лишь
  экранированным) и `links`: `{ href, text, kind: text | preview | button, short }`, где `short` — ссылка ведёт на `LINK_DOMAIN`
  (`daetotyoma.com`) или его поддомен, то есть уже трекабельная. Упоминания `@имя` и хештеги в `links` не попадают.
- **Субтитры YouTube** (`ytCaptionsSync`, ключ `youtube:captions`): текст роликов для сайта, когда его нет с NAS (`docs/SUBTITLES.md`).
  Раз в ночь (03:10) берёт из `youtube:feed` до `CAPTIONS_PER_RUN` роликов (по умолчанию 15, не больше 22 — два запроса на ролик в
  лимите подзапросов запуска): сначала ни разу не проверенные, новые первыми, потом свежие (до 21 дня) без субтитров или с
  автоматическими — раз в сутки (`captionQueue` в `src/lib.mjs`). На ролик — `captions.list` (50 единиц квоты) и, если дорожка новая
  или изменилась, `captions.download?tfmt=vtt` (200 единиц): свои субтитры (`standard`) главнее автоматических (`asr`), русские —
  прочих, черновики мимо (`pickCaptionTrack`). Бекфил канала идёт сам за пару недель. Право `youtube.force-ssl` просит вход
  `/login/youtube`; токен, выданный до этого, его не имеет — тогда в `/status` (поле `captions`) «нет права на субтитры», и нужен
  повторный вход один раз. Ролики, пропавшие из публичного фида, удаляются из ключа. Ответ 403 на скачивание — дорожка закрыта
  для скачивания (пишется в `error` ролика, наружу не отдаётся).
- **История**: после каждой удачной синхронизации — `{ d, n, v }` (день, подписчики, сумма просмотров роликов фида) в `<platform>:history`; оба числа — `historyPoint` из `shared/metrics.mjs` в корне репозитория (единый источник истины: те же формулы у сайта и админки, `docs/ANALYTICS.md`).

## Защита

После 10 неверных паролей с одного IP `/login/*`, `/refresh`, `/youtube/analytics.json` и `/instagram/account.json` отвечают 429 на час.
Счётчик — в кэше Cloudflare дата-центра, а не в KV: перебор с пула адресов не тратит суточную квоту записей KV, от которой зависят
фиды и токены (сетевой лимит на 401 — правило WAF Rate limiting, `docs/SECURITY.md`). Фиды и `/status` открыты по решению Тёмы;
закрыть — секрет `FEED_TOKEN` (тогда нужен `Authorization: Bearer` или пароль, ответ с `Cache-Control: private`; сборка шлёт токен из
`SOCIAL_FEED_TOKEN`). Формы `/refresh` принимаются только от функции сайта (сервер-сервер) и same-origin; same-site (любой поддомен
зоны) не пускается. Страницы воркера — без скриптов (CSP `default-src 'none'`), `noindex`, `X-Frame-Options: DENY`.
