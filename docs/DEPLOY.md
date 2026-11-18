# Как выложить сайт

Пошаговая инструкция для браузерного агента (Claude в Chrome или встроенный браузер Claude Desktop): `docs/DEPLOY-AGENT.md`. Настройки сборки для Netlify уже в `netlify.toml`.

Сайт статический: `npm run build` собирает папку `dist/`, её можно отдать любому хостингу. Ниже три бесплатных варианта, везде нужен Node 22.23.4 или новее (версия записана в `.nvmrc`). Перед первым деплоем нужен репозиторий на GitHub и, если уже куплен, домен.

## Netlify

1. app.netlify.com → Add new site → Import an existing project → GitHub → выбрать репозиторий.
2. Build command: `npm run build`. Publish directory: `dist`. Версию Node Netlify возьмёт из `.nvmrc`.
3. Deploy. Сайт получит адрес вида `название.netlify.app`.
4. Домен: Domain management → Add a domain → `daetotyoma.com`. У регистратора прописать DNS-записи, которые покажет Netlify (или перевести DNS на Netlify). HTTPS включится сам.

## Vercel

1. vercel.com → Add New → Project → Import репозиторий.
2. Framework Preset: Astro (подставится сам). Build command `npm run build`, Output directory `dist`.
3. Settings → General → Node.js Version: 22.x.
4. Settings → Domains → добавить `daetotyoma.com`, прописать записи у регистратора.

## Cloudflare Pages

1. dash.cloudflare.com → Workers & Pages → Create → Pages → Connect to Git → репозиторий.
2. Framework preset: Astro. Build command `npm run build`, Build output directory `dist`.
3. Settings → Environment variables → `NODE_VERSION` = `22.23.4`.
4. Custom domains → добавить домен. Если DNS домена уже у Cloudflare, запись создастся сама.

## После деплоя

- Если домен другой, поменять `site` в `astro.config.mjs` и пересобрать: от него зависят canonical, OG-теги и sitemap.
- Проверить превью ссылки: отправить адрес сайта себе в Telegram и посмотреть карточку (картинка `public/og.jpg`).
- Поставить ссылку `https://daetotyoma.com/links/` в профиль TikTok и в описание Telegram-канала.
- Открыть «Скетчи» на телефоне и нажать на обложку: должен запуститься плеер TikTok прямо в карточке. Из среды, где собирался сайт, tiktok.com был недоступен, поэтому само воспроизведение не проверялось, только подстановка плеера.
- Дальше каждый push в ветку хостинг пересобирает сам.

## Обновление данных

- `data/audience.json` — цифры аудитории (главная, «Коллаборации»), раз в квартал из TikTok Studio.
- `data/videos.json` — просмотры и обложки видео (поле `cover`).
- `data/links.json` — почта для сотрудничества, агент, менеджер.
- Длинные видео с YouTube читаются при сборке, новые выпуски появятся после пересборки сайта. На Netlify это кнопка Trigger deploy или build hook (Site configuration → Build hooks), который можно дёргать по расписанию любым планировщиком.
- После любых правок: `npm run build`, затем `npm run shots` (снимки и проверки) и `npm run todo` (список того, что осталось заполнить, в `docs/TODO.md`).
