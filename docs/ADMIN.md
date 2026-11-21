# Админка и реестр команд

`daetotyoma.com/admin/` — одна админка на всё, под паролем `DASHBOARD_PASSWORD` (секрет проекта Pages; имя пользователя любое).
Рисует Cloudflare Pages Function (`functions/admin/[[path]].js` + `functions/_lib/*.mjs`); две страницы и выгрузки — статика сборки
(`src/pages/admin/**`), её функция отдаёт после пароля через `ASSETS`. Главное на первом экране — подписчики и темпы прироста
(решение Тёмы), остальное по разделам.

## Разделы

| Раздел | Адрес | Что внутри | Команда реестра |
| --- | --- | --- | --- |
| Обзор | `/admin/` | подписчики по сетям и всего с приростами за 7 и 30 дней и спарклайнами, просмотры и их темп, строка про фиды, строка про сборку | `feeds`, `growth` |
| Фиды | `/admin/feeds/` | все фиды системы с адресами и цепочками «откуда берётся»: **сети** (живое состояние, первоисточник → воркер social → файл сборки → сайт, что в сборке, подписчики и просмотры с приростами, история, «Обновить»/«Подключить», у Telegram — ссылки постов и сколько не трекабельных), **по расписанию** (свежие ролики, ночная синхронизация, архив посещаемости Cloudflare со статусом и кнопкой «Собрать архив») и **что отдаём** (посты для постера, бэкап ссылок, ролики, данные сборки, снимок TikTok Studio, документы для MCP, оглавление команд, медиакит, llms.txt, карта сайта: адрес, из чего, для кого, сколько, доступ) | `feeds` |
| Фиды → Посты | `/admin/feeds/posts/` (статика) | фид готовых постов для постера глазами, отчёт склейки; сам фид — `/admin/posts.json` | `posts_feed` |
| Аналитика → Рост | `/admin/analytics/` | история подписчиков и просмотров по сетям, приросты 7/30/90, Instagram по дням | `growth` |
| Аналитика → Аудитория | `/admin/analytics/audience/` | возраст, пол, страны, устройства из YouTube, Instagram и снимка TikTok Studio рядом | `audience` |
| Аналитика → Ролики | `/admin/analytics/videos/` (статика) | все скетчи по сетям: KPI, графики, таблица с фильтрами, короткие ссылки; `/admin/videos.csv`, `/admin/videos.json` | `videos`, `video`, `subtitles` |
| Аналитика → Сайт | `/admin/analytics/site/` | маячок: визиты и пути, цели, воронка «площадки → сайт», страницы, кнопки, ролики на сайте, срезы, битые адреса, люди (`/site/people/<код>`); группа «Сеть (Cloudflare)»; `/admin/analytics/site.csv` | `site`, `visitor`, `traffic_sync` |
| Аналитика → Ссылки | `/admin/analytics/links/` | сократить ссылку, переходы за период, все ссылки с портретом, страница ссылки, выгрузки | `links`, `links_stats`, `link`, `create_link`, `sync_links`, `delete_link` |
| Доска | `/admin/dashboard/` (ключ `BOARD_KEY` или пароль) | доска команды: заметки, идеи, задачи со статусами, отчёты маркетолога и директора, голоса; `/admin/dashboard/public/` — публичная доска с модерацией (скрыть/вернуть — только по паролю). Та же сущность, что `/dashboard` (`docs/BOARD.md`) | `board`, `board_post`, `board_vote`, `board_status`, `board_hide` |
| Документация | `/developers/` (публично, без пароля) | документы из репозитория как есть (`docs/*.md` и README воркеров по списку `RESOURCES` реестра) и таблица реестра команд из кода | — |

Старые адреса (`/admin/videos/`, `/admin/posts/`, `/admin/links/…`, `/admin/traffic/`, `/admin/behavior/…`, `/admin/youtube/`) отвечают
301 на новые. Принцип раздела «Аналитика»: сводная аналитика поверх сервисов, а не зеркало кабинета каждой сети (решение Тёмы):
отдельной вкладки YouTube нет, её сводные срезы — в «Росте» и «Аудитории», всё остальное — в самом YouTube Studio или через команду
`youtube_analytics`.

## Цифры — из единого источника истины

Подписчики и просмотры в админке (KPI «Обзора», «Рост», «Фиды», Instagram в «Аудитории», итог «Роликов») берутся из поля `truth`
в `/admin/data.json` — того же объекта, что показывает сайт и отдаёт публичный `/truth.json` (`src/lib/truth.ts`, формулы —
`shared/metrics.mjs`). Живое из воркера — только статусы синхронизаций, инсайты и демография с их датами; приросты — по истории
воркера, которая пишется теми же формулами. Расхождение между выходами роняет сборку (`scripts/truth-check.mjs`, см.
`docs/ANALYTICS.md`). Новая цифра в админке = поле `Truth`, не своя сумма по фидам.

