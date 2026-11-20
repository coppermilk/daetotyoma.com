# Instagram, Pinterest и Telegram → сайт

Схема та же, что у TikTok (`docs/TIKTOK.md`): отдельный воркер держит токены и ленты, сборка сайта забирает их
и кладёт в `src/data/`. Отличие — код воркера лежит в репозитории: `workers/social/` (там же README с деплоем
и регистрацией приложений). Telegram — без приложения и входа: воркер читает публичную веб-версию канала.

## Сбор данных

- Воркер `social.daetotyoma.com`: `/login/<сеть>`, `/<сеть>/feed.json`, `/status` для `tiktok`, `instagram`, `pinterest`, `youtube`
  (лента TikTok — в сыром формате Display API, её читает `scripts/fetch-tiktok.mjs`) и `/telegram/feed.json` без входа: канал из
  переменной `TELEGRAM_CHANNEL`, страница `t.me/s/<канал>` — подписчики и три страницы последних постов с просмотрами (разбор —
  `parseTelegramPage` в `src/lib.mjs`, тот же у `scripts/telegram.mjs`). Каждую ночь (03:00 UTC — TikTok, Instagram и Telegram;
  03:10 — Pinterest; 03:20 — YouTube) продлевает токены, обновляет ленты, дописывает точку «подписчики на сегодня» в историю сети
  (KV `<сеть>:history`, до двух лет, поле `history` в ленте) и, если задан `DEPLOY_HOOK_URL`, пересобирает сайт. У Instagram вместе
  с лентой — инсайты аккаунта за 30 дней (`account`: охват, просмотры профиля, клики по ссылке в био, подписчики по дням и итогами,
  демография подписчиков по возрасту, полу, стране и городу; каждая метрика отдельным запросом, сбой одной — в `errors`, остальное
  живёт: Meta снимает метрики без предупреждения).
- Шаг сборки `scripts/fetch-social.mjs` (в цепочке `prebuild`, после TikTok) пишет `src/data/instagram.json`,
  `src/data/pinterest.json`, `src/data/telegram.json` и `src/data/youtube.json` (лента YouTube: все видео канала с просмотрами и длительностью,
  подписчики — её читает `src/lib/youtube.ts` раньше API и RSS), картинки пинов скачивает в `public/images/pinterest/<id>.webp`
  (до 1200px; у Pinterest ссылки временные). Всё это в `.gitignore`. Без воркера остаются прошлые данные, сборка не падает.
  Адрес воркера можно подменить переменной `SOCIAL_FEED_URL`.
- Обновить данные вручную: админка сайта `https://daetotyoma.com/admin/`, раздел «Обзор» (кнопки по сетям и «Обновить всё»,
  пароль `DASHBOARD_PASSWORD`). Функция админки вызывает `POST /refresh` воркера, тот синхронизирует сеть и запускает
  пересборку через `DEPLOY_HOOK_URL`. Аналитика YouTube — раздел «YouTube» той же админки (воркер отдаёт
  `/youtube/analytics.json`).
- На страницах: `src/lib/social.ts` — `loadInstagram()`, `loadPinterest()`, `loadTelegram()`, `growth(history, дней)`, `reelsTop(n)`, `reelsByTags(теги, n)`,
  `board('Название доски')`, `igEmbedUrl(item)` (плеер Instagram в iframe). Рилсы Instagram уже участвуют в общем топе
  «Коротких видео» на «Контенте» (`src/lib/shorts.ts`, веса в `data/platforms.json`) и в охватах на главной и
  «Коллаборациях» (`src/lib/reach.ts`); доски Pinterest пока не показываются — что и где выводить, решает Тёма.
  `https://www.instagram.com` уже в `frame-src` CSP. Подписчики Telegram и инсайты аккаунта Instagram показываются только в админке
  («Обзор»: карточки сетей с ростом за 7 дней; «Поведение»: воронка «Площадки → сайт»), на публичных страницах их нет.

## Формат данных

`src/data/instagram.json`:

```json
{ "fetched_at": "…", "user": { "id": "…", "username": "…", "name": "…", "followers": 0, "media_count": 0 },
  "items": [ { "id": "…", "type": "REELS", "shortcode": "AAA111", "caption": "…", "title": "подпись без тегов",
               "hashtags": ["#снейп"], "permalink": "https://www.instagram.com/reel/AAA111/", "thumbnail": "временная ссылка",
               "timestamp": "…", "likes": 0, "comments": 0, "views": 0, "shares": 0, "saved": 0 } ] }
```

`views`, `shares`, `saved` берутся из insights и есть только у роликов (у 60 самых свежих). Ещё в ленте `account` (`since`, `until`,
`daily` и `totals` по `reach`, `profile_views`, `website_clicks`, `follower_count`; `demographics` по `age`, `gender`, `country`, `city`;
`errors` по метрикам) и у всех сетей `history` — `[{ "d": "2026-11-20", "n": 0 }, …]`, подписчики по дням. `src/data/pinterest.json`:

```json
{ "fetched_at": "…", "user": { "username": "…", "followers": 0, "monthly_views": 0, "pins": 0, "boards": 0 },
  "boards": [ { "id": "…", "name": "За кадром", "description": "…", "pin_count": 0, "url": "…",
                "pins": [ { "id": "…", "title": "…", "description": "…", "link": null, "url": "https://www.pinterest.com/pin/…/",
                            "created_at": "…", "image": { "url": "временная ссылка", "src": "/images/pinterest/….webp", "width": 1200, "height": 1600 } } ] } ] }
```

`src/data/telegram.json` (без входа, с публичной страницы канала):

```json
{ "fetched_at": "…", "channel": "da_eto_tyoma", "url": "https://t.me/da_eto_tyoma", "subscribers": 0,
  "posts": [ { "id": 0, "date": "…", "text": "первые 200 знаков", "video": false, "photos": 1, "views": 0, "url": "https://t.me/da_eto_tyoma/0" } ],
  "history": [ { "d": "2026-11-20", "n": 0 } ] }
```

## Запуск

1. Зарегистрировать приложения и задеплоить воркер по `workers/social/README.md` (или отдать браузерному агенту `docs/SOCIAL-AGENT.md`).
2. Открыть `https://social.daetotyoma.com/login/instagram` и `/login/pinterest`, нажать «Разрешить».
3. Проверить `/status` и обе ленты, затем пересобрать сайт (deploy hook или пуш). В логе сборки будут строки
   `[social] instagram: N элементов`, `[social] pinterest: N элементов`, `[social] telegram: N элементов`.
4. Telegram ничего не требует: канал уже в `wrangler.toml` (`TELEGRAM_CHANNEL`), лента появится после ближайшей ночной
   синхронизации или кнопки «Обновить» в «Обзоре».
