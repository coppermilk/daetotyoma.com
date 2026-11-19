# Instagram и Pinterest: инструкция для браузерного агента

Для Claude в Chrome или встроенного браузера Claude Desktop. Человек (Тёма) рядом и подтверждает шаги. Цель: завести
приложения Instagram и Pinterest, развернуть воркер `social.daetotyoma.com` из репозитория и подключить аккаунты, чтобы
сайт получал ленты сам. Код воркера уже в репозитории (`workers/social/`), ничего писать не нужно.

## Значения, которые понадобятся

| Что | Значение |
| --- | --- |
| Репозиторий | `coppermilk/daetotyoma.com`, ветка `main`, папка воркера `workers/social` |
| Адрес воркера | `https://social.daetotyoma.com` |
| Redirect для TikTok | `https://social.daetotyoma.com/callback/tiktok` |
| Redirect для Instagram | `https://social.daetotyoma.com/callback/instagram` |
| Redirect для Pinterest | `https://social.daetotyoma.com/callback/pinterest` |
| Политика конфиденциальности | `https://daetotyoma.com/privacy/` |
| Условия использования | `https://daetotyoma.com/terms/` |
| Инструкция по удалению данных (Meta просит) | `https://daetotyoma.com/privacy/` (в политике указана почта для запросов) |
| Права Instagram | `instagram_business_basic`, `instagram_business_manage_insights` |
| Права Pinterest | `user_accounts:read`, `boards:read`, `pins:read` |
| Название приложений | «Да это Тёма» (латиницей, если не принимает: `Da eto Tyoma`) |
| Описание | «Показывает собственные публикации владельца на его сайте daetotyoma.com» |

## Правила

1. Ключи и секреты (App ID, App secret, адрес deploy hook) не писать в чат и не сохранять в файлы: копировать прямо
   из одного окна в поле другого (Cloudflare → Variables and Secrets). В отчёте только названия и статусы.
2. Не менять DNS, тарифы и настройки сайта `daetotyoma.com` (проект Pages) кроме создания deploy hook.
3. Перед необратимым (удаление, смена владельца, платёж) остановиться и спросить.
4. Если экран отличается от описанного (сервисы часто переименовывают кнопки), искать пункт с тем же смыслом;
   если не находится — спросить человека, а не угадывать.
5. Если сервис просит войти — остановиться и попросить человека войти самому.

## 1. Приложение Instagram (Meta for Developers)

Условие: аккаунт Instagram Тёмы профессиональный (Creator или Business). Если нет — Instagram → Настройки →
Тип аккаунта и инструменты → Переключиться на профессиональный (бесплатно), это делает человек.

1. https://developers.facebook.com → My Apps → Create App. Название из таблицы, контактная почта Тёмы. Если мастер
   спрашивает цель или use case — выбрать вариант про Instagram (Instagram API / «Manage Instagram content», бизнес-тип).
2. В приложении открыть продукт **Instagram** (если его нет — Add product → Instagram). Выбрать
   **API setup with Instagram login** (бизнес-логин).
3. Там же: **Business login settings** (или «Set up Instagram business login») → OAuth redirect URIs → добавить
   `https://social.daetotyoma.com/callback/instagram` → Save. Deauthorize/Data deletion URL, если спрашивают —
   `https://daetotyoma.com/privacy/`.
4. На этой же странице показаны **Instagram app ID** и **Instagram app secret** (не путать с ID самого приложения Meta
   в шапке). Оставить вкладку открытой: значения понадобятся на шаге 3.4.
5. App settings → Basic: Privacy Policy URL, Terms of Service URL и Data deletion instructions URL из таблицы;
   категория — «Entertainment» или похожая. Save changes.
6. App roles → Roles → Add people → **Instagram Tester** → ввести имя пользователя Instagram Тёмы. Затем человек в
   приложении Instagram принимает приглашение: Настройки → Сайт (Website permissions) → Apps and websites → Tester invites.
   Приложение остаётся в режиме разработки, этого достаточно для собственного аккаунта; App Review не нужен.

## 2. Приложение Pinterest

Условие: бизнес-аккаунт Pinterest (Settings → Account management → Convert to business, бесплатно; делает человек).

1. https://developers.pinterest.com → My apps → Connect app (Create app). Название, описание и адрес сайта из таблицы;
   принять условия. Новому приложению дают trial-доступ, его хватает для собственного аккаунта.
