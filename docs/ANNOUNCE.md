# Лента постов о новых роликах

Как сайт готовит посты для Telegram (и любого другого «рта») вместо прежней схемы «внешняя автоматизация шлёт JSON в чат,
userbot склеивает и постит». Решения Тёмы: лента отдаёт **готовые данные без знания об оформлении**; знание о том, что
такое «один ролик в нескольких сетях», берётся **оттуда, где оно уже есть** (склейка «Контента» и «Видео»); имена ссылок
**строго детерминированы по id ролика**, «только поприятнее»; ролики выходят **по понедельникам и четвергам с 17 до 18**.

## Лента

`https://daetotyoma.com/admin/posts.json` — под паролем админки (Basic, имя любое), пересобирается при каждой сборке сайта.
Только готовые посты, новые сверху, без служебных полей:

```json
{
  "generated_at": "2026-11-19T17:41:02Z",
  "posts": [
    {
      "id": "n23x885",
      "title": "Маньяк всё ещё ждёт вторую галочку",
      "cover": "https://i.ytimg.com/vi/DTt3RasPP5w/hqdefault.jpg",
      "links": {
        "tiktok":    "https://go.daetotyoma.com/tiktok/n23x885",
        "youtube":   "https://go.daetotyoma.com/youtube/jt5ukdv",
        "instagram": "https://go.daetotyoma.com/instagram/zdfv3tc"
      }
    }
  ]
}
```

Правила чтения:

- Пост **готов**, когда собраны все сети из `data/announce.json` или с самой ранней публикации прошло `wait_hours` (3 ч).
  Тогда в `links` только те сети, где ролик вышел; нет сети — нет строки, постер рисует сетку из того, что есть.
- Постер публикует посты с `id`, которых ещё не постил, и помнит только `id`. При первом запуске он должен считать все
  текущие `id` опубликованными (бекфил не постится).
- `id` — имя ссылки самой ранней сети без папки (обычно TikTok): стабильный ключ, не зависящий от названия.
- `title` без хештегов, `cover` — YouTube (стабильный адрес), иначе обложка с сайта, иначе `null`.
- Ничего об оформлении (эмодзи, раскладка, подписи) в ленте нет и не будет: это знание того, кто отправляет.

Источник: `src/lib/announce.ts` поверх `allSketches()` (`src/lib/shorts.ts`) — тот же ролик в TikTok, YouTube и Instagram
узнаётся по названию без хештегов, дате (±14 дней) и длительности (±2 с), а ролик с разными подписями в разных сетях — по дате
(в пределах `same_video_hours`, 24) и длительности при непересекающихся сетях (`data/platforms.json`); пин Pinterest подклеивается
по названию и дате. Подпись поста — из первой сети по порядку `platforms` (обычно TikTok).
Длинные видео (`shorts_only`, `max_duration_sec`) в ленту не идут. Бекфил по всем роликам — раздел «Посты» админки
(`/admin/posts/`): дата, название, обложка, имя ссылки в каждой сети, чего ждём.

## Имена ссылок

Имя — чистая функция от сети и id ролика, без названия, даты и истории:

```
имя = <сеть> / первые 7 знаков SHA-256("<сеть>:<id>") алфавитом abcdefghjkmnpqrstuvwxyz23456789
tiktok:7708801898266004758 → tiktok/n23x885
```

- Переименование ролика, удаление соседних роликов и потеря базы ни на что не влияют: имена выводятся заново точь-в-точь
  (`hashName` в `src/lib/golinks.ts` и `shortHash`/`videoSlug` в `workers/go/src/index.mjs` — одна формула, равенство проверено
  на всех роликах лент).
- Алфавит без 0, 1, i, l, o, строчные буквы. Папки разные, поэтому совпадение возможно только внутри сети: при тысяче роликов
  вероятность порядка 1e-5; сокращатель проверяет и в этом случае берёт восемь знаков (до двенадцати).
- Адрес — `go.daetotyoma.com/tiktok/n23x885`: по папке сразу видно, куда ведёт (решение Тёмы). То же имя работает и на домене
  сайта, `daetotyoma.com/tiktok/n23x885`: `public/_redirects` отправляет папки сетей на go (один лишний прыжок в 302, переход
  считается там); без прыжка — маршрутом зоны на воркер go, по желанию, в `workers/go/wrangler.toml`.
- Чужие адреса (магазин, канал, страница, QR) получают имя из бренда и четырёх знаков хеша от адреса: `amazon-k7mq`, `ozon-x2pw`.
  Что внутри адреса, не угадать, поэтому понятное имя (`mikrofon`, `afisha`) задаётся полем «Своё имя» в форме «Сократить ссылку».
- Неизвестное имя такого вида сокращатель **сам находит среди роликов лент** по хешу и заводит ссылку (`resolveVideoSlug`), так что
  ссылку можно опубликовать раньше, чем она заведена, а база восстанавливается без снимка.
- Кнопка «Завести ссылки на все видео» (`POST /api/sync`) — бекфил: хешевое имя каждому ролику из лент; ролик со старым именем
  из названия (`tt-…`) получает хешевую **основную** ссылку (`source`), старое имя продолжает работать без `source`.
  Раздел «Видео» показывает у ролика все его ссылки (хешевую, старую, свои имена) с переходами.
