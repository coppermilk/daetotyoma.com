# daetotyoma.com

Сайт-визитка автора скетчей Тёмы (@da_eto_tyoma): 9 страниц на Astro, статика, из клиентского JS только плеер TikTok на «Скетчах».

## Команды

```bash
npm install          # один раз, нужен Node 22.23.4+ (см. .nvmrc)
npm run dev          # http://localhost:4321
npm run build        # собрать сайт в dist/
npm run preview      # посмотреть собранный dist/
npm run check        # проверка типов и разметки (astro check)
npm run shots        # снимки сайта и эталона на 1440/390 + проверки (нужен Playwright)
npm run todo         # собрать docs/TODO.md: что осталось заполнить
npm run og           # пересобрать public/og.jpg из логотипа
npm run audit        # доступность (axe-core) и валидность HTML (html-validate) по dist/
npm run icons        # favicon.ico, apple-touch-icon, PNG для Android и site.webmanifest из маски логотипа
```

Lighthouse: `npm run preview`, затем `npx lighthouse http://localhost:4321/ --view`. Итоги последнего аудита в `docs/AUDIT.md`.

## Где что

- `src/pages/` — 9 страниц, тексты дословно из эталона; `src/components/` — компоненты; `src/layouts/BaseLayout.astro` — head, шапка, футер.
- `src/lib/` — доступ к данным (`data.ts`), форматирование цифр (`format.ts`), картинки из `assets/` (`images.ts`), меню (`nav.ts`); `src/data/sketches.ts` — порядок плейлистов.
- `data/*.json` — единственный источник цифр и фактов: аудитория, видео, фильм, ссылки.
- `assets/` — картинки; новые фото Тёмы кладутся в `assets/photos/` и подставляются полем `src` у `<PhotoSlot>`.
- `design/preview/` — утверждённый дизайн (эталон), `design/source/` — исходник холста. В сборку не входят.
- `docs/PLAN.md` — план проекта, `docs/TODO.md` — что осталось заполнить, `docs/DEPLOY.md` — как выложить.

Правила проекта — в `CLAUDE.md`.

## Поиск фото в Immich

Скрипт `scripts/immich.mjs` прогоняет 12 запросов из `docs/PLAN.md` через API Immich с фильтром «Люди: Тёма» и складывает кандидатов в `.immich/` (листы с номерами). Запускать с компьютера, где открывается Immich. Адрес и ключ — в файле `.immich.env` в корне проекта (в git не попадает):

```
IMMICH_URL=http://адрес-immich:2283
IMMICH_KEY=ключ из Immich → настройки аккаунта → API Keys
```

```bash
npm run immich people          # проверить, что лицо названо «Тёма»
npm run immich search          # все запросы; npm run immich search 3 5 — только №3 и №5
npm run immich pull <id> <имя> # скачать кадр в assets/photos/<имя>.jpg
```

## Длинные видео с YouTube

На «Скетчах» перед плейлистами TikTok показываются три последних длинных видео с канала YouTube (как блок Long-form videos у magicbymikaila.com/content, по той же раскладке свёрстана и вся страница). Они читаются при сборке из RSS канала (`src/lib/youtube.ts`): плейлист `UULF…` отдаёт только длинные видео, без Shorts. Чтобы включить блок, впишите в `data/links.json`:

```json
"youtube": { "url": "https://www.youtube.com/@канал", "channel_id": "UC…" }
```

Id канала: YouTube Studio → Настройки → Канал → Расширенные настройки, либо в исходнике страницы канала (`"channelId"`). Удачный ответ ленты сохраняется в `data/youtube.json`, так что сборка без сети показывает последние известные видео. Новые выпуски появляются при следующей сборке.

## Посты из Telegram

`npm run telegram` выгружает все посты публичного канала через веб-версию t.me/s/… (без ключей) в `data/telegram.json` и собирает сводку `docs/TELEGRAM.md`, где посты про события помечены. По ней заполнены «События», показ на «Премьерах» и съёмки на «За кадром». В облачной сессии Claude команду запускать с `NODE_USE_ENV_PROXY=1`. Ключ `--photos` скачивает фото постов в `.telegram/photos/` (папка в .gitignore).

## Обложки TikTok для «Скетчей»

Кадры на «Скетчах» большие (9:16, до 367px в ширину), поэтому обложка должна быть не уже 600px. Скрипт берёт кадр-обложку
самого TikTok через публичный oEmbed, без ключей и логина:

```bash
npm run covers
```

Скачивает в `assets/covers/<tiktok_id>.jpg` только недостающие и мелкие обложки и прописывает путь в `data/videos.json`
(`--all` — заново все, `npm run covers -- <tiktok_id>` — только указанные). Запускать с компьютера: из облачной сессии
tiktok.com недоступен. После этого `npm run build` и коммит `assets/covers` вместе с `data/videos.json`.

## TikTok автоматически

Подборки на «Скетчах» могут обновляться сами: функции Netlify подключают аккаунт Тёмы через TikTok Display API, каждое
утро забирают ролики и пересобирают сайт, плагин сборки раскладывает их по подборкам из `tiktok-rules.json` и жмёт
обложки в webp. Что настроить и как запустить — `docs/TIKTOK.md`. Пока TikTok не подключён (и всегда локально), страница
берёт ручной список из `data/videos.json`.
