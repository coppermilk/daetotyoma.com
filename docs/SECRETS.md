# Секреты и настройки: единый список

Здесь записано всё, что код читает из окружения: секреты Cloudflare, переменные и привязки. Это **единственный список**: другие
документы на него ссылаются и своих списков не ведут. Тест `tests/secrets.test.mjs` сверяет список с кодом в обе стороны: код не
может читать то, чего здесь нет, а здесь не может остаться то, чего код не читает. Новый секрет — сначала строка здесь.

Документ не публикуется на `/developers/` (в `RESOURCES` его нет): имена секретов на публичных страницах не называем.

## Правила

- **Одно значение — одно место.** Адрес сайта и воркеров, домен коротких ссылок, профили соцсетей и канал Telegram живут только в
  `data/links.json`; `shared/site.mjs` выводит из них всё остальное, и ему же пользуются сайт, функции Pages, оба воркера, сборка и
  скрипты. Нужные поля JSON выписывает в `shared/links.gen.mjs` скрипт `npm run site` (его же гоняет `prebuild`): сборщик Pages Functions
  на Cloudflare не читает JSON с атрибутом импорта. Файл не править руками; расхождение с `data/links.json` ловит `tests/secrets.test.mjs`. В переменных Cloudflare и в `wrangler.toml` этих значений нет. Адреса рутин ролей — `shared/wake.mjs`, схема команды —
  `shared/org.mjs`, формулы цифр — `shared/metrics.mjs`.
- **Секрет живёт только в Cloudflare** (и в `.dev.vars` на своём компьютере). В репозитории, в логах, в страницах и в ответах команд
  их нет; `.dev.vars`, `.immich.env` лежат в `.gitignore`.
- **Нет запасных путей.** Если что-то можно настроить двумя способами, остаётся один (так убраны `ROLE_WAKE`, токен для ботов,
  токен фидов, ключ YouTube API — см. «Убрано»).
- Значение в `wrangler.toml` бывает только у того, чего нет больше нигде (окна публикаций, id аккаунта Instagram, site tag).

Виды: **секрет** — Cloudflare → Secret; **переменная** — не секрет, в `wrangler.toml` или в панели; **привязка** — binding (D1, KV);
**локально** — только `.dev.vars`, `.immich.env` или командная строка, в Cloudflare не задаётся; **платформа** — выставляет сам
Cloudflare или CI.

## Сайт (Cloudflare Pages: `functions/`)

