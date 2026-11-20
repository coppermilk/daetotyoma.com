# Cloudflare: уборка и проверка — инструкция для браузерного агента

Для Claude в Chrome или встроенного браузера Claude Desktop. Человек (Тёма) рядом и подтверждает шаги. Цель: привести аккаунт
Cloudflare в порядок после переезда коротких ссылок на поддомены (`tiktok.daetotyoma.com/n23x885`, любое слово через
wildcard-маршрут): убрать мусор, добавить недостающие записи, переменные и секреты, проверить, что всё отвечает. Код менять не
нужно, всё уже в репозитории; у воркеров деплой идёт из ветки `main`.

## Значения, которые понадобятся

| Что | Значение |
| --- | --- |
| Аккаунт | Cloudflare Тёмы, зона `daetotyoma.com` |
| Сайт | проект **Pages** сайта `daetotyoma.com`, репозиторий `coppermilk/daetotyoma.com`, ветка `main`, сборка `npm run build`, папка `dist` |
| Воркер коротких ссылок | `daetotyoma-go` (папка `workers/go`); домены `go.`, `tiktok.`, `youtube.`, `instagram.`, `pinterest.`, `telegram.`, `letterboxd.daetotyoma.com`; маршрут `*.daetotyoma.com/*` |
| Воркер лент | `daetotyoma-social` (папка `workers/social`); домен `social.daetotyoma.com` |
| Домены сайта | `daetotyoma.com`, `www.daetotyoma.com`, `link.daetotyoma.com` |
| База D1 | `daetotyoma-go` — переходы по ссылкам и архив посещаемости. **Не трогать** |
| KV | `daetotyoma-social` (id `2aacd97f6b8741228cab762e58f89be9`) — токены сетей. **Не трогать** |
| Wildcard DNS | запись `A`, имя `*`, адрес `192.0.2.1`, Proxy включён |
| Web Analytics | site tag `6d29808ecdb24557acfb0841c27219ef` — сайт Pages `daetotyoma-com.pages.dev +1` (не токен маячка `56b5…`) |
| Почта домена | `hello@`, `casting@`, `pr@daetotyoma.com` через Email Routing (записи MX и TXT) |
| Переменная PASS_HOSTS воркера go | `link,www,social` — поддомены, которые wildcard-маршрут пропускает мимо себя |
| Админка | `https://daetotyoma.com/admin/`, пароль `DASHBOARD_PASSWORD` (имя пользователя любое) |

## Правила

1. Секреты (пароли, токены, адрес deploy hook) не писать в чат и не сохранять в файлы: копировать из одного окна прямо в поле
   другого. В отчёте только названия и статусы («задан», «добавлен», «удалён»).
2. Удалять только то, что в этой инструкции названо мусором, и только после того, как показал человеку список и получил «да».
3. Никогда не трогать: базу D1 `daetotyoma-go` (переходы не удаляются никогда, это решение Тёмы), KV `daetotyoma-social`,
   записи Email Routing (MX, TXT, DKIM, DMARC), записи DNS `daetotyoma.com`, `www`, `link`, `social`, тарифы и платежи.
4. Если экран отличается от описанного (Cloudflare часто переименовывает пункты), искать пункт с тем же смыслом; если не
   находится — спросить человека, а не угадывать.
5. Если сервис просит войти или подтвердить вход кодом — остановиться и попросить человека сделать это самому.
6. Сначала раздел 1 целиком (воркеры), потом 2 (DNS), потом остальное: порядок важен, потому что домены воркеров создают сами воркеры.

## 1. Воркеры: что должно остаться и что мусор

Workers & Pages → Overview.

**Должно быть ровно три проекта:** воркер `daetotyoma-go`, воркер `daetotyoma-social`, проект Pages сайта.

**Мусор — старый воркер TikTok.** Его код не из репозитория; признаки: имя со словом tiktok или похожее, создан раньше
ноября 2026, раньше жил на `tiktok.daetotyoma.com`, внутри маршруты `/login`, `/callback`, `/feed.json`, `/status`, крон в 03:00,
своё пространство KV с токенами TikTok. Сайт к нему больше не обращается (TikTok идёт через `social.daetotyoma.com`), а домен
`tiktok.daetotyoma.com` теперь у воркера go.

1. Открыть этот воркер → Settings → Domains & Routes: доменов и маршрутов быть не должно (если есть `tiktok.daetotyoma.com` —
   значит, деплой go его не забрал; сначала удалить здесь, потом раздел 1.1 про go).
