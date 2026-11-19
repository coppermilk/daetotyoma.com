# Воркер social.daetotyoma.com

Cloudflare Worker, который подключает аккаунты Тёмы в TikTok, Instagram и Pinterest, хранит токены в KV, каждое утро
продлевает их и обновляет ленты. Сайт при сборке забирает ленты шагами `scripts/fetch-tiktok.mjs` и
`scripts/fetch-social.mjs`. Код лежит здесь, в репозитории; прежний воркер `tiktok.daetotyoma.com` (код вне репозитория)
остаётся запасным, пока TikTok не подключён здесь.

| Адрес | Что делает |
| --- | --- |
| `/login/tiktok`, `/login/instagram`, `/login/pinterest` | вход через соцсеть (один раз, нажать «Разрешить») |
| `/callback/<сеть>` | возврат от соцсети, эти адреса регистрируются в приложениях |
| `/tiktok/feed.json`, `/instagram/feed.json`, `/pinterest/feed.json` | ленты для сборки сайта (без токенов: «not connected») |
| `/status` | итог последней синхронизации по всем сетям |

Первый вошедший аккаунт становится владельцем (ключ `<platform>:owner` в KV), чужой вход отклоняется.
Расписание: 03:00 UTC (`crons` в `wrangler.toml`). После синхронизации воркер дёргает deploy hook Cloudflare Pages,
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

## Дашборд и кнопка «Обновить»

Кнопки «Обновить» есть и на самом сайте — служебная страница `https://daetotyoma.com/admin/` (в меню её нет): формы шлют
`POST /refresh` сюда с полем `return=admin`, воркер спрашивает тот же пароль и после синхронизации возвращает на
`/admin/?msg=…` с ответом. Формы принимаются только с дашборда и с сайта (`Sec-Fetch-Site` same-origin/same-site и `Origin`).

`https://social.daetotyoma.com/dashboard` — закрытая страница (пароль из секрета `DASHBOARD_PASSWORD`, имя пользователя любое).
Сверху блок «Данные сайта»: состояние последней синхронизации по каждой сети и кнопки «Обновить» (по одной сети или все
сразу). Кнопка делает `POST /refresh`: забирает свежую ленту у сети, сохраняет её и запускает пересборку сайта через
`DEPLOY_HOOK_URL`; результат показывается на дашборде. Не чаще раза в минуту; чужие формы отклоняются (проверка
`Sec-Fetch-Site`). Ниже — аналитика YouTube за 28 дней.

## Перебор пароля

После 10 неверных паролей с одного IP дашборд, `/youtube/analytics.json` и `/refresh` отвечают `429` на час (счётчик `auth:<ip>`
в KV с таким же сроком жизни). Ленты и вход OAuth это не затрагивает.

## Закрыть ленты токеном (FEED_TOKEN)

По умолчанию `/<сеть>/feed.json` и `/status` открыты (данные публичные). Чтобы их видела только сборка сайта: секрет воркера
`FEED_TOKEN` (длинная случайная строка) и та же строка в переменных сборки проекта Pages как `SOCIAL_FEED_TOKEN` —
`scripts/fetch-tiktok.mjs` и `scripts/fetch-social.mjs` шлют её в `Authorization: Bearer`. С паролем дашборда ленты тоже
открываются (для проверки в браузере). Подробности и остальные меры — `docs/SECURITY-AUDIT.md`.
