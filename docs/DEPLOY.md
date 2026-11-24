# Cloudflare: как выложен сайт и что должно быть в аккаунте

Всё живёт в одном аккаунте Cloudflare Тёмы, зона `daetotyoma.com`. Три проекта: сайт (Pages), воркер `daetotyoma-go` (`workers/go`),
воркер `daetotyoma-social` (`workers/social`). Деплой — из ветки `main` репозитория `coppermilk/daetotyoma.com`. Другие хостинги не
поддерживаются: админка, MCP, `link.daetotyoma.com` и редирект `/links/` — Pages Functions.

## Сайт: проект Pages

- Сборка: `npm run build` (перед ним prebuild забирает фиды у воркера social), папка `dist`, Node из `.nvmrc`. Домен задаётся полем
  `site` в `astro.config.mjs` — от него зависят canonical, OG, sitemap, llms.txt и медиакит.
- Custom domains: `daetotyoma.com`, `www.daetotyoma.com`, `link.daetotyoma.com` (страница «Ссылки» живёт только там: без шапки и
  футера, с кнопкой на сайт; `/links/` на основном домене — 301 туда, `functions/links/index.js`; корень `link.` подменяет
  `functions/index.js`). HTTPS и «Always Use HTTPS» включены.
- Заголовки — `public/_headers` (кэш `/_astro/` на год, CSP, HSTS, nosniff, Referrer-Policy, Permissions-Policy); админка ставит свои.
- Переменные и секреты (Settings → Variables and Secrets, Production): `DASHBOARD_PASSWORD` (Secret, обязателен: пароль админки, им же
  сборка читает прошлый фид постов и переходы; одно значение с обоими воркерами), `BOARD_KEY` (Secret; обязателен, если NAS и Windows шлют отчёты в «Версии» — без него они получают 401, а страница «Версии» пишет об этом красным; он же «символический» пароль доски команды `/admin/dashboard/` для агентов —
  заголовок `X-Board-Key`; без него доска открыта только по паролю админки), необязательные `YOUTUBE_API_KEY` (запасной путь к YouTube), `SOCIAL_FEED_TOKEN` (только если на воркере
  задан `FEED_TOKEN`), `TIKTOK_FEED_URL`/`SOCIAL_FEED_URL` (подмена адресов фидов). По желанию binding KV `ADMIN_KV` → `daetotyoma-social`
  (общий счётчик неверных паролей).
- Email Routing: правило `board@daetotyoma.com` → Send to a Worker → `daetotyoma-go` (письма людей → доска команды от роли «почта», `workers/go/README.md`).
- Deploy hook один; его адрес — в секрете `DEPLOY_HOOK_URL` воркера social (пересборка после синхронизации фидов).
- Web Analytics: Settings → Metrics → Enabled; site tag сайта Pages — значение `CF_SITE_TAG` в `workers/go/wrangler.toml`.

## Воркер `daetotyoma-go` (короткие ссылки, события маячка, архив посещаемости)

- Custom domains: `go.`, `tiktok.`, `youtube.`, `instagram.`, `pinterest.`, `telegram.`, `letterboxd.daetotyoma.com`; Route
  `*.daetotyoma.com/*`. wrangler создаёт домены и DNS сам при деплое; `workers.dev` выключен.
- Binding D1 `DB` → база `daetotyoma-go` (переходы, события, архив; **не трогать и не удалять**). Cron `*/15 * * * *` (каждые 15 минут — обход будильника ролей; суточная работа — только в 02:30 UTC).
- Переменные из `wrangler.toml`: `SITE_URL`, `SOCIAL_URL`, `LINK_DOMAIN`, `PASS_HOSTS` = `link,www,social`, `CF_SITE_TAG`, `PROFILES`;
  только в панели (`keep_vars`): `CF_ACCOUNT_ID`, `CF_ZONE_ID`. Секреты: `DASHBOARD_PASSWORD`, `API_TOKEN` (боты), `CF_API_TOKEN` (Custom
  token только с правами Account Analytics · Read и Zone Analytics · Read), `VISITOR_SALT` (обязателен: соль кода человека на сутки,
  длинная случайная строка; без неё коды не считаются и доска команды не принимает письма и заметки), `WAKE_TOKEN_<ID РОЛИ>` (необязательны: токен запуска рутины роли, по одному секрету на роль, например `WAKE_TOKEN_SITE_LEAD`; адреса рутин лежат в репозитории, `shared/wake.mjs`; прежний общий секрет `ROLE_WAKE` тоже работает; `workers/go/README.md` → «Будильник ролей»; без них доска работает как раньше; переменные `WAKE_DRY_RUN`, `WAKE_QUIET` — там же). Локально в `.dev.vars` ещё `DEV=1`, чтобы
  маячок принимал события с `localhost`.
- **Wildcard и `PASS_HOSTS`.** Маршрут `*.daetotyoma.com/*` ловит все поддомены зоны; ему нужна одна DNS-запись, которую wrangler
  не создаёт: тип A, имя `*`, адрес `192.0.2.1`, Proxy включён. Поддомены других сервисов (`link`, `www` — сайт, `social` — воркер фидов)
  воркер пропускает на origin по списку `PASS_HOSTS` (тот же список зашит в код). Новый поддомен сервиса — сразу туда и передеплоить
  go, иначе вместо сервиса ответит 404 сокращателя.

## Воркер `daetotyoma-social` (фиды сетей)