2. Settings → Bindings: запомнить имя его KV-пространства.
3. Показать человеку: «удаляю воркер <имя> и KV <имя>». После «да»: Settings → Delete worker; затем Storage & Databases → KV →
   это пространство → Delete (только если оно не привязано к `daetotyoma-social` и `daetotyoma-go`).
4. Позже (раздел 6) из приложения TikTok убрать его redirect `https://tiktok.daetotyoma.com/callback`.

Любые другие воркеры или проекты Pages с незнакомыми именами (test, hello, demo…) не удалять, а перечислить человеку.

### 1.1. Воркер `daetotyoma-go`

- Settings → Domains & Routes. Должно быть: Custom domains `go.daetotyoma.com`, `tiktok.daetotyoma.com`, `youtube.daetotyoma.com`,
  `instagram.daetotyoma.com`, `pinterest.daetotyoma.com`, `telegram.daetotyoma.com`, `letterboxd.daetotyoma.com` и Route
  `*.daetotyoma.com/*` (зона `daetotyoma.com`). `workers.dev` и
  Preview URLs — выключены. Мусор: любые другие маршруты, например `daetotyoma.com/tiktok/*`, `go.daetotyoma.com/*` как Route
  (не Custom domain), `*.workers.dev` включённый — удалить/выключить.
  Если какого-то из семи доменов нет — не создавать руками: Deployments → повторить последний деплой (или человек запускает
  `cd workers/go && npx wrangler deploy`), wrangler создаёт домены и DNS сам.
- Deployments: последний деплой должен быть из `main` не старше коммита «Сокращатель: пропускать social.daetotyoma.com мимо
  wildcard-маршрута» (20.11.2026). Если воркер подключён к репозиторию (Settings → Builds: root `workers/go`, deploy command
  `npx wrangler deploy`), деплой идёт сам при пуше; иначе попросить человека задеплоить.
- Settings → Variables and Secrets. Переменные из `wrangler.toml` (их ставит деплой): `SITE_URL`, `SOCIAL_URL`, `LINK_DOMAIN`,
  `PASS_HOSTS` = `link,www,social`, `CF_SITE_TAG`, `PROFILES`. Если `PASS_HOSTS` без `social` — деплой старый, см. выше.
  Переменные, которые задаются только здесь: `CF_ACCOUNT_ID` и `CF_ZONE_ID` — оба значения на странице домена
  `daetotyoma.com` → Overview, колонка справа, раздел API (Account ID, Zone ID). Если их нет — добавить как Variable (не Secret).
  Секреты (тип Secret):
  - `DASHBOARD_PASSWORD` — тот же пароль, что у проекта Pages и у `daetotyoma-social`. Если нет — попросить человека ввести.
  - `API_TOKEN` — для ботов, создающих ссылки; если нет — человек вводит длинную случайную строку (32+ знаков), ту же он
    отдаст своему постеру.
  - `CF_API_TOKEN` — для архива посещаемости. Если нет: My Profile (правый верх) → API Tokens → Create Token → Custom token:
    имя «daetotyoma-go analytics»; Permissions: `Account` · `Account Analytics` · `Read` и `Zone` · `Analytics` · `Read`;
    Zone Resources: Include → Specific zone → `daetotyoma.com`; Account Resources: аккаунт Тёмы. Continue → Create Token →
    скопировать и сразу вставить в секрет `CF_API_TOKEN` воркера go. Никаких шаблонов с правами Edit.
  - `VISITOR_SALT` — необязательно: случайная строка 32+ знаков (код посетителя на сутки); без неё берётся пароль.
  - `FEED_TOKEN` — **не задавать** (ленты открыты по решению Тёмы).
- Settings → Bindings: D1 `DB` → `daetotyoma-go`. Данные базы не трогать.
- Settings → Triggers (Cron): один `30 2 * * *`. Если нет — его ставит деплой. Лимит бесплатного плана — 5 кронов на аккаунт
  (go 1 + social 3); ошибка сборки «reached the Workers Free limit of 5 cron triggers» значит, что кронов больше.

### 1.2. Воркер `daetotyoma-social`

- Domains & Routes: только Custom domain `social.daetotyoma.com`; `workers.dev` выключен. Лишние маршруты — удалить.
- Bindings: KV `SOCIAL` → `daetotyoma-social`.
- Variables: `FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS`, `SITE_URL`, `SELF_URL`, `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_USER_ID`,
  `TELEGRAM_CHANNEL` (канал Telegram без `@`; его ставит деплой из `wrangler.toml`).
