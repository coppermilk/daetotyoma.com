# daetotyoma.com

Сайт-визитка автора скетчей Тёмы (@da_eto_tyoma): Astro, статика на Cloudflare Pages, админка и MCP на Pages Functions, два воркера
Cloudflare (фиды сетей и короткие ссылки). Правила работы и карта репозитория — `AGENTS.md`; решения Тёмы — `docs/DECISIONS.md`.

## Команды

```bash
npm install          # один раз, Node 22.23.4+ (см. .nvmrc)
npm run dev          # http://localhost:4321
npm run build        # prebuild забирает фиды у воркера (в облаке с прокси — NODE_USE_ENV_PROXY=1), затем сборка в dist/
npm run check        # astro check
npm test             # склейка роликов в скетчи на снимке фидов (правило — docs/ANNOUNCE.md)
npm run audit        # доступность (axe-core) и валидность HTML (html-validate) по dist/
npm run shots        # снимки страниц на 1440 и 390 + проверки (прокрутка, alt, ссылки, meta, скобки)
npm run todo         # собрать docs/TODO.md: что осталось заполнить
npm run subs         # субтитры роликов с NAS → data/subtitles/ (на компьютере Тёмы; docs/SUBTITLES.md)
npm run og           # public/og.jpg из логотипа        npm run icons      # фавиконы и иконки из логотипа
npm run contact-art  # картинка «Контактов» из исходника  npm run showreel   # перекодировать шоурил (ffmpeg)
npm run immich       # поиск фото Тёмы в Immich           npm run telegram   # выгрузить посты канала (не в git)
```

Локальная админка: `npx wrangler pages dev dist` с `.dev.vars` (`DASHBOARD_PASSWORD`; токены MCP — роли из «Команды»), воркеры — `npx wrangler dev` в
`workers/go` и `workers/social`.

## Где что

- `src/pages/` — страницы (тексты утверждены), `src/pages/admin/**` — статика админки, `llms.txt.ts` и `media-kit.json.ts` — для ИИ-агентов; доска команды — в админке (`/admin/dashboard`, `functions/_lib/board*.mjs`);
  `src/components/`, `src/layouts/BaseLayout.astro`; `src/lib/` — данные, фиды, топ и склейка, единый источник истины для цифр (`truth.ts`, `shared/metrics.mjs`), короткие ссылки, SEO.
- `data/*.json` — факты и настройки (единственный источник цифр вместе с фидами `src/data/`, которые пишет сборка).
- `assets/` — картинки (фото Тёмы — `assets/photos/`, подставляются полем `src` у `<PhotoSlot>`); `public/` — маячок `t.js`, OG, иконки, шоурил.
- `functions/` — админка (`admin/[[path]].js`, `_lib/`, реестр команд `commands.mjs`), `mcp.js`, `link.daetotyoma.com`.
- `workers/social/` — фиды TikTok, YouTube, Instagram, Pinterest, Telegram; `workers/go/` — короткие ссылки, события маячка, архив посещаемости.

## Документация

| Файл | О чём |
| --- | --- |
| `AGENTS.md` | правила для агентов, карта репозитория, команды |
| `docs/ADMIN.md` | админка: разделы, реестр команд, JSON, вёрстка для телефона |
| `docs/MCP.md` | MCP-сервер для ИИ-маркетологов: подключение, права, инструменты |
| `docs/FEEDS.md` | фиды сетей от воркера до страниц, форматы, история подписчиков |
| `docs/ANALYTICS.md` | что меряем и где смотреть, маячок, архив Cloudflare, что ещё можно вытащить |
| `docs/ANNOUNCE.md` | склейка роликов в скетчи, имена ссылок, фид постов для постера |
| `docs/SUBTITLES.md` | текст роликов: где взять, формат, синхронизация с NAS (`npm run subs`), дыры |
| `docs/DEPLOY.md` | Cloudflare: сборка, домены, воркеры, DNS, что должно быть в аккаунте |
| `docs/SECURITY.md` | что сделано по безопасности и что нужно от Тёмы |
| `docs/BOARD.md` | доска команды: заметки и задачи с исполнителем, сроком и ожиданием, статусы и возвраты, письмо на board@; регламент людей — `docs/TEAM.md` (внутренний, ресурс MCP) |
| `docs/DECISIONS.md` | журнал решений Тёмы |
| `docs/TODO.md` | что осталось заполнить (генерируется) |
| `workers/go/README.md`, `workers/social/README.md` | воркеры: API, деплой, секреты |

Публичные входы: `/developers/` (документация для разработчиков и агентов), `/llms.txt`, `/media-kit.json`.
