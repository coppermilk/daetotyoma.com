# Cloudflare: как выложен сайт и что должно быть в аккаунте

Всё живёт в одном аккаунте Cloudflare Тёмы, зона `daetotyoma.com`. Три проекта: сайт (Pages), воркер `daetotyoma-go` (`workers/go`),
воркер `daetotyoma-social` (`workers/social`). Деплой — из ветки `main` репозитория `coppermilk/daetotyoma.com`. Другие хостинги не
поддерживаются: админка, MCP, `link.daetotyoma.com` и редирект `/links/` — Pages Functions.

## Сайт: проект Pages

- Сборка: `npm run build` (перед ним prebuild забирает фиды у воркера social), папка `dist`, Node из `.nvmrc`. Домен сайта выводится из
  `data/links.json` (`shared/site.mjs`, `site` в `astro.config.mjs`) — от него зависят canonical, OG, sitemap, llms.txt и медиакит.
- Custom domains: `daetotyoma.com`, `www.daetotyoma.com`, `link.daetotyoma.com` (страница «Ссылки» живёт только там: без шапки и
  футера, с кнопкой на сайт; `/links/` на основном домене — 301 туда, `functions/links/index.js`; корень `link.` подменяет
  `functions/index.js`). HTTPS и «Always Use HTTPS» включены.
- Заголовки — `public/_headers` (кэш `/_astro/` на год, CSP, HSTS, nosniff, Referrer-Policy, Permissions-Policy); админка ставит свои.
- **Кодировка ответов.** Pages отдаёт файл из `dist` со своим типом: `text/*` — с `charset=utf-8`, а JSON, XML, манифест, SVG и JS —
  без него, и телефон показывает кириллицу кракозябрами; заголовок из `Response` эндпоинта Astro в статическую сборку не попадает.
  Поэтому правило одно, по расширению, а не по файлам: блок `/*.<расширение>` с `Content-Type: <тип>; charset=utf-8` в `public/_headers`
  на каждый текстовый тип из `TEXT_TYPES` (`scripts/lib/charset.mjs` — там же двоичные расширения). HTML правилом не накрыть
  (адреса «/папка/»), его Pages отдаёт с charset сам. Второй `Content-Type` на тот же путь нельзя: Pages склеит значения через
  запятую. Проверка сборки — `scripts/charset-check.mjs` в `postbuild` (и `npm run charset`): каждому текстовому файлу `dist` — ровно
  один такой тип, тело читается как UTF-8 без кракозябр (UTF-8, прочитанный как latin-1), новое расширение без класса в `charset.mjs` роняет сборку. Живьём —
  `npm run charset:live` (ниже, «Проверка после деплоя»). Функции (админка, MCP, `/tgedit.json`) и воркеры ставят тип с charset в
  своём `Response` сами.
- Переменные и секреты (Settings → Variables and Secrets, Production): `DASHBOARD_PASSWORD` (Secret, обязателен: пароль админки — вход
  человека; пока пароль у воркеров не выключен, значение одно с обоими воркерами — на нём держится откат `WORKER_TRANSPORT=http`),
  `BUILD_KEY` (Secret: ключ сборки, то же значение у обоих воркеров — «Границы доверия» ниже), `VERSIONS_KEY` (Secret;
  обязателен, если NAS и Windows шлют отчёты в «Состояние» — без него они получают 401, а страница «Состояние» пишет об этом красным; на доску
  команды не действует), необязательный `GITHUB_TOKEN` (Secret: запасной путь чтения для строки «в main на GitHub»; основной — токен воркера go). Привязки
  (Settings → Bindings): сервисы `GO_API` → `daetotyoma-go` и `SOCIAL_API` → `daetotyoma-social`, оба на точку входа `Internal`
  (функции ходят в воркеры по ним, без адреса и без пароля), и KV `ADMIN_KV` → `daetotyoma-admin` — своё пространство сайта
  (с 11.12.2026; до того сайт делил пространство `SOCIAL` с воркером social): счётчик неверных паролей, список скрытых страниц
  сайта, контент-план Тёмы (ключ `content:plan`), правки прав, решения по склейке и счётчики админки — без неё переключатель
  «Настройки» → «Страницы сайта» пишет, что скрывать некуда, а «Контент-план» — что плану негде жить. Больше ничего: адреса сайта и воркеров здесь не задаются,
  они выводятся из `data/links.json`. Полный список секретов и настроек всех трёх частей — `docs/SECRETS.md`.
