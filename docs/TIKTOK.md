# TikTok → «Контент», автоматически

Тёма один раз нажал «Разрешить» на https://tiktok.daetotyoma.com/login. Дальше всё само: воркер каждое утро продлевает
доступ и забирает свежие ролики, сборка сайта берёт у него ленту и выбирает самые популярные. Локальных скриптов и
копирования токенов нет.

**Общий воркер.** Тот же TikTok теперь умеет и воркер из репозитория `workers/social/` (`/login/tiktok`,
`/tiktok/feed.json`, `/status`): код виден и правится здесь, токены в KV, ленты всех сетей в одном месте.
Сборка сначала спрашивает `https://social.daetotyoma.com/tiktok/feed.json`, а пока TikTok там не подключён — прежний
`https://tiktok.daetotyoma.com/feed.json`. Подключение — шаг 5 в `docs/SOCIAL-AGENT.md` (redirect
`https://social.daetotyoma.com/callback/tiktok` в приложении TikTok, секреты `TIKTOK_CLIENT_KEY` и `TIKTOK_CLIENT_SECRET`,
затем `/login/tiktok`). После этого старый воркер можно выключить.

## Как устроено

- **Воркер `tiktok.daetotyoma.com`** (Cloudflare Workers, код живёт в аккаунте Cloudflare Тёмы, не в этом репозитории):
  `/login` — вход через TikTok (редирект на TikTok с правами `user.info.basic`, `user.info.stats`, `video.list`),
  `/callback` — возврат от TikTok (этот адрес зарегистрирован в приложении TikTok), `/feed.json` — лента аккаунта
  в формате Display API (`fetched_at`, `user`, `videos[]`), `/status` — итог последней синхронизации (`ok`, `source`:
  `login` или `daily`, число роликов). Токены хранит сам воркер; каждое утро в 03:00 UTC он продлевает токен и обновляет ленту.
- **Сборка (Cloudflare Pages):** шаг `prebuild` → `scripts/fetch-tiktok.mjs` скачивает `/feed.json`, через
  `scripts/lib/tiktok-feed.mjs` (`buildData`) собирает подборки по `tiktok-rules.json`, жмёт обложки в webp
  (`public/images/tiktok/`, на страницах сейчас не используются) и пишет `src/data/tiktok.json`. Оба пути в `.gitignore`.
  Если воркер недоступен, остаются прошлые данные (или ручной список `data/videos.json`), сборка не падает.
  Адрес ленты можно подменить переменной `TIKTOK_FEED_URL`.
- **Страницы:** `src/lib/tiktok.ts` читает `tiktok.json`; «Контент» показывает подборку `top` (10 самых популярных),
  «События» подбирают ролики по хештегам (`videosByTags`). Подпись «самые популярные из N видео в TikTok» на «Контенте» —
  признак, что лента живая.

## Подборки (`tiktok-rules.json`)

Подборка `top` (20 самых популярных) — запас для общего топа «Контента», сам топ с другими сетями считает `src/lib/shorts.ts`
(лимит и правила склейки копий одного скетча — `data/platforms.json`). Подборки `events-*` повторяют хештеги «Событий», чтобы у этих роликов были
кадры-обложки. Для роликов всех подборок при сборке скачиваются обложки (постеры плееров).
из `all` и ни одного из `none`; регистр и ё/е не важны; подборка без `any` и `all` — все ролики минус `none`; `sort`:
`views` | `likes` | `date`. Теги у Тёмы в подписях такие: `#снейп #гарриПоттер #скетч #комедия`, `#дамблдор`, `#сумерки`,
`#пила`, `#хеллуин`, `#comiccon` … Под новые подборки нужно добавить разделы на странице `src/pages/content.astro`.

## Когда сайт обновляется

Лента у воркера свежая каждое утро, но на сайт она попадает при сборке. Если воркер после обновления не дёргает deploy hook
Cloudflare Pages, пересборку запускает любой пуш в `main` или Deployments → Retry deployment. Чтобы обновление шло само,
создать hook (Pages → Settings → Builds & deployments → Deploy hooks) и вызывать его из воркера после ежедневной синхронизации.

## Если что-то сломалось

- `/status` отвечает `ok: false` или TikTok отозвал доступ — открыть https://tiktok.daetotyoma.com/login ещё раз.
- `/feed.json` отвечает «not connected» — воркер без токенов, тоже `/login`.
- На «Контенте» подпись «самые популярные скетчи в TikTok» (без числа) — сборка прошла без ленты: проверить `/feed.json`
  и логи сборки в Cloudflare (строки `[tiktok] …`).
- Сменить аккаунт или отозвать доступ: TikTok → Settings → Security → Manage app permissions; в воркере — его средствами.

## Приложение TikTok

TikTok for Developers: приложение **Tyoma Website**, окружение Sandbox `site-build`, тестовый пользователь `da_eto_tyoma`,
редирект `https://tiktok.daetotyoma.com/callback`. Для одного аккаунта Тёмы песочницы достаточно; для production TikTok
попросит демо-видео и описание использования Display API (абзац есть в `/privacy/`). Домен подтверждён TXT-записью в DNS.

## Данные для страниц

`src/data/tiktok.json`:

```json
{
  "fetched_at": "2026-11-19T08:29:46Z",
  "user": { "name": "…", "followers": 0, "likes": 0, "videos": 0 },
  "totals": { "views": 0, "likes": 0 },
  "collections": [ { "id": "top", "title": "Короткие видео", "total": 178, "videos": [ … ] } ],
  "videos": [
    { "id": "7…", "title": "…", "description": "…", "hashtags": ["#снейп"],
      "views": 0, "likes": 0, "comments": 0, "shares": 0, "created_at": "…", "duration": 59,
      "url": "https://www.tiktok.com/@…/video/…", "embed": "…", "cover": "/images/tiktok/7….webp",
      "cover_width": 760, "cover_height": 1351 }
  ]
}
```

Цифры аккаунта (`user`, `totals`) на страницах пока не используются: главная и «Коллаборации» берут их из `data/audience.json`.
