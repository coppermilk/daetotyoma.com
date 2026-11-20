# MCP для ИИ-маркетологов

Решения Тёмы: «все инструменты аналитики должны быть доступны как MCP для ИИ-маркетологов» и «и MCP, и админка стучатся в один
реестр команд, чтобы не делать две параллельные реализации». Сервер — `functions/mcp.js` в том же проекте Cloudflare Pages, что
админка, адрес `https://daetotyoma.com/mcp`. Инструменты — `COMMANDS` из `functions/_lib/commands.mjs`, ресурсы — `RESOURCES`,
промпты — `PROMPTS`. Добавил команду в реестр — она появилась и в админке (страница, `/admin/api/<команда>`), и у агентов.
Этот документ и README воркеров — единственное описание; `/developers/` показывает их как есть, а таблицу реестра строит из кода при сборке.

## Транспорт

- Streamable HTTP по спецификации MCP (версия `2025-06-18`; от старых клиентов принимаем `2025-03-26` и `2024-11-05`): JSON-RPC 2.0
  в `POST /mcp`, ответ `application/json`. Поток SSE и сессии (`Mcp-Session-Id`) не используются: `GET /mcp` → 405, уведомления
  (`notifications/initialized` и другие) → 202 без тела, пакеты сообщений принимаются. CORS открыт: токен в заголовке, куки нет.
- Методы: `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`,
  `prompts/list`, `prompts/get`; остальные — `-32601`. `initialize` отдаёт `instructions` для модели: откуда цифры, что такое
  «люди», какие периоды, с чего начинать.
- `tools/call`: `content[0].text` — резюме команды (если есть) и JSON ответа, `structuredContent` — тот же JSON (массив заворачивается в
  `{ value }`); ошибка команды — результат с `isError: true`; ошибка протокола (`-32602`) — только для неизвестного инструмента или
  инструмента не по праву.

## Доступ

- Секрет проекта Pages `MCP_TOKENS`: `токен:read;токен:write` — несколько токенов через `;` или с новой строки, голый токен = `read`.
  Токен — длинная случайная строка (`openssl rand -hex 24`). Пароль админки для MCP не подходит; без секрета сервер отвечает 503.
- `read` — команды чтения; `write` — ещё и запись (`create_link`, `sync_links`, `refresh`, `traffic_sync`); `delete_link` (scope
  `admin`) агентам не показывается и не вызывается. Право видно по `tools/list`: команд записи у `read` в списке нет.
- Неверный токен — 401 с `WWW-Authenticate: Bearer`; после 10 неверных попыток с одного IP — 429 на час (тот же счётчик, что у
  пароля админки: `throttle()` в `functions/_lib/html.mjs`, KV `ADMIN_KV` или кэш дата-центра).
- Отозвать токен — убрать из `MCP_TOKENS`; все секреты — только в Cloudflare (`docs/DEPLOY.md`).

## Подключение

Claude Code:

```bash
claude mcp add --transport http daetotyoma https://daetotyoma.com/mcp --header "Authorization: Bearer ТОКЕН"
```

Cursor и другие клиенты с файлом настроек:

```json
{ "mcpServers": { "daetotyoma": { "url": "https://daetotyoma.com/mcp", "headers": { "Authorization": "Bearer ТОКЕН" } } } }
```

Claude Desktop и claude.ai подключают удалённые серверы как коннекторы с OAuth; пока у сервера только токены, в Claude Desktop
подойдёт мост `mcp-remote`:

```json
{ "mcpServers": { "daetotyoma": { "command": "npx", "args": ["mcp-remote", "https://daetotyoma.com/mcp", "--header", "Authorization: Bearer ТОКЕН"] } } }
```

Если понадобится настоящий коннектор claude.ai — к тому же реестру добавляется OAuth-обёртка, сами инструменты не меняются.

Проверка без клиента:

