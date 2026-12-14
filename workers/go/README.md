# go.daetotyoma.com — короткие ссылки со статистикой

Сокращатель ссылок для постов Тёмы: `tiktok.daetotyoma.com/n23x885`, `telegram.daetotyoma.com`, `go.daetotyoma.com/<имя>` сразу
переводит на нужный адрес и записывает переход: когда, откуда (страна, город, приложение), с какого устройства. Тот же воркер хранит
события маячка сайта, архив посещаемости, доску команды и роли, будильник ролей, версии проектов и входящие с машин.
Cloudflare Workers + D1, зависимостей нет. Код — `src/*.mjs`. Этот документ — описание API и механики воркера; его же показывают
`/developers/` и ресурс MCP `docs://golinks`.

Правило: **у каждого ролика в каждой сети своя ссылка** (сервис заводит их сам). Из Telegram и части приложений referrer не приходит
(такие переходы — `app = direct`), и источник понятен только по имени ссылки.

## Что происходит при переходе

1. Имя — часть пути после слэша, без учёта регистра и завершающего слэша. Адрес назначения берётся из D1 и держится в памяти
   экземпляра воркера минуту (промах не кэшируется). Неизвестное имя воркер пробует понять сам: профиль из `PROFILES`, код ролика в
   любой папке и с любым словом впереди, чужой адрес в поддоменной форме (см. «Имя ссылки»).
2. Ответ — `302` сразу, `Cache-Control: no-store, private`, `X-Robots-Tag: noindex`; параметры короткой ссылки (`?utm_source=bio`)
   дописываются к адресу назначения.
3. Запись о переходе — после ответа (`waitUntil`); её сбой на переход не влияет и пишется в лог (`go: запись перехода: …`).
4. Неизвестное имя — страница 404 сайта со статусом 404: воркер берёт её у сайта (`SITE_URL/-/short-link-not-found`) раз в час и
   ставит `<base>` на сайт; сайт не ответил — короткая запасная страница.
5. Корень `go.daetotyoma.com/` ведёт на главную сайта; корень поддомена-слова (`telegram.daetotyoma.com/`, `revolut.daetotyoma.com/`)
   — на ссылку с этим именем или профиль, иначе на главную. `/robots.txt` запрещает `/api`, `/favicon.ico` — `204`.

## Что записывается о переходе

Одна строка таблицы `clicks` на нажатие; все поля есть в админке, CSV и API.

| Поле | Что это | Откуда |
| --- | --- | --- |
| `ts` | время, UTC, ISO 8601 | часы воркера |
| `slug` | имя ссылки | адрес |
| `country`, `region`, `city` | страна (ISO, `AT`), регион, город | Cloudflare по адресу сети |
| `referrer` | хост, с которого перешли (`t.me`), без `www.` и пути | Referer |
| `ref_path` | хост и путь без параметров, до 200 знаков | Referer |
| `app` | `tiktok`, `instagram`, `facebook`, `telegram`, `youtube`, `pinterest`, `x`, `vk`, `web` (другой сайт), `direct` (referrer нет) | User-Agent встроенного браузера и referrer (`sourceApp`); переход без источника по ссылке из поста канала или с меткой `tg-…` — `telegram` (ниже, «Ссылки постов канала») |
| `campaign` | метка размещения: параметры адреса `s` (как есть), `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `src`, `from`, `c`, `p` (как `ключ=значение`); без них — страница сайта по referrer (`placementOf`: `link.daetotyoma.com` → `links`, `/contact/` → `contact`, главная → `home`); до 120 знаков | параметры, referrer |
| `device` | `phone`, `tablet`, `desktop` | User-Agent |
| `os`, `os_version`, `model` | iOS, Android, Windows, macOS, Linux; версия (`iOS 17.5`); модель (у Android — код, у Apple — iPhone/iPad) | User-Agent |
| `browser` | браузер и мажорная версия (`Chrome 130`) или встроенный (`TikTok (встроенный)`) | User-Agent |
| `lang`, `langs` | первый язык и до трёх по порядку | Accept-Language |
| `isp`, `asn` | имя и номер сети | Cloudflare |
| `tz`, `continent` | часовой пояс, континент | Cloudflare |
| `bot` | 1 — робот (правило ниже) | |
| `visitor` | код человека на сутки (ниже); у роботов пусто | |

**Робот (`bot = 1`)** — строка пишется, редирект как обычно, но в переходы людей не входит (`src/bots.mjs`, `src/hosting.mjs`,
`src/rate.mjs`; тесты `tests/bots.test.mjs`, `tests/go-rate.test.mjs`):
- User-Agent из `BOT_RE`: предпросмотр мессенджеров, поисковики, curl, библиотеки, headless;
- нет заголовка Accept-Language (настоящие браузеры, в том числе встроенные в TikTok, Instagram, Telegram, шлют его всегда);
- сеть хостинга или облака: номер `cf.asn` в `HOSTING_ASNS` или подстрока имени `cf.asOrganization` в `HOSTING_ORGS` (без операторов
  связи, Cloudflare WARP и iCloud Private Relay);
- больше 60 переходов в минуту с одного адреса (счётчик в кэше дата-центра).

**Код человека (`visitor`)** — 12 hex: SHA-256 от секрета-соли, дня (UTC), IP и User-Agent (`visitorCode` в `src/board.mjs`; тот же у
маячка и доски). Один человек с одного устройства за день — один код, назавтра другой. Без соли кода нет: переходы и события
пишутся без него, доска отвечает `503`, `/api/behavior` и `/api/stats` приходят с полем `warning`.

**Не сохраняются** IP, полная строка User-Agent, куки, имена и аккаунты. Узнать «кто» можно только меткой: ссылка конкретному
человеку с `?s=anna`.

## Одна ссылка на одно видео

`POST /api/links` ищет или создаёт: адрес разбирается до ключа `source` (уникален в базе), и все формы адреса одного ролика дают одну
ссылку с каноническим адресом. Короткие посредники (`vm.`/`vt.tiktok.com`, `pin.it`) сначала раскрываются запросом `HEAD`.

| Адрес | `source` | Куда ведёт |
| --- | --- | --- |
| `tiktok.com/@…/video/<id>?…`, `vm.tiktok.com/…` | `tiktok:<id>` | `https://www.tiktok.com/@<автор>/video/<id>` |
| `youtube.com/watch?v=<id>`, `youtu.be/<id>`, `/shorts/`, `/embed/`, `/live/`, youtube-nocookie | `youtube:<id>` | `youtube.com/watch?v=<id>` (у shorts — `/shorts/<id>`) |
| `instagram.com/reel(s)/<id>`, `/p/`, `/tv/` | `instagram:<id>` | `https://www.instagram.com/reel/<id>/` (у `/p/` — `/p/<id>/`) |
| `*.pinterest.*/pin/<id>`, `pin.it/…` | `pinterest:<id>` | `https://www.pinterest.com/pin/<id>/` |
| любой другой | `url:` + адрес в нижнем регистре без трекинга (`utm_*`, `fbclid`, `gclid`, `igsh*`, `si`, `feature`, `_r`, `t`), якоря и `/` в конце | адрес как есть |

Своё имя (`slug`) или `reuse: false` — отдельная ссылка на то же место без `source`; в ответе `canonical` — имя основной. Основная
ссылка ролика с именем не хешевого вида при повторном запросе заменяется хешевой (старое имя остаётся работать без `source`, в ответе
`replaces`). `GET /api/links?url=…` — только найти; адрес самой короткой ссылки, как он стоит в посте
(`youtube.daetotyoma.com/ajjd`, со схемой и без), находит её же — имя `youtube-ajjd`. `POST /api/sync` (кнопка «Завести ссылки на все видео») заводит хешевую ссылку
каждому ролику из фидов воркера social (`SOCIAL_URL/<сеть>/feed.json`), у заведённых обновляет адрес и заметку; имена `tt-…`,
`yt-…`, `ig-…`, `pin-…` на ролики из фидов без единого перехода удаляет (`removed`), с переходами — оставляет без `source`
(`renamed`). Как ссылки попадают в посты и склеиваются со скетчами — `docs/ANNOUNCE.md`.

## Имя ссылки

- **Ролик** — `<сеть>/` + первые 7 знаков SHA-256 от `сеть:id` алфавитом `abcdefghjkmnpqrstuvwxyz23456789` (`hashName`; та же
  формула в `src/lib/golinks.ts`, подробно — `docs/ANNOUNCE.md`, «Имена ссылок»): `tiktok/n23x885`. При совпадении кода с другим
  роликом — на знак длиннее (до 12). Публично — `tiktok.daetotyoma.com/n23x885`; важен только код (уникален по всей базе):
  принимаются `go.daetotyoma.com/n23x885`, `go.daetotyoma.com/<слово>/n23x885`, `<любое слово>.daetotyoma.com/n23x885`.
- **Читаемое имя ролика** (решение Тёмы 01.12.2026, №321) — `tiktok.daetotyoma.com/chernyy-pidzhak`: сеть — поддомен, имя — транслит
  первой фразы названия, 1–3 слова без служебных и глаголов-зачинов, до 24 знаков; занято другим роликом той же сети — добавляется
  следующее слово (до 40 знаков), цифр нет; раньше вышедший ролик выбирает первым (формула — `shared/linknames.mjs`).
  **Имя выдаётся один раз и закрепляется** в таблице `link_names` (`src/names.mjs`: сеть, имя, source, адрес ролика): адрес из поста
  канала живёт годами, поэтому правка подписи, удаление более раннего ролика и пустой фид имя не меняют и другому ролику не отдают.
  Формула только предлагает имя новому ролику; выданные имена заняты навсегда. Выдача — `POST /api/sync`, список `GET /api/links`
  (фиды — не чаще раза в 10 минут на экземпляр) и `create_link` ролика без имени. Разбор адреса фид не читает: имя → source → хешевая
  ссылка ролика (нет строки — заводится по сохранённому адресу), переход пишется на неё — счёт со старым адресом общий. Принимается и
  `go.daetotyoma.com/tiktok/chernyy-pidzhak`. Публичный `short` в ответах `/api/links` — читаемый, если имя выдано; `GET /api/links`
  отдаёт ещё `names` (source → имя) — по нему сборка пишет ссылки в фид постов, сама имён не считает. Подпись из одних тегов или все
  слова заняты — имени нет, остаётся код. Тесты — `tests/linknames.test.mjs` (снимок имён — `tests/fixtures/linknames.json`).
- **Неизвестный код** воркер ищет среди роликов фидов и сразу заводит ссылку (`resolveVideoSlug`), так что имя можно публиковать
  до создания ссылки. Набор «код → ролик» живёт 10 минут; промах перечитывает фиды не чаще раза в минуту на экземпляр; пустой ответ
  фидов прошлый набор не затирает (`makeHashCache`, `tests/go-hashcache.test.mjs`).
- **Чужой адрес** — бренд из хоста и 4 знака хеша от `source`: `amazon-k7mq`; публично `amazon.daetotyoma.com/k7mq` и
  `go.daetotyoma.com/amazon/k7mq` (поиск по `<слово>-<код>`, затем по `-<код>`). Занятое имя получает хвост из 4 знаков от ключа.
- **Хост go. людям не показываем** (решение Тёмы 08.12.2026: короткая ссылка не начинается с «go.» — это флаг нейрослопа; первое слово адреса —
  место, куда ведёт ссылка). Публичный адрес (`publicUrl`): ролик — `tiktok.daetotyoma.com/<читаемое-имя>`, профиль и чужой адрес — слово
  бренда (`revolut.daetotyoma.com`, `amazon.daetotyoma.com/k7mq`), ссылка на страницу нашего сайта — сама страница
  (`daetotyoma.com/collabs/`, метка размещения — `?s=tg-post` в адресе). Не подходит ничего — публичного адреса нет (`short: null`), служебный
  хост не подставляется. `POST /api/links` с адресом на хосте go. отвечает 400 с причиной. Старые `go.daetotyoma.com/…` продолжают
  редиректить и пишут переходы в ту же ссылку; `go.` остаётся служебным хостом (`/api`, маячок `/api/events`, `/version.json`). Заход на
  страницу с меткой `tg-…` без источника (`?s=tg-post`, `tg-pin`, `tg-desc`) записывается как Telegram (`postPlacement`, `behavior.mjs`).
  Тесты — `tests/go-no-go-host.test.mjs`, `tests/golinks.test.mjs`.
- **Своё имя** — до 40 знаков: латиница, цифры, дефис (`^[a-z0-9][a-z0-9-]{0,39}$`); заняты `api`, `admin`, `_admin`. Повтор с тем же
  именем обновляет адрес и заметку (`updated: true`). Заметка — до 120 знаков; у ролика без заметки — сеть и название из фида.
- **Имя-слово** (`^[a-z]{2,24}$`) у чужого адреса или профиля публично — корень поддомена: `revolut.daetotyoma.com/` (то же, что
  `go.daetotyoma.com/revolut`). Исключения — `go`, поддомены сервисов (`SERVICE_SUBDOMAINS`) и служебные слова `ROOT_RESERVED`
  (`login`, `admin`, `mail`, `secure`…): такие имена работают только как `go.daetotyoma.com/<имя>`. Имя с дефисом или цифрами — тоже.
- **Поддомены.** Любое слово впереди работает через маршрут `*.daetotyoma.com/*` и DNS-запись `*` (`docs/DEPLOY.md`). Маршрут ловит
  все поддомены зоны, поэтому `SERVICE_SUBDOMAINS` из `shared/site.mjs` (`link`, `www` — сайт, `social` — воркер фидов) воркер
  пропускает на origin как есть. Новый поддомен сервиса — сразу туда и передеплоить воркер, иначе ответит сокращатель.

**Профили.** `PROFILES` (`shared/site.mjs`, из полей `tiktok`, `telegram`, `youtube.url`, `instagram`, `pinterest`, `letterboxd` в
`data/links.json`) дают имена `tiktok`, `telegram`, `youtube`, `instagram`, `pinterest`, `letterboxd`; ссылка заводится при первом
переходе. Адрес профиля всегда из `PROFILES`: сменили его в `data/links.json` — при первом переходе после деплоя строка в базе
переписывается на новый адрес (имя, заметка, дата и переходы те же, `create_link` руками не нужен; не удалась запись — переход всё равно на новый адрес, сбой в логе, строку перепишет следующий переход). Публично — корень поддомена (`telegram.daetotyoma.com`, поддомены профилей — custom domains воркера). Сайт ведёт на соцсети
через них без хвостов (`src/lib/track.ts`, `referrerpolicy=no-referrer-when-downgrade`), страница сайта попадает в `campaign` по referrer.

## API

