# daetotyoma.com

Сайт-визитка автора скетчей Тёмы (@da_eto_tyoma): 9 страниц на Astro, статика, клиентского JS нет (кроме страницы 404).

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
- `src/lib/` — доступ к данным (`data.ts`), форматирование цифр (`format.ts`), картинки из `assets/` (`images.ts`), меню (`nav.ts`).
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

На «Контенте» перед короткими видео показываются три самых популярных длинных видео с канала YouTube (как блок Long-form videos у magicbymikaila.com/content, по той же раскладке и с такими же настоящими плеерами свёрстана и вся страница). Без ключа популярность считается по просмотрам среди 15 последних видео, которые отдаёт RSS.

Чтобы учитывались все видео канала (и чтобы в кэше была статистика канала: подписчики, просмотры, число видео), нужен ключ
YouTube Data API v3: console.cloud.google.com → проект → APIs & Services → Enable «YouTube Data API v3» → Credentials →
API key (ограничить ключ этим API). Ключ задаётся переменной сборки `YOUTUBE_API_KEY` в Cloudflare Pages (Settings →
Environment variables), в репозиторий не кладётся. Квота: одна сборка — около 25 запросов из 10 000 в день. Они читаются при сборке из RSS канала (`src/lib/youtube.ts`): плейлист `UULF…` отдаёт только длинные видео, без Shorts. Чтобы включить блок, впишите в `data/links.json`:

```json
"youtube": { "url": "https://www.youtube.com/@канал", "channel_id": "UC…" }
```

Id канала: YouTube Studio → Настройки → Канал → Расширенные настройки, либо в исходнике страницы канала (`"channelId"`). Удачный ответ ленты сохраняется в `data/youtube.json`, так что сборка без сети показывает последние известные видео. Новые выпуски появляются при следующей сборке.

## Посты из Telegram

`npm run telegram` выгружает все посты публичного канала через веб-версию t.me/s/… (без ключей) в `data/telegram.json` и собирает сводку `docs/TELEGRAM.md`, где посты про события помечены. По ней заполнены «События», показ на «Премьерах» и съёмки на «За кадром». В облачной сессии Claude команду запускать с `NODE_USE_ENV_PROXY=1`. Ключ `--photos` скачивает фото постов в `.telegram/photos/` (папка в .gitignore).

## TikTok автоматически

Короткие видео на «Контенте» обновляются сами: воркер `tiktok.daetotyoma.com` (Cloudflare Workers, код вне репозитория)
подключён к аккаунту Тёмы через TikTok Display API и каждое утро обновляет ленту; шаг сборки `scripts/fetch-tiktok.mjs`
(`prebuild`) берёт её с `/feed.json` и выбирает по `tiktok-rules.json` самые популярные (сейчас 10). Подробности —
`docs/TIKTOK.md`. Без сети до воркера (например, локально) страница берёт самые популярные из ручного списка `data/videos.json`.

## Картинка на «Контактах»

Конверт «Нажмите здесь, чтобы отправить мне email» и записка — картинка Тёмы `assets/photos/contact-art-source.webp`.
`npm run contact-art` убирает белый фон и режет её на три файла с прозрачным фоном (вся композиция, конверт, записка);
страница показывает всю композицию на широком экране и конверт с запиской друг под другом на телефоне.
Чтобы заменить картинку: положить новый исходник (с прозрачным или белым фоном) под тем же именем и запустить скрипт.

## Instagram и Pinterest

Сбор данных настроен так же, как для TikTok: воркер `workers/social/` (код в репозитории, деплой в Cloudflare Тёмы)
подключает аккаунты и держит свежие ленты, шаг сборки `scripts/fetch-social.mjs` кладёт их в `src/data/instagram.json`
и `src/data/pinterest.json`. Подробности и регистрация приложений — `docs/SOCIAL.md` и `workers/social/README.md`.

## Аналитика

Cloudflare Web Analytics, без куки: как включить и что показывает — `docs/ANALYTICS.md`.

## Общий топ коротких видео и охваты

«Короткие видео» на «Контенте» — общий топ TikTok, YouTube Shorts и Instagram Reels. Места в топе делятся между сетями
по весам из `data/platforms.json` (при равных весах примерно поровну), каждой сети с роликами достаётся минимум одно место,
внутри сети берутся самые популярные по просмотрам; один и тот же скетч, выложенный в несколько сетей под одним названием,
показывается один раз (у сети с большим весом). Цифры на главной и в «Коллаборациях» (просмотры за последние 365 дней и за
всё время, подписчики по сетям) считаются из тех же лент при каждой сборке; снимок TikTok Studio в `data/audience.json`
остаётся запасным и источником возраста, пола и географии зрителей. Обновить данные вручную можно кнопкой на дашборде
воркера (`https://social.daetotyoma.com/dashboard`, пароль из секрета `DASHBOARD_PASSWORD`).