```bash
curl -X POST https://daetotyoma.com/mcp -H "Authorization: Bearer ТОКЕН" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

```bash
npx @modelcontextprotocol/inspector --cli https://daetotyoma.com/mcp --transport http --header "Authorization: Bearer ТОКЕН" --method tools/list
```

## Инструменты, ресурсы и промпты

Список живёт только в реестре `functions/_lib/commands.mjs` и нигде не переписывается руками: агент получает его через `tools/list`,
`resources/list` и `prompts/list`, человек — в разделе «Реестр команд» на `/developers/` (строится из реестра при сборке сайта) или
в `GET /admin/api/` под паролем админки. Право `read` видит только команды чтения, `write` — ещё и запись; `delete_link` (scope
`admin`) агентам не показывается.

Периоды `days`: 7, 30, 90, 365, 3660 (всё время); другое число округляется. «Людей» в поведении и переходах — код на сутки, суммы по
дням. Те же команды чтения отдаёт админка как JSON: `GET /admin/api/<команда>?параметры` под паролем.

Ресурсы — документы из репозитория сайта (`docs/*.md`, README воркеров по списку `RESOURCES`), чтобы агент понимал поля ответов и
правила подсчёта; те же файлы показывает `/developers/`. В сборку они попадают как `/admin/docs.json` (`src/pages/admin/docs.json.ts`),
обновляются при каждой сборке. Промпты — готовые задания маркетологу (`PROMPTS`): недельный отчёт, разбор ролика, трекабельные ссылки
в Telegram.

## Что спросить у агента

- «Что изменилось на сайте за неделю и какие кнопки работают?» — `behavior`, `links_stats`, `traffic`.
- «Разбери ролик n23x885» — `video` (с именами ссылок), `link` по каждой, досмотр из `behavior`.
- «Сравни рост подписчиков по сетям за месяц» — `youtube_analytics`, `instagram_account`, `telegram`, `overview` (поля `history`).
- «Заведи короткую ссылку на этот товар с именем …» — `create_link` (право `write`).

## Какие задачи ставить

Маркетолог с токеном `write` делает сам: отчёты по лентам, росту, аудитории, сайту и ссылкам (`weekly_report`), разбор роликов
(`video_review`), короткие ссылки на что угодно (`create_link`), синхронизацию сетей и пересборку сайта (`refresh`), сбор архива
посещаемости (`traffic_sync`), аудит ссылок в канале Telegram и таблицу замен на трекабельные (`telegram` с `links=true`,
промпт `telegram_relink`).

Чего он не сделает сам и куда это нести: изменить посты в Telegram (нет бота-админа канала — пока руками Тёмы по таблице
маркетолога); изменить сайт, тексты, разметку, ленты (это агент в репозитории: Claude Code или Codex по `AGENTS.md`); работать
в Google Search Console, TikTok Studio, кабинетах сетей (нужен доступ к аккаунтам Тёмы; для чтения Search Console подойдёт
коннектор Windsor.ai). Задачу «сайт в топ Google по бренду» делят так: разметка и заголовки — репозиторий (сделано), Search
Console и ссылки в био — Тёма (`docs/DEPLOY.md`, «Поиск»), наблюдение и отчёты — маркетолог.

## Ограничения и приватность

- Ответ — обычный JSON без потока: большие периоды дают большие ответы (`traffic` и `behavior` за всё время — сотни килобайт),
  берите `days` по задаче и `limit` у списков. Воркеры отвечают до 25 секунд; дольше — ошибка команды.
- Личных данных в ответах нет: человек везде — код на сутки, IP и User-Agent не хранятся. Но токен открывает всю аналитику — выдавать
  только своим агентам, по одному токену на агента, право `write` — только тем, кто должен заводить ссылки и запускать сборки.
- Запись — только явные действия реестра (сократить ссылку, бекфил ссылок, обновить ленты, собрать архив); удалить что-либо через MCP нельзя.

## Как добавить инструмент

1. Команда в `COMMANDS` (`functions/_lib/commands.mjs`): `name`, `title`, `description` (для модели: что отдаёт и когда брать),
   `input` (JSON Schema), `scope`, `run(ctx, input)`, при желании `summary`.
2. Нужна страница админки — маршрут в `functions/admin/[[path]].js` и отрисовщик в `functions/_lib/`; JSON по `/admin/api/<команда>`
   и инструмент MCP появляются сами.
3. Проверить локально: `MCP_TOKENS` в `.dev.vars`, `npx wrangler pages dev dist`, `tools/list` и `tools/call` curl'ом.
