# Ленты соцсетей: от воркера до страниц

Данные сетей идут одним путём: воркер `social.daetotyoma.com` (`workers/social/`, деплой в Cloudflare Тёмы) держит токены и
каждую ночь обновляет ленты → шаг сборки `scripts/fetch-feeds.mjs` (prebuild) кладёт их в `src/data/<сеть>.json` (в .gitignore)
→ страницы и админка читают их через `src/lib/feeds.ts` (TikTok, Instagram, Pinterest, Telegram) и `src/lib/youtube.ts` (YouTube).
Без сети до воркера сборка не падает: остаются прошлые файлы; без них страницы показывают запасные данные (`data/videos.json`,
`data/audience.json`, кэш `data/youtube.json`). Админка видит ленты в разделе «Ленты», живое состояние — `/status` воркера.

## Сети

| Сеть | Откуда | Вход | Что в ленте |
| --- | --- | --- | --- |
| TikTok | Display API через воркер (`/tiktok/feed.json`, сырой формат, нормализует `fetch-feeds.mjs`) | `/login/tiktok` | ролики: id, заголовок без хештегов, хештеги, просмотры, лайки, комментарии, репосты, дата, длительность, адрес, embed, временная обложка; `user` (подписчики, лайки, число видео); `history` |
| YouTube | Data API через воркер (`/youtube/feed.json`); запасные пути в `src/lib/youtube.ts`: Data API по `YOUTUBE_API_KEY`, RSS, кэш `data/youtube.json` (перезаписывается сборкой) | `/login/youtube` | все видео канала с просмотрами и длительностью (Shorts и длинные), `channel` (подписчики, просмотры), `history` |
| Instagram | Graph API через воркер (`/instagram/feed.json`) | `/login/instagram` (Unified login) | публикации и рилсы с просмотрами, лайками, комментариями, репостами, сохранениями; `user`; `history`. Инсайты аккаунта за 30 дней (охват, просмотры профиля, клики по ссылке в био, подписчики по дням, демография подписчиков по возрасту, полу, стране, городу; метрики, которые Meta не отдала, — в `errors`) — закрытые: ключ `instagram:account`, только `/instagram/account.json` под паролем админки (сборка читает их по `DASHBOARD_PASSWORD` в `account` для `/admin/data.json`) |
| Telegram | публичная веб-версия канала `t.me/s/<канал>` (`TELEGRAM_CHANNEL` в `wrangler.toml`), без входа | не нужен | подписчики, посты (до ~200) с датой, полным текстом, html, ссылками и просмотрами; `history` |
| Pinterest | API v5 через воркер (`/pinterest/feed.json`), не подключён — спит по решению Тёмы | `/login/pinterest` | доски и пины (картинки скачиваются в `public/images/pinterest/`) |

`history` — точки `{ d, n, v }` по дням: подписчики `n` и суммарные просмотры сети `v` на момент синхронизации (до 730 точек,
KV `<сеть>:history`). Из них админка считает приросты за 7/30/90 дней («Обзор», «Рост»).

## Что из лент идёт на сайт

- **«Контент»**: три самых популярных длинных видео YouTube; общий топ коротких — TikTok + Shorts + Reels, самые популярные по
  просмотрам среди всех сетей (`src/lib/shorts.ts`, лимит и пороги в `data/platforms.json`), один скетч один раз — копии по сетям
  склеивает `src/lib/cluster.ts` (правило — `docs/ANNOUNCE.md`, тесты `npm test`).
- **«События»**: ролики TikTok по хештегам (`videosByTags` в `feeds.ts`).
- **Главная и «Коллаборации»**: охваты (`src/lib/reach.ts`): просмотры роликов за последние 365 дней по TikTok + YouTube + Instagram,
  просмотры за всё время, подписчики по сетям; лайки по решению Тёмы не показываем. Возраст, пол и география — из снимка TikTok
  Studio `data/audience.json` (в API их нет; обновлять раз в квартал руками).
- **JSON-LD и медиакит**: подписчики по сетям и профили — в разметке Person на каждой странице и в `/media-kit.json`.
- **Админка**: «Ленты» (состояние и приросты), «Рост» (история), «Аудитория» (демография YouTube и Instagram рядом со снимком TikTok
  Studio), «Ролики» (все скетчи по сетям), лента постов (`/admin/posts.json`).

## Переменные сборки