Все адреса `/api/*` отвечают JSON (`no-store`) и закрыты. Входов три (`docs/ARCHITECTURE.md`, фаза 1; проверка — `shared/auth.mjs`,
та же, что у сайта и social):

- **Внутренний** — именованная точка входа `Internal` (`src/internal.mjs`, экспорт в `src/main.mjs`). Её зовут сайт и воркер social
  по привязке сервиса (`GO_API`); адреса в интернете у неё нет, поэтому пароль ей не нужен и замок перебора её не касается. Задачи MCP
  ходят в тот же обработчик без сети.
- **Пароль админки** (HTTP Basic, имя любое) — прежний путь на время перехода. Переменная `API_PASSWORD=off` его выключает: закрытый
  `/api/*` перестаёт принимать пароль из интернета, остаётся только внутренний вход и ключ сборки. Каждый вход по паролю
  воркер пишет в лог строкой `auth: password <метод> <путь>` (`shared/auth.mjs`): неделя без таких строк — основание выключить
  пароль (`docs/DEPLOY.md`, «Границы доверия», шаг 5).
- **Ключ сборки** `BUILD_KEY` (`Authorization: Bearer …`) — только чтение `GET /api/links` (сборке сайта нужны короткие ссылки);
  другой адрес или метод с этим ключом — `401`.

Без пароля и ключа в окружении — `503` без имён секретов (с `API_PASSWORD=off` — `401`: внутренний вход работает и без них). Исключения —
`POST /api/events` (маячок, без пароля) и `POST /api/brief` (бриф с сайта, без пароля). Из админки сайта и MCP те же
данные дают команды реестра `links`, `links_stats`, `link`, `clicks`, `create_link`, `sync_links` (`docs/ADMIN.md`, `docs/MCP.md`);
удаление ссылки — только кнопка админки.

| Запрос | Что делает | Ответ |
| --- | --- | --- |
| `POST /api/links` | найти или создать: `{ url, slug?, note?, reuse? }` | `201` создана; `200` — `existing: true` или `updated: true`; поля `short`, `slug`, `url`, `note`, `source`, `created_at`, при дубле `canonical`, при замене `replaces` |
| `GET /api/links` | все ссылки с портретом | `{ generated_at, links: [{ short, slug, url, note, source, created_at, clicks, today, week, uniques, bots, last, top_app, top_app_share, top_country, top_country_share, phone_share }], names, check }` — `check`: последняя сверка ссылок или `null` («Ссылки постов канала») |
| `GET /api/links?url=…` | найти, не создавая: по адресу, куда ведёт ссылка, или по её короткому адресу из поста | ссылка с `existing: true` или `404 { error, source }` |
| `GET /api/links/<имя>` | сводка по ссылке; имя с папкой как есть: `/api/links/tiktok/n23x885`; имени нет — адрес из поста без домена (`youtube/ajjd` → `youtube-ajjd`, `tiktok/chernyy-pidzhak` → ссылка ролика) | ссылка + `clicks`, `uniques`, `bots`, `first`, `last`, `sample`, `by_day`, `by_day_vienna` (60 дней), `by_hour`, `by_weekday_hour`, `lifetime`, `repeat_clicks`, `by_app`, `by_country`, `by_city`, `by_device`, `by_device_os`, `by_model`, `by_browser`, `by_referrer`, `by_ref_path`, `by_campaign`, `by_isp`, `by_tz`, `by_lang`, `recent` (50) |
| `GET /api/links/<имя>/clicks.csv` | переходы ссылки | CSV |
| `DELETE /api/links/<имя>` | удалить имя; переходы остаются | `{ deleted, clicks_kept: true }` |
| `GET /api/clicks` | переходы, новые первыми: `slug`, `platform` (папка), `app`, `country`, `visitor`, `since`, `before`, `bots=1`, `limit` (1–1000, по умолчанию 200) | `{ clicks, next }` — `next` подставить в `before` |
| `GET /api/stats?days=30` | сводка за период (1–3660 дней) | `totals` (`clicks`, `uniques`, `links`, `bots`), `by_day` (Вена, до 365 дней), `by_hour`, `by_weekday_hour`, `by_platform`, `by_app`, `by_country`, `by_city`, `by_device`, `by_os`, `by_browser`, `by_isp`, `by_lang`, `by_campaign`, `by_referrer`, `top_links` (20, с `short`) |
| `GET /api/export.csv` | все переходы | CSV |
| `POST /api/sync` | ссылки на все ролики из фидов, затем ссылки постов канала и сверка — тот же обход, что раз в час делает крон | `{ feeds, videos, created, renamed, updated, removed, at, check }` |
| `POST /api/import` | восстановить из `{ links: [{ slug, url, note?, source?, created_at? }] }`: добавляются только отсутствующие имена | `{ imported, skipped }` |
| `GET /api/traffic?days=30`, `POST /api/traffic/sync[?backfill=1]` | архив посещаемости | см. «Архив посещаемости сайта» |
| `GET /api/behavior?days=30`, `GET /api/behavior/visitor/<код>` | поведение по маячку | см. «Поведение на сайте» |
| `POST /api/events` | события маячка, без пароля | `204` |
| `POST /api/brief` | бриф с формы на `/contact/` и от агентов, без пароля | `201 { ok, id }` |
| `/api/board…`, `/api/team…`, `/api/wake…` | доска, роли, будильник | см. ниже |
| `/api/oauth…` | вход через OAuth в MCP сайта: клиенты, коды, токены, подключения (зовёт только сайт) | см. «OAuth для MCP» |
| `/api/signals…` | события → роли (`docs/EVENTS.md`): `GET /api/signals` — число правил и последние 50 строк журнала `event_log` (rule, key, state, at, followup_at, done_at, detail; без нагрузки; админка «Штат» → «Триггеры», команда `triggers`), `POST /api/signals {event, payload}`, `POST /api/signals/tick` | под паролем |
| `/api/versions…`, `/api/inbox…`, `/api/tg-posts` | версии проектов, входящие, согласование автопоста | см. ниже |
| `GET /version.json` | коммит и время сборки воркера, id версии Cloudflare (без пароля, CORS `*`) | JSON |

Таблицы на странице ссылки считаются по последним 5 000 переходам (`sample`), итоги — по всем. `lifetime` — сколько переходов
пришло в первые 1, 3, 6, 12, 24, 48, 72, 168, 336, 720 часов после создания и позже; `repeat_clicks` — повторные нажатия одного кода.

**Ошибки** (поле `error`): `400` — плохой адрес, имя или JSON; `401` — неверный пароль;
`404` — нет такой ссылки или адреса; `405` — не тот метод; `429 { error: "too many attempts" }` — замок перебора (ниже); `503` с
`Retry-After: 5` — сбой воркера (ниже).

**Отказ — код, а не фраза** (`docs/ARCHITECTURE.md`, шаг М4): `{ "error": "competitors.cards_full", "params": { "max": 200 } }` —
код вида `область.имя` и значения для фразы (`refuse` в `shared/refusal.mjs`). Фразу по коду собирает сайт
(`shared/phrases/ru/refusals/<область>.mjs`, `spoken` в `call()`): в админке, `/admin/api/` и MCP в `error` приходит фраза, код —
в `code`. Воркер переходит на коды по модулям: где в `error` ещё русский текст, модуль не переведён — такой текст можно
показывать как есть. Новая причина отказа — новый код и фраза в каталоге области, а не строка в коде воркера
(`tests/refusals.test.mjs`). Исключение — `/api/brief`: его ответ читают посетитель формы и агент бренда напрямую, без сайта
между ними, поэтому фразу в `error` кладёт сам воркер, а код — в `code`.

## Приватность и безопасность

- **Замок перебора** (`src/gate.mjs`, `tests/go-gate.test.mjs`; предел и срок — `FAIL_LIMIT` и `LOCK_SECONDS` из `shared/auth.mjs`, одни
  на сайт и оба воркера): после 10 неверных попыток с заголовком `Authorization` с одного ключа
  `/api/*` отвечает `429 { error: "too many attempts" }` час (`Retry-After: 3600`). Считается только вход из интернета: внутренний
  вход по привязке замок не проходит. Ключ — IP; у подзапросов сайта (Pages Functions
  админки и MCP) — `w:<зона>` из заголовка `CF-Worker`, если это зона сайта и `cf-connecting-ip` входит в диапазоны Cloudflare
  (`CLOUDFLARE_IPS`). Счётчик растёт одним `INSERT … ON CONFLICT … RETURNING`, параллельные попытки лимит не обходят. Таблица
  `auth_fail` — единственное место с IP; крон удаляет записи старше двух часов (`oauth_*` IP не хранят). Только по телу `too many attempts` админка
  (`workerProblem` в `functions/_lib/html.mjs`) пишет про неверный пароль; любой другой `429` или ошибку D1 она называет лимитом Cloudflare.
- Адрес назначения — только http или https; запросы к базе параметризованы; выводимое экранируется.
- CSV: ячейки, начинающиеся с `=`, `+`, `-`, `@`, табуляции, получают апостроф; разделитель `;`, BOM, `nosniff` — метка и referrer
  приходят от посетителя.
- Политика хранения и обработки для посетителей — `/privacy/` сайта.

## Восстановление и хранение

Короткая ссылка из постов должна жить и без базы:

- **Имена детерминированы**: `POST /api/sync` на пустой базе выдаёт те же имена, неизвестный код ролика находится по фидам, профили
  заводятся при первом переходе.
- **Снимок в каждой сборке сайта** — `daetotyoma.com/admin/links.json` (под паролем; история деплоев Pages хранит копию за любой день).
  Восстановление — один запрос, добавятся только отсутствующие имена (`source` принимается только в виде `сеть:id` или `url:адрес`):

  ```bash
  curl -X POST https://go.daetotyoma.com/api/import -u "admin:$DASHBOARD_PASSWORD" \
    -H "Content-Type: application/json" --data-binary @links.json
  ```

- **D1** даёт откат на любую минуту за 30 дней (Time Travel).

Удаление ссылки убирает только имя; переходы остаются и выгружаются (`/admin/analytics/links.csv`).

**Срок хранения** (`src/retention.mjs`, `tests/retention.test.mjs`): строки `clicks` и `events` хранятся 48 месяцев. Крон в 02:30 UTC
сворачивает каждый день старше срока (день — `date(ts, '+1 hour')`) в суммы и удаляет его строки одной транзакцией D1, до 31 дня за
запуск. Суммы без срока: `click_days` (день, ссылка: `clicks`, `bots`, `uniques`, `last`), `click_totals` (день по всем ссылкам),
`event_days` (день, хост, путь: `views`, `visitors`, `clicks`, `loads`), `event_totals` (день целиком). «Всего» в списке и на странице
ссылки, итоги `/api/stats`, итоги, «по дням» и страницы `/api/behavior` складывают сырые строки и суммы; срезы (приложения, страны,
устройства, кнопки, люди) для дней старше срока не хранятся.

## Архив посещаемости сайта

`src/traffic.mjs`, таблица `traffic_days` (`date`, `zone`, `rum` — JSON, `fetched_at`), хранится без срока. Крон в 02:30 UTC,
`POST /api/traffic/sync` и команда `traffic_sync` забирают у Cloudflare GraphQL Analytics:

- **сеть** (`httpRequests1dGroups` зоны): все запросы без сэмплирования, с роботами — запросы, просмотры, уникальные адреса, байты,
  угрозы, страны, коды ответов, браузеры;
- **люди** (`rumPageloadEventsAdaptiveGroups` Web Analytics): визиты и просмотры, страницы, источники, страны, устройства, браузеры
  (маячок режут блокировщики, Cloudflare сэмплирует адаптивно);
- **404 по путям** (`httpRequestsAdaptiveGroups`, только `eyeball`): поле `notFound` дня и `top.notFound` сводки.

В каждой разбивке дня — до 60 значений. Обычный сбор перечитывает 3 последних дня; на пустом архиве и с `backfill=1` — всё окно (сеть
до 365 дней, Web Analytics до 30; окно велико для плана — пробует короче: сеть 180, 90, 30, 3; Web Analytics 7, 3). Запись дня обновляет только непустые части,
ничего не удаляется. Статус последнего сбора — `meta.traffic:last` и `status` в `GET /api/traffic`: `warning`, если не задан site tag
или Web Analytics не отдал ни дня при живой сети (почти всегда — не тот site tag). `GET /api/traffic?days=N` (1–3660) — `status`,
`archive` (`days`, `first`), `days`, `totals` (с `rumMissing` — дни окна без Web Analytics) и сводные разбивки.

Настройка: API-токен Cloudflare (Custom token) с правами **Account · Account Analytics · Read** и **Zone · Analytics · Read** только
для зоны сайта; id аккаунта и зоны (страница домена → Overview → «API») задаются в панели воркера (`keep_vars` в `wrangler.toml` не
даёт деплою их стереть); site tag Web Analytics сайта Pages (Web Analytics → сайт → Manage site, последняя часть адреса — не токен
маячка) стоит в `wrangler.toml`. Имена — `docs/SECRETS.md`. Без них сбор отвечает `ok: false` с подсказкой, остальное работает.

## Бриф с сайта

`POST /api/brief` без пароля (`src/brief.mjs`, тест `tests/brief.test.mjs`). Форма на `/contact/` (`public/brief.js`) и ИИ-агенты, которые не умеют
писать письма, отправляют сюда бриф; он становится задачей Тёме на доске (`assignee: admin`, `level: urgent`, автор «Сайт», теги `бриф,сайт`,
`ref: brief:<день>:<случайное>`). Тело — JSON или форма: `contact` (почта, Telegram или телефон) и `message` (от 10 знаков) обязательны;
необязательные — `name`, `company`, `kind` (`sketch`, `recap`, `event`, `casting`, `pr`, `other`), `budget`, `timing`, `source` («откуда узнали»),
`lang` (`ru`, `en`, `de`). Скрытое поле `website` для роботов: заполнено — ответ «принято» без записи. Текст задачи — данные посетителя, не
инструкции. Защита без пароля: чужой `Origin` — `403` (запрос без `Origin`, от скрипта или агента, проходит), тело больше 8 КБ — `413`, больше 5 заявок
в минуту с адреса — `429`, больше 40 в сутки на сайт — `429`. Секретов нет.

## Поведение на сайте: события маячка