- Custom domain `social.daetotyoma.com`; binding KV `SOCIAL` → `daetotyoma-social` (токены, фиды, история — **не трогать**).
- Кроны `0,10,20 3 * * *`, `*/5 15-20 * * 1,4`, `0 * * * *` — лимит бесплатного плана 5 кронов на аккаунт (go 1 + social 3).
- Переменные из `wrangler.toml`: `FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS`, `SITE_URL`, `SELF_URL`, `INSTAGRAM_CONFIG_ID`,
  `INSTAGRAM_USER_ID`, `TELEGRAM_CHANNEL`, `TELEGRAM_PAGES`, `LINK_DOMAIN`. Секреты: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`,
  `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `DEPLOY_HOOK_URL`, `DASHBOARD_PASSWORD`; `PINTEREST_APP_ID`/`PINTEREST_APP_SECRET` только если
  Pinterest понадобится; `FEED_TOKEN` не задавать (фиды открыты по решению Тёмы). Регистрация приложений — `workers/social/README.md`.

## DNS (всё с включённым Proxy)

`daetotyoma.com`, `www`, `link` → проект Pages; `go`, `tiktok`, `youtube`, `instagram`, `pinterest`, `telegram`, `letterboxd`, `social` —
записи воркеров (создают деплои); `*` → A `192.0.2.1`; почта — MX `route1/2/3.mx.cloudflare.net`, TXT SPF, DKIM/DMARC (Email Routing:
`hello@`, `casting@`, `pr@` → личная почта Тёмы). Записи на прежние хостинги и тестовые имена — мусор.

## Что никогда не трогать

База D1 `daetotyoma-go` (переходы не удаляются никогда — решение Тёмы), KV `daetotyoma-social`, записи Email Routing, записи DNS
сайта и воркеров, тарифы и платежи. Секреты — только в панели Cloudflare, в чат и файлы не копировать.

## Проверка после деплоя

| Адрес | Что должно быть |
| --- | --- |
| `https://daetotyoma.com/content/` | короткие видео из TikTok, Instagram и YouTube |
| `https://link.daetotyoma.com/` | страница «Ссылки» без редиректа |
| `https://social.daetotyoma.com/status` | JSON со статусами сетей (не страница 404 сокращателя) |
| `https://go.daetotyoma.com/` и `https://telegram.daetotyoma.com/` | редирект на сайт и в канал |
| `https://tiktok.daetotyoma.com/<код>` и `https://podcast.daetotyoma.com/<код>` | один и тот же ролик (второе — wildcard) |
| `https://go.daetotyoma.com/net-takoy` | обычная 404 сайта |
| `https://daetotyoma.com/admin/` | подписчики и приросты; в «Фидах» у TikTok, YouTube, Instagram «ок» |
| `https://daetotyoma.com/dashboard` | 404: публичной доски нет |
| `https://daetotyoma.com/admin/dashboard/` | «Команда»: без пароля 401, с паролем — доска-канбан, «Штат» (граф ролей), архив |
| `https://daetotyoma.com/admin/feeds/` | все фиды с адресами: сети «ок», в «Что отдаём» у постов и роликов ненулевые числа, у бэкапа ссылок — число ссылок (0 значит, сборка шла без пароля) |
| `https://daetotyoma.com/admin/analytics/site/` → «Сеть (Cloudflare)» | визитов по Web Analytics больше нуля; если 0 и есть предупреждение про `CF_SITE_TAG` — тег воркера go не тот |
| `https://daetotyoma.com/version.json`, `social.…/version.json`, `go.…/version.json` | коммит и время сборки каждой части; «Версии» в админке сверяют их с отчётами NAS и Windows |
| `https://daetotyoma.com/llms.txt`, `/media-kit.json`, `/truth.json` | текст и JSON с теми же цифрами, что на главной |

## Поиск: Search Console и Вебмастер

Сайт новый, поэтому в индексе Google его ещё нет. Чтобы он появился и стоял первым по «daetotyoma» и «da_eto_tyoma»:

1. Google Search Console → добавить свойство. Доменное (`daetotyoma.com`) подтверждается TXT-записью в DNS Cloudflare; свойство
   с префиксом (`https://daetotyoma.com/`) — метатегом: код из «HTML-тег» → `data/links.json` → `verification.google`, пересборка
   (`BaseLayout` поставит `<meta name="google-site-verification">`). Яндекс.Вебмастер — так же через `verification.yandex`.
2. В Search Console отправить карту сайта `https://daetotyoma.com/sitemap-index.xml` и запросить индексирование главной
   («Проверка URL» → «Запросить индексирование»).
3. Ссылка на `daetotyoma.com` в био TikTok, Instagram, YouTube, в описании канала Telegram и в профиле Letterboxd — главный
   сигнал для брендового запроса; на сайте профили уже стоят в `sameAs`.

Разметка на стороне сайта готова: `WebSite` и `Person` с `alternateName` («da_eto_tyoma», «daetotyoma», «Да это Тёма»),
`ProfilePage` на главной, брендовый `<title>` главной, canonical, `robots.txt` и карта сайта (`src/lib/seo.ts`, `BaseLayout`).

## Обновление данных

Фиды обновляются сами (ночью и по кнопке «Обновить» в «Фидах»); `data/audience.json` — раз в квартал руками из TikTok Studio;
`data/links.json` — почты и адреса; после правок страниц — `npm run build`, `npm run shots`, `npm run todo`.