- Функции Pages и статика: `functions/_middleware.js` (скрытые страницы, «Страницы сайта» в админке; карта сайта — один файл `/sitemap.xml`,
  старые `/sitemap-index.xml` и `/sitemap-N.xml` — 301 на него; 404 на адресах `.xml` — с типом `text/html`, а не `application/xml` из `public/_headers`) стоит в корне, поэтому функции
  запускаются на всех адресах, кроме перечисленных в `public/_routes.json` (`exclude`: `/_astro/*`, картинки, видео, `t.js` и прочая
  статика) — их Cloudflare отдаёт без функции. Новая папка статики в `public/` — строкой в `exclude` (лимит — 100 правил на оба списка).
- Email Routing: правило для доски не нужно — воркер go письма отклоняет.
- Deploy hook один; его адрес — в секрете `DEPLOY_HOOK_URL` воркера social (пересборка после синхронизации фидов).
- Web Analytics: Settings → Metrics → Enabled; site tag сайта Pages — значение `CF_SITE_TAG` в `workers/go/wrangler.toml`.

## Воркер `daetotyoma-go` (короткие ссылки, события маячка, архив посещаемости)

- Custom domains: `go.`, `tiktok.`, `youtube.`, `instagram.`, `pinterest.`, `telegram.`, `letterboxd.daetotyoma.com`; Route
  `*.daetotyoma.com/*`. wrangler создаёт домены и DNS сам при деплое; `workers.dev` выключен.
- Binding D1 `DB` → база `daetotyoma-go` (переходы, события, архив; **не трогать и не удалять**). Workflow `daetotyoma-mcp-tasks`
  (привязка `MCP_TASKS`, задачи MCP): заводится сам при деплое по `[[workflows]]` в `wrangler.toml`, руками ничего не нужно; откат —
  убрать блок и `npx wrangler workflows delete daetotyoma-mcp-tasks`. Cron `*/15 * * * *` (каждые 15 минут — обход будильника ролей; суточная работа — только в 02:30 UTC).
- Переменные из `wrangler.toml`: `CF_SITE_TAG`; только в панели (`keep_vars`): `CF_ACCOUNT_ID`, `CF_ZONE_ID`. Секреты: `DASHBOARD_PASSWORD`,
  `VISITOR_SALT` (обязателен: соль кода человека на сутки, длинная случайная строка; без неё коды не считаются и доска команды не
  принимает заметки), `CF_API_TOKEN` (Custom token только с правами Account Analytics · Read и Zone Analytics · Read),
  `WAKE_TOKENS` (необязателен: один JSON-файл с токенами запуска рутин всех ролей, образец — `wake-tokens.example.json`; адреса
  рутин хранятся в карточках ролей в «Штате» (стартовые — в репозитории, `shared/wake.mjs`); `workers/go/README.md` → «Будильник ролей»; без них будильник молчит, доска работает; переменные `WAKE_DRY_RUN`, `WAKE_QUIET`, `WAKE_NONSTOP` — там же). Адреса, домен ссылок и профили соцсетей в переменные не выносятся:
  их выводит `shared/site.mjs` из `data/links.json`. Локально в `.dev.vars` ещё `DEV=1`, чтобы маячок принимал события с `localhost`.
- **Wildcard и поддомены сервисов.** Маршрут `*.daetotyoma.com/*` ловит все поддомены зоны; ему нужна одна DNS-запись, которую wrangler
  не создаёт: тип A, имя `*`, адрес `192.0.2.1`, Proxy включён. Поддомены других сервисов (`link`, `www` — сайт, `social` — воркер фидов)
  воркер пропускает на origin по списку `SERVICE_SUBDOMAINS` в `shared/site.mjs`. Новый поддомен сервиса — сразу туда и передеплоить
  go, иначе вместо сервиса ответит 404 сокращателя.

## Воркер `daetotyoma-social` (фиды сетей)

- Custom domain `social.daetotyoma.com` (`routes` в `wrangler.toml`), `workers.dev` выключен; binding KV `SOCIAL` → `daetotyoma-social` (токены, фиды, история — **не трогать**).
- Кроны `0 3 * * *` (ночь одним запуском), `*/5 15-20 * * 1,4`, `0 * * * *`. Аккаунт на платном плане Workers: до 1000 кронов на аккаунт, сейчас их
  четыре (go 1 + social 3).