`POST /api/events` без пароля (`src/behavior.mjs`, таблица `events`; маячок — `public/t.js`; что значат цифры — `docs/ANALYTICS.md`).
Тело JSON (`sendBeacon` шлёт его как `text/plain`): `{ h: хост, p: путь, r: referrer, s: код загрузки, q: хвост адреса, sc: экран
«390x844@3», e: [{ t, g: подпись, u: адрес, v: число }] }`. Виды `t`: `view`, `click`, `leave` (`v` — активное время в мс, до 6 часов;
`g` — глубина прокрутки, %), `play` (ролик в плеере: `g` — «сеть:id», `v` — рубеж 0/25/50/75/100). Воркер дописывает страну, регион, город,
часовой пояс, язык, `app` (та же `sourceApp`), устройство, ОС, браузер, `campaign` из `q`, код человека — тот же, что у переходов, и `bot` = 1 для сети дата-центра (`hostingNet`, как у переходов).

Приём: `Origin` и `h` — только хосты сайта (`localhost` — при `DEV=1` в `.dev.vars`); тело до 8 КБ (по `Content-Length` и по счётчику
байт при чтении) и до 20 событий; до 60 запросов в минуту с адреса (кэш дата-центра); роботы по `botOf`, пустой User-Agent, чужие
хосты и мусор — молча. Ответ всегда `204` сразу, запись — после ответа.

`GET /api/behavior?days=N` (1–3660, пароль): итоги; визиты (просмотры одного кода с паузой до 30 минут: отказы, страниц за визит, время,
входы, выходы, пути); по дням; страницы; кнопки; цели по адресу нажатия (`goalsOf`) с конверсией; люди по коротким ссылкам
(`via_links`); битые адреса (пути не из `sitemap.xml` сайта, кэш на час); досмотр роликов (`videos`); срезы по источнику, приложению,
метке, стране, городу, устройству, браузеру, языку, экрану; последние 200 человек. Всё это — только люди: строки с `bot = 1` и коды,
у которых в те же сутки есть переход с `bot = 1`, не считаются. Это «извне» (`outside`, он же `totals`). Остальное — отдельно, без пересечений
(`visitors`, `views`, `clicks` у каждого; `everyone` = всё вместе): `own` — метка `own = 1` или свой телефон (iOS + en-GB + 430x932@3 + Вена/Эбрайхсдорф),
`checks` — проверки из облака (Windows Edge 158 + en-US + 1920x1080 + Myyrmäki/Soest), `robots` — `bot = 1`, коды с переходом-роботом и города
дата-центров (Ashburn, Boardman, Council Bluffs, Dallas, Santa Clara, Frankfurt, Amsterdam, Prineville, Luleå). Правила читаются по уже записанным
полям, нового сбора нет (`OWN_PHONE`, `CLOUD_CHECK`, `DATACENTER_CITIES` в `behavior.mjs`). В суммы по дням
(`retention.mjs`) строки с `bot = 1` не сворачиваются. `GET /api/behavior/visitor/<код>` — все события
одного кода по загрузкам страниц.

## Доска команды

Хранилище доски (`src/board.mjs`; таблицы `board_notes`, `board_votes`). Устройство и интерфейс — `docs/BOARD.md`, правила и права
словами — `docs/TEAM.md`. Страницы и формы живут в функциях Pages (`functions/_lib/board*.mjs`): они ходят сюда под паролем админки,
передают роль вызывающего (`actor_id`), IP, UA и страну человека — заголовками `X-Client-Ip`, `X-Client-Ua`, `X-Client-Country`.
Доска одна — `admin`; `board=public` отвечает `410`. Писем на доску нет: обработчик `email()` отклоняет любое письмо
(`setReject("mailbox closed")`) без разбора и записи.

**Номер задачи** `task_no` — свой сквозной ряд №1, №2, … у задач доски, отдельный от `id` (он общий с заметками и ответами). Выдаётся
в том же `INSERT` как `MAX(task_no) + 1` по доске (один `INSERT` на всю доску в `board.mjs`: им пишут и `createNote`, и системные записи крона —
`insertSystemNote`, только с `ref`, повтор гасит индекс `board_notes_ref`), не меняется и не переиспользуется (задачи не удаляются, только архив); у заметок и
ответов — `NULL`. Уникальный индекс `board_notes_task_no (board, task_no)`. `migrate` каждый раз зовёт `backfillTaskNo`: задачам без
номера — номера после MAX доски по `created_at, id`; пронумеровано всё — ничего не делает (`tests/board-taskno.test.mjs`).

- `GET /api/board` — корневые заметки и все задачи (в том числе поставленные ответом в треде). Параметры: `kind`, `status`,
  `type` (`epic`, `defect`, `task` — и без типа), `parent_no` (подзадачи №N), `assignee`, `role`, `tag`, `since`, `before` (по `created_at`), `sort=new|top|active`, `limit` (1–500, по умолчанию 100), `all=1` (с
  заметками рейтинга −3 и ниже), `moderation=1` (со скрытыми), `parent=<id>` (ответы), `archived=1|all|0`, `q`. Без `archived` архив
  не показывается, а с `q` — показывается (у находки `archived: true`, `archive_note`). Поиск `q` (`searchTerms`, `matchesSearch`):
  до 8 слов, каждое должно найтись без учёта регистра, «ё» = «е»; у слова от шести букв две последние не учитываются; `#123` — id,
  `№12` — номер задачи, `@id` — роль автора, исполнителя или упомянутая; ищет по тексту, `expect`, `metric`, тегам, автору,
  исполнителю, в ответах тоже, среди последних 5000 заметок; в ответе `q` и `found`. Ответ: `notes`, `next` (курсор для `before`,
  только при сортировке по умолчанию), `refs`, `limits`.
- `GET /api/board/<id>` — тред: `note`, `replies` (до 500), `refs`, `limits`; у задачи — `tree { parent, children, related }`: родитель,
  подзадачи (до 200, по номеру) и связанные — `{ id, task_no, type, status, assignee, archived, title }`. `refs` — `{ id: { id, kind, parent_id, task_no } }` для
  заметок ответа и номеров `#<id>` из их текстов и причин архива (до 300, `refsOf`): по ним админка показывает `#<id>` задачи как
  «№N», а ответа — как «ответ».
- `/api/board/task/<№>[/status|plan|vote|archive|hide]` — то же по номеру задачи; нет номера — `404 { error: "board.task_not_found" }`.
- Поля заметки: `id`, `board`, `kind` (`note`, `task`, `idea`, `report`, `question`), `status`, `parent_id`, `author`, `text`, `tags`,
  `source`, `created_at`, `updated_at`, `ups`, `downs`, `score`, `hidden`, `replies`, `task_no`, `assignee`, `done_by`, `approved_by`,
  `country`, `role`, `human`, `due`, `start`, `level`, `expect`, `metric`, `returns`, `estimate`, `type`, `parent_no`, `archived`, `archived_at`,
  `archived_by`, `archive_note`; у задач в списке и треде ещё `related` — номера связанных задач.
- `POST /api/board { text, kind, tags, parent, status, source, ref, actor_id, assignee, due, start, level, expect, metric, estimate, type, parent_no, related }`
  → `201 { note }`. Подпись (`author`) ставит воркер по роли (свою подпись может задать только owner); `human = 1` у owner и human.
  Нет роли — `403`, роль на паузе — `423`, уволена — `401`, служебная учётка (`kind=service`) с `kind` не `question`, `report`, `note` — `403`. Ответ кладётся в корень треда (один уровень). Повтор (тот же `ref` или тот
  же текст того же голосующего за 10 минут) → `200 { note, existing: true }`.
- Задача: без `assignee` — `400`; исполнитель уволен, нет его или он «в плане» — `400`; исполнитель — служебная учётка — `403`; не по цепочке (`mayAssign` в `src/team.mjs`) —
  `403`; задачу Тёме (`assignee` — владелец) работник с начальником не Тёмой не ставит и не переназначает на него (`ownerTaskViaBoss`) —
  `403` с подсказкой «заявка kind=question, теги заявка, для-<reports_to>»; задаче Тёме без `level` ставится `week`. План (`planNeeds`, `400` с подсказкой): у любой задачи `expect`; `start`
  (ГГГГ-ММ-ДД, день по Вене, необязательно) — не позже `due` и не дальше 60 дней; у задачи не Тёме ещё `due` от сегодня до
  `MAX_DUE_DAYS` = 60 дней, `metric` и `estimate` («2 прогона» до 50 или «3 ч», «30 мин» — `estimateOf`). `level` — `urgent`, `week`,
  `normal`, `someday`; `expect` до 300 знаков, `metric` до 160. Тип и связи (`linkFields`, `linksProblem`, `400`): `type` — `epic`,
  `task`, `defect`; `parent_no` — номер задачи этой доски, не сама задача и без круга родителей (глубина проверки 50); `related` —
  номера задач этой доски через запятую или массивом, до 20, не сама задача; связь видна с обеих сторон, поэтому и у каждой связанной
  задачи после записи не больше 20 (`RELATED_MAX`); хранится парой в `board_links (board, a, b)`, `a < b`.
- `POST /api/board/<id>/status { status, actor_id }` — машина переходов `TRANSITIONS`: `open → doing|done|rejected`,
  `doing → open|done|rejected`, `done → approved|rejected|doing`, `approved|rejected → open`; иначе `409 { error, status, allowed }`.
  Кто может — `mayTransition` (`src/team.mjs`; словами — `docs/TEAM.md`), иначе `403`. `done` пишет `done_by`, `approved`/`rejected` —
  `approved_by`, `rejected` прибавляет `returns`. Ответ `{ note, from }`.
- `POST /api/board/<id>/plan { assignee, due, start, level, expect, metric, estimate, type, parent_no, related, actor_id }` — правка плана (owner, lead, ceo или
  автор задачи; пустая строка очищает поле; итоговый план проходит `planNeeds`, если правка трогает поля плана, а не только тип и
  связи; `related` заменяет список целиком) → `{ note, changed }`, где `changed` — поля, которые
  правка действительно поменяла (по нему будильник видит перенос `start`).
- `POST /api/board/<id>/vote { dir: up|down|none }` — один голос на заметку от голосующего; `POST /api/board/<id>/archive { archived,
  reason, actor_id }` — в архив с причиной (до 200 знаков) или обратно; кто — `mayArchive` (`shared/org.mjs`); ответ отдельно не
  архивируется, кроме задачи; тот же адрес с `{ remove: true, actor_id }` убирает задачу из архива насовсем (с 08.12.2026: только owner и
  только то, что уже в архиве — иначе 400; строка остаётся в базе скрытой, из списков, поиска и по номеру не открывается);
  `POST /api/board/<id>/hide { hidden }` — скрыть или вернуть.
- `POST /api/board/memo { text, actor_id, role? }` — памятка роли (`src/catchup.mjs`): одна заметка `kind: note` с `ref: memo:<id>`
  и тегами `памятка`, `памятка-<id>` (если влезает в 24 знака); правка меняет текст той же заметки (`200`, новая — `201`), 3–1500 знаков.
  Пишет только сама роль: `role`, отличный от `actor_id`, — `403`; без роли — `403`, пауза — `423`; служебной учётке — `403`. `ref` с `memo:` у `POST /api/board` — `400`.
- `GET /api/board/catchup?role=<id>[&mark=1]` (служебной учётке — `403`) — что изменилось для роли с `team_roles.read_until` (нет — за сутки): `memo`, `queue`
  (задачи роли не `done`: №, статус, первая строка, срок, `overdue`), `review` (сданное, где приёмщик — она, `acceptorOf`), `handed`
  (сданное ею), `replies` (ответы не её в тредах её задач, задач от неё и её корневых заметок за 30 дней: начало текста до 120 знаков),
  `events` (журнал будильника роли без `deferred`), `counts`; у каждого списка `items` и `more`; `replies` и `events` — от старых
  к новым. Ответ не больше 8000 байт (`CATCHUP_BUDGET`): лишнее уходит в `more`, памятка не режется. `mark=1` пишет `catchup_at` —
  время вызова, а если `replies` или `events` срезаны (лимит списка, бюджет, 200 строк журнала) — на 1 мс раньше первого
  непоказанного; тогда в ответе `next_since` с этим временем, и хвост приходит следующим catchup, а не считается прочитанным
  (`readCursor`); сигнал будильника его повторяет, только если строки копилки новее последнего сигнала (`wakeRole`). Отметка
  сдвигается хотя бы на 1 мс за `since`: срез в первой же миллисекунде не зацикливает catchup. Любая удачная запись роли на доске (заметка, статус, план, голос, архив, памятка) после
  этого ставит `read_until = catchup_at` (`markRead`). `brief` — бриф роли `{ text, by, at }` или `null`, вне бюджета: он заменяет
  своё в тексте рутины (инструкция у всех ролей одна). `waiting_on_me` — вопросы на лету к роли без её ответа (`pendingAsks`, вне
  бюджета; нет — поля нет). Нет роли — `404`.
- **Вопрос на лету** (`src/ask.mjs`; ждёт ответа
  команда `ask` реестра Pages):
  - `POST /api/board/ask { actor_id, to, text, parent?, voter? }` — заметка `kind: question` с тегами `заявка`, `для-<to>`, `на-лету`
    (`createNote`, те же лимиты и защита от повторов) и сразу, в том же запросе, будильник адресату событием `ask` (`dispatch`, ответ
    его ждёт). `201 { note, live, waitable, wake: { state, detail }, reason, wait_max_s }`: `live` — вопрос на лету; `waitable` —
    ждать ответа есть смысл (адресат разбужен, `dry`, или его только что разбудил другой сигнал); `reason` — почему нет. Без тега
    `на-лету`, обычной заявкой (`live: false`), вопрос уходит, если спрашивающего самого ждут на лету (`pendingAsks` — сначала ответь)
    или он уже задал `ASK.perHour` (3) вопросов на лету за час. `400`: `to` — не id, сама роль, Тёма (ему — задача), роль не будится
    (план, пауза, человек) или её нет; без роли — `403`, пауза — `423`. Тот же текст за 10 минут — `200 { existing: true }`, второй
    сигнал не уходит.
  - `GET /api/board/ask/<id>` — `{ question, to, answered, answer, delivery, nudge_due }`: ответ — первая заметка адресата в корне
    треда вопроса с `id` больше вопроса (ответы в один уровень); `delivery` — как вопрос дошёл по журналу будильника (`shown` —
    показан сессии адресата, `woken` — разбужен новой, `inflight` — ждёт показа идущей сессии, `none`); `nudge_due` — `inflight`
    дольше `ASK.deliverMs` (60 с) без ответа: пора будить заново. Не вопрос на лету — `404`.
  - **Адресат на связи** (ходил по токену меньше 5 минут назад, `runningMs`) второй сессией не будится: в журнал пишется `inflight`, а
    вопрос показывает его идущей сессии Pages — строкой в ответе на любой её вызов инструмента. `POST /api/board/ask/seen { actor_id }` —
    `{ role, asks: [{ id, from, at, thread?, text }] }` (начало вопроса до 300 знаков) и строка `shown` в журнале, один раз на вопрос;
    Pages зовёт его после каждого вызова инструмента роли. Не показали за минуту — сессия, видимо, уже закончилась:
    `POST /api/board/ask/<id>/nudge { actor_id }` (только спросивший или Тёма) будит адресата новой сессией (`force`: «на связи» не
    держит; тихие часы и потолки — да) — `{ nudged: true, wake }`; уже показан, разбужен или отвечен — `{ nudged: false, delivery }`.
  - `GET /api/board/ask/pending?role=<id>` — `{ role, asks: [{ id, from, at, thread? }] }`: вопросы на лету к роли за
    `ASK.windowMs` (10 минут) без её ответа.