| Имя | Вид | Обязателен | Для чего |
| --- | --- | --- | --- |
| `DASHBOARD_PASSWORD` | секрет | да | пароль админки; им же функции ходят в воркеры go и social, пока нет привязок `GO_API` и `SOCIAL_API`; из него же сайт выводит эпоху владельца для воркера go (подключения OAuth гаснут при смене пароля) и, пока не задан `ADMIN_SESSION_KEY`, ключ подписи вопросов MCP (`requestState`, `docs/MCP.md`, «Подтверждения») |
| `VERSIONS_KEY` | секрет | если NAS и Windows шлют отчёты | узкий ключ отчётов о версиях: только `PUT /admin/versions/<проект>` и `PUT /admin/versions/<проект>/<вид>` — сообщение во входящие, вид из разрешённых (заголовок `X-Board-Key`, имя заголовка прежнее); на админку, доску и данные не действует; то же значение лежит на NAS (`key_file`) и Windows (`VERSIONS_KEY` в `.env`) |
| `IFTTT_KEY` | секрет | если апплеты IFTTT шлют события | узкий ключ IFTTT, отдельный от `VERSIONS_KEY`: только `PUT /admin/versions/ifttt/<вид>` для видов `mail-in` и `video-new` (заголовок `X-Board-Key`, в адресе не действует); на отчёты версий, другие виды, админку, доску и данные не действует; то же значение — в заголовке апплетов IFTTT |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | секрет | нет | вход в админку через Google (`functions/_lib/google-login.mjs`): OAuth-клиент «Web application» в Google Cloud, адрес возврата — `/admin/auth/google/callback` сайта; без всех четырёх строк входа через Google нет, работает пароль |
| `ADMIN_SESSION_KEY` | секрет | нет | ключ подписи сайта: cookie входа через Google и cookie state/PKCE (HMAC-SHA256, `functions/_lib/session.mjs`) и подтверждения MCP (`requestState`: свой ключ выводится из него с меткой назначения, `functions/_lib/mcp-server.mjs`); случайная строка 32+ байт, больше нигде; смена — все входы через Google гаснут, незавершённые подтверждения MCP (до 10 минут) задаются заново. Пока не задан — входа через Google нет, а ключ подтверждений выводится из пароля админки |
| `ADMIN_GOOGLE_EMAILS` | секрет | нет | кого пускать через Google: точные адреса через запятую, без масок; адрес убран — его сессия гаснет на следующем запросе |
| `GITHUB_TOKEN` | секрет | нет | запасной путь для строки «в main на GitHub» в «Версиях»: основной — токен воркера go (`GET /api/upstream`), поэтому здесь его можно не задавать; если задан — чтение Contents |
| `ADMIN_KV` | привязка | нет | общий счётчик неверных паролей, список скрытых страниц сайта (ключ `site:hidden-pages`, «Настройки» → «Страницы сайта»; без привязки скрыть страницу нельзя) и контент-план Тёмы (ключ `content:plan`, «Контент» → «Очередь» → «Контент-план»; без привязки план негде хранить); своё пространство KV сайта `daetotyoma-admin` (с 11.12.2026; воркеры его не читают, ключи сайта — `docs/DEPLOY.md`, «Границы доверия», шаг 8) |
| `ASSETS` | платформа | да | статика Pages |
| `GO_API`, `SOCIAL_API` | привязка | нет | service bindings на внутренний вход (`Internal`) воркеров go и social: с ними функции ходят в воркеры без сети и без пароля (`workerFetch` в `functions/_lib/html.mjs`); без них — по адресу воркера с паролем, как раньше |
| `WORKER_TRANSPORT` | переменная | нет | `http` — не пользоваться привязками `GO_API` и `SOCIAL_API` (рубильник отката фазы 1); не задана — привязки, если есть |
| `BUILD_KEY` | секрет | нет | узкий ключ сборки: открывает только `GET /admin/posts.json` (прошлый фид постов); то же значение — у воркеров go и social и в окружении сборки |
| `GO_URL`, `SOCIAL_URL` | локально | нет | только `.dev.vars`: локальная админка ходит в локальные воркеры; по умолчанию `shared/site.mjs` |
| `ADMIN_PSEUDO` | локально | нет | `1` — админка пускает псевдоязык (`?lang=qps`, шаг М5 в `docs/ARCHITECTURE.md`): фразы каталогов транслитерацией, чтобы найти слова, зашитые в код; задают только предпросмотр (`npm run admin:preview -- --pseudo`) и тесты, в Cloudflare не задавать |

### Вход через Google: настройка (5 минут, один раз)

1. console.cloud.google.com → APIs & Services → OAuth consent screen: тип External, имя «daetotyoma admin», свой адрес в Test users
   (публиковать приложение не нужно — входит только Тёма).
2. Credentials → Create credentials → OAuth client ID → Web application; Authorized redirect URIs — ровно
   `https://daetotyoma.com/admin/auth/google/callback`. Скопировать Client ID и Client secret.