- Переменные из `wrangler.toml`: `FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS`, `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_USER_ID`,
  `TELEGRAM_PAGES`. Секреты: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `PINTEREST_APP_ID`,
  `PINTEREST_APP_SECRET`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `DEPLOY_HOOK_URL`, `DASHBOARD_PASSWORD`, `GOOGLE_PICKER_KEY` (выбор ролика с Диска в «Автопостинге»). Канал Telegram, адрес
  сайта и воркера, домен ссылок — из `data/links.json`. Фиды открыты по решению Тёмы, закрывающего секрета у них нет. Регистрация
  приложений — `workers/social/README.md`.
- **Автопостинг** (этап 1, №374): binding R2 `AUTOPOST` → бакет `daetotyoma-autopost` — временная копия ролика до публикации. Бакет
  создаётся один раз до деплоя воркера с этой привязкой: `npx wrangler r2 bucket create daetotyoma-autopost` (иначе деплой social упадёт).
  Публичного адреса у бакета пока нет — он нужен Meta на этапе 2. Ключ Picker: Google Cloud Console → проект клиента `YOUTUBE_CLIENT_ID` →
  включить Google Picker API и Google Drive API → «Credentials» → «Create credentials» → «API key», ограничения — HTTP referrer
  `https://daetotyoma.com/*` и API Google Picker; в том же клиенте OAuth — источник JavaScript `https://daetotyoma.com`; ключ —
  `npx wrangler secret put GOOGLE_PICKER_KEY` в `workers/social`. Откат: убрать блок `[[r2_buckets]]` и передеплоить; очередь в KV не мешает.
- **Файлы переписки** (№647): binding R2 `FILES` в `workers/go` → бакет `daetotyoma-files` — вложения к заметкам, срок хранения 90 дней после удаления.
  Бакет создаётся один раз до деплоя воркера go: `npx wrangler r2 bucket create daetotyoma-files` (иначе деплой go упадёт). Без привязки команды
  файлов отвечают `files.storage_missing`. Откат: убрать блок `[[r2_buckets]]` и передеплоить; таблица `files` в D1 безвредна.

## Границы доверия: привязки, ключ сборки, переключатели

Порядок включения (`docs/ARCHITECTURE.md`, фаза 1). Каждый шаг отдельно, после каждого — «Проверка после деплоя»; пока шаг не сделан,
работает прежний путь по адресу с паролем.

1. **Точки входа** `Internal` у обоих воркеров — в коде (`workers/go/src/internal.mjs`, `workers/social/src/main.mjs`), выезжают
   обычным деплоем. Без них привязку объявить нельзя: Cloudflare не свяжет сервис с точкой входа, которой у него ещё нет.
2. **Привязки воркеров друг к другу** — блоки `[[services]]` в их `wrangler.toml` (`GO_API` у social, `SOCIAL_API` у go, `entrypoint =
"Internal"`); деплой — слиянием в `main`.
3. **Привязки сайта** `GO_API` и `SOCIAL_API` — в настройках проекта Pages (Settings → Bindings → Service binding) или файлом настроек
   Pages, скачанным командой `wrangler pages download config`: написанный руками файл стёр бы переменные, которых в нём нет.
   Привязка действует с новой выкладки, не сразу. Каким путём сайт ходит сейчас, показывает поле `transport` команды `versions`
   (`go`, `social`: `binding` или `http`) и строка в «Состояние» → «Для разработчика».
4. **Ключ сборки** `BUILD_KEY` — одно и то же значение секретом у go, social и проекта Pages (у Pages его читают и сборка, и функция
   фида постов). Длинная случайная строка; в чат и файлы не копировать. Порядок: сначала воркеры, потом Pages. Первая сборка
   с ключом читает прошлый фид постов у выкладки, которая ключа ещё не знает, — получит отказ, и у старых скетчей могут смениться
   id постов (`docs/ANNOUNCE.md`: постер выложит их заново). Поэтому на одну выкладку рядом с ключом ставится переменная
   `ANNOUNCE_PREVIOUS=https://daetotyoma.com/posts.json` (открытая копия того же фида); после выкладки переменная удаляется, и
   следующая сборка читает `/admin/posts.json` уже ключом. Проверка — строки лога сборки `[go] коротких ссылок: N` и
   `[announce] в предыдущем фиде N постов` без предупреждений «не прочитан» и «не получены».