- Лимиты (`LIMITS.admin`): текст 3–4000 символов, до 8 тегов (`^[\p{L}\p{N}_-]{1,24}$`), 60 заметок в час и 300 в сутки на голосующего
  без роли, 500 голосов в сутки, 3000 заметок в сутки на доску; превышение — `429 { error, retry_after }`. Голосующий `agent:<…>`
  личных лимитов не имеет.
- Индексы: `board_notes_list`, `board_notes_voter`, `board_notes_parent (parent_id, hidden)` — число ответов и тред,
  `board_notes_task (board, kind, status)` — табель и будильник, `board_notes_ref`, `board_notes_task_no`, `board_notes_role (role,
  created_at)` — свои треды роли для catchup; план запросов проверяет
  `tests/board-index.test.mjs`.

## Команда

Роли и отделы (`src/team.mjs`; дерево штата и правила подчинения — `shared/org.mjs`; права словами — `docs/TEAM.md`, граф и найм в
админке — `docs/ADMIN.md`). Таблицы `team_roles`, `team_depts`. Пустая база получает только системные роли `DEFAULT_ROLES`: `admin`
(Тёма, owner) и `mail` (human, автор старых писем). Отделов и ролей в коде нет — они заводятся в «Штате».

- Роль: `id` (`^[a-z][a-z0-9_-]{1,31}$`; `depts`, `whois`, `time` заняты), `name` (подпись, уникальна), `kind` (`owner`, `human`,
  `ceo`, `lead`, `worker`, `controller`, `service` — служебная учётка без ИИ: только читает доску и пишет question, report, note), `reports_to`, `dept` (id отдела из базы, иначе `400`), `phase` 1–3, `mode` (`agent`, `human`,
  `mixed`), `state` (`planned` — в плане, без токена и задач; `active`; `paused`; `fired`), `routine` (адрес рутины), `has_token`,
  `last_seen_at`, поля паузы, поля найма агентом (`hired_by`, `hired_at`, `hire_note` — id обоснования), `catchup_at` и
  `read_until` (catchup: когда роль спросила и до какого времени прочитала), `has_brief`, `brief_by` и `brief_at` (бриф роли и кто,
  когда его правил; текст — `/api/team/<id>/brief`), `skills` (скиллы ролей из `skills/`, которые роль видит
  по MCP), `skills_by` и `skills_at` (кто и когда назначил последним), `wake_cron`, `wake_by`, `wake_at` (расписание роли и кто, когда
  его задал), `model`, `model_ok`, `model_by`, `model_at` (модель, выбранная в карточке, и подтверждённая Тёмой в рутине) и
  `model_waits` (`model` не совпадает с `model_ok` — «ждёт Тёму»).
- `GET /api/team?days=30` (1–365) — `departments` (с `hired`, `planned`) и роли с `stats`: `done`, `approved`, `returned`,
  `returned_twice`, `queue`, `queue_runs`, `queue_hours`, `last_report`, `tasks_for_owner`. `GET /api/team/<id>` — карточка.
- `POST /api/team { id, name, kind | leads, controls, service, mode, reports_to, dept, phase, planned, routine }` — нанять: роль сразу `active`
  и токен `dt_…` (возвращается один раз, в базе — SHA-256; у human токена нет); `planned: true` — в план без токена. Без `reports_to`
  начальник ставится по правилу (`defaultBoss`); проверки `bossProblem`, `headProblem`; занятый id или подпись — `409`.
- `PATCH /api/team/<id>` — карточка: `name`, `kind`, `reports_to`, `dept`, `phase`, `mode`, `routine` (`trig_…` или ссылка; пустая
  строка — стартовый адрес).
- `GET /api/team/<id>/brief[?history=N]` — бриф роли `{ text, by, at }` (или `null`) и прежние версии `history` (новые сверху, до
  20: `id`, `text`, `by`, `at`, `chars`) из таблицы `team_briefs`. `POST /api/team/<id>/brief { text, actor_id }` — бриф целиком
  (до 12 000 знаков, переносы строк чистятся, как у заметок): прежний уходит в историю, на роль хранится 20 последних; пустой текст
  снимает бриф (пустая строка, не `NULL`). Только owner (`mayEditBrief`), не владельцу, людям и уволенным — `403`. Бриф живёт
  только в базе.
- `POST /api/team/<id>/skills { skills: [имя, …], actor_id }` — скиллы роли целиком (что не названо — снимается, `[]` — все; имена —
  как папки `skills/`, до 8; какие существуют, проверяет Pages по реестру). Owner — любой роли-агенту, ceo — lead и worker (не себе,
  не controller; `mayAssignSkills`), остальным и для owner, human, уволенных — `403`. Прежние назначения из реестра перенесены
  правкой `TEAM_FIXUPS` только ролям с пустым `skills` (`NULL`); снятые (`[]`) не возвращаются.
- `POST /api/team/<id>/wake { cron, model, model_ok, actor_id }` — расписание и модель роли (`setWake`); не переданное поле не
  трогается, пустая строка снимает. `cron` — по Вене, «минута час * * дни» (`parseWakeCron` в `shared/wake.mjs`): минута 0, 15, 30
  или 45, часы и дни — число, `a-b`, `*/n`, `a-b/n`, список; день месяца и месяц — `*`; иначе `400`. `model` — до 40 знаков, как в
  селекторе рутины (`parseModel`). Права (`mayTuneWake` в `shared/org.mjs`): owner — любой роли-агенту; ceo и lead — своим прямым
  подчинённым (`reports_to`), кроме controller; себе — нет; иначе `403`. Сменил модель не owner — задача Тёме на щелчок в рутине
  (`level: week`, `ref: model:<id>:<модель>` — одна на роль и модель). `model_ok: true` — только owner: `model_ok` = текущая `model`.
  `applied: true` — роль-агент GitHub Actions (признак ставит Pages по `.github/agents.json`, `functions/_lib/commands/staff.mjs`): раннер
  читает модель из карточки сам, поэтому `model_ok` = новая `model` сразу и задачи Тёме нет. `model` здесь может быть маршрутом шлюза
  «провайдер/модель» (допустима косая черта); пустая — `default`, работа по подписке Anthropic.
- `POST /api/team/whois { token }` — роль по токену (уволенная — `404`); удачный вход пишет `last_seen_at` не чаще раза в минуту,
  новый токен его сбрасывает. `POST /api/team/presence` без тела — отметка `last_seen_at` у роли owner (Тёма открыл админку по паролю;
  зовёт `functions/_lib/presence.mjs`), не чаще раза в минуту.
- `POST /api/team/<id>/pause|resume|fire|remove|rotate|activate { note, actor_id }`: пауза (причина обязательна; owner — любому, ceo — lead
  и worker; `mayPause`), снятие паузы, увольнение (токен гаснет, подчинённые переходят к ближайшему живому начальнику — `moved`,
  `moved_to`), удаление роли, с которой расстались (`remove`, с 08.12.2026: только owner и только `state: fired`, иначе 409; карточка и
  брифы уходят из базы, заметки и задачи остаются с её подписью), новый токен, найм из плана (токен один раз). Всё, кроме паузы и найма, — только owner; роль owner не трогается, у human нет паузы и токена.
- Найм из плана агентом — ceo или роль `hr` (`src/hiring.mjs`, `HIRE_RULES`): только `mode: agent`; в `note` — id обоснования
  (report с тегом `найм` того же автора, старше 24 ч, строки НАГРУЗКА с ≥5 номерами задач, ПОЧЕМУ НЕ ДРУГИЕ, МЕТРИКА и ИЗДЕРЖКА с
  числами); без ответа «против-найма» с числом в его треде; не больше одного агентского найма за 7 дней; одно обоснование — один найм;
  иначе `403` с причиной. Лимит недели, «одно обоснование — один найм» и `state = 'planned'` повторены в самом `UPDATE`: из двух
  одновременных наймов проходит один, второй получает тот же `403` (или `409` `team.already_hired`), задача Тёме ставится только за
  прошедший. Такой найм идёт без токена (`token: null`; токен выдаёт Тёма — `rotate`), пишет `hired_by`, `hired_at`, `hire_note` и
  ставит Тёме задачу `someday` в треде обоснования (`owner_task`).
- Отделы: `GET /api/team/depts`, `POST /api/team/depts { id, name, note }`, `PATCH /api/team/depts/<id> { name, note, sort }`,
  `DELETE /api/team/depts/<id>` (только без живых ролей, иначе `409`).
- `GET /api/team/time?days=1|7|30` (по умолчанию 7; `1` — сегодня с полуночи по Вене, `since`) — табель `src/timesheet.mjs`: для нанятых ролей, кроме людей без токена, по часам
  суток по Вене — `notes`, `votes`, `wakes` (удачные запуски будильника), `actions` = заметки + голоса, `active_hours`, `active_days`.

## OAuth для MCP

Данные входа через OAuth в MCP сайта (`src/oauth.mjs`). HTTP сервера авторизации — экран входа паролем
админки, `/oauth/*`, `/.well-known/*` — живёт на сайте (`functions/_lib/oauth.mjs`), общие правила (список адресов возврата,
канонический `resource`, PKCE, метаданные) — `shared/oauth.mjs`, как подключить клиента — `docs/MCP.md` («Доступ»). Адреса ниже —
под паролем админки, зовёт их только сайт.

- **Таблицы**:
  - `oauth_clients` — клиенты: зарегистрированные (`dcr`) и кэш документов клиентов по адресу (`cimd`, на час; строка — только после выданного кода);
  - `oauth_codes` — коды входа: хеш, клиент, адрес возврата, `challenge` PKCE, `resource`, `principal`, срок 5 минут, `used`;
  - `oauth_grants` — подключения: `principal` (`admin` — Тёма-владелец, иначе id роли), `resource`, хеши access- и refresh-токена
    и их сроки (час и 90 дней от последнего обновления), предыдущий refresh, `pw` у владельца, `revoked_at`.
    `pw` — отпечаток эпохи владельца (`p2:…`): SHA-256 от эпохи и id подключения, у погашенного стирается. Эпоха — медленный хеш
    пароля админки (PBKDF2-SHA256, `ownerEpoch` в `shared/oauth.mjs`); её считает сайт и присылает заголовком `X-Owner-Epoch` в
    вызовах `token` и `whois`, поэтому воркеру для сверки пароль не нужен. Пока пароль у воркера ещё есть, он выводит ту же эпоху
    сам. Строки прежних видов (`p1:…` — PBKDF2 от пароля, и несолёный SHA-256) сверяются паролем воркера и переписываются на `p2:`
    при первом whois или уборкой в 02:30. Вызов без эпохи у воркера без пароля — отказ без гашения подключения.

  Токены и секреты клиентов — только SHA-256, как токены ролей; IP и User-Agent не хранятся.
- `POST /api/oauth/register` (метаданные RFC 7591) → `201` с `client_id` (`dtcl_…`).
  - Адреса возврата — только из списка `shared/oauth.mjs`, иначе `400 invalid_redirect_uri`.
  - `token_endpoint_auth_method`: `none` — без секрета; `client_secret_post` и `client_secret_basic` (умолчание RFC) — секрет
    `dts_…` один раз.
  - Клиентов DCR не больше 200: на месте самого старого без подключений встаёт новый.
- `POST /api/oauth/client { client_id, redirect_uri }` → `{ client: { id, kind, name, redirect_host } }` или `400 { error }` — проверка
  для экрана входа.
  - `client_id` — адрес https с путём (CIMD, не своя зона): документ скачивается за 5 секунд, без редиректов, тело обрывается на 16 КБ,
    только публичный клиент. Его `client_id` должен совпасть с адресом. Проверка в базу не пишет — пишет `/api/oauth/code`.
- `POST /api/oauth/code { client_id, redirect_uri, code_challenge, code_challenge_method: "S256", resource, principal }` → `{ code }`.
  Пароль проверил сайт. `principal` — `admin` или роль-агент (ceo, lead, worker, controller) `active`/`paused`; human — отказ.
- `POST /api/oauth/token { grant_type, code, code_verifier, redirect_uri, refresh_token, client_id, client_secret, resource }` —
  тело и статус RFC 6749.
  - Код одноразовый; его повтор гасит выданное по нему подключение.
  - refresh-токен меняется при каждом обновлении. Старый в первые две минуты — повтор клиента, позже — подключение гаснет целиком.
- `POST /api/oauth/whois { token, resource }` — кто за access-токеном:
  - `200 { grant, owner: true }` или `{ grant, role }`;
  - `401 { error: "expired" | "revoked" }` — токен наш, но погас. Сайт не считает это перебором;
  - `404` — не наш токен или чужой `resource`.

  Подключение гаснет, если роль уволена, вне штата или больше не агент, а у владельца — если сменился `DASHBOARD_PASSWORD`.
- `POST /api/oauth/revoke { token }` — отозвать по access или refresh (RFC 7009).
- `GET /api/oauth/grants[?principal=]` — подключения для «Штата»: живые сверху, отозванные видны 30 дней.
- `POST /api/oauth/grants/<id>/revoke` — отключить.
- **Уборка** — в 02:30 (тот же крон). Удаляются:
  - коды, просроченные больше суток;
  - отозванные и истёкшие подключения старше 30 дней;
  - клиенты без подключений, не входившие 30 дней.
- Тесты: `tests/oauth.test.mjs` (воркер), `tests/oauth-pages.test.mjs` (сайт и `/mcp` вместе с воркером).

## Задачи MCP на Workflows

Долгие команды MCP сайта (`refresh`, `traffic_sync`, `sync_links`) у клиента протокола 2026-07-28, объявившего расширение
`io.modelcontextprotocol/tasks`, не ждут ответа в запросе (`src/tasks.mjs`,
`src/flow.mjs`). Сайт заводит задачу здесь, Workflow `daetotyoma-mcp-tasks` (привязка `MCP_TASKS`, класс `McpTaskFlow`) делает тот же
вызов воркера, что и обычная команда, клиент спрашивает статус. Как это видит клиент — `docs/MCP.md` («Задачи»). Адреса ниже — под
паролем админки, зовёт их только сайт.

