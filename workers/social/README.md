# Воркер social.daetotyoma.com

Cloudflare Worker, который подключает аккаунты Тёмы в TikTok, YouTube, Instagram и Pinterest, хранит токены в KV, каждое утро
продлевает их и обновляет ленты, а публичный канал Telegram читает без входа. Сайт при сборке забирает ленты шагами `scripts/fetch-tiktok.mjs` и
`scripts/fetch-social.mjs`. Код лежит здесь, в репозитории; прежний воркер `tiktok.daetotyoma.com` (код вне репозитория)
остаётся запасным, пока TikTok не подключён здесь.

| Адрес | Что делает |
| --- | --- |
| `/login/tiktok`, `/login/instagram`, `/login/pinterest` | вход через соцсеть (один раз, нажать «Разрешить») |
| `/callback/<сеть>` | возврат от соцсети, эти адреса регистрируются в приложениях |
| `/tiktok/feed.json`, `/youtube/feed.json`, `/instagram/feed.json`, `/pinterest/feed.json`, `/telegram/feed.json` | ленты для сборки сайта (без токенов: «not connected»; Telegram — без входа) |
| `/status` | итог последней синхронизации по всем сетям |

Первый вошедший аккаунт становится владельцем (ключ `<platform>:owner` в KV), чужой вход отклоняется.
Расписание: 03:00, 03:10 и 03:20 UTC одним выражением `0,10,20 3 * * *` (`crons` в `wrangler.toml`; сети разнесены по запускам
из-за лимита запросов, группу выбирает минута: 03:00 — TikTok, Instagram и Telegram, 03:10 — Pinterest, 03:20 — YouTube). На бесплатном плане Workers не больше 5 кронов на аккаунт вместе с воркером go. После синхронизации воркер дёргает deploy hook Cloudflare Pages,
если задан секрет `DEPLOY_HOOK_URL`, и сайт пересобирается сам.

## Деплой (один раз, с компьютера)

```bash
cd workers/social
npm i -g wrangler        # или npx wrangler …
wrangler login
wrangler kv namespace create SOCIAL
```

Полученный `id` вписать в `wrangler.toml` (`[[kv_namespaces]]`). Все ключи — секретами (они переживают
переустановку воркера и в файлы не попадают):

```bash
wrangler secret put TIKTOK_CLIENT_KEY
wrangler secret put TIKTOK_CLIENT_SECRET
wrangler secret put INSTAGRAM_APP_ID
wrangler secret put INSTAGRAM_APP_SECRET
wrangler secret put PINTEREST_APP_ID
wrangler secret put PINTEREST_APP_SECRET
wrangler secret put DEPLOY_HOOK_URL     # Pages → Settings → Builds & deployments → Deploy hooks
wrangler deploy
```

`routes` с `custom_domain = true` сам создаст запись `social.daetotyoma.com` в DNS Cloudflare.
Проверка: `https://social.daetotyoma.com/status`. Локальная проверка без деплоя: `npm run check` в этой папке
(`wrangler deploy --dry-run`).

**Без командной строки** (через браузер, для агента — `docs/SOCIAL-AGENT.md`): Cloudflare умеет собирать воркер прямо из
GitHub — Workers & Pages → Create → Workers → Import a repository, корневая папка `workers/social`, команда деплоя
`npx wrangler deploy`; пространство KV создаётся в разделе KV, его id вписывается в `wrangler.toml` через редактор
GitHub, секреты задаются в Settings → Variables and Secrets воркера.

## Что завести в соцсетях

- **TikTok** (приложение уже есть, см. `docs/TIKTOK.md`): в TikTok for Developers → приложение → Login Kit → Redirect URI
  добавить `https://social.daetotyoma.com/callback/tiktok` (старый `https://tiktok.daetotyoma.com/callback` можно оставить).
  Client key и Client secret — из того же окружения (Sandbox `site-build`).

- **Instagram** (аккаунт должен быть профессиональным — Creator или Business, и входить в бизнес-портфолио Meta):
  developers.facebook.com → Create app → use case «Manage messaging & content on Instagram» → подключить бизнес-портфолио →
  Use cases → Customize → **API setup with Unified login** (с конца октября 2026 новым приложениям «Instagram login» не дают).
  Facebook Login for Business → Configurations → Create configuration: System-user access token, срок Never, актив
  Instagram accounts (обязательный), права `instagram_basic`, `instagram_manage_insights`, `business_management`
  (их сначала добавить в use case → Permissions and features). Configuration ID — в `wrangler.toml` (`INSTAGRAM_CONFIG_ID`,
  не секрет). Redirect URL `https://social.daetotyoma.com/callback/instagram` — в той же странице Unified login.
  Секреты `INSTAGRAM_APP_ID` и `INSTAGRAM_APP_SECRET` — App ID и App secret самого приложения Meta (App settings → Basic).
  Пока приложение в режиме разработки, войти может только человек с ролью в приложении (App roles).