`SOCIAL_FEED_URL` — адрес воркера (по умолчанию `https://social.daetotyoma.com`), `TIKTOK_FEED_URL` — подменить только ленту TikTok,
`SOCIAL_FEED_TOKEN` — токен, если ленты закрыты секретом `FEED_TOKEN` (по решению Тёмы пока открыты), `YOUTUBE_API_KEY` — запасной путь
к YouTube без воркера. Лог сборки: `[feeds] <сеть>: N элементов, данные от <дата>`, `[shorts] …`, `[reach] …`.

## Если что-то сломалось

- В «Лентах» у сети ошибка или «воркер не ответил» → `workers/social/README.md` (вход, токены, кроны); «не подключено» у Pinterest — норма.
- Сайт собрался без TikTok и Instagram, остались одни YouTube → проверить, что `social.daetotyoma.com` отвечает JSON, а не 404
  сокращателя: поддомен должен быть в `PASS_HOSTS` воркера go (`docs/DEPLOY.md`).
- Meta убрала метрику инсайтов → она появится в `account.errors`, остальное продолжает жить; править `igAccount` в воркере только если
  метрика переименована.
- Нужен другой канал Telegram → `TELEGRAM_CHANNEL` в `workers/social/wrangler.toml`; разбор страницы — `parseTelegramPage` в
  `workers/social/src/lib.mjs` (тот же использует `npm run telegram` для полной выгрузки постов в `data/telegram.json` и `docs/TELEGRAM.md`,
  оба не в git).

## Форматы файлов `src/data/`

`tiktok.json`: `{ fetched_at, user: { name, followers, likes, videos }, history, videos: [{ id, title, description, hashtags, views, likes,
comments, shares, created_at, duration, url, embed, cover }] }` — `cover` временный (для обложки поста, на страницах не используется).

`instagram.json`: `{ fetched_at, user: { id, username, name, followers, media_count }, items: [{ id, type, shortcode, caption, title, hashtags,
permalink, thumbnail, timestamp, likes, comments, views, shares, saved }], history }`; `account: { since, until, daily, totals, demographics, errors }` —
  из закрытого `/instagram/account.json` (только при сборке с паролем).

`youtube.json`: `{ fetched_at, channel: { id, title, handle, subscribers, views, videos }, items: [{ id, title, published_at, seconds, short,
thumbnail, url, views, likes, comments }], history }`.

`telegram.json`: `{ fetched_at, channel, url, subscribers, posts: [{ id, date, text, html, links: [{ href, text, kind, short }], video, photos, views, url }], history }` — `text` без тегов и без обрезки, `html` только из белого списка тегов (в страницы не вставлять), `links` — ссылки текста, превью и инлайн-кнопок (`kind`: `text` | `preview` | `button`), `short` — ведёт на daetotyoma.com (трекабельная).

`pinterest.json`: `{ fetched_at, user: { username, followers, monthly_views, pins, boards }, boards: [{ id, name, description, pin_count, url,
pins: [{ id, title, description, link, url, created_at, image: { url, src, width, height } }] }] }`.

## «Ленты» в админке: все ленты системы

Раздел `/admin/feeds/` (команда `feeds`) перечисляет не только сети. У каждой строки — адреса ссылками и цепочка «откуда берётся»:

- **сети** — первоисточник (`origin`: TikTok Display API, YouTube Data API через воркер или запасной путь этой сборки — ключ API,
  RSS, кэш `data/youtube.json`; Instagram Graph API; публичная страница `t.me/s/<канал>`) → `social.daetotyoma.com/<сеть>/feed.json`
  → `src/data/<сеть>.json` → сайт; у Telegram — сколько ссылок в постах и сколько из них не на daetotyoma.com;
- **по расписанию** — проверка свежих роликов, ночная синхронизация (статус сети хранит только последнюю синхронизацию, поэтому
  после «Обновить» ночной отметки нет), архив посещаемости Cloudflare (статус, предупреждение про Web Analytics, «Собрать архив»);
- **что отдаём** — исходящие ленты сборки из `outputs` в `/admin/data.json`: посты для постера, бэкап ссылок, ролики, данные
  сборки, снимок TikTok Studio, документы для MCP, оглавление команд, медиакит, `llms.txt`, карта сайта — адрес, из чего собрана,
  для кого, сколько в ней, когда собрана, доступ (пароль админки или открыто).