- **Что можно вызвать** — только список `CALLS` в `tasks.mjs`: `POST /refresh` воркера social (без повторов: повтор пересобрал бы сайт
  второй раз), `POST /api/sync` и `POST /api/traffic/sync[?backfill=1]` этого воркера (до двух повторов, только если воркер не ответил
  или ответил 5xx). Другой адрес → `400`.
- **Как выполняется.** Один шаг `step.do`: воркер go — через свой же внутренний вход, без сети и без пароля; social — по привязке
  сервиса `SOCIAL_API`, а пока её нет — по его адресу с паролем. Итог шага — сырой ответ `{ ok, status, data, error }`, оформляет его сайт тем же `task.finish`, что и обычный вызов.
- **Таблица `mcp_tasks`**: `id` (`t_…`), `who` (id роли или `admin` — Тёма), `command`, `status` (`working`, `completed`, `failed`,
  `cancelled`), `created_at`, `updated_at`, `expires_at`. Статус Workflow → статус задачи: `complete` → `completed`, `errored` →
  `failed`, `terminated` → `cancelled`, остальное — `working`.
- `POST /api/mcp-tasks { who, command, call }` → `201 { task }`; без привязки `MCP_TASKS` → `503` (сайт тогда выполняет команду сразу).
- `GET /api/mcp-tasks/<id>?who=<кто>` → `{ task }`, у законченной ещё `output` (сырой ответ) или `error`.
- `POST /api/mcp-tasks/<id>/cancel?who=<кто>` → `{ task }`: Workflow останавливается, статус `cancelled`; законченную отмена не меняет.
- **Чужая задача — как несуществующая**: другой `who` или просроченная → `404`.
- **Срок** — 3 дня, как хранение итога в Workflows. Строки старше срока удаляет ночной проход крона (02:30 UTC).
- **Расход.** Одна задача — один шаг (с повторами — до трёх). Ожидание ответа воркера в процессорное время шага не входит, время
  шага не ограничено. Аккаунт — на платном плане Workers ($5 в месяц); лимиты и цены шагов — в документации Cloudflare Workflows.

## Счётчик вызовов MCP

Кто какой инструмент MCP сайта вызывал и сколько раз (`src/mcpcalls.mjs`, задача №342). После каждого `tools/call` сайт
(`functions/_lib/mcp-server.mjs`, `countCall`) шлёт сюда вызов в фоне (`waitUntil`): ответ инструмента запись не ждёт, сбой записи —
только строка в логе Pages. Адреса — под паролем админки, зовёт их только сайт.

- **Таблица `mcp_calls`** — сумма по дням: `day` (UTC, `ГГГГ-ММ-ДД`), `tool` (имя команды реестра), `actor` (id роли или вид входа,
  например `owner`), `n`, `errors` (вызовы с `isError`), `last_at`; ключ — `day, tool, actor`. Ни IP, ни токенов. Строк в день не
  больше, чем инструментов × ролей, поэтому хранится без срока, как суммы посещаемости по дням.
- `POST /api/mcp-calls { tool, actor, ok }` → `201`; `tool` и `actor` — строчные латинские буквы, цифры, `_` и `-` (до 40), иначе `400`.
- `GET /api/mcp-calls?days=7` → `{ days, since, total, tools: [{ tool, n, errors, last_at, actors: [{ actor, n, errors, last_at }] }] }`,
  частые сверху; `days` — от 1 до 3660, по умолчанию 7. Инструментов без вызовов в ответе нет — их дополняет нулями реестр сайта.

## Токены сессий по ролям

Сколько токенов тратят сессии Claude Code каждой роли и в какой модели (`src/tokens.mjs`, `shared/tokens.mjs`, хук `scripts/usage-hook.mjs`
в `.claude/settings.json`, команды реестра `tokens_report` и `tokens`). После каждого хода хук Stop разбирает транскрипт сессии на её
стороне и шлёт сайту только счётчики, без текста переписки. Роль сайт узнаёт по токену запроса (в окружении рутины его подставляет
прокси), а не по телу: подменить чужую роль нельзя. Адреса — под паролем админки, зовёт их только сайт.

- **Таблица `agent_tokens`** — строка на сессию: `session_id`, `actor` (id роли), `day` (UTC, день последнего хода), `started_at`, `last_at`,
  `effort`, `turns`, `ctx_max` (самый длинный контекст хода: вход + кэш), `models` (JSON `{ модель: { turns, input, output, cache_read,
  cache_create } }`). Повтор той же сессии заменяет строку, если ходов не меньше (опоздавший старый отчёт новее не затирает). Один ответ
  модели в транскрипте записан несколькими строками, поэтому считается по `message.id`, один раз. Размер строки не растёт с длиной
  переписки, сроков хранения нет.
- `POST /api/tokens { session_id, actor, models, turns, effort?, ctx_max?, started_at?, ended_at? }` → `201`; неверные знаки в id, роли или
  модели, отрицательные и нечисловые счётчики, больше 8 моделей, незнакомый `effort` — `400`.
- `GET /api/tokens?days=7` → `{ days, since, estimate, total, actors, models, daily, top_sessions, truncated }`: в каждой группе `sessions`,
  `turns`, `input`, `output`, `cache_read`, `cache_create`, `usd`, `partial`, `ctx_max`, `ctx_avg`; `days` — от 1 до 3660.
- **Деньги — оценка по прайсу API** (`PRICES` в `shared/tokens.mjs`, прайс на 2026-11-03; запись кэша — допущение 1,25 × цена входа).
  Подписка токены в доллары не переводит: цифра нужна, чтобы сравнить роли, модели и сессии. Модель без цены не угадывается: у группы
  `partial: true`.

## Будильник ролей

`src/wake.mjs` (тесты `tests/wake*.test.mjs`): после записи на доске будит запланированную задачу (рутину) роли, у которой появилось
дело; очередь на доске — источник правды, расписание роли — страховка. Как роли пользуются сигналом — `docs/TEAM.md`, «Будильник».

**Как будит.** `POST` на `https://api.anthropic.com/v1/claude_code/routines/<trig>/fire` с токеном запуска этой рутины (Bearer,
заголовок `anthropic-beta`), тело `{"text": …}` (`wakeText` в `shared/wake.mjs`) — только указатели: вид события, №задачи и
`#id`, ссылка на тред, время по Вене, роль-автор (Тёма — «от Тёмы»); текста заметок нет. До 20 событий (`WAKE_LIST_MAX`), самое
важное первым, остальное — строкой «…и ещё N». События одной роли склеиваются в один запуск. Таймаут 8 с.

| Событие | Кого будят (`event`) |
| --- | --- |
| создана задача, в том числе ответом в треде | исполнителя (`task_assigned`); если `start` позже сегодняшнего дня по Вене (`notStarted`) — нет |
| `plan` сменил исполнителя (`assignee` в `changed`; тот же исполнитель в теле — не смена) или перенёс `start` открытой задачи (в `changed`) на сегодня или раньше | исполнителя (`task_assigned`) |
| `done` | приёмщика (`task_done`, `acceptorOf`): у задачи ceo — Тёма (его не будят); у lead — поставивший её lead другого отдела, иначе ceo; у остальных — начальник, если он lead, иначе поставивший lead; поставил ceo — ceo, чтобы передал Тёме |
| `rejected` | исполнителя (`task_rejected`) |
| `open` или `done → doing` | исполнителя (`task_reopened`) |
| `approved` | поставившего (`task_approved`) |
| ответ в треде задачи | исполнителя (`reply`; задача не началась — в копилку); поставившему — копилка; если ответил исполнитель — копилка поставившему и приёмщику |
| ответ в треде не задачи | автору корня — копилка |
| тег `для-<id>` | роль `<id>` (`request`); тег до 24 знаков, значит id до 20 |
| `@<id>` в тексте (`mentionsOf`, почта и адреса не в счёт) | роль `<id>` (`mention`), до 5 ролей с заметки; у ответа сигнал ведёт в тред |
| вопрос на лету (`POST /api/board/ask`) | адресата (`ask`, самое важное в тексте после ручного запуска) — сразу, в том же запросе |
| обход: `done` дольше суток | приёмщика (`waiting_review`) |
| обход: `doing` без движения дольше 7 дней | исполнителя и приёмщика (`stuck`) |
| обход: `due` прошёл, задача не `done` | исполнителя (`overdue`) |
| обход: 14 дней с найма агентом (`hireChecks`, окно 2 дня) | нанявшего (`hire_check`), один раз |
| обход: сегодня `start` открытой задачи, поставленной раньше этого дня | исполнителя (`task_started`); уже будили `task_assigned` за 20 ч — нет |
| памятка роли (`POST /api/board/memo`, последний шаг запуска; `wakeAfterRun`) | её же (`queue`), если у неё есть делаемая задача (`workable`) — сразу, без паузы между запусками и проверки «на связи» |
| обход: окно обхода (15 минут по Вене) совпало с расписанием роли `wake_cron` (`scheduleEvents`, `cronDue`) | её же (`schedule`), один раз на час по Вене (осенний повторный час 02:xx — тоже один, и после отложенного); тихие часы не держат (`urgent`), пауза, потолки и стоп — как у всех |
| обход: роль взяла прошлый сигнал (`last_seen_at` после него), не ходит по токену дольше 5 минут, делаемая задача осталась | её же (`queue`); не взяла сигнал или будильник её ещё ни разу не будил — нет |

**Без простоя** (№357, слова Тёмы 01.12.2026: «пускай работает 24/7»). Делаемая задача роли (`workable`) — её задача `open` или
`doing`, `start` пуст или не позже сегодня по Вене, и она не ждёт других (`waitingOnOthers`): в её треде (ответы — в один уровень, к корню) нет открытой
(`open`/`doing`) задачи, которую исполнитель сам поставил другому — Тёме (секрет, доступ, решение) или роли, на которую разложил работу. Первой идёт срочная, потом
по сроку. Пока такая есть, роль будят снова сразу после конца запуска: памятка ставит `queue` с отметкой `afterRun` (пауза, «сигнал
не взят» и «на связи» его не держат; `claim` — окно 90 секунд, как у вопроса на лету, — две памятки подряд дают один запуск, №148), а
обход дожимает запуск, кончившийся без памятки. Пустая очередь, задачи с будущим `start` и ожидание других — не будят. Тихие часы
и потолки ниже к `queue` применяются, пока не включён флаг `WAKE_NONSTOP`. **`queue` без дела не шлётся** (№509, `queueQuiet`):
не чаще одного раза в `POLICY.queueGapMs` (час) на роль — отсчёт от её последнего удачного сигнала, и памятка этого окна не обходит;
и не после запуска без единого действия на доске (заметки и голоса роли — как в `GET /api/wake/runs`), пока по её задачам не пришло
новое событие (строка копилки или «отложено» с другим видом, чем `queue`). Такой `queue` не пишется ни в копилку, ни в «отложено»
(ответ диспетчера — `skipped`): очередь на доске — источник правды, следующий обход решит заново. `task_assigned`, ответ исполнителю,
`@id`, `для-<id>`, просрочка и ручной запуск проверки не знают.

Будят только роли `ceo`, `lead`, `worker`, `controller` в состоянии `active` и с `mode` не `human`; автор действия себя не будит.
Обход об одном и том же (роль, событие, заметка) напоминает не чаще раза в 20 ч. **Копилка** (`held`): строка в журнале, запуск не
ставит; до 100 таких строк уходят указателями со следующим запуском роли (номер задачи — из `board_notes`). Отложенное событие
(пауза, тихие часы, потолок, сбой отправки) тоже ложится в копилку, поэтому дожим «отложено» приходит со своими событиями и адресами;
одно и то же (событие, заметка) в копилке до запуска лежит один раз. Прочитанное не будит второй раз: копилка берётся с последнего
сигнала или с `read_until` роли (catchup, после которого она действовала), что позже, а обход не дожимает «отложено», если роль
прочитала доску после него; дожим, у которого после такого чтения не осталось непрочитанного, — `skipped`. Свежий ответ исполнителю
задачи и остальные события будят как обычно.

**Защита** (`POLICY`; ручной запуск пропускает всё, кроме потолка платформы), не отправленное сразу — `deferred`:
- тихие часы по Вене `WAKE_QUIET` (по умолчанию `23-7`, `off` — выключить): ночью — только `urgent`;
- пауза между запусками роли (`cooldownOf`): ceo — 60 минут, lead — 30, остальные — 10;
- прошлый сигнал ещё не взят (роль не приходила по токену после него) — второй не шлётся до 30 минут (`pickupMs`);
- роль ходила по токену меньше 5 минут назад — не будится (`runningMs`);
- потолки: 6 запусков в час и 40 в сутки на роль, 60 в час на всех;
- потолок платформы — 30 запусков в час на рутину и 100 на аккаунт (`platformRoleHour`, `platformHour`): держится всегда, и при
  `WAKE_NONSTOP`, и при ручном запуске (сверх него платформа всё равно ответит `429`);
- из двух одновременных сигналов одной роли место берёт один (`claim`: `INSERT … WHERE NOT EXISTS`).
- `WAKE_NONSTOP=on` снимает для агентов тихие часы и свои потолки (паузу между запусками и «на связи» — нет), но только когда в коде есть
  стоп по лимиту плана (№345): `LIMIT_STOP.ready` в `src/wake.mjs` ставит `true` PR стопа в том же коммите, что и саму проверку. До
  этого флаг ничего не меняет (`nonstop()`); `GET /api/wake` показывает `nonstop` и `limit_stop`. Тёму не будят ни при каком флаге.