- **Pinterest** (бизнес-аккаунт): developers.pinterest.com → My apps → Create app → trial access → App id и App secret;
  Redirect URIs: `https://social.daetotyoma.com/callback/pinterest`. Права: `user_accounts:read`, `boards:read`, `pins:read`.

Политика конфиденциальности и условия для форм регистрации: `https://daetotyoma.com/privacy/`, `https://daetotyoma.com/terms/`.

## Токены

- TikTok: access-токен на сутки, refresh-токен на год, при каждом продлении TikTok выдаёт новый refresh-токен и отзывает
  старый, воркер сохраняет его сразу. Если протух — снова `/login/tiktok`.
- Instagram: системный токен Unified login без срока действия, продлевать не нужно. Если Meta его отзовёт (смена
  пароля, удаление приложения из портфолио) — снова `/login/instagram`.
- Pinterest: access-токен на 30 дней (продлевается, когда осталось меньше 7), refresh-токен на год — потом снова `/login/pinterest`.
- Сменить аккаунт: удалить ключ `<platform>:owner` в KV (Cloudflare → Workers & Pages → KV → SOCIAL).

## Telegram без входа, история подписчиков, инсайты аккаунта Instagram

- **Telegram.** Публичный канал читается с веб-версии `t.me/s/<канал>` (переменная `TELEGRAM_CHANNEL` в `wrangler.toml`, без ключей
  и входа): подписчики и три страницы последних постов с просмотрами → KV `telegram:feed`, наружу `/telegram/feed.json`, в `/status`
  строка `telegram`, в `/refresh` — `platform=telegram`. Разбор страницы — `parseTelegramPage` в `src/lib.mjs`, тот же, что у
  `scripts/telegram.mjs` сайта. Для тестов адрес t.me подменяется переменной `TELEGRAM_BASE`.
- **История подписчиков.** После каждой удачной синхронизации любой сети — точка «подписчики на сегодня» в KV `<сеть>:history`
  (до 730 точек), в ленте поле `history: [{ d, n }]`; админка сайта показывает рост за 7 дней.
- **Аккаунт Instagram.** В ленту Instagram добавляется `account`: охват, просмотры профиля, клики по ссылке в био и подписчики по
  дням за 30 дней (`daily`, `totals`) и демография подписчиков (`demographics` по возрасту, полу, стране и городу). Каждая метрика —
  отдельным запросом, сбой одной попадает в `errors`, остальное живёт: Meta снимает метрики без предупреждения. Нужно право
  `instagram_manage_insights` (уже в списке прав приложения).

## Кнопка «Обновить» и аналитика YouTube

Своего дашборда у воркера нет: всё показывает общая админка сайта `https://daetotyoma.com/admin/` (Pages Function, тот же пароль
`DASHBOARD_PASSWORD`). Раздел «Обзор» делает `POST /refresh` сюда (поле `platform`: сеть или `all`) — воркер забирает свежую
ленту, сохраняет её, запускает пересборку сайта через `DEPLOY_HOOK_URL` и отвечает JSON `{ ok, message }`; раздел «YouTube»
читает `/youtube/analytics.json`. Оба адреса — под паролем, формы принимаются только от функции сайта и same-origin.

## Перебор пароля

После 10 неверных паролей с одного IP дашборд, `/youtube/analytics.json` и `/refresh` отвечают `429` на час (счётчик `auth:<ip>`
в KV с таким же сроком жизни). Ленты и вход OAuth это не затрагивает.

## Закрыть ленты токеном (FEED_TOKEN)

По умолчанию `/<сеть>/feed.json` и `/status` открыты (данные публичные). Чтобы их видела только сборка сайта: секрет воркера
`FEED_TOKEN` (длинная случайная строка) и та же строка в переменных сборки проекта Pages как `SOCIAL_FEED_TOKEN` —
`scripts/fetch-tiktok.mjs` и `scripts/fetch-social.mjs` шлют её в `Authorization: Bearer`. С паролем дашборда ленты тоже
открываются (для проверки в браузере). Подробности и остальные меры — `docs/SECURITY-AUDIT.md`.

## Свежие ролики по расписанию публикаций

Тёма выкладывает ролики по понедельникам и четвергам с 17 до 18 по Вене, поэтому воркер ждёт их по расписанию, а не опрашивает
сети круглые сутки (`docs/ANNOUNCE.md` сайта). Переменные `FRESH_SLOTS = "mon,thu 17:00-18:00"`, `FRESH_TZ`, `FRESH_WATCH_HOURS = "3"`
в `wrangler.toml`; cron `*/5 15-20 * * 1,4` (UTC с запасом на смену времени) в окне и три часа после него каждые пять минут
спрашивает у каждой сети первую страницу (только id) и сравнивает с лентой в KV; cron `0 * * * *` делает то же раз в час. Новый
id → полная синхронизация сети → пересборка сайта. Последняя проверка — поле `fresh` в `/status` (`at`, `reason`, `found`, `errors`,
`deployed`); в админке сайта строка под карточками сетей в «Обзоре».