- Те же адреса годятся вне Telegram: описание ролика, сторис, QR на афише — их не страшно показывать целиком.

## Как лента узнаёт о новом ролике

Расписание публикаций — переменные воркера social (`workers/social/wrangler.toml`): `FRESH_SLOTS = "mon,thu 17:00-18:00"`,
`FRESH_TZ = "Europe/Vienna"`, `FRESH_WATCH_HOURS = "3"`. Cron `*/5 15-20 * * 1,4` (UTC с запасом на зимнее и летнее время)
в окне и три часа после него каждые пять минут спрашивает у каждой сети **первую страницу, только id**, и сравнивает с лентой в
KV; cron `0 * * * *` делает то же раз в час в остальное время. Новый id → полная синхронизация сети → пересборка сайта
(`DEPLOY_HOOK_URL`) → лента и «Контент» обновлены минут через семь после выхода ролика. Последняя проверка — поле `fresh` в
`/status` воркера и в разделе «Обзор» админки.

Ожидание других сетей: пост с одной сетью не публикуется сразу, лента помечает его готовым, когда собраны все сети или прошло
`wait_hours`; дальше пост выходит с тем, что есть, а раздел «Посты» показывает, какой сети не было.

## Конфиг

`data/announce.json`:

| Поле | Что значит |
| --- | --- |
| `platforms` | какие сети ждём и в каком порядке отдавать ссылки |
| `wait_hours` | сколько часов с первой публикации ждать остальные сети |
| `shorts_only`, `max_duration_sec` | длинные видео в ленту не идут |
| `cover_from` | откуда брать обложку, по порядку |

Воркер social: `FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS` (см. выше). Воркер go: ничего нового.

## Постер (userbot Тёмы)

В `minions/userbot` остаётся всё, что требует живого аккаунта (реакции, сторис, приветствия, шкаф), а из агрегатора уходят
разбор JSON из чата, группировка по похожести, таймеры, бэкфил по сообщениям и защита от повторов. Вместо `on_message` —
опрос ленты. Набросок `glue/feed.py` (не проверялся против репозитория, имена типов — из `core/models.py` и `core/poststate.py`):

```python
"""Лента готовых постов с сайта (docs/ANNOUNCE.md) вместо JSON в чате."""
from __future__ import annotations

import asyncio, base64, json, logging, urllib.request
from dataclasses import dataclass
from typing import TYPE_CHECKING

from minions.userbot.core.models import Group, Item

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

log = logging.getLogger('userbot')


@dataclass(frozen=True)
class FeedDeps:
    url: str                                  # https://daetotyoma.com/admin/posts.json
    password: str                             # пароль админки сайта
    poll_sec: float                           # 60
    posted: set[str]                          # id уже опубликованных (хранить в store, как posted)
    publish: Callable[[Group], Awaitable[bool]]  # compose + send; True, если пост ушёл
    save: Callable[[], None]


class FeedWatch:
    """Раз в poll_sec читает ленту и публикует посты с ещё не виденными id."""

    def __init__(self, deps: FeedDeps) -> None:
        self.deps = deps

    async def run(self, stop: asyncio.Event) -> None:
        while not stop.is_set():
            try:
                await self.tick()
            except Exception:
                log.exception('feed_tick')
            await asyncio.sleep(self.deps.poll_sec)

    async def tick(self) -> None:
        posts = (await asyncio.to_thread(self._fetch)).get('posts', [])
        if not self.deps.posted:  # первый запуск: бекфил считаем опубликованным
            self.deps.posted.update(str(p['id']) for p in posts)
            self.deps.save()
            return
        for post in reversed(posts):  # старые раньше новых
            pid = str(post.get('id') or '')
            if not pid or pid in self.deps.posted:
                continue
            group = Group(title=post['title'], username='')
            for platform, url in (post.get('links') or {}).items():
                group.items[platform] = Item(key=platform, platform=platform, title=post['title'], url=url,
                                             thumbnail=post.get('cover') or '', duration='', msg_id=0, username='')
            if await self.deps.publish(group):
                self.deps.posted.add(pid)
                self.deps.save()

    def _fetch(self) -> dict:
        auth = base64.b64encode(f'admin:{self.deps.password}'.encode()).decode()
        req = urllib.request.Request(self.deps.url, headers={'Authorization': f'Basic {auth}', 'User-Agent': 'tyoma-userbot'})
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)
```

`publish` — это нынешние `compose(group, platforms, consts, variety)` + `_deliver_post`; `youtube_thumb` возьмёт `cover` из
элемента YouTube. Пароль — переменная `SITE_ADMIN_PASSWORD` в `.env`. Премиум-эмодзи остаются там же, где были.

Если захочется убрать домашнюю часть совсем: Bot API отправляет кастомные эмодзи только ботам с именем, купленным на Fragment;
с таким ботом тот же пост отправляет сам воркер одним `sendPhoto`, и лента становится внутренней.

## Проверить локально

```bash
cd workers/go && npx wrangler dev --port 8792          # сокращатель с локальной базой
curl -u admin:пароль -X POST http://127.0.0.1:8792/api/sync   # бекфил: хешевые имена всем роликам лент
GO_URL=http://127.0.0.1:8792 DASHBOARD_PASSWORD=пароль npm run build
npx wrangler pages dev dist --port 8795               # /admin/posts/ и /admin/posts.json под паролем из .dev.vars
```