5. **Закрыть пароль снаружи** — переменная `API_PASSWORD=off` у go и у social, когда шаги 2–4 подтверждены: в логах воркеров нет
   входов по паролю. Каждый такой вход оба воркера пишут в лог строкой `auth: password <метод> <путь>` (`passwordLoginLine` в
   `shared/auth.mjs`; ключ сборки и вход по привязке её не пишут). Смотреть: Cloudflare → воркер → Observability, поиск по
   `auth: password` за неделю — срок, за который отрабатывают все кроны и недельные запуски ролей; строк нет — выключать.
   Вход в сети с этого шага — только кнопкой в «Подключениях» (адрес входа в админке), `/login/<сеть>` у воркера перенаправляет
   туда же; локальная сборка на компьютере Тёмы читает закрытые данные только с `BUILD_KEY` в окружении.
6. **Убрать пароль из воркеров** — удалить секрет `DASHBOARD_PASSWORD` у go и у social, когда у владельческих подключений OAuth
   в базе не осталось отпечатков прежнего вида (`SELECT COUNT(*) FROM oauth_grants WHERE revoked_at IS NULL AND pw NOT LIKE 'p2:%'`
   — ноль). С этого шага пароль живёт в одном месте — у проекта Pages, и его смена — одно действие.
7. **Ключ подписи сайта** `ADMIN_SESSION_KEY` у проекта Pages (`openssl rand -hex 32`), если ещё не задан: с ним ключ
   подтверждений MCP не зависит от пароля.
8. **Своё пространство KV у сайта** — `daetotyoma-admin` вместо общего с воркером social. Ключи сайта узнаются по началу имени:
   `usage:`, `content:`, `site:`, `access:`, `video:`, `commands:`, `today:`, `auth:`; воркеры этих ключей не читают. Перенос:
   создать пространство, скопировать ключи сайта со сроками хранения, сверить байт в байт, переключить привязку `ADMIN_KV`,
   выложить, после выкладки донести то, что успело измениться в старом пространстве.

Состояние аккаунта на 11.12.2026: шаги 1–4, 7 и 8 сделаны (`versions`: `transport` — `binding` у go и у social; сборка читает
ключом; у сайта своё пространство KV, 25 ключей перенесены и сверены). Шаги 5 и 6 ждут недели логов без строки `auth: password`:
у воркера social логи запросов включены только с этой даты. Копии ключей сайта в пространстве `SOCIAL` оставлены как точка
отката шага 8; удалить их можно после той же недели.

Откат любого шага: `WORKER_TRANSPORT=http` у проекта Pages возвращает сайт на адрес с паролем без деплоя кода (переменная, как и
привязка, действует с новой выкладки: Deployments → Retry deployment); убрать `API_PASSWORD` — воркер снова принимает пароль;
убрать `BUILD_KEY` у Pages — сборка берёт пароль, как раньше; вернуть `ADMIN_KV` на пространство `SOCIAL` — сайт читает прежние
копии своих ключей. Быстрее всего — откат выкладки в панели Pages (Deployments → Rollback): прежняя выкладка живёт со своими
привязками и переменными.

## DNS (всё с включённым Proxy)

`daetotyoma.com`, `www`, `link` → проект Pages; `go`, `tiktok`, `youtube`, `instagram`, `pinterest`, `telegram`, `letterboxd`, `social` —
записи воркеров (создают деплои); `*` → A `192.0.2.1`; почта — MX `route1/2/3.mx.cloudflare.net`, TXT SPF, DKIM/DMARC (Email Routing:
`hello@`, `casting@`, `pr@` → личная почта Тёмы). Другие записи (хостинги, тестовые имена) — мусор.

## CI: ворота качества

`.github/workflows/ci.yml` идёт на каждом PR и на `main`. Четыре задания и итоговое `ci` — его требует защита ветки `main`
(Settings → Branches → `main` → Require status checks → `ci`); без зелёного `ci` PR не сливается. Секретов заданиям не нужно.

