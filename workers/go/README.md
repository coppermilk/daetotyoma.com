# go.daetotyoma.com — короткие ссылки со статистикой

Сокращатель ссылок для постов Тёмы: `go.daetotyoma.com/<имя>` мгновенно переводит на нужный адрес и записывает переход —
когда, из какой страны и города, из какого приложения (TikTok, Instagram, Telegram, YouTube…), с какого устройства.
Код — `src/index.mjs`, один файл без зависимостей; работает на Cloudflare Workers с базой D1 (бесплатные лимиты с запасом).

## Как это работает

- **Переход.** `GET /<имя>` → `302` на адрес из базы. Ответ уходит сразу, запись о переходе пишется уже после ответа
  (`waitUntil`), задержки для человека нет. Параметры `?utm_…` у короткой ссылки передаются дальше. Неизвестное имя — страница 404
  со ссылкой на сайт.
- **Что сохраняется о переходе:** время, страна, регион и город (их определяет Cloudflare по адресу сети), хост сайта-источника
  (referrer), приложение-источник по User-Agent и referrer, тип устройства (телефон, планшет, компьютер), ОС, язык браузера,
  пометка «бот» для превью-роботов мессенджеров и поисковиков. **Не сохраняются** IP-адрес, User-Agent целиком и куки.
- **Админка** `/_admin` под паролем `DASHBOARD_PASSWORD` (имя пользователя любое): создать или обновить ссылку (адрес, короткое
  имя, заметка), таблица всех ссылок с переходами за сегодня, 7 дней и всего, страница каждой ссылки — график по дням и по часам
  (время Вены), источники, страны, города, устройства, последние переходы. Выгрузки: `/_admin/export.csv`, `/_admin/links/<имя>.csv`,
  `/_admin/stats.json`.
- **Совет:** для каждого поста и каждой сети заводите свою ссылку (`snape-tt`, `snape-tg`, `snape-ig`): из Telegram и части
  приложений referrer не приходит, и только отдельная ссылка покажет, откуда идут люди.

## API для ботов

Чтобы ссылка появлялась сама, когда выходит новое видео: секрет `API_TOKEN` (длинная случайная строка) и запрос

```bash
curl -X POST https://go.daetotyoma.com/api/links \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"url":"https://www.tiktok.com/@da_eto_tyoma/video/…","slug":"snape-tt","note":"TikTok, Снейп, 20.11"}'
```

Ответ — JSON: `{"short":"https://go.daetotyoma.com/snape-tt","slug":"snape-tt","url":"…","note":"…","created_at":"…"}`
(`201` — создана, `200` — уже была или обновлена). Без `slug` имя придумается само; если на этот адрес ссылка уже есть,
вернётся она — чтобы один и тот же ролик не плодил ссылки (`"reuse": false` — завести новую). Имена `api` и `_admin` заняты.
Ещё: `GET /api/links` — все ссылки с переходами, `GET /api/links/<имя>` — сводка (итоги, по дням, источники, страны,
устройства), `DELETE /api/links/<имя>`. Вместо токена подходит и пароль админки (Basic).

## Деплой

1. Cloudflare → Storage & Databases → **D1** → Create database → имя `daetotyoma-go`. Скопировать **Database ID** в `wrangler.toml`
   (`database_id`). Таблицы воркер создаёт сам при первом запросе.
2. Задеплоить воркер — как `workers/social/`: либо `cd workers/go && npx wrangler deploy` (нужен `wrangler login`), либо
   Workers & Pages → Create → Import a repository → этот репозиторий, **Root directory** `workers/go`, build command пустая,
   deploy command `npx wrangler deploy`. Домен `go.daetotyoma.com` воркер подключит сам из `wrangler.toml` (`custom_domain`).
3. Секреты (Settings → Variables and Secrets → Add → Secret): `DASHBOARD_PASSWORD` — тот же пароль, что у `social.daetotyoma.com`;
   `API_TOKEN` — для ботов (см. выше). Cron из `wrangler.toml` (раз в сутки удалять переходы старше 400 дней) включится сам.
4. Открыть `https://go.daetotyoma.com/_admin`, создать первую ссылку, перейти по ней и убедиться, что переход появился.

Локально: `cd workers/go && npx wrangler dev` (пароль берётся из `.dev.vars`, файл в .gitignore, база — локальная в `.wrangler/`).
