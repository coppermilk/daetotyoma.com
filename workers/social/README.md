# Воркер social.daetotyoma.com

Cloudflare Worker, который подключает аккаунты Тёмы в Instagram и Pinterest, хранит токены в KV, каждое утро
продлевает их и обновляет ленты. Сайт при сборке забирает ленты шагом `scripts/fetch-social.mjs`.
Устроен как воркер TikTok (`tiktok.daetotyoma.com`), только код лежит здесь, в репозитории.

| Адрес | Что делает |
| --- | --- |
| `/login/instagram`, `/login/pinterest` | вход через соцсеть (один раз, нажать «Разрешить») |
| `/callback/instagram`, `/callback/pinterest` | возврат от соцсети, эти адреса регистрируются в приложениях |
| `/instagram/feed.json`, `/pinterest/feed.json` | ленты для сборки сайта (без токенов: «not connected») |
| `/status` | итог последней синхронизации по обеим сетям |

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

- **Instagram** (аккаунт должен быть профессиональным — Creator или Business): developers.facebook.com → Create app →
  добавить продукт **Instagram** → «API setup with Instagram login» → App ID и App secret приложения Instagram.
  В настройках бизнес-логина вписать OAuth redirect URI `https://social.daetotyoma.com/callback/instagram`.
  Пока приложение в режиме разработки, войти может только аккаунт из App roles → Instagram testers (принять
  приглашение в Instagram → Settings → Apps and websites → Tester invites). Права: `instagram_business_basic`,
  `instagram_business_manage_insights`.
- **Pinterest** (бизнес-аккаунт): developers.pinterest.com → My apps → Create app → trial access → App id и App secret;
  Redirect URIs: `https://social.daetotyoma.com/callback/pinterest`. Права: `user_accounts:read`, `boards:read`, `pins:read`.

Политика конфиденциальности и условия для форм регистрации: `https://daetotyoma.com/privacy/`, `https://daetotyoma.com/terms/`.

## Токены

- Instagram: длинный токен на 60 дней, воркер продлевает его, когда осталось меньше 30 дней (продление возможно
  только у токена старше суток). Если токен всё же истёк — снова `/login/instagram`.
- Pinterest: access-токен на 30 дней (продлевается, когда осталось меньше 7), refresh-токен на год — потом снова `/login/pinterest`.
- Сменить аккаунт: удалить ключ `<platform>:owner` в KV (Cloudflare → Workers & Pages → KV → SOCIAL).
