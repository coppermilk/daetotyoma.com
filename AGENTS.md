# Сайт «Да это Тёма» — правила для агентов, работающих с кодом

Сайт-визитка Тёмы (@da_eto_tyoma): автор комедийных скетчей, актёр, косплеер из Вены. Структура и воронка — как у
magicbymikaila.com: цифры и лучшие ролики → страницы-доказательства → призыв → письмо. Язык сайта — русский; аудитория приходит
из ссылки в профиле TikTok, то есть с телефона. Хостинг — Cloudflare Pages, сайт статический (Astro); динамика — Pages Functions
(`functions/`) и два воркера (`workers/social` — ленты сетей, `workers/go` — короткие ссылки, события маячка, архив посещаемости).

## Правила, которые не обсуждаются

1. **Тексты страниц утверждены**: не переписывать, не сокращать, не «улучшать». Голос — тёплый, от первого лица; рукописные строки
   со строчной буквы и с подписью «~тёма».
2. **Ничего не выдумывать**: ни цифр, ни фактов, ни отзывов, ни брендов. Цифры — только из `data/*.json` и лент (`src/data/*.json`,
   их пишет сборка).
3. **Деликатное.** Тёма живёт в Вене; на сайте — «Я из Вены». Киев и переезд не упоминаем (единственное исключение — синопсис
   фильма на «Актёрстве»); причины переезда, войну и призыв — никогда.
4. Всё в `[квадратных скобках]` — заполнит Тёма; список собирает `npm run todo` → `docs/TODO.md`.
5. **Тёма в каждом кадре**: фото-слот — `<PhotoSlot src="assets/photos/файл.jpg">`; без `src` — серый слот с подписью и номером
   запроса Immich (`scripts/immich.mjs`).
6. Сначала телефон: каждая страница сайта и каждый раздел админки — без горизонтальной прокрутки на 390px.
7. Доступность и SEO: `alt` у всех картинок, настоящие `<a>` и `<button>`, у каждой страницы свой `title` и описание, OG 1200×630.
8. Не деплоить, не создавать аккаунты, не покупать домены и не менять настройки Cloudflare без явной команды Тёмы.
9. Безопасность: CSP со `script-src 'self'` — скрипты только внешними файлами, никаких `<script is:inline>` и обработчиков в
   атрибутах; секреты только в Cloudflare и `.dev.vars`; на публичных страницах сайта не называть адреса сервисов, хранилища и
   имена секретов; `public/_headers` без комментариев внутри (Cloudflare их не ждёт).
10. **Один реестр команд** (`functions/_lib/commands.mjs`) — единственный путь к данным для админки, `/admin/api/` и MCP. Новая
    возможность = новая команда; страница админки и инструмент MCP — два её представления (решение Тёмы).

## Ограничения, о которых легко забыть

- Новый поддомен любого сервиса — сразу в `PASS_HOSTS` воркера go (`workers/go/wrangler.toml`), иначе wildcard-маршрут
  `*.daetotyoma.com/*` отдаст вместо него 404 сокращателя (так 20.11.2026 пропал `social.`).
- Бесплатный план Workers — 5 кронов на аккаунт: go — 1, social — 3; новый крон только с этой оглядкой.
- Переходы по коротким ссылкам не удаляются никогда; чистится только `auth_fail`.
- Меняется правило склейки роликов в скетчи (`src/lib/cluster.ts`) — сначала тесты (`npm test`, `tests/fixtures/sketches.json`).
- Меняется API воркеров или реестр — править `/developers/` (`src/pages/developers.astro`), `docs/MCP.md` (`npm run mcp-doc`) и README воркера.
- Сборка перезаписывает кэш `data/youtube.json`: перед коммитом `git checkout -- data/youtube.json`, если смысловых изменений нет.
- Стрелка «наружу» — `Arrow.astro` на сайте и `ARROW` в `functions/_lib/html.mjs` в админке, не символ ↗ (телефоны рисуют его эмодзи).
- Логотип — `assets/logo.png` (обязателен), портрет главной — `assets/photos/portrait.jpg`.
- Плееры — только оригинальные (TikTok player/v1, youtube-nocookie, Instagram embed), без постеров и кнопок поверх.

## Дизайн