## Реестр команд

`functions/_lib/commands.mjs` — единственное место, где описано, что умеет система. Команда = `name`, `title`, `description` (для
человека и модели), `scope` (`read` | `write` | `admin`), `input` (JSON Schema), `run(ctx, input)` → `{ ok, data, error }`, при желании
`summary`. `context(env, request)` даёт `callGo`/`callSocial` (запросы к воркерам под паролем), `assets(path)` (JSON сборки под
`/admin/`), `fetchJson`. `run(name, ctx, input)` всегда возвращает `{ ok, data, error, summary }`.

Три представления одной команды:

- **страница админки** — роутер превращает адрес в команду и отдаёт данные рендереру (`_lib/overview.mjs`, `feeds.mjs`, `growth.mjs`,
  `audience.mjs`, `site.mjs`, `links.mjs`); формы записи — таблица `FORMS` в роутере;
- **JSON** — `GET /admin/api/` (оглавление команд чтения со схемами, ресурсами и промптами) и `GET /admin/api/<команда>?параметры`
  под паролем админки; на страницах есть кнопки «JSON»;
- **MCP** — `functions/mcp.js` на `/mcp` отдаёт тот же список как инструменты (`docs/MCP.md`); чтение — всем токенам, запись — праву
  `write`, `delete_link` (scope `admin`) — только кнопке админки.

Команды: чтение — `feeds`, `growth`, `audience`, `site`, `overview`, `videos`, `video`, `subtitles`, `posts_feed`, `links_stats`, `links`, `link`,
`clicks`, `links_backup`, `traffic`, `behavior`, `visitor`, `youtube_analytics`, `telegram`, `instagram_account`, `audience_snapshot`;
`board`; запись — `create_link`, `sync_links`, `refresh`, `traffic_sync`, `board_post`, `board_vote`, `board_status`; админские — `delete_link`, `board_hide`. Полные описания и параметры — `/admin/api/`, `tools/list` и раздел
«Реестр команд» на `/developers/`; список в этом абзаце — ориентир, источник — сам реестр.

Данные сборки под `/admin/`: `data.json` (сводка фидов с историей и первоисточниками, список исходящих фидов `outputs`, топ «Контента», раскладка охватов), `videos.json`/`videos.csv`,
`posts.json` (её читает постер и сама сборка — для стабильных id), `links.json` (снимок ссылок для восстановления),
`audience.json` (снимок TikTok Studio), `docs.json` (документы для ресурсов MCP), `subtitles.json` и `subtitles/<id>.ru.vtt|srt`
(текст роликов, `docs/SUBTITLES.md`; у строк `videos.json` — поле `subtitles`).

## Как добавить

- **Команду**: объект в `COMMANDS`; она сразу появится в `/admin/api/`, в MCP и в таблице на `/developers/` — документацию руками не дописывать.
- **Страницу**: подраздел — строка в `SECTIONS` (`functions/_lib/html.mjs`), маршрут в роутере, рендерер в `_lib/` через `page(title,
  body, { current })`; общие кусочки — `_lib/ui.mjs` (`kpi`, `periods`, `bars`, `line`, `topTable`, `shareTable`, `heat`, словари имён).
  Статическая страница сборки — `src/pages/admin/<раздел>/<имя>.astro` с `header()` и `CSS` из `html.mjs` плюс её путь в `STATIC` роутера.
- **Документ для агентов**: markdown в `docs/` (или README воркера) и строка в `RESOURCES` реестра — он попадёт в `/admin/docs.json`, в
  `resources/read` MCP и разделом на `/developers/`; порядок разделов — порядок `RESOURCES`.

## Вёрстка для телефона (≤600px)

Меню в две строки (разделы и подразделы) с высотой пунктов 44px; KPI-сетка в две колонки; `input` 16px (иначе iOS зумит); второстепенные
колонки таблиц — класс `m-hide`, только для телефона — `m-only`; широкие таблицы — `<div class="scroll wide">` (подсказка «листается
вбок»); формы с кнопкой — `form.act`; каждый график рендерится дважды — широкий в `.chart-d` и узкий 360px в `.chart-m`, какой показать,
решает CSS; списки постранично по 100. Проверка — снимки на 390 и 1440 без горизонтальной прокрутки.

## Локально

`npm run build`, затем `npx wrangler pages dev dist` (порт по умолчанию 8788) с `.dev.vars`: `DASHBOARD_PASSWORD`, `MCP_TOKENS`
(`токен:read;токен:write`), при желании `SOCIAL_URL` и `GO_URL` на локальные воркеры (`npx wrangler dev` в `workers/go` и
`workers/social`). Статические страницы админки получают свою CSP (`STATIC_ADMIN_CSP`), функции — свою (`HEADERS` в `html.mjs`).
Перебор пароля и токенов MCP — общий `throttle()`: после 10 неверных с одного IP — 429 на час.