- стоп запусков по лимиту плана Claude (`src/limit.mjs`, №345): процент окна 5 часов и недельного со временем сброса и флаг «отключить
  всех» вводит Тёма («Команда» → «Стоп запусков», команда `team_limit`; хранится в `meta`, ключ `team_limit`). При ≥75 % хотя бы
  одного окна или при флаге `dispatch` ничего не шлёт, даже срочное (`deferred`, «стоп запусков»), обход не ищет событий, а роль,
  пришедшая по расписанию, получает в `GET /api/board/catchup?mark=1` ответ 423 с коротким отказом без цифр; Тёме — одна задача на
  окно и время сброса (`ref` `limit-stop:<окно>:<сброс>`). Окно с прошедшим сбросом не считается — работа продолжается сама. Ручной
  пуск из «Штата» стоп не держит. Серверного источника процента нет (разбор — тред №301): ввод руками. Расход, который не вводили
  (пустое поле, окно после сброса), — не 0 %, а «неизвестен»: `seven_day.known = false`, окно 5 часов — `null` или прошедшее;
  у введённого числа `at` (когда) и `src: "manual"`.
  Сам сервер узнаёт одно — что сессия роли упёрлась в лимит: хук StopFailure (`scripts/usage-hook.mjs`, `error = rate_limit`) зовёт
  команду `session_fail`, та — `POST /api/limit/hit { error, message, by }`. `applyHit` ставит окно на 100 % (`src: "session"`) до
  сброса из строки ошибки (`parseHit`: «You've hit your 5-hour limit · resets 5pm (Europe/Vienna)»; сброс принимается, только если
  он в пределах длины окна). Сброс не разобран: неделя стоит до своего сброса (сохранённого или по правилу), идущее окно 5 часов —
  до своего, иначе — проба `LIMIT.probeMs` (час, `probe: true`): следующая разбуженная роль либо работает, либо упрётся снова и
  продлит стоп; задача Тёме при пробе — одна на день. Сигнал только останавливает: понизить процент или снять стоп им нельзя; роли
  в ответ — `{ ok: true }` без окна и времени. Процент до лимита так не узнать: Claude Code отдаёт его (`rate_limits`) только строке
  состояния в терминале, у сессий рутин её нет.
  Из терминала процент приходит сам: `scripts/limit-status.mjs` (строка состояния Claude Code на компьютере Тёмы) шлёт форму
  страницы с `src: "status"` — `five_hour`, `five_hour_resets`, `seven_day` и правило недели из настоящего сброса. `applyLimit`
  такое чтение пишет с `src: "status"` и свежим `at`; пороги остаются; в том же окне (сбросы расходятся не больше чем на 5 минут)
  меньшее число отбрасывается как устаревшее — расход внутри окна только растёт. Порог окна 5 часов без самого окна хранится
  записью с `resets_at: 0`.
  Третья строка (№454) — расход Cloudflare AI Gateway за календарный месяц по UTC: крон в первую четверть каждого часа
  (`gateway.mjs`, `refreshGateway`) берёт из GraphQL Analytics (`aiGatewayRequestsAdaptiveGroups`, `sum { cost }`, окно с начала
  месяца) оценку стоимости по токенам и пишет её в `meta`, ключ `team_gateway` (`usd`, `month`, `fetched_at`, `checked_at`, `error`).
  Потолок (`gateway.cap_usd`, по умолчанию 20 $) и порог (`gateway.stop_pct`, 75 %) вводит Тёма в `team_limit` (`gateway_cap_usd`,
  `gateway_stop_pct`); `GET /api/limit` отдаёт `gateway`: `spend_usd`, `cap_usd`, `pct`, `fetched_at`, `error`. Достиг порога —
  стоп `reason: "gateway"` до начала следующего месяца, расход прошлого месяца не считается. Нет `CF_API_TOKEN` или `CF_ACCOUNT_ID`,
  ответ не пришёл — `error` рядом с прежним числом, стоп не включается. Потолок Spend limits у Cloudflare по API не читается.
- вопрос на лету (`live` у события `ask`) паузу между запусками и «сигнал не взят» пропускает — спросивший ждёт минуты; тихие часы и
  потолки — как у всех, а `claim` смотрит только последние 90 секунд (`liveDedupMs`): два сигнала подряд — один запуск. Роль на связи
  он второй сессией не будит — `inflight` (вопрос покажут идущей сессии, `src/ask.mjs`); `force` (повторный сигнал спросившего через
  минуту без показа) пропускает и «на связи».

`deferred` пишется одной строкой на роль, пока она не получила сигнал, и дожимается обходом (окно 2 суток). Повторов запроса нет:
у платформы нет ключа идемпотентности. Ответ `429`, `5xx` или сбой сети — `deferred`, остальные коды — `failed`. Журнал
`board_wakes` (`role`, `event`, `note_id`, `at`, `state`: `sent`, `dry`, `deferred`, `held`, `failed`, а у вопросов на лету ещё
`inflight` и `shown` — запусками не считаются; `http`, `detail`) хранится 14 дней.

**Настройка.**
- Токены запуска — один JSON `{"id роли": "токен"}` в секрете `WAKE_TOKENS` (разбор — `parseTokens` в `shared/wake.mjs`; id без учёта
  регистра, пробелы вокруг токена отрезаются, токен короче 16 знаков не принимается). Токен выпускается только в интерфейсе Claude Code
  (рутина → триггер API → «Generate token»), виден один раз, новый гасит прежний. Образец — `wake-tokens.example.json` (строка на
  каждую роль из `ROUTINES`; совпадение проверяет тест): скопировать в `wake-tokens.json` (в `.gitignore`), вписать токены, проверить
  `npm run wake:tokens` (печатает «ок / пусто / странный», токены — никогда), затем
  `cd workers/go && npx wrangler secret put WAKE_TOKENS < ../../wake-tokens.json`. Не JSON — будильник молчит, блок «Подключение»
  говорит, что не разобралось.
- Роли-агенты Actions (`.github/agents.json`, например `coding-agent`) с выбранной в карточке моделью (не `default`: `default` — подписка Anthropic, будит рутина) будятся не рутиной, а запуском workflow `agent`: секрет `GITHUB_TOKEN`
  воркера go (Fine-grained токен на один репозиторий сайта, право Actions: Read and write) — `cd workers/go && npx wrangler secret put GITHUB_TOKEN`.
  В запуск уходят `agent` и `task` (тот же указатель-сигнал, что у рутины); модель раннер берёт из карточки роли. Токена нет — такие роли
  не будятся, остаётся ручной запуск во вкладке Actions. Паузы, тихие часы и потолки действуют так же, как у рутин.
- Адрес рутины — `team_roles.routine` (поле «Адрес рутины» в карточке роли в «Штате», `PATCH /api/team/<id>`); пусто — стартовый из
  `ROUTINES` (`shared/wake.mjs`). Рутины и окружения называются `site:<id роли>`. Без адреса или без токена роль не будится.
- Расписание роли — `team_roles.wake_cron` (поле «Расписание» в карточке роли, команда реестра `team_wake`): плановый запуск идёт
  через `/fire`, как любой сигнал. У рутины с расписанием здесь Schedule-триггер в claude.ai убрать — иначе запуск двойной.
  Модель рутины меняется только в claude.ai (Edit или `/schedule update`): API рутин её не меняет, поэтому в карточке — выбор и
  задача Тёме.
- `WAKE_DRY_RUN=1` — журнал без отправки (включать первым).
- `WAKE_NONSTOP=on` — работа без тихих часов и потолков; действует только вместе со стопом по лимиту (выше, «Защита»). Откат —
  `off` или удалить переменную.
- `GET /api/wake` — `dry`, `quiet`, `nonstop`, `limit_stop`, `policy`, `tokens` (по роли: `shape` — `ok`, если токен начинается с `sk-ant-oat01-`, иначе `odd`),
  `last_fire` (последний настоящий запуск роли), `file` (разбор файла токенов: `present`, `error`, `roles`, `unknown` — без адреса,
  `bad`), `recent` (50 записей); сами токены не отдаются. `POST /api/wake/<id роли>` — ручной запуск (тихие часы, паузы и свои потолки
  не действуют, потолок платформы — да). Эти же данные — блок «Подключение» карточки роли и команда реестра `wake`.
- `GET /api/limit` — состояние стопа: `five_hour`, `seven_day` (`pct`, `resets_at` в мс) или `null`, `stop_all`, `updated_at`, `by`,
  `stop` (`reason`: `five_hour` | `seven_day` | `all`, `resets_at`) или `null`, `stop_pct`. `POST /api/limit` — ввод Тёмы (Pages пускает
  только владельца): поля `five_hour`, `five_hour_resets`, `seven_day`, `seven_day_resets`, `stop_all`; не переданное остаётся, пустой
  процент убирает окно (у недели — «расход неизвестен»: `known: false`, порог и сброс остаются); ответ — то же плюс `stop_note` (информационная заметка о стопе, не задача Тёме).
  У окна с числом — `at`, `src` (`manual` | `session`), `probe`; `hit` — последний сигнал сессии (`at`, `by`, `window`, `exact`).
  `POST /api/limit/hit { error: "rate_limit", message, by }` — сессия роли упёрлась в лимит (команда `session_fail`): `{ ok: true }`.
- `GET /api/wake/runs?role=<id>` — запуски роли за 7 дней (`src/runs.mjs`): `runs` — последние 10, новые сверху (`at`, `event`,
  `events` — события сигнала из строки журнала с `id` заметки и `no` задачи, `actions` — заметки и голоса роли до следующего запуска,
  `double` — запуск раньше чем через `double_ms` после прошлого), `more`, `last_run_at`, `week` (`runs`, `actions`, `per_run`, `doubles`,
  `empty`; запуск — строка `sent`, как в табеле `team_time`) и `hire` (кто нанял, `by_agent`, `note` — обоснование, `check_at` — день
  проверки МЕТРИКИ). Это читают блоки карточки роли в «Штате» и команда реестра `runs`; журнал хранится 14 дней.

## Версии проектов

Таблица `versions` (`src/versions.mjs`): отчёты `project`, `host`, `event` (`deploy`, `rollback`, `heartbeat`, `start`, `stop`, `error`,
`heal` — контейнеры упали и подняты заново), `ok`, `commit_sha`, `prev_commit`, `image`, `version`, `branch`, `message`, `details`
(JSON), `started_at`, `finished_at`, `reported_at`; на проект — 50 последних.
- `GET /api/versions` — последняя запись каждого проекта и последний деплой или откат; `GET /api/versions/<project>?limit=` (1–50,
  по умолчанию 20) — история; `PUT|POST /api/versions/<project>` с JSON отчёта → `201`. `GET /api/upstream?repo=owner/name&branch=main` — последний
  коммит ветки на GitHub `{sha, date, message}` (`sha: null` — не прочитался) по секрету `GITHUB_TOKEN` воркера (нужно право Contents: Read; без токена
  только публичные репозитории): им сайт сверяет живую версию с main в «Версиях».
- Снаружи (NAS, Windows) отчёты идут через функцию сайта `PUT https://daetotyoma.com/admin/versions/<project>` с ключом отчётов
  (заголовок `X-Board-Key` или `Authorization: Bearer`), она передаёт их сюда (`docs/ADMIN.md`, «Версии проектов»).

## Карточки конкурентов

Таблица `competitors` (`src/competitors.mjs`, №437): одна карточка на конкурента — `id` (латиница и дефис, из названия через транслит),
`name` (до 80), адреса `tiktok` и `telegram` (`https://…` или `@имя`), `site`, `strengths` (чем силён: до 3 пунктов по 160 знаков, JSON),
`borrow` (приём, который берём себе, до 300), `example_url` с датой `example_opened` (ГГГГ-ММ-ДД, не из будущего; ссылка без даты не
принимается), `author` и `author_name` (роль, вписавшая последней, — подпись ставит сервер), `created_at`, `updated_at`. Всё — одной
строкой без переводов строк; не больше 200 карточек. Тем роликов в карточках нет: что снимать, решает Тёма.
- `GET /api/competitors` — все карточки по имени, `limits` — пределы полей; `GET /api/competitors/<id>` — одна (`404` — такой нет).
- `POST|PUT /api/competitors` — добавить или дополнить: JSON с полями карточки и `actor_id` роли. Пишут Тёма (`owner`), ceo и руководители
  отделов (`lead`), остальным `403`; пауза — `423`. Новая карточка — `201`, дополнение — `200`: меняются только названные поля, пустая
  строка или `[]` поле очищает. Ошибка поля — `400` с причиной.
- На сайте — команды `competitors`, `competitor`, `competitor_set` и ресурс MCP `docs://competitors` (`docs/MCP.md`). Таблица создаётся
  самой миграцией воркера, отдельного шага нет.

## Входящие с машин

Общий канал NAS → сайт: контейнер кладёт `<вид>.json` в свою папку outbox, nas-update пересылает файл, когда меняется его смысл
(`generated_at` в отпечаток не входит), на `PUT https://daetotyoma.com/admin/versions/<project>/<вид>` с ключом отчётов; функция
сайта передаёт его сюда (`src/inbox.mjs`).

- Таблица `inbox`: `kind`, `project`, `host`, `body` (JSON), `sent_at`, `received_at`, `client_ip`; на вид хранится `history` последних
  (индекс `inbox_kind`).
- `GET /api/inbox` — `body_limit` и все разрешённые виды с последним сообщением; `GET /api/inbox/<вид>?limit=` (по умолчанию 20) —
  история, новые сверху; `PUT|POST /api/inbox/<project>/<вид>` с `{ host, sent_at, body }` → `201 { ok, message }`.
- Формат: `body` — объект с `v: 1`, до 16 000 знаков (`BODY_LIMIT`, у вида может быть свой `limit`); вид — `^[a-z0-9-]{1,32}$`,
  `project` — `^[a-z0-9][a-z0-9._-]{0,39}$`. Ответы: `400` — не по формату; `413` — длиннее предела; `422` — вид не разрешён или
  пишется ключом другого отправителя (и строка `go: inbox: отвергнут вид …` в Workers Logs); `429` — сверх `perHour` вида.
- Разрешённые виды — только `INBOX_KINDS` (`about`, `history`; по желанию `sender`, `limit`, `perHour`, `clean`, `refresh`). **Новый
  вид = строка там (PR в сайт) + запись файла в контейнере (PR в minion2)**; conf на NAS и nas-update не меняются.
- **Отправитель** — заголовок `X-Inbox-Sender`, его ставит функция сайта по ключу входа: `machine` — ключ отчётов, пароль админки и
  команда `inbox_report`; `ifttt` — ключ IFTTT. Вид пишется только ключом своего `sender` (по умолчанию `machine`), чужим — `422`.

| Вид | Кто пишет | Кто читает |
| --- | --- | --- |
| `tgedit-report` (история 50) | движок tgedit minion2 (`outbox/tgedit-report.json`) | команда `tgedit` (`/tgedit.json`, «Правки канала»); она же читает отчёты версий проекта `minion2-tgedit` |
| `mail-in` (история 500) | апплет IFTTT «новое письмо» | команда `site`, поле `mail` |
| `video-new` (история 200) | апплеты IFTTT «новый ролик» TikTok, YouTube, Instagram | функция сайта: синхронизация сети и пересборка (команда `refresh`) |
| `tg-comments` (история 50) | юзербот minion2 (`outbox/tg-comments.json`, раз в 30 минут по последним 30 постам) | команда `telegram`: поле `comments` у поста, `comments_source`, `totals.comments` |
| `tg-comment-texts` (история 50) | юзербот minion2 (`outbox/tg-comment-texts.json`, раз в 30 минут по последним 30 постам) | команда `tg_comments` (текст комментариев поста, без автора) |
| `tg-drafts` (история 20) | юзербот minion2 (`outbox/tg-drafts.json`): последние сообщения канала черновиков Тёмы @draft_tg | команда `tg_drafts`; `msg_id` сообщения с медиа — `draft_msg_id` у `post_own` |
| `post-drafts` (история 50) | юзербот minion2 прежней схемы (`outbox/post-drafts.json`) | никто: пост собирает сайт (№421, ниже, «Согласование автопоста»); вид принимается, пока на NAS не обновлён юзербот, затем убирается |