2. В приложении: **Redirect URIs** → добавить `https://social.daetotyoma.com/callback/pinterest` → Save.
3. Записать для шага 3.4: **App id** и **App secret** (Generate, если скрыт). Secret показывается один раз —
   копировать сразу в Cloudflare.

## 3. Cloudflare: воркер из репозитория

1. https://dash.cloudflare.com → Workers & Pages → **KV** → Create a namespace → имя `SOCIAL` → Create. Скопировать
   **Namespace ID** (не секрет).
2. GitHub: открыть https://github.com/coppermilk/daetotyoma.com/blob/main/workers/social/wrangler.toml → карандаш
   «Edit» → заменить текст `впишите id пространства KV SOCIAL` на скопированный ID → Commit changes → в ветку `main`
   (сообщение: `wrangler.toml: id KV SOCIAL`).
3. Workers & Pages → Create → **Workers** → Import a repository → `coppermilk/daetotyoma.com`:
   Project name `daetotyoma-social`, Production branch `main`, **Root directory** `workers/social`,
   Build command — пусто, **Deploy command** `npx wrangler deploy`. Create and deploy. Дождаться зелёного статуса.
   Домен `social.daetotyoma.com` воркер создаст сам (routes в `wrangler.toml`); если сборка ругается на домен —
   показать текст ошибки человеку.
4. В воркере `daetotyoma-social` → Settings → **Variables and Secrets** → Add, тип **Secret**, семь штук:
   `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` (из шага 1.4), `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET` (из шага 2.3),
   `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` (из шага 5.1), `DEPLOY_HOOK_URL` (из шага 3.5). После добавления нажать
   Deploy, если Cloudflare предлагает.
5. Deploy hook: Workers & Pages → проект Pages `daetotyoma.com` (сайт) → Settings → Builds & deployments →
   **Deploy hooks** → Add → имя `social-refresh`, ветка `main` → скопировать URL в секрет `DEPLOY_HOOK_URL` (шаг 3.4).
   Этот же hook можно вписать и в воркер TikTok, если у него его ещё нет.
6. Проверка: открыть `https://social.daetotyoma.com/status` — должен быть JSON с `tiktok`, `instagram` и `pinterest`
   (пока «Не подключено»). Если 404/ошибка — показать человеку.

## 4. Подключить аккаунты

1. Открыть `https://social.daetotyoma.com/login/instagram` → войти в Instagram как Тёма (если просит — человек) → Разрешить.
   Страница должна ответить «Готово ✅ … элементов в ленте: N».
2. Открыть `https://social.daetotyoma.com/login/pinterest` → Разрешить → «Готово ✅».
3. `https://social.daetotyoma.com/status` → у обеих сетей `"ok": true`. `.../instagram/feed.json` и
   `.../pinterest/feed.json` отдают JSON.
4. Сайт пересоберётся сам (deploy hook). Через 2–3 минуты в Cloudflare → Pages → Deployments → последний деплой →
   Build log должны быть строки `[social] instagram: N элементов` и `[social] pinterest: N элементов`.

## 5. TikTok на том же воркере

1. https://developers.tiktok.com → приложение **Tyoma Website** → окружение Sandbox `site-build` → Login Kit →
   Redirect URI → добавить `https://social.daetotyoma.com/callback/tiktok` (старый адрес не удалять) → Save.
   На странице Credentials того же окружения — **Client key** и **Client secret** → в секреты воркера `TIKTOK_CLIENT_KEY`
   и `TIKTOK_CLIENT_SECRET` (шаг 3.4). Оба значения должны быть из одного окружения.
2. Открыть `https://social.daetotyoma.com/login/tiktok` → Разрешить → «Готово ✅ … элементов в ленте: N» (сейчас около 178).
3. `/status` → `tiktok.ok: true`; `https://social.daetotyoma.com/tiktok/feed.json` отдаёт JSON с `videos`.
   Сборка сайта сама предпочтёт этот адрес старому воркеру `tiktok.daetotyoma.com`; старый можно выключить позже.

## Отчёт в конце

Написать: статусы из `/status`, число элементов в лентах, строки `[social] …` из лога сборки, и список того,
что не получилось, с текстом ошибок. Ключи и адреса hook в отчёт не включать.
