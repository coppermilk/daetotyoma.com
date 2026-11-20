# Как выложен сайт

Сайт живёт на **Cloudflare Pages**: репозиторий GitHub подключён к проекту Pages, каждый пуш в `main` пересобирает сайт.
Сайт статический: `npm run build` собирает папку `dist/` (перед этим сам запускается `prebuild`, который забирает ролики
TikTok у воркера, см. `docs/TIKTOK.md`). Нужен Node 22.23.4 или новее, версия записана в `.nvmrc`.

## Cloudflare Pages

1. dash.cloudflare.com → Workers & Pages → Create → Pages → Connect to Git → репозиторий, ветка `main`.
2. Framework preset: Astro. Build command `npm run build`, Build output directory `dist`. Node берётся из `.nvmrc`.
3. Custom domains → `daetotyoma.com` и `www.daetotyoma.com` (www уходит на основной домен). HTTPS включается сам;
   в SSL/TLS → Edge Certificates стоит держать включённым «Always Use HTTPS».
4. Заголовки безопасности и кэша — `public/_headers`, редирект старого `/sketches/` → `/content/` — `public/_redirects`:
   Pages читает их сами.
5. Пересобрать вручную: Deployments → Retry deployment, или deploy hook (Settings → Builds & deployments → Deploy hooks).
6. Переменные сборки (Settings → Environment variables), все необязательные: `YOUTUBE_API_KEY` — ключ YouTube Data API v3
   (все видео канала вместо 15 последних из RSS), `TIKTOK_FEED_URL` — другой адрес ленты TikTok.

## Запасные варианты

- **Vercel:** Add New → Project → Import; preset Astro, `npm run build`, `dist`, Node 22.x; заголовки и редиректы для него в `vercel.json`.
- **Netlify:** Import an existing project; `npm run build`, `dist`, Node из `.nvmrc`; `_headers` и `_redirects` подходят без правок.
  Прежние функции Netlify для TikTok удалены: лента теперь у воркера, который не зависит от хостинга.

## После деплоя

- Если домен другой, поменять `site` в `astro.config.mjs` и пересобрать: от него зависят canonical, OG-теги и sitemap.
- Проверить превью ссылки: отправить адрес сайта себе в Telegram и посмотреть карточку (картинка `public/og.jpg`).
- Поставить ссылку `https://daetotyoma.com/links/` в профиль TikTok и в описание Telegram-канала.
- Открыть «Контент» на телефоне: плееры TikTok и YouTube должны загрузиться при прокрутке и играть по нажатию.

## Обновление данных

- Короткие видео TikTok — сами (воркер + `prebuild`), на сайт попадают при очередной сборке.
- Длинные видео с YouTube читаются при сборке из RSS, новые выпуски появятся после пересборки.
- `data/audience.json` — цифры аудитории (главная, «Коллаборации»), раз в квартал из TikTok Studio.
- `data/videos.json` — ручной список роликов (запасной, когда лента недоступна). `data/links.json` — почта, агент, менеджер.
- После любых правок: `npm run build`, затем `npm run shots` (снимки и проверки) и `npm run todo` (список того, что осталось заполнить, в `docs/TODO.md`).

## link.daetotyoma.com — адрес для профиля TikTok

Страница «Ссылки» живёт только на `link.daetotyoma.com`: без шапки и меню сайта, с кнопкой «Сайт» на `daetotyoma.com`; на основном
домене `/links/` отвечает 301 сюда (`functions/links/index.js`), в меню сайта «Ссылки» ведут сюда же, канонический адрес —
`link.daetotyoma.com/`. `functions/index.js` на корне подменяет `/` на `/links/` для этого хоста. Поддомен подключён к проекту Pages как
Custom domain (Workers & Pages → проект сайта → Custom domains; DNS-запись Cloudflare создаёт сам). В профилях ставить `link.daetotyoma.com`.

## tiktok.daetotyoma.com и другие поддомены сетей

Ссылки на ролики выглядят как `tiktok.daetotyoma.com/n23x885`: слово впереди говорит, куда ведёт, важен только код. Профили по
той же конвенции — корень поддомена: `telegram.daetotyoma.com` ведёт в канал, `tiktok.daetotyoma.com` в профиль TikTok (так сайт
ссылается на соцсети; откуда нажали, воркер узнаёт по referrer). Поддомены `tiktok.`, `youtube.`, `instagram.`, `pinterest.`, `telegram.`, `letterboxd.`
объявлены доменами воркера go в `workers/go/wrangler.toml`; при деплое воркера wrangler сам создаёт DNS-записи. Если какой-то из них не создался, ссылки этой сети не откроются: проверить Custom domains воркера
в Cloudflare.

**Любое слово впереди** (`amazon.daetotyoma.com/e3cs`, `podcast.daetotyoma.com/n23x885`, кириллица через punycode) — wildcard-маршрут
`*.daetotyoma.com/*` уже объявлен в `wrangler.toml`, ему нужна одна DNS-запись, которую wrangler не создаёт: Cloudflare → DNS → Add record
→ тип **A**, имя **`*`**, адрес **`192.0.2.1`**, Proxy **включён**. **Важно:** маршрут `*.daetotyoma.com/*` ловит все поддомены
зоны, включая явные с собственными записями: `link.` и `www.` (сайт на Pages) и `social.` (воркер лент) — их воркер go пропускает как
есть по списку `PASS_HOSTS` в `wrangler.toml` (`link,www,social`; тот же список зашит в код как страховка). Появился новый поддомен
другого сервиса — сразу добавить его в `PASS_HOSTS` и передеплоить go, иначе вместо сервиса будет отвечать страница сокращателя
«Такой короткой ссылки нет» (так 20.11.2026 пропал `social.daetotyoma.com`, и сайт собрался без лент TikTok и Instagram — на
«Контенте» остались одни YouTube; лечится передеплоем go и пересборкой сайта). Сертификат Universal SSL покрывает `*.daetotyoma.com`.
Чужие ссылки в этой форме: `amazon.daetotyoma.com/e3cs` = `go.daetotyoma.com/amazon-e3cs`.