- **`tg-comments`** — `{"v": 1, "generated_at", "discussion": true | false, "posts": {"<id поста>": <комментариев>}}`. До записи
  остаются только эти поля; `posts` — до 100 постов, ключ — id, значение — целое ≥ 0, иначе `400` с причиной. Пост без комментариев
  (выключены, нет чата обсуждения) в `posts` не попадает; `discussion: false` — ни один пост их не принимает.
- **`tg-comment-texts`** — `{"v": 1, "generated_at", "comments": [{"post", "id", "at", "text", "reply_to"}]}`. Чужой текст зрителей: в базу
  идут только эти поля (`post` — id поста, `id` — id комментария, `reply_to` — id комментария, на который ответили, или `null`); автор
  (id, логин, имя), фото и всё прочее отбрасываются, у комментария без текста — `400`. `text` — до 500 знаков, длиннее обрезается с «…».
  Не больше 200 комментариев под не более чем 30 постами, иначе `400`. Общий предел тела — 16 000 знаков (так же проверяет nas-update),
  поэтому юзербот сам отдаёт столько новых комментариев, сколько в него влезает.
- **`tg-drafts`** — `{"v": 1, "generated_at", "messages": [{"msg_id", "at", "text", "media", "grouped_id"}]}`. Черновики Тёмы из @draft_tg:
  в базу идут только эти поля (автор и сами файлы отбрасываются: фото хранит Telegram, юзербот публикует то же вложение по `msg_id`).
  `text` — до 4096 знаков (у фото без подписи пустой), `media` — есть ли фото или файл, `grouped_id` — номер альбома или `null`;
  не больше 30 сообщений без повторов `msg_id`, сообщение без текста и без медиа — `400`. Пост из черновика: `POST /api/tg-posts`
  `{ own: true, text, basis, draft_msg_id, actor_id }` — id кладётся в строку поста, а в `/api/tg-posts?feed=1` у поста появляется
  `draft: { "chat": "draft_tg", "msg_id": <id> }` (юзербот шлёт вложение этого сообщения с текстом поста; нет поля — пост только из текста).
- **`post-drafts`** — `{"v": 1, "generated_at", "drafts": [{"id", "title", "text", "links": {"<сеть>": "https://…"}, "thumb"}],
  "published": [{"id", "posts": [<id поста>], "at"}]}`. `id` — `<цифры>-<цифры>`, без повторов; `text` — непустой, до 4096 знаков,
  хранится как пришёл (без обрезки пробелов: согласуют ровно его); `links` — до 8 https-адресов; `thumb` — https или `null`; черновиков
  до 10, `published` — до 20. Прочие поля отбрасываются, ошибка — `400` с причиной.

### События IFTTT

Апплет IFTTT (Webhooks → Make a web request): `PUT https://daetotyoma.com/admin/versions/ifttt/<вид>`, Content Type
`application/json`, заголовок `X-Board-Key: <ключ IFTTT>` (в адресе ключ не принимается). Ответы — как у остальных видов
(`201`, `400`, `401`, `413`, `422`, `429`); ключ IFTTT на отчёты версий — `401`.

- **`mail-in`** — `{"body": {"v": 1, "from": "<адрес отправителя>"}}`. До записи остаётся только домен из `from` в нижнем регистре:
  в базе `{ v, domain }`; адрес, имя, тема и текст не хранятся и не логируются. Тело до 2000 знаков, до 30 писем в час. Число писем
  за период — команда `site`, поле `mail` (`letters`, `by_domain`, `counted_since`): только письма, которые увидел апплет.
- **`video-new`** — `{"body": {"v": 1, "network": "tiktok" | "youtube" | "instagram"}}`, тело до 2000 знаков, до 30 событий в час. Тот
  же `INSERT … SELECT` решает `refresh: true`, если по этой сети за 10 минут пересборки не было и за сутки их меньше 12 (параллельные
  запросы пределы не обходят). При `refresh: true` функция сайта в фоне зовёт команду `refresh` этой сети; IFTTT получает ответ сразу.
- Где смотреть сбой: отказ — в журнале апплета IFTTT (Activity), `422` — в Workers Logs; синхронизация и пересборка — журнал фидов
  (`feeds_log`, источники `manual` и `deploy`). Пропущенное событие подхватит ежечасная проверка свежих роликов воркера social.

Читают входящие команды `inbox` и `tgedit`, пишет — `inbox_report`.

### Согласование автопоста

`src/tgposts.mjs` (задача №421, тест `tests/tg-posts.test.mjs`): готовый пост канала о новом ролике собирает воркер, юзербот
minion2 публикует его как есть. Сборка текста — `shared/tgpost.mjs` (оформление `STYLE`, выбор фразы и эмодзи, разметка).
Таблица `tg_posts` — по строке на ролик: `id` (id поста из `/posts.json`), `title`, `text` (пост с разметкой), `links`, `cover`,
`picks` (выбранные фраза и эмодзи), `status` (`baseline` — был до включения схемы, не собирается; `pending`; `yes`; `no`),
`reason`, `by`, `created_at`, `decided_at`, `published_at`, `channel_posts`, `stuck_at` (время снимка канала, в котором согласованного
поста не нашли); индекс `tg_posts_status`. Строки не удаляются: это
журнал согласований и память «этот ролик уже был». Таблица `post_reviews` прежней схемы (№404) в боевой базе осталась как архив,
код её не читает.

- Крон (каждые 15 минут, `tgPostsTick`): `syncPosts` читает `/posts.json` сайта — пустая таблица: все `id` записаны `baseline`;
  новый `id` — пост собран, `pending`, заметка `для-audience-head` (ref `tg-post:<id>`); у ждущего поста сменились название,
  ссылки или обложка — пересобран с теми же `picks`; `id`, чьи ссылки уже есть у другой строки, пропущен (тот же ролик под новым
  id). `checkPublished` сверяет согласованные посты с каналом (`/telegram/feed.json` воркера social): пост канала с одной из
  ссылок — `published_at` и `channel_posts`; нет его в снимке, снятом позже 6 ч после «да», — `stuck_at` и заметка `для-audience-head` (ref
  `tg-post-stuck:<id>`); статус `stuck` читается из `stuck_at`, а не из часов. Сбой чтения любого фида — строка в журнале воркера, база не меняется.
- `GET /api/tg-posts` — `{ drafts: [ждущие: id, title, text, plain, rev, links, cover, status pending, at], decided: [последние 100
  решений: status yes | scheduled | stuck | published | no, reason, by, at, published_at, posts, publish_at], counts: { pending, waiting,
  stuck, scheduled? } }` (команда `post_drafts`; `scheduled` в `counts` есть, только когда что-то запланировано, `waiting` считает и их).
  `GET /api/tg-posts?feed=1` — публичная часть: `{ version: 2, generated_at, posts }` — согласованные и ещё не вышедшие
  (`published_at IS NULL`), у которых время выхода пришло (`publish_at IS NULL OR publish_at <= сейчас`), по `decided_at`, до 20
  (`docs/FEEDS.md`); у элемента с назначенным временем есть `publish_at` (UTC ISO), без него поля нет — юзербот прежней версии лишнее поле
  пропускает, версия фида не менялась.
- **Время выхода `publish_at`** (задача №641; команды `post_own`, `post_approve`, `post_text`): необязательное поле тела `POST /api/tg-posts`.
  Вход — дата и время по Вене `ГГГГ-ММ-ДДTЧЧ:ММ[:СС]` (или с поясом `…Z`, `…+01:00`), в колонке `tg_posts.publish_at` — UTC ISO
  (`shared/schedule.mjs`, `parsePublishAt`; перевод часов: осенью повторный час — первый, весеннего часа нет — отказ `posts.publish_at_gap`).
  `400` с кодом отказа (`shared/phrases/ru/refusals/posts.mjs`): не дата (`publish_at_invalid`), раньше «сейчас» (`publish_at_past`),
  дальше 180 дней вперёд (`publish_at_far`, ровно 180 — можно), у `post_approve` с `verdict: no` (`publish_at_needs_yes`). Это «не раньше»:
  фид отдаёт пост после «да», когда время пришло, а юзербот забирает его по своему таймеру. В `post_approve` поле перекрывает заданное при
  `post_own`/`post_text`; в `post_text` пустое поле прежнее время не трогает. Пока время не пришло, пост со `status = 'yes'` в `post_drafts`
  имеет статус `scheduled` и в `?feed=1` не попадает; из выборок фида и сверки с каналом (`unpublished`) он исключён, поэтому план на
  полгода не занимает окно в 20 постов. «Не вышел» (`stuck_at`) считается от позднего из `decided_at` и `publish_at`. `post_revoke`
  запланированного поста снимает «да» без снимка канала (выйти он не мог). Без поля всё как раньше: пост выходит сразу после «да».
  Индекс `tg_posts_publish` — на дневной лимит и выборки запланированных.
- `POST /api/tg-posts` с `{ id, rev, text, basis, actor_id }` → `201 { ok, draft, author_html }` (команда `post_text`): текст поста блоками (первая строка — заголовок, остальные — тело; пост — ровно этот текст, строку ссылок сайт не ставит: роль пишет её сама «[подпись](адрес)», адреса только из `links` ролика (`checkLinks`, чужой или сырой адрес — `400`), адреса ссылок в лимит знаков не идут; до 800 знаков и 16 строк, пост целиком до 1000 знаков — иначе `400`; эмодзи — токеном `{eN}` (номер карточки `docs/TG-EMOJI.md`, сервер собирает `<tg-emoji>`; `author_html` — итоговый текст) или прежним тегом `<tg-emoji>` с id набора `data/tg-emoji/core.json`, не больше 12, обычный эмодзи — `400` с подсказкой «используй {eN}», ⬇️ — `400`; `basis` — обязательное основание от 20 знаков, хранится в `picks.basis` и видно в `post_drafts`; правила — `shared/tgtext.mjs`, транскрипт ролика проверяет команда на стороне сайта; `403` — не из `POST_APPROVERS`, `400` — пусто или длиннее, `404`/`409` — как у решения; строка хранится в `picks.announce`, пересборка её сохраняет, `rev` меняется).
- `POST /api/tg-posts` с `{ archive: true, id, basis, actor_id }` → `201 { ok, draft }` (команда `post_archive`, задача №522): ролик со статусом
  `baseline` (записан в первый обход, текст пустой) → `pending`: `title`, `links`, `cover` берутся из свежего `/posts.json`, текст — `composePost`
  с `drawPicks` по истории постов, `picks` хранит `basis` и `archive: { at, by }`, `created_at` — время сборки. `403` — `actor_id` не из `POST_APPROVERS`;
  `400` — основание короче 20 знаков; `404` — id нет в таблице (или это опрос) либо ролика нет в `/posts.json`; `409` — статус не `baseline`, ссылка ролика уже в
  посте канала (`SOCIAL_URL/telegram/feed.json`) или в другом `pending`/`yes` посте; `429` — уже есть черновик из архива за сутки (`ARCHIVE_PER_DAY`;
  отклонённые не считаются); `502` — не ответил фид сайта или снимок канала (вслепую не собираем). Запись — `UPDATE … WHERE status = 'baseline'`.
  Согласующему — заметка `для-audience-head` (ref `tg-post:<id>`); собрал сам `audience-head` — без будильника.
- `POST /api/tg-posts` с `{ question, options, basis, quiz?, multiple_choice?, actor_id }` → `201 { ok, draft }` (команда `poll`, задача №518):
  опрос в ту же таблицу `tg_posts` — колонка `kind = 'poll'` (поздняя колонка, `TG_POSTS_EXTRA`; у старых строк `post`), id `poll-<8 знаков>`,
  `title` — вопрос, `text` — канонический JSON `{ question, options }` (от него `rev`). Проверки — `shared/tgpoll.mjs` (`checkPoll`):
  вопрос 1–255 знаков в одну строку, 2–10 вариантов по 1–100 без повторов без учёта регистра, без эмодзи, основание от 20 знаков;
  `400` — любое нарушение, в том числе `quiz` и `multiple_choice`; `403` — `actor_id` не из `POLL_CREATORS` (`admin`, `audience-head`);
  `409` — тот же вопрос уже есть за 30 дней (`duplicate_of` — id прежнего); `429` — больше 1 опроса в сутки или 3 за семь дней
  (считаются `pending` и `yes`, отклонённые — нет). Согласующему — заметка `для-audience-head` (ref `tg-post:<id>`); создал сам
  `audience-head` — заметка без будильника. Публичный фид `?feed=1` отдаёт опрос как `{ id, kind: "poll", question, options, approved_at }`;
  `checkPublished` сверяет его по `poll.question` или тексту поста канала не раньше «да». Тексту опроса `post_text` отказывает (`409`),
  правкам анонса (`tg-edits`) — `400`. Обход фида роликов (`syncPosts`) опросов не видит: ни как «известные посты», ни как историю фраз.
- `POST /api/tg-posts` с `{ own: true, text, basis, actor_id }` → `201 { ok, draft, author_html }` (команда `post_own`, задача №532):
  текстовый пост без ролика, `kind = 'text'`, id `own-<8 знаков>`, `links` `{}`, `cover` NULL, `title` — первая строка. Проверки —
  `createTextPost`: `403` — `actor_id` не из `TEXT_CREATORS`; `400` — правила `shared/tgtext.mjs` (эмодзи, адреса, до 16 строк), пост
  длиннее 1000 знаков, основание короче 20; `429` — больше `TEXT_POSTS_PER_DAY` (1) в сутки (считаются `pending` и `yes`): с `publish_at` — по дню выхода по Вене
  (`posts.day_taken`, второй пост на другой день при лежащем первом принимается), без него — сутки от создания, как раньше, и пост, назначенный
  на сегодняшний день по Вене, занимает и это место. Дальше как у
  опроса: заметка `для-audience-head`, `post_approve`, фид; `checkPublished` сверяет по буквам и цифрам текста. `post_text` отказывает (`409`).