Токены (`src/styles/tokens.css`): `--cream #F6F1E9` фон, `--ink #1C1517` текст и кнопки, `--red #C8202A` акцент, `--muted #5E524D`,
`--body #2B2325`, `--slot #EAE2D5`. Шрифты Fontsource: Unbounded (заголовки), Manrope (текст), Caveat (рукописные), Cormorant SC
(конверт). Кнопки квадратные, фон `--ink`, капс, стрелка, при наведении `--red`, высота не меньше 48px. Контейнер 1200px,
`box-sizing: content-box` как в эталоне; мобильные брейкпоинты ≤900, ≤700, ≤600, ≤520. Админка: системный шрифт, те же цвета,
карточки `.card`, KPI `.card.kpi`, на телефоне (≤600) меню в две строки по 44px, таблицы с `m-hide`/`m-only`, широкие — в
`.scroll.wide` (`docs/ADMIN.md`).

## Карта репозитория

| Где | Что |
| --- | --- |
| `src/pages/*.astro` | 9 страниц сайта + `privacy`, `terms`, `404`, `developers` (документация); `src/pages/admin/**` — статические страницы и JSON админки; `llms.txt.ts`, `media-kit.json.ts` — публичные входы для ИИ-агентов |
| `src/components/`, `src/layouts/BaseLayout.astro` | компоненты и каркас: SEO, OG, JSON-LD (Person с профилями и подписчиками), маячок `public/t.js` |
| `src/lib/` | `data.ts` (факты из `data/*.json`), `feeds.ts` (ленты из `src/data/`), `youtube.ts`, `reach.ts` (охваты), `shorts.ts` + `cluster.ts` (топ и склейка), `announce.ts` (лента постов), `golinks.ts` + `track.ts` (короткие ссылки), `seo.ts`, `admin.ts` + `admin-charts.ts` (страница «Ролики») |
| `data/*.json` | `links` (адреса, почты, письма), `film`, `audience` (снимок TikTok Studio), `videos` (4 ролика по id для страниц), `platforms` и `merge_overrides` (топ и склейка), `announce`, `youtube` (кэш) |
| `scripts/` | `fetch-feeds.mjs` (prebuild: ленты → `src/data/`), проверки `shots`, `audit`, `todo`, генераторы `og`, `icons`, `contact-art`, `showreel`, поиск фото `immich`, выгрузка канала `telegram`, `mcp-doc` |
| `functions/` | админка: роутер `admin/[[path]].js`, рендереры и реестр `_lib/`; `mcp.js`; `index.js` + `links/index.js` (link.daetotyoma.com) |
| `workers/social/` | ленты сетей, токены, кроны, Telegram без входа, инсайты Instagram, история подписчиков |
| `workers/go/` | короткие ссылки, события маячка, архив посещаемости (D1) |
| `tests/` | тест склейки на снимке лент; `docs/` — документация (ниже) |

## Команды

`npm run dev` · `npm run build` (перед ним prebuild забирает ленты; в облачной песочнице нужен `NODE_USE_ENV_PROXY=1`) ·
`npm run check` · `npm test` · `npm run audit` · `npm run shots` · `npm run todo` · `npm run mcp-doc`. Локальная админка:
`npx wrangler pages dev dist` с `.dev.vars` (`DASHBOARD_PASSWORD`, `MCP_TOKENS`, при желании `SOCIAL_URL`, `GO_URL`); воркеры —
`npx wrangler dev` в их папках. Коммиты — в ветку сессии и в `main` (деплой идёт из `main`).

## Документация

- `docs/ADMIN.md` — разделы админки, реестр команд, JSON; `docs/MCP.md` — MCP для ИИ-маркетологов (таблицы — `npm run mcp-doc`).
- `docs/FEEDS.md` — ленты сетей от воркера до страниц; `workers/social/README.md` и `workers/go/README.md` — воркеры.
- `docs/ANALYTICS.md` — что меряем, где смотреть, что ещё можно вытащить; `docs/ANNOUNCE.md` — склейка роликов и лента постов.
- `docs/DEPLOY.md` — Cloudflare: сборка, домены, воркеры, что должно быть в аккаунте; `docs/SECURITY.md` — безопасность.
- `docs/DECISIONS.md` — журнал решений Тёмы; `docs/TODO.md` — что осталось заполнить (генерируется).