3. Cloudflare → Workers & Pages → проект сайта → Settings → Variables and Secrets → Production, четыре секрета: `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `ADMIN_SESSION_KEY` (вывод `openssl rand -hex 32`), `ADMIN_GOOGLE_EMAILS` (свой Gmail). Затем Deployments →
   последний деплой → Retry deployment.
4. На этом аккаунте Google — двухфакторная защита (ключ или приложение, не SMS): вход через Google открывает админку.

## Воркер go (`workers/go/`)

| Имя | Вид | Обязателен | Для чего |
| --- | --- | --- | --- |
| `DASHBOARD_PASSWORD` | секрет | да, пока сайт ходит по адресу | пароль админки на время перехода (после включения привязок сайта и `API_PASSWORD=off` секрет у воркера удаляется): вход в `/api/*` снаружи (HTTP Basic, имя любое) и сверка владельческих подключений OAuth прежнего вида; новые сверяются по эпохе, которую присылает сайт (`workers/go/README.md`, «OAuth для MCP») |
| `API_PASSWORD` | переменная | нет | `off` — закрытый `/api/*` снаружи по паролю больше не отвечает: остаются внутренний вход по привязке и ключ сборки на его адресе; включать после того, как сайт перешёл на привязку |
| `BUILD_KEY` | секрет | нет | узкий ключ сборки (Bearer): только `GET /api/links` |
| `SOCIAL_API` | привязка | нет | service binding на внутренний вход воркера social: фоновые задачи MCP (`tasks.mjs`) зовут его без пароля |
| `VISITOR_SALT` | секрет | да | соль кода человека на сутки; без неё коды не считаются, доска не принимает заметки |
| `CF_API_TOKEN` | секрет | нет | архив посещаемости и расход AI Gateway для стопа запусков (№454, `gateway.mjs`): права Account Analytics · Read и Zone Analytics · Read |
| `CF_ACCOUNT_ID`, `CF_ZONE_ID` | переменная | нет | идентификаторы аккаунта и зоны (не секреты), задаются в панели; `keep_vars` не даёт деплою их стереть |
| `CF_SITE_TAG` | переменная | нет | site tag Web Analytics сайта, `wrangler.toml` |
| `CF_API_BASE` | локально | нет | адрес API Cloudflare для тестов |
| `WAKE_TOKENS` | секрет | нет | один JSON-файл со всеми токенами запуска рутин: `{"id роли": "токен"}` (образец — `wake-tokens.example.json`, проверка — `npm run wake:tokens`, разбор — `parseTokens` в `shared/wake.mjs`); адреса рутин — `shared/wake.mjs`; нет файла — будильник молчит |
| `GITHUB_TOKEN` | секрет | нет | запуск будильником агентов Actions с выбранной в карточке моделью (не `default`): точечный токен GitHub (Fine-grained, один репозиторий сайта, право Actions: Read and write, больше ничего); по нему воркер запускает workflow `agent` для ролей из `.github/agents.json` вместо рутины (`shared/agent-registry.mjs` → `AGENT_RUN`); нет токена — такие роли будит только ручной запуск во вкладке Actions. Этим же токеном воркер читает последний коммит main для строки «в main на GitHub» в «Версиях» (`GET /api/upstream`): для этого токену нужно ещё право Contents: Read. Отдельный от одноимённого секрета Pages (запасной путь) |
| `WAKE_DRY_RUN`, `WAKE_QUIET`, `WAKE_NONSTOP` | переменная | нет | сухой режим будильника; тихие часы по Вене (`23-7`, `off`); `on` — без тихих часов и потолков для агентов, действует только вместе со стопом по лимиту (`workers/go/README.md`, «Защита») |
| `DEV` | локально | нет | `DEV=1` в `.dev.vars`: маячок принимает события с `localhost` |
| `DB` | привязка | да | база D1 `daetotyoma-go` |
| `FILES` | привязка | нет | бакет R2 `daetotyoma-files`: байты файлов переписки с агентами (`files.mjs`, команды `file_put` · `file_get` · `file_list` · `file_delete`); нет привязки — команды файлов отвечают «хранилище не подключено». Ссылку на файл (`/f/<id>`) подписывает ключ, выведенный из `VISITOR_SALT` с меткой назначения, отдельного секрета нет. Бакет заводит Тёма: `npx wrangler r2 bucket create daetotyoma-files`; строка привязки в `wrangler.toml` — отдельный PR (его сливает Тёма) |
| `MCP_TASKS` | привязка | нет | Workflow `daetotyoma-mcp-tasks` (`tasks.mjs`, `flow.mjs`, блок `[[workflows]]` в `wrangler.toml`): долгие команды MCP (`refresh`, `traffic_sync`, `sync_links`) у клиентов, объявивших задачи; нет привязки — команды выполняются сразу, как раньше |
| `CF_VERSION_METADATA` | платформа | да | версия деплоя для `/version.json` |

## Воркер social (`workers/social/`)

| Имя | Вид | Обязателен | Для чего |
| --- | --- | --- | --- |
| `DASHBOARD_PASSWORD` | секрет | да, пока сайт ходит по адресу | пароль админки на время перехода (после включения привязок сайта и `API_PASSWORD=off` секрет у воркера удаляется): вход человека на `/login/<сеть>` и закрытые адреса воркера снаружи (`/refresh`, `/instagram/account.json`, `/youtube/analytics.json`, `/autopost/*`, `/autocomment.json`); им же воркер зовёт go, пока нет привязки `GO_API` |
| `API_PASSWORD` | переменная | нет | `off` — воркер пароль не принимает: закрытые адреса отвечают только привязке и ключу сборки, а `/login/<сеть>` отправляет браузер на адрес входа в админке (`shared/connections.mjs`, `loginUrl`); включать после того, как сайт перешёл на привязку |
| `BUILD_KEY` | секрет | нет | узкий ключ сборки (Bearer): только `GET /instagram/account.json` |
| `GO_API` | привязка | нет | service binding на внутренний вход воркера go: событие «ролик вышел» (`events.mjs`) уходит без пароля |
| `DEPLOY_HOOK_URL` | секрет | да | пересборка сайта после синхронизации фидов (deploy hook проекта Pages) |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | секрет | да | приложение TikTok |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | секрет | да | приложение Meta |
| `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET` | секрет | да | приложение Pinterest (нужны обе записи вместе) |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | секрет | нет | Threads App ID и Threads App Secret приложения Meta (use case «Access the Threads API»): вход `/login/threads` и публикация роликов очереди в Threads; без них остальные сети публикуются как раньше, вход Threads отвечает «не настроен» |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | секрет | да | вход Тёмы в YouTube: данные канала и закрытая аналитика; тот же клиент OAuth даёт токен выбора файла автопостинга (право `drive.file`, в клиенте — источник JavaScript `https://daetotyoma.com`), а вход `/login/youtube?drive=1` — право читать Диск (`drive.readonly`) для подхвата новых роликов из папки |
| `GOOGLE_PICKER_KEY` | секрет | нет | ключ API Google Picker (проект Google того же клиента `YOUTUBE_CLIENT_ID`, ограничение — HTTP referrer `https://daetotyoma.com/*` и Google Picker API): выбор ролика с Диска на странице «Автопостинг»; без ключа очередь видна, выбор файла выключен |
| `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_USER_ID` | переменная | да | Facebook Login for Business и id аккаунта (не секреты), `wrangler.toml` |
| `FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS` | переменная | да | окна публикаций для опроса свежих роликов, `wrangler.toml` |
| `TELEGRAM_PAGES` | переменная | нет | сколько страниц канала читать назад, `wrangler.toml` |
| `CAPTIONS_PER_RUN` | переменная | нет | сколько роликов YouTube проверять на субтитры за ночь (по умолчанию 30, не больше 36 — квота YouTube Data API), `docs/SUBTITLES.md` |
| `TELEGRAM_BASE` | локально | нет | адрес t.me для тестов и разработки |
| `SOCIAL` | привязка | да | KV `daetotyoma-social`: токены сетей, фиды, журнал |
| `AUTOPOST` | привязка | нет | R2 `daetotyoma-autopost`: временная копия ролика автопостинга до публикации (после публикации или отмены удаляется); без неё очередь видна, ставить ролики нельзя |
| `CF_VERSION_METADATA` | платформа | да | версия деплоя для `/version.json` |

## Сборка и скрипты (`src/`, `scripts/`, `astro.config.mjs`)

| Имя | Вид | Обязателен | Для чего |
| --- | --- | --- | --- |
| `DASHBOARD_PASSWORD` | секрет | да | тот же секрет Pages: сборка читает закрытые данные воркеров (инсайты Instagram, список коротких ссылок, прошлый фид постов); на компьютере Тёмы строка состояния Claude Code (`scripts/limit-status.mjs`) берёт его из окружения или `.dev.vars` в корне проекта и шлёт процент лимита в блок «Лимиты и стоп запусков» страницы «Расход» — без пароля она только показывает проценты |
| `BUILD_KEY` | секрет | нет | узкий ключ сборки (`scripts/build-auth.mjs`): три чтения — список коротких ссылок у go, инсайты Instagram у social, прошлый фид постов у сайта; задан — сборка ходит им, а не паролем |
| `ANNOUNCE_PREVIOUS` | локально | нет | файл или адрес прошлого фида постов вместо `/admin/posts.json`; у проекта Pages — только на одну выкладку при первом включении `BUILD_KEY` (`docs/DEPLOY.md`, «Границы доверия», шаг 4) |
| `BUILD_OFFLINE` | локально | нет | `BUILD_OFFLINE=1`: сборка без сети — ленты не запрашиваются, цифры берутся из снимка `data/truth.json` (`src/lib/snapshot.ts`); так собирает CI (`.github/workflows/ci.yml`), результат не зависит от живых воркеров |
| `ADMIN_BUILD_LOCALE`, `ADMIN_PSEUDO` | локально | нет | `ADMIN_BUILD_LOCALE=qps` вместе с `ADMIN_PSEUDO=1` — страницы админки, которые рисует сборка («Видео», «Документы»), выходят на псевдоязыке (`src/lib/admin-build.ts`); задаёт только `node scripts/admin-pseudo-build.mjs`, обычная сборка рисует их по-русски |
| `SNAPSHOT_WRITE` | локально | нет | `SNAPSHOT_WRITE=1`: сборка переписывает отслеживаемые снимки `data/truth.json`, `data/youtube.json`, `data/instagram-views.json`; выставляет только `npm run snapshot` (`scripts/snapshot.mjs`), обычная сборка отслеживаемые файлы не меняет |
| `IMMICH_URL`, `IMMICH_KEY` | локально | нет | `.immich.env`: поиск фото и выгрузка альбома |
| `SHOTS_DIR` | локально | нет | куда `npm run shots` кладёт снимки |
| `FILMCRAFT_ROOT` | локально | нет | `.nas.env` на компьютере Тёмы: корень папок FilmCraft на NAS для `npm run subs` (субтитры роликов, `docs/SUBTITLES.md`) |
| `TELEGRAM_BASE` | локально | нет | адрес t.me для `npm run telegram` |
| `AGENT_SECRETS`, `GITHUB_ENV` | платформа | нет | `scripts/agents.mjs` в workflow `agent`: секрет репозитория с ключами агентов (ниже, «GitHub Actions») и файл, через который ключи попадают в следующие шаги запуска |
| `OPENAI_MODEL`, `OPENAI_API_KEY`, `PILOT_ROLE_TOKEN` | платформа | нет | `scripts/openai-role.mjs` в workflow `openai-role`: модель запуска (вход workflow), ключ OpenAI API с месячным лимитом расходов и токен роли пилота на модели OpenAI — два секрета репозитория GitHub (Settings → Secrets and variables → Actions); в логе только usage ответа |
| `CF_PAGES_BRANCH`, `CF_PAGES_COMMIT_SHA`, `GITHUB_REF_NAME`, `GITHUB_SHA`, `WORKERS_CI_BRANCH`, `WORKERS_CI_COMMIT_SHA` | платформа | нет | ветка и коммит сборки для `/version.json` |

## Что повторяется и почему

Имя может стоять в двух разделах только здесь:

- `DASHBOARD_PASSWORD` — один пароль в трёх секретах Cloudflare (Pages, go, social): сервисы узнают друг друга по нему. Сборка читает
  тот же секрет Pages. Смена пароля — три правки.
- `CF_VERSION_METADATA` — привязка платформы у обоих воркеров.
- `TELEGRAM_BASE` — один и тот же тестовый адрес для воркера и скрипта выгрузки.

## GitHub Actions (секреты репозитория, не Cloudflare)

Задаётся руками в GitHub: Settings → Secrets and variables → Actions. `.github/agents.json` описывает провайдеров (`providers`: id, название,
OpenAI-совместимый `baseURL`) и агентов (id, роль на доске, модель «провайдер/модель», зона записи `allow`; любой агент — не только кодер: пустая зона значит «файлы не менять», результат — отчёт на доске). Агент не привязан к провайдеру:
модель меняют записью в файле или полем `model` при запуске; новый провайдер — одна запись в `providers` и ключ в секрете. Провайдер `cloudflare` — Cloudflare AI Gateway (шлюз `default`, OpenAI-совместимый `/compat`): модель пишется «cloudflare/<провайдер>/<модель>»,
например `cloudflare/anthropic/claude-sonnet-5-5`, а `cloudflare/dynamic/<маршрут>` отдаёт выбор модели маршруту шлюза (запасная модель, лимит расходов).
Ключ этого провайдера в `AGENT_SECRETS` — токен шлюза (Cloudflare → AI → AI Gateway → Authentication); ключи Anthropic, AWS и других хранятся в самом шлюзе
(BYOK), в GitHub их класть не нужно. Лимит расходов, запасные модели и просмотр трат — в настройках шлюза (Spend limits, Dynamic routing), в репозитории их нет. Агенты не делятся на «кодеров» и «остальных»: от других отличается только зона записи `allow` (доступ к репозиторию GitHub). Имя маршрута шлюза — нейтральный псевдоним семейства модели (сейчас на шлюзе один маршрут `ergo`: Amazon Bedrock, `global.amazon.ergo-1.0`, лимит 2 USD в сутки на каждое значение `agent` в `cf-aig-metadata`; `sonnet`, `haiku` появятся, когда в шлюзе будет ключ Anthropic), без слов «сильная» и «лёгкая»: что сегодня сильное, завтра станет лёгким. Провайдера и запасные варианты (Anthropic → Bedrock → Vertex) переключают в самом маршруте шлюза; вышла новая модель — маршрут перенаправляют, а имя и `agents.json` не меняются. Любой агент, аналитик или кодер, выбирает любое имя из своего списка `models`. Модель агента можно менять с сайта: раннер перед стартом читает карточку роли (`team` → `me.model`) и берёт выбранную модель, только если она есть в списке `models` этого агента в `agents.json`. Выбирают её в карточке роли («Запуск и доступ» → «Модель»): выпадающий список, где `default` — работа по подписке Anthropic (Claude Code), а остальное — подключённые модели из `models` агента; список на сайт попадает через `shared/agents.gen.mjs` (`npm run agents:gen`, prebuild). Выбор применяется сразу, щелчок в рутине и задача Тёме не нужны (команда `team_wake` сама ставит признак `applied`, вызывающий его не задаёт). Выбирают по дереву команды (`team_wake`: ceo и начальник отдела — прямым подчинённым, себе нельзя, Тёма — любому), а список `models` правит только PR: руководитель выбрать вне списка не может. Порядок: поле `model` при запуске → модель из карточки (если в списке) → `model` из `agents.json`; без списка `models` выбор с сайта не применяется. Сайт недоступен — запуск идёт на модели из файла. Запуск агента по событиям доски: `default` в карточке — работа по подписке Anthropic, будит рутина Claude Code (как всех ролей), оплаты за токены нет. Выбранная модель из списка `models` — запуск в Actions на ней, оплата за токены через шлюз: тогда воркер go (будильник, `workers/go/src/wake.mjs`) запускает workflow `agent` по секрету `GITHUB_TOKEN` воркера go, в задачу кладёт тот же указатель-сигнал, что и рутинам; модель раннер берёт из карточки роли. Без выбора модели в Actions запуск идёт только вручную (вкладка Actions) и на модели из `agents.json`.
У провайдера с полем `metadataHeader` (у `cloudflare` — `cf-aig-metadata`) раннер шлёт `{agent, role}`, чтобы траты в аналитике шлюза видны по агентам; текст задачи не уходит.
Инструкции в
файле нет — её отдаёт сайт по токену роли, как всем ролям.

| Имя | Вид | Обязателен | Для чего |
| --- | --- | --- | --- |
| `AGENT_SECRETS` | секрет | да | один JSON: `{"providers": {"<id провайдера>": "ключ"}, "tokens": {"<id агента>": "dt_… токен роли"}}`. Ключ нужен каждому провайдеру, которым пользуются; токен роли обязателен каждому агенту (без него сайт не отдаст бриф и правила, запуск не начнётся). Как `WAKE_TOKENS`: новое — новая запись в этом JSON, а не новый секрет |

## Токены ролей (не секреты Cloudflare)

- **Токен роли для сайта** (`dt_…`): выдаётся в «Штате», в базе только его хэш; живёт в окружении рутины `site:<id>` как сетевой секрет
  для `daetotyoma.com` (заголовок Authorization, Bearer). Сервер сайта к сессии роли подключает строка `ROUTINE_SETUP_LINE` в скрипте
  настройки того же окружения (скачивает `/routine-setup.mjs` с сайта, репозиторий не нужен): в нём и в настройках Claude Code только `Bearer dummy`, токен подставляет прокси (`docs/MCP.md`, «Рутины ролей»).
- **Токен роли `userbot`** (`dt_…`, тот же вид токена): у постера Telegram на NAS (minion2) — строка `SITE_BOARD_TOKEN` в `.env` userbot.
  Им userbot кладёт черновик автопоста на доску (тред №314, тег `для-audience-head`) и читает ответ через `/mcp`; публикует только
  после «да» роли audience-head по подписи сервера (minion2, `minions/userbot/README.md`). Выдаёт Тёма в «Штате»; без него черновики ждут.
- **Токен запуска рутины** (`sk-ant-oat01-…`): выпускается в самой рутине (триггер API); одна строка в файле токенов — секрете воркера go `WAKE_TOKENS`. Настоящий файл `wake-tokens.json` лежит только у Тёмы (в `.gitignore`), в репозитории — образец с пустыми значениями.

## Убрано

Если что-то из этого осталось в панели Cloudflare, это мусор: код его не читает, удалить. Тест не даёт вернуть их в код.

- `ROLE_WAKE` — JSON `{роль: {url, token}}` с адресами и токенами; вместо него файл `WAKE_TOKENS` (только токены: адреса задач лежат в репозитории).
- `WAKE_TOKEN_<ID РОЛИ>` — секрет на каждую роль; вместо них один файл `WAKE_TOKENS`.
- `MCP_TOKENS` — запасной вход в MCP у Pages; входят только токены ролей из «Штата».
- `API_TOKEN`, `GO_API_TOKEN` — токен для ботов воркера go; сборка и боты ходят по паролю админки.
- `FEED_TOKEN`, `SOCIAL_FEED_TOKEN` — закрытие фидов social; фиды открыты, данные публичные.
- `YOUTUBE_API_KEY`, `YOUTUBE_API_BASE`, `YOUTUBE_CHANNEL`, `YOUTUBE_PAGE`, `YOUTUBE_FEED` — второй источник данных YouTube и скрытые подмены: данные даёт воркер social, канал — `data/links.json`.
- `BOARD_KEY` — другое имя `VERSIONS_KEY` (ключ отчётов о версиях): к доске команды ключ отношения не имеет.
- `SOCIAL_FEED_URL`, `TIKTOK_FEED_URL` — подмена адресов фидов; адрес воркера — `shared/site.mjs`.
- `SITE_URL`, `LINK_DOMAIN`, `PASS_HOSTS`, `PROFILES`, `SELF_URL`, `TELEGRAM_CHANNEL` — повторяли `data/links.json`; их выводит `shared/site.mjs`.

Отдельно, не по именам: `VERSIONS_KEY` бывает только у сайта на Pages (воркеры go и social его не читают); `ADMIN_KV` у Pages смотрит
на своё хранилище KV с именем `daetotyoma-admin`, а не на `SOCIAL` воркера social (отдельной привязки `SOCIAL` у Pages нет); `SOCIAL_URL` у воркера go нет.