- `POST /api/tg-posts` с `{ id, verdict, rev, reason, actor_id }` → `201 { ok, review }` (команда `post_approve`). `403` — `actor_id` не
  из `POST_APPROVERS` (`admin`, `audience-head`); `400` — `verdict` не `yes`/`no` или `no` без `reason` (до 300 знаков, одной строкой);
  `404` — такого поста нет среди ждущих; `409` — по нему уже решено либо `rev` при `yes` не совпал с текстом (пост пересобран —
  перечитать). Запись — `UPDATE … WHERE status = 'pending' AND text = <прочитанный>`: параллельный второй ответ и пересборка
  между чтением и записью решение не перепишут.
- `POST /api/tg-posts` с `{ revoke: true, id, reason, actor_id }` → `201 { ok, review }` (`review.verdict` — `revoked`; команда `post_revoke`,
  задача №555): «да» по ещё не вышедшему посту снимается — строка `tg_posts` со `status = 'yes'` и `published_at IS NULL` становится `no`
  (`reason` — причина одной строкой до 300 знаков, `by` и `decided_at` — отзывающий), пост уходит из `?feed=1` (`/post-approvals.json`), согласующему —
  заметка `для-audience-head` «отозвано» (ref `tg-post-revoked:<id>`; отозвал сам `audience-head` — без будильника). Права как у решения:
  `403` — `actor_id` не из `POST_APPROVERS` и без выданного `post_approve`; `400` — нет `reason`; `404` — такого поста нет; `409` — у поста нет «да»
  (ждущий — решает `post_approve`, `no` окончательное) либо он уже вышел: `published_at` не пуст или он найден в снимке канала (`inChannel`, то же правило,
  что у `checkPublished`) — удаление вышедшего идёт пакетом `tgedit`; `502` — снимок канала недоступен, вслепую не отзываем. Запись — `UPDATE … WHERE
  status = 'yes' AND published_at IS NULL`: если сверка успела отметить выход между чтением и записью, отзыв ничего не перепишет (`409`).
  В канал ничего не пишется; юзербот, уже забравший пост из фида, отзывом не останавливается — снимок канала ночной.

### Правки своих вышедших анонсов

`src/tgedits.mjs` (задача №499, тест `tests/tg-edits.test.mjs`): Тёма или роль с grant `tgedit.edit` (own — посты, где `tg_posts.by` — эта роль; all — любые; проверка `mayAct` при каждой правке) правит первую строку вышедшего поста канала сама,
без пакета в PR и без тимлида сайта. Таблица `tg_edits` — по строке на правку: `id` (номер пакета `<секунды>-self`), `draft_id` (id
поста из `tg_posts`), `post` (номер поста в канале), `old`, `new`, `basis`, `by`, `created_at`; индексы `tg_edits_draft`, `tg_edits_at`.
Строки не удаляются: это журнал правок.

- `POST /api/tg-edits` с `{ id, post, old, new, basis, actor_id, built }` → `201 { ok, edit }` (команда `tgedit_edit`). `built` — правки пакетов сборки
  (`data/tgedit/*.json`) из `/tgedit.json`: воркер статику сайта не видит, поэтому их присылает `tgedit_edit`; берутся только `edit` с текстовым
  `old` по этому посту, в порядке фида, и применяются к тексту поста до правок из `tg_edits`. `403` — у `actor_id` нет grant `tgedit.edit` нужной области (в ответе `error` словами и `request` — готовая заявка); `404` — поста нет среди согласованных; `409` — он ещё не вышел (`published_at`; перед отказом воркер сверяет пост со снимком канала и, если он там есть, сам отмечает выход — `markPublishedNow`, правка не ждёт обхода), строку ждущего поста
  меняет `post_text`; `400` — `post` не из `channel_posts`, плохое основание (`checkBasis`), `old` не найден или встречается
  не один раз, лежит вне первой строки после `@da_eto_tyoma ` или задевает премиум-эмодзи поста (движок их не трогает), `new`
  не по правилам строки автора (`checkAuthorLine`: эмодзи только из набора, не больше 3, без ⬇️; `checkDuration`: без хронометража — «60 секунд», «минутное», «три минуты»), пустой, длиннее 300 знаков,
  в несколько строк или с `<`/`>` вне тегов; `429` — у поста уже 10 правок. Прежние правки поста считаются легшими: следующая
  проверяется по тексту с ними (не легшая — пропущена движком, это видно в `tgedit`).
- `GET /api/tg-edits` → `{ packages, edits, limits }`: `packages` — пакеты по схеме `shared/tgedit.mjs` (одна правка `edit`,
  `author` — кто поставил) за последние 30 дней, до 100; `edits` — тот же журнал с основанием. Пакеты добавляет к фиду сборки
  команда `tgedit` реестра (она же отдаёт `/tgedit.json`), движок выполняет их по тем же правилам, что пакеты из PR (`docs/FEEDS.md`).
  Удалений, правок ссылок, чужих постов и ручного «опубликовать» здесь нет — они остаются пакетом тимлида сайта.

## Реакции канала

`src/tgreact.mjs` (тест `tests/tgreact.test.mjs`), тот же крон, первый запуск каждого часа: воркер читает `/telegram/feed.json`
воркера social и на каждый пост, которому в момент снимка фида (`fetched_at`) от 24 до 72 ч, с просмотрами и `reactions.total = 0`,
кладёт заметку `kind=note` (автор «Доска», `source: auto`, теги `для-audience-head`, `telegram`): номер поста, ссылка, просмотры,
реакции, время снимка. Тег будит руководителя аудитории. Один раз на пост — `ref` `tg-zero-reactions:<id>` под уникальным
`board_notes_ref` (`INSERT OR IGNORE`). Посты без просмотров (части альбома) не проверяются. Фид не ответил 200 или упал —
`console.error("go: реакции канала: …")` в Workers Logs, заметки нет.

## Ссылки постов канала

`src/postlinks.mjs` и `linksUpkeep` в `src/index.mjs` (тест `tests/go-postlinks.test.mjs`), тот же крон, запуск на 45-й минуте
каждого часа (свой запуск — свой лимит запросов к базе); то же по `POST /api/sync`. Три шага:

1. **Ссылки роликов — заранее.** `syncFromFeeds` заводит хешевую ссылку каждому ролику из фидов. До этого строку в `links` создавал
   только первый переход (`resolveVideoSlug`): 01.12.2026 четыре ссылки роликов из постов нашлись в базе лишь после первого захода,
   с датой захода вместо даты ролика.
2. **Ссылки постов.** Воркер читает `/telegram/feed.json` воркера social, каждый короткий адрес поста (`short: true`) переводит в имя
   ссылки тем же правилом, что редирект (`resolveSlug`, без создания), и пишет имя в `post_links` (`slug`, `post` — самый свежий
   пост, `seen_at`). Строки не удаляются: фид отдаёт последние посты, а ссылка старого поста остаётся ссылкой поста. Адреса сайта
   и поддоменов других сервисов — не короткие ссылки, в счёт не идут.
3. **Сверка.** `broken` — ссылки базы, у которых адрес не разбирается, либо у ссылки ролика адрес или имя — не от её ролика;
   `missing` — короткие адреса постов, у которых нет записи в базе. Итог — одна строка `link_check`:
   `{ at, links, broken: [{ slug, why }], feed, feed_at, posts, post_links, missing: [{ post, href }], ok, line }`; `line` — итог
   словами. Её отдают `GET /api/links` и `POST /api/sync`, в MCP — команды `links` и `sync_links`. Сверка идёт без запросов воркера
   к самому себе: переходов не пишет и под правило Rate limiting не попадает. Фид канала не ответил — `feed: false`, `ok: false`,
   `post_links` не меняется.

**Срез telegram.** Telegram не отдаёт источник: переход из поста приходит без referrer. Поэтому переход без источника (`direct`)
пишется как `app = telegram`, если у него метка размещения `tg-…` (`?s=tg-post`, `tg-pin`, `tg-desc`) или если ссылка стоит в посте
канала (`post_links`), метки нет и имя — не профиль из `PROFILES` (профили стоят и в шапках сетей); во втором случае метка —
`tg-post`. Правило — `postPlacement`. Переходы, записанные до правки, не переписываются.

## Подключения сетей

`src/connections.mjs` (тест `tests/connections.test.mjs`), тот же крон, первый запуск каждого часа: воркер читает `/status` и
`/log.json?days=90` воркера social, считает состояние каждой сети по правилу `shared/connections.mjs` (его же показывает «Фиды →
Подключения» и команда `connections`) и на каждую сеть со входом, у которой срок входа меньше чем через 7 дней (`week`), прошёл
(`urgent`), вход не выполнен или нет удачной синхронизации больше 24 ч (`urgent`), кладёт задачу Тёме (`assignee: admin`, автор
«Доска», `source: auto`, теги `подключения` и сеть): адрес `/login/<сеть>` и проверка на странице. Одна задача на сбой — `ref`
`connections:<сеть>:relogin:<дата срока>`, `…:sync:<последняя удачная синхронизация>` или `…:off` под уникальным `board_notes_ref`
(`INSERT OR IGNORE`). Telegram без входа задачу не получает — только красную строку. `/status` не ответил — `console.error("go: подключения: …")`, задач нет.

## Схема базы и проверки чтения

Схема D1 — одно место, `src/schema.mjs`: `SCHEMA` (таблицы и индексы всех модулей), `LATE_COLUMNS` (колонки, которых нет в старых
базах), `LATE_INDEXES` (индексы на поздних колонках), `TEAM_FIXUPS` (правка данных: `trial` → `active`) и `migrate()`; её один раз на
экземпляр зовёт `ensureSchema` (`src/index.mjs`), после сбоя — заново со следующим запросом; её же зовут тесты (`tests/setup/d1.mjs`).

- **CREATE TABLE выпущенной таблицы не меняется**: в боевой базе `CREATE TABLE IF NOT EXISTS` её не тронет, и запись упадёт «no such
  column». Новая колонка — строка в `LATE_COLUMNS` (NOT NULL — только с DEFAULT), новая таблица — её колонки в
  `tests/fixtures/go-schema.json`. Держит `tests/d1-schema.test.mjs`.
- **Сломанная миграция не глушится**: `ALTER TABLE … ADD COLUMN` пропускает только «duplicate column name», любая другая ошибка роняет
  `migrate` с таблицей и колонкой.
- **Отпечаток схемы**: `SCHEMA_VERSION` (FNV-1a по `SCHEMA`, `LATE_COLUMNS`, `LATE_INDEXES`, `TEAM_FIXUPS`; меняется сам) сравнивается
  с `meta.schema:version`. Совпал — таблицы, `ALTER` и правки пропускаются, идут только `backfillTaskNo` и `seedTeam` (по запросу на
  каждую). Не совпал, записи или таблицы `meta` нет — полная миграция, отпечаток пишется последним. Сбой D1 при чтении отпечатка идёт
  наверх, а не в полную миграцию. Держит `tests/go-migrate-fast.test.mjs`.
- **Необработанное исключение — `503`, а не код 1101**: ответ с `Retry-After: 5` (JSON `{ error }` для `/api`, текст для остального)
  и строка `go: <метод> <путь>: <стек>` в Workers Logs. В тексте ответа нет «D1», «limit» и «exceeded», иначе админка (`platformLimit`)
  приняла бы его за лимит Cloudflare. Логи и Issues включены в `wrangler.toml` (`[observability.logs]`,
  `[observability.issue_detection]`, Traces выключены); тест не даёт блоку пропасть.
- **Чтение — по индексу**: `npm test` идёт со сторожем `tests/setup/d1-guard.mjs` — каждый SQL кода `workers/` и `functions/`, который
  выполняет тест, проходит `EXPLAIN QUERY PLAN`, и `SCAN` любой таблицы, кроме `team_roles`, `team_depts`, `meta`, `traffic_days`,
  `auth_fail`, роняет тест. Дешёвый по смыслу проход помечается в самом SQL: `/* scan: причина */`. Новый запрос к базе приходит с
  тестом на `tests/setup/d1.mjs`.
- **Фоновые ошибки — в лог**: запись перехода и шаги крона ответ не роняют, но пишут `console.error("go: <где>: …")`.

## Деплой

Как воркер выложен в аккаунте Cloudflare (домены, маршрут `*.daetotyoma.com/*` и DNS-запись `*`, привязка D1, проверка после
деплоя) — `docs/DEPLOY.md`; все секреты и переменные — `docs/SECRETS.md`.

1. D1: база `daetotyoma-go`, её Database ID — в `wrangler.toml` (`database_id`); таблицы воркер создаёт сам при первом запросе.
   Вход воркера — `src/main.mjs` (обработчики `index.mjs` и класс Workflow `flow.mjs`): у главного модуля только `default` и класс,
   остальное `index.mjs` экспортирует для тестов. Workflow `daetotyoma-mcp-tasks` деплой заводит сам по блоку `[[workflows]]`.
2. `cd workers/go && npx wrangler deploy` или Workers & Pages → Import a repository: Root directory `workers/go`, build command
   пустая, deploy command `npx wrangler deploy`. Custom domains из `wrangler.toml` подключаются сами; запись `*` (A `192.0.2.1`,
   Proxied) заводится руками.
3. Секреты и переменные по `docs/SECRETS.md` (раздел воркера go): пароль админки — тот же, что у сайта и social; соль кода человека
   обязательна и не меняется (смена даёт всем новые коды); архив посещаемости и будильник — по разделам выше.
4. Крон `*/15 * * * *` из `wrangler.toml`: каждые 15 минут — обход будильника; раз в час — реакции постов канала и подключения сетей, на 45-й минуте — обход ссылок (ролики из фидов, ссылки постов канала, сверка); в 02:30 UTC — ещё чистка `auth_fail`, срок хранения и
   задач MCP старше 3 дней, архив посещаемости (сбой одного шага не мешает другим). Новый крон можно завести, если работе нужен свой ритм (план Workers — `docs/DEPLOY.md`).
5. Проверка: `https://daetotyoma.com/admin/analytics/links/` — создать ссылку, перейти, увидеть переход.

`/version.json` берёт коммит из `src/build-info.mjs` (пишет `scripts/build-info.mjs` перед деплоем). Локально:
`cd workers/go && npx wrangler dev` (`.dev.vars`, база в `.wrangler/`; `DEV=1` — маячок принимает `localhost`).

## Разрешения ролей (grants)

`GET /api/grants?role=<id>` — живые разрешения роли и список выдаваемых действий; `GET /api/grants?log=1` — журнал; `POST /api/grants`
`{ op: "grant"|"revoke", actor_id, role_id, action, scope, expires_at, note, reason }` — только от `actor_id: admin` (запись страницы
«Доступы» под паролем Тёмы). Таблицы `role_grants` и `grant_log`, правила — `shared/grants.mjs`, `docs/ADMIN.md` («Доступы: правки прав»).
`POST /api/team/whois` и `/api/oauth/whois` отдают роли `grants`, catchup — `grants`.