- Secrets, которые должны быть заданы: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`,
  `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `DEPLOY_HOOK_URL`, `DASHBOARD_PASSWORD`; `PINTEREST_APP_ID` и `PINTEREST_APP_SECRET` —
  только если Тёма хочет Pinterest (сейчас не подключён, это нормально). Чего не хватает — по `docs/SOCIAL-AGENT.md`.
- Triggers (Cron): `0,10,20 3 * * *`, `*/5 15-20 * * 1,4`, `0 * * * *`.
- Проверка: открыть `https://social.daetotyoma.com/status` — должен быть JSON, где у `tiktok`, `youtube`, `instagram` стоит
  `"ok": true`. Если вместо JSON страница «Такой короткой ссылки нет» — это отвечает воркер go: его деплой старый (см. 1.1).

## 2. DNS

Домен `daetotyoma.com` → DNS → Records. Всё, что относится к сайту и воркерам, должно быть с включённым Proxy (оранжевое облако).

**Должно быть:**

- `daetotyoma.com` и `www` → проект Pages (CNAME на `….pages.dev`), `link` → тот же проект (появляется в разделе 3.2).
- `go`, `tiktok`, `youtube`, `instagram`, `pinterest`, `telegram`, `letterboxd`, `social` — записи, которые создали воркеры для своих Custom domains
  (Cloudflare подписывает их как Worker). Если какой-то нет — не создавать руками, а задеплоить воркер (раздел 1).
- `*` → тип `A`, адрес `192.0.2.1`, Proxy включён. Если записи нет — Add record. Если есть, но Proxy выключен — включить.
  Без неё `amazon.daetotyoma.com/…` и любые другие слова перед кодом не работают.
- Почта: MX `route1/2/3.mx.cloudflare.net`, TXT `v=spf1 include:_spf.mx.cloudflare.net ~all`, DKIM/DMARC — оставить как есть.

**Мусор** (показать список, удалять после «да»): записи на прежние хостинги (`*.netlify.app`, `cname.vercel-dns.com`,
адрес `76.76.21.21`), старая запись `tiktok`, если она не от воркера go (например CNAME на `….workers.dev`), записи с
тестовыми именами, дубликаты. Записи, назначение которых непонятно, не удалять — спросить.

## 3. Сайт: проект Pages

### 3.1. Сборка и переменные

- Settings → Builds & deployments: ветка `main`, build command `npm run build`, output `dist`, Node из `.nvmrc` (ничего не менять).
- Settings → Variables and Secrets (Production):
  - `DASHBOARD_PASSWORD` (Secret) — обязателен: пароль админки; сборка им же читает прошлую ленту постов и переходы по ссылкам.
    Должен совпадать с паролем обоих воркеров.
  - `MCP_TOKENS` (Secret) — токены MCP-сервера `/mcp` для ИИ-маркетологов в виде `токен:read;токен:write` (несколько через `;`).
    Если нет — MCP отвечает 503, остальное работает. Выдаёт Тёма (`openssl rand -hex 24`), агенту не придумывать и не менять.
  - `YOUTUBE_API_KEY` (Secret) — необязательный запасной путь к YouTube; если есть, оставить.
  - **Мусор:** `TIKTOK_FEED_URL`, если указывает на `tiktok.daetotyoma.com` — удалить (этот адрес теперь сокращатель, и сборка
    останется без TikTok); `SOCIAL_FEED_TOKEN` — удалить, если на воркере нет `FEED_TOKEN`; любые переменные старых хостингов.
- Settings → Bindings: по желанию KV `ADMIN_KV` → `daetotyoma-social` (общий счётчик неверных паролей для всех дата-центров).
  Необязательно.
- Settings → Builds & deployments → Deploy hooks: должен быть один хук (его адрес стоит в секрете `DEPLOY_HOOK_URL` воркера
  social). Дубликаты не создавать. Если хука нет, а у social секрета нет — создать хук «social», ветка `main`, и вставить адрес
  в секрет `DEPLOY_HOOK_URL` воркера social, не показывая его в чате.
- После любого изменения переменных: Deployments → последний деплой → Retry deployment.

### 3.2. Домены сайта

Custom domains: `daetotyoma.com`, `www.daetotyoma.com`, `link.daetotyoma.com`. Если `link.daetotyoma.com` нет — Set up a custom
domain → ввести `link.daetotyoma.com` → Cloudflare сам создаст DNS-запись и выпустит сертификат (несколько минут).

### 3.3. Web Analytics