| Задание  | Что проверяет                                                                                                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test`   | `npm test`                                                                                                                                                                                                       |
| `types`  | `npm run check` (`astro check`), `npm run typecheck` (`tsc` с `checkJs` по `shared/`, реестру команд и всему, что они импортируют; `tsconfig.check.json`) и `npm run format:check` (код отформатирован Prettier) |
| `build`  | `npm run build` с `BUILD_OFFLINE=1`: сборка без сети на снимке `data/truth.json`, затем `truth-check` и `charset-check`; после сборки `git diff --exit-code` — сборка не меняет отслеживаемые файлы              |
| `bundle` | оба воркера (`wrangler deploy --dry-run`) и функции Pages (`wrangler pages functions build`) собираются; версия wrangler закреплена в workflow, ничего не деплоится                                              |

Зелёные галочки сборок Cloudflare у PR — это не тесты: они говорят только, что предпросмотр собрался. Локально то же самое:
`npm test && npm run check && npm run typecheck && npm run format:check && BUILD_OFFLINE=1 npm run build`.

**Формат кода** — Prettier одной настройкой (`.prettierrc.json`, версия закреплена в `package.json`): перед коммитом `npm run format`.
Форматируется только код (`.js`, `.mjs`, `.ts`); `.astro`, стили, markdown и данные — нет (тексты страниц не должны меняться ни на
байт). Генерируемые файлы и фикстуры — в `.prettierignore`. Коммиты первого переформатирования записаны в `.git-blame-ignore-revs`:
GitHub пропускает их в blame сам, локально — `git config blame.ignoreRevsFile .git-blame-ignore-revs`. Снимки в `data/` обновляет `npm run snapshot` (сборка с живыми лентами
и `SNAPSHOT_WRITE=1`); обычная сборка их не трогает.

## Обновления зависимостей

Dependabot (`.github/dependabot.yml`): по понедельникам в 06:00 по Вене — PR с обновлениями npm в корне, `workers/go` и `workers/social`.
MCP SDK (`@modelcontextprotocol/*`) идёт отдельным PR и проверяется по `docs/MCP.md`, «Транспорт»; остальное — одним общим PR.
Точные версии остаются точными (`versioning-strategy: increase`). Сливает тимлид сайта после зелёных `npm test` и `npm run check`;
слияние в `main` — это деплой. Мажор, который ломает peer другой зависимости (`npm ci` падает на ERESOLVE), — в `ignore` того же
файла с причиной в комментарии; сейчас там `typescript` (мажоры — до поддержки в `@astrojs/check`).

## Что никогда не трогать

База D1 `daetotyoma-go` (переходы и события маячка — 48 месяцев, затем суммы по дням: `workers/go/src/retention.mjs`), KV `daetotyoma-social`, записи Email Routing, записи DNS
сайта и воркеров, тарифы и платежи. Секреты — только в панели Cloudflare, в чат и файлы не копировать.

## Проверка после деплоя

| Адрес                                                                               | Что должно быть                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://daetotyoma.com/content/`                                                   | короткие видео из TikTok, Instagram и YouTube                                                                                                                                                                                                                          |
| `https://link.daetotyoma.com/`                                                      | страница «Ссылки» без редиректа                                                                                                                                                                                                                                        |
| `https://social.daetotyoma.com/status`                                              | JSON со статусами сетей (не страница 404 сокращателя)                                                                                                                                                                                                                  |
| `https://go.daetotyoma.com/` и `https://telegram.daetotyoma.com/`                   | редирект на сайт и в канал                                                                                                                                                                                                                                             |
| `https://tiktok.daetotyoma.com/<код>` и `https://podcast.daetotyoma.com/<код>`      | один и тот же ролик (второе — wildcard)                                                                                                                                                                                                                                |
| `https://go.daetotyoma.com/net-takoy`                                               | обычная 404 сайта                                                                                                                                                                                                                                                      |
| `https://daetotyoma.com/admin/`                                                     | без пароля 401; с паролем — переход на первый экран, «Контент-план» (`/admin/content/plan/`)                                                                                                                                                                           |
| `https://daetotyoma.com/admin/analytics/growth/`                                    | подписчики и приросты по сетям                                                                                                                                                                                                                                         |
| `https://daetotyoma.com/dashboard`                                                  | 404: публичной доски нет                                                                                                                                                                                                                                               |
| `https://daetotyoma.com/admin/team/board/`                                          | «Команда» → «Доска»: без пароля 401, с паролем — доска-канбан; «Штат» (граф ролей) — `/admin/team/staff/`                                                                                                                                                              |
| `https://daetotyoma.com/admin/settings/connections/`                                | «Подключения»: у TikTok, YouTube, Instagram «ок»; цепочки «откуда берётся» — `/admin/settings/connections/sources/`: у постов и роликов ненулевые числа, у бэкапа ссылок — число ссылок (0 значит, сборка шла без пароля)                                              |
| `https://daetotyoma.com/admin/analytics/site/` → «Сеть (Cloudflare)»                | визитов по Web Analytics больше нуля; если 0 и есть предупреждение про `CF_SITE_TAG` — тег воркера go не тот                                                                                                                                                           |
| `https://daetotyoma.com/version.json`, `social.…/version.json`, `go.…/version.json` | коммит и время сборки каждой части; «Состояние» в админке сверяет их с отчётами NAS и Windows                                                                                                                                                                          |
| `https://daetotyoma.com/llms.txt`, `/media-kit.json`, `/truth.json`                 | текст и JSON с теми же цифрами, что на главной                                                                                                                                                                                                                         |
| `npm run charset:live` (из корня репозитория)                                       | «ок»: карта сайта, все её страницы, текстовые файлы `public/` и эндпоинты `src/pages/*.<ext>.ts` — тип с `charset=utf-8`, тело в UTF-8. Выход 1 — список адресов; запускавший пишет `version_report` (сайт, `event=error`, первая строка списка)                       |
| `https://daetotyoma.com/media-kit/`                                                 | медиакит по-английски на один экран: те же числа, что в `/media-kit.json` (`src/lib/mediakit.ts` → `mediaKit()`), без русского меню и подвала сайта (сверху «← daetotyoma.com», подвал по-английски), под числами — сети со ссылками на профили; Ctrl+P — один лист A4 |

## Поиск: Search Console и Вебмастер

Сайт новый, поэтому в индексе Google его ещё нет. Чтобы он появился и стоял первым по «daetotyoma» и «da_eto_tyoma»:

1. Google Search Console → добавить свойство. Доменное (`daetotyoma.com`) подтверждается TXT-записью в DNS Cloudflare; свойство
   с префиксом (`https://daetotyoma.com/`) — метатегом: код из «HTML-тег» → `data/links.json` → `verification.google`, пересборка
   (`BaseLayout` поставит `<meta name="google-site-verification">`). Яндекс.Вебмастер — так же через `verification.yandex`. Bing Webmaster Tools — `verification.bing` (метатег `msvalidate.01`; можно импортировать свойство из Search Console).
   `robots.txt` явно разрешает ИИ-ботов (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Google-Extended, Applebot-Extended и др.); в Cloudflare
   («Security» → «Bots» → «AI Crawl Control») блокировка ИИ-ботов должна быть выключена, иначе правило из файла перекрывается.
   Языковые версии `/en/` и `/de/` связаны hreflang в `<head>` и в `sitemap.xml`. Публичный `POST /api/brief` живёт в воркере go — после изменений его надо передеплоить.
2. В Search Console отправить карту сайта `https://daetotyoma.com/sitemap.xml` и запросить индексирование главной
   («Проверка URL» → «Запросить индексирование»).
3. Ссылка на `daetotyoma.com` в био TikTok, Instagram, YouTube, в описании канала Telegram и в профиле Letterboxd — главный
   сигнал для брендового запроса; на сайте профили уже стоят в `sameAs`.

4. IndexNow (Bing, Yandex и другие поисковики протокола; Google его не читает): после каждого пуша в `main` GitHub Actions
   (`.github/workflows/indexnow.yml` → `scripts/indexnow.mjs`) ждёт, пока `/version.json` покажет этот коммит, и отправляет на
   `api.indexnow.org` все адреса из карты сайта; код ответа (200 или 202 — принято) — в логе job «IndexNow». Ключ публичный по
   протоколу — файл `public/<ключ>.txt`, тот же ключ — `INDEXNOW_KEY` в скрипте; секретов нет. Руками: `node scripts/indexnow.mjs --dry-run`.

Разметка на стороне сайта готова: `WebSite` и `Person` с `alternateName` («da_eto_tyoma», «daetotyoma», «Да это Тёма»),
`ProfilePage` на главной, брендовый `<title>` главной, canonical, `robots.txt` и карта сайта (`src/lib/seo.ts`, `BaseLayout`).

## Обновление данных

Фиды обновляются сами (ночью и по кнопке «Обновить» в «Фидах»); `data/audience.json` — раз в квартал руками из TikTok Studio;
`data/links.json` — почты и адреса; после правок страниц — `npm run build`, `npm run shots`, `npm run todo`.
