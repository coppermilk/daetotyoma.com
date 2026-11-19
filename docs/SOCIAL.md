# Instagram и Pinterest → сайт

Схема та же, что у TikTok (`docs/TIKTOK.md`): отдельный воркер держит токены и ленты, сборка сайта забирает их
и кладёт в `src/data/`. Отличие — код воркера лежит в репозитории: `workers/social/` (там же README с деплоем
и регистрацией приложений).

## Сбор данных

- Воркер `social.daetotyoma.com`: `/login/<сеть>`, `/<сеть>/feed.json`, `/status` для `tiktok`, `instagram`, `pinterest`
  (лента TikTok — в сыром формате Display API, её читает `scripts/fetch-tiktok.mjs`).
  Каждое утро в 03:00 UTC продлевает токены, обновляет ленты и, если задан `DEPLOY_HOOK_URL`, пересобирает сайт.
- Шаг сборки `scripts/fetch-social.mjs` (в цепочке `prebuild`, после TikTok) пишет `src/data/instagram.json`,
  `src/data/pinterest.json` и `src/data/youtube.json` (лента YouTube: все видео канала с просмотрами и длительностью,
  подписчики — её читает `src/lib/youtube.ts` раньше API и RSS), картинки пинов скачивает в `public/images/pinterest/<id>.webp`
  (до 1200px; у Pinterest ссылки временные). Всё это в `.gitignore`. Без воркера остаются прошлые данные, сборка не падает.
  Адрес воркера можно подменить переменной `SOCIAL_FEED_URL`.
- Обновить данные вручную: админка сайта `https://daetotyoma.com/admin/`, раздел «Обзор» (кнопки по сетям и «Обновить всё»,
  пароль `DASHBOARD_PASSWORD`). Функция админки вызывает `POST /refresh` воркера, тот синхронизирует сеть и запускает
  пересборку через `DEPLOY_HOOK_URL`. Аналитика YouTube — раздел «YouTube» той же админки (воркер отдаёт
  `/youtube/analytics.json`).
- На страницах: `src/lib/social.ts` — `loadInstagram()`, `loadPinterest()`, `reelsTop(n)`, `reelsByTags(теги, n)`,
  `board('Название доски')`, `igEmbedUrl(item)` (плеер Instagram в iframe). Рилсы Instagram уже участвуют в общем топе
  «Коротких видео» на «Контенте» (`src/lib/shorts.ts`, веса в `data/platforms.json`) и в охватах на главной и
  «Коллаборациях» (`src/lib/reach.ts`); доски Pinterest пока не показываются — что и где выводить, решает Тёма.
  `https://www.instagram.com` уже в `frame-src` CSP.

## Формат данных

`src/data/instagram.json`:

```json
{ "fetched_at": "…", "user": { "id": "…", "username": "…", "name": "…", "followers": 0, "media_count": 0 },
  "items": [ { "id": "…", "type": "REELS", "shortcode": "AAA111", "caption": "…", "title": "подпись без тегов",
               "hashtags": ["#снейп"], "permalink": "https://www.instagram.com/reel/AAA111/", "thumbnail": "временная ссылка",
               "timestamp": "…", "likes": 0, "comments": 0, "views": 0, "shares": 0, "saved": 0 } ] }
```

`views`, `shares`, `saved` берутся из insights и есть только у роликов (у 60 самых свежих). `src/data/pinterest.json`:

```json
{ "fetched_at": "…", "user": { "username": "…", "followers": 0, "monthly_views": 0, "pins": 0, "boards": 0 },
  "boards": [ { "id": "…", "name": "За кадром", "description": "…", "pin_count": 0, "url": "…",
                "pins": [ { "id": "…", "title": "…", "description": "…", "link": null, "url": "https://www.pinterest.com/pin/…/",
                            "created_at": "…", "image": { "url": "временная ссылка", "src": "/images/pinterest/….webp", "width": 1200, "height": 1600 } } ] } ] }
```

## Запуск

1. Зарегистрировать приложения и задеплоить воркер по `workers/social/README.md` (или отдать браузерному агенту `docs/SOCIAL-AGENT.md`).
2. Открыть `https://social.daetotyoma.com/login/instagram` и `/login/pinterest`, нажать «Разрешить».
3. Проверить `/status` и обе ленты, затем пересобрать сайт (deploy hook или пуш). В логе сборки будут строки
   `[social] instagram: N элементов`, `[social] pinterest: N элементов`.