Settings → Metrics (Web Analytics) → должно быть Enabled (маячок вставляет Cloudflare). Проверить в Analytics & Logs →
Web Analytics → сайт `daetotyoma-com.pages.dev +1` (его создал Pages) → Manage site: site tag — последняя часть адреса страницы,
должен быть `6d29808ecdb24557acfb0841c27219ef`. Второй сайт `daetotyoma.com` с автоустановкой не нужен для архива. Если другой —
ничего не менять, сообщить в отчёте: это значение `CF_SITE_TAG` в `workers/go/wrangler.toml`, править в коде.

## 4. Безопасность — только спросив Тёму

- **Rate limiting** (Security → WAF → Rate limiting rules, одно правило на бесплатном плане): выражение
  `(http.host in {"social.daetotyoma.com" "go.daetotyoma.com"}) and (http.response.code eq 401)`, 10 запросов в минуту с
  одного IP → Block на 1 час. Безопасно для сборки и постера: они шлют правильный пароль. Если поле кода ответа недоступно —
  вариант по путям из `docs/SECURITY-AUDIT.md`.
- **Cloudflare Access** на `/admin/` пока **не включать** без отдельного решения: сборка сайта и постер Telegram читают
  `/admin/posts.json` и `/admin/links.json` по паролю, а Access вместо JSON покажет им страницу входа; тогда ленте постов
  понадобится отдельное приложение Access с политикой Bypass для этих двух путей. Промпт для Access — в конце
  `docs/SECURITY-AUDIT.md`, применять только вместе с этой оговоркой.
- Пароль админки длинный (20+ знаков) и нигде больше не используется; если его когда-то пересылали в чатах — сменить сразу в
  трёх местах: Pages, `daetotyoma-go`, `daetotyoma-social` (одно и то же значение).

## 5. Уборка в самой админке

Открыть `https://daetotyoma.com/admin/` (пароль вводит человек).

1. «Ссылки» → кнопка «Завести ссылки на все видео». В сообщении будут «создано», «старых имён заменено», «старых имён без
   переходов удалено»: это и есть уборка старых имён вида `tt-…`; имена с переходами остаются ради истории.
2. «Трафик» → «Собрать сейчас» (после того как задан `CF_API_TOKEN`): в строке статуса должно появиться «Последний сбор …,
   дней обновлено: N». Если ошибка с текстом про токен — проверить права токена из раздела 1.1.
3. «Обзор»: у TikTok, YouTube и Instagram должно стоять «синхронизация ок»; Pinterest «не подключено» — нормально.
4. В конце — «Обновить всё и пересобрать сайт»: через 1–3 минуты на `https://daetotyoma.com/content/` в коротких видео
   снова должны быть плееры TikTok и Instagram, а не только YouTube.

## 6. Приложение TikTok (developers.tiktok.com, вход делает человек)

В приложении «Да это Тёма» → Login Kit → Redirect URI: оставить `https://social.daetotyoma.com/callback/tiktok`, удалить
`https://tiktok.daetotyoma.com/callback` (старый воркер). Больше ничего не менять.

## 7. Финальная проверка в браузере

| Адрес | Что должно быть |
| --- | --- |
| `https://social.daetotyoma.com/status` | JSON со статусами сетей |
| `https://go.daetotyoma.com/` | редирект на сайт |
| `https://tiktok.daetotyoma.com/` | редирект на профиль TikTok |
| `https://telegram.daetotyoma.com/` | редирект в канал Telegram (так ссылаются страницы сайта) |
| `https://go.daetotyoma.com/net-takoy` | обычная страница 404 сайта («Этот адрес неверный»), а не отдельная страница сокращателя |
| `https://tiktok.daetotyoma.com/<код>` (код любой ссылки из раздела «Посты») | редирект на ролик |
| `https://podcast.daetotyoma.com/<тот же код>` | тот же ролик (работает wildcard); ошибка DNS — нет записи `*` |
| `https://link.daetotyoma.com/` | страница «Ссылки» без редиректа |
| `https://daetotyoma.com/content/` | короткие видео из TikTok, Instagram и YouTube |
| `https://daetotyoma.com/admin/links/` | таблица ссылок, без сообщения про 401 |
| `https://daetotyoma.com/admin/traffic/` | цифры за период, а не «как включить архив» |

## Отчёт в конце

Таблица по разделам: что удалено (имена), что добавлено (имена записей, переменных, секретов без значений), что проверено и
совпало, что отличается и требует решения Тёмы. Значения секретов и адрес deploy hook в отчёт не попадают.
