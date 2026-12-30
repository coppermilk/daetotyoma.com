# Glossary and language conventions

The repository is moving its developer layer to English (`docs/ARCHITECTURE.md`, phase 7, «Перевод репозитория»). This page is
step P1: one English word for each word of the domain, and the rule for which language goes where. Code identifiers already use
these words; comments, test names, logs and documents follow them.

## What is written in which language

| Layer                                                                                          | Language                                                                |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| New and changed comments, test names, log and error messages for developers                    | English                                                                 |
| Commit messages, pull request titles and descriptions                                          | English                                                                 |
| Phrases people read: site pages, admin, MCP answers to people, board notes                     | phrase catalogs (`src/i18n/`, `shared/phrases/`); Russian is the source |
| Content: `data/*.json`, subtitles, posts, records in the database, the board                   | as it is, in its own language                                           |
| Documents (`docs/*.md`, workers' README, `AGENTS.md`), tool descriptions, role prompts, skills | Russian for now: steps P5 and P6 move them                              |
| Tyoma's words quoted in `docs/DECISIONS.md`                                                    | verbatim, with an English gloss when translated                         |

The check: `tests/cyrillic.test.mjs` counts lines with Cyrillic in comments and in code per area (the top folder; `src/*` and
`workers/*` one level deeper) outside the allowed paths — catalogs, `data/`, fixtures, `skills/`, generated files. A number may
only go down. When you translate, run `node scripts/cyrillic-left.mjs` and commit the new `tests/fixtures/cyrillic-left.json`.
A new comparison with a Russian phrase in a test goes through the catalog key (`t("area.key")`, `phrases(area, locale)`), not a
literal.

Translate a comment when it explains why. A comment that retells what the next line does, or the history (dates, task numbers,
who asked), is removed: git and the decision log keep it. A translation pull request changes nothing but the language.

## Domain words

Page addresses, role ids and database field names do not change with the language.

### People and the team

| Russian                        | English             | Meaning                                                                            |
| ------------------------------ | ------------------- | ---------------------------------------------------------------------------------- |
| Тёма                           | Tyoma (the owner)   | the site's owner; on the board and in tokens — `admin`                             |
| команда                        | team                | the agent roles and their structure                                                |
| роль                           | role                | one agent of the team with its token, brief and schedule                           |
| вид роли                       | role kind           | `controller`, `lead`, `worker` (and `human` for people): what rights the role gets |
| отдел                          | department (`dept`) | a group of roles under one lead                                                    |
| штат                           | staff               | the roles of the team as a tree; the staff graph in the admin                      |
| найм / уволить                 | hire / fire         | add a role to the staff / remove it                                                |
| начальник                      | boss (`reports_to`) | the role a role reports to                                                         |
| бриф роли                      | role brief          | the role's zone, metric, schedule and special rules                                |
| скилл                          | skill               | a doctrine file (on Drive; `skills/<name>/SKILL.md` is its snapshot) for the roles it is assigned to    |
| регламент                      | team rules          | `docs/TEAM.md`, the `team://rules` resource                                        |
| памятка                        | memo                | what a role keeps between runs (`memo`)                                            |
| рутина                         | routine             | the scheduled cloud session that runs a role                                       |
| будильник                      | wake (wake-up)      | the signal that starts a role's routine (`wake.mjs`)                               |
| запуск                         | run                 | one session of a role, from `start` to `memo`                                      |
| вопрос на лету                 | ask                 | one role asking another and waiting for the answer (`ask`)                         |
| права                          | rights              | what a role may do; per kind, narrowed by the rights matrix                        |
| матрица прав (бывш. «Доступы») | rights matrix       | per-kind and per-role exceptions to the registry (`shared/access.mjs`)             |
| ключ роли                      | role token          | the bearer token a role signs in with                                              |
| расход                         | usage               | tokens and money a role spent                                                      |
| пауза                          | pause               | a role kept but not woken                                                          |

### The board

| Russian                        | English                       | Meaning                                     |
| ------------------------------ | ----------------------------- | ------------------------------------------- |
| доска                          | board                         | the team's notes and tasks (`board.mjs`)    |
| заметка                        | note                          | one record on the board                     |
| задача                         | task                          | a note with an assignee, `due` and `expect` |
| тред                           | thread                        | a note and its replies                      |
| исполнитель                    | assignee                      |                                             |
| срок проверки                  | due                           |                                             |
| «готово, когда»                | expect                        | what makes the task done, said in numbers   |
| открыта · в работе · готово    | `open` · `doing` · `done`     | task statuses (`STATUS_NAMES`)              |
| архив                          | archive                       | notes taken off the board with a reason     |
| голос                          | vote                          |                                             |
| срочно · неделя · когда-нибудь | `urgent` · `week` · `someday` | urgency of a task for Tyoma                 |

### Audience and numbers

| Russian     | English       | Meaning                                                                  |
| ----------- | ------------- | ------------------------------------------------------------------------ |
| истина      | truth         | the one source of audience numbers (`computeTruth()`, `/truth.json`)     |
| снимок      | snapshot      | the last known truth or feed stored in `data/` for a build without feeds |
| устаревший  | stale         | a number taken from a snapshot                                           |
| подписчики  | followers     |                                                                          |
| просмотры   | views         |                                                                          |
| за 365 дней | last 365 days |                                                                          |
| метрика     | metric        | a formula in `shared/metrics.mjs`                                        |
| аудитория   | audience      | demographics with the snapshot date (`data/audience.json`)               |
| фид         | feed          | what a network gives through the social worker                           |
| сеть        | network       | TikTok, YouTube, Instagram, Telegram… (`shared/networks.mjs`)            |
| подключение | connection    | a network signed in for the workers                                      |

### Content

| Russian                         | English                    | Meaning                                                                        |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------ |
| скетч                           | sketch                     | one comic piece; the videos of one sketch on different networks are one sketch |
| ролик                           | video                      | one upload on one network                                                      |
| склейка                         | merge (clustering)         | joining videos of different networks into a sketch (`src/lib/cluster.ts`)      |
| ручное решение по склейке       | merge override             | `data/merge_overrides.json`, the `video_merge` command                         |
| топ                             | top                        | the best sketches by views                                                     |
| кейс                            | case                       | a real brand collaboration (`data/cases.json`)                                 |
| медиакит                        | media kit                  |                                                                                |
| субтитры                        | subtitles                  | text of the videos (`data/subtitles/`)                                         |
| контент-план                    | content plan               | the four-week sheet (`shared/plan.mjs`)                                        |
| лист                            | sheet                      | one plan of four weeks                                                         |
| бумажка                         | card (in the `pile`)       | a topic waiting for a slot                                                     |
| ячейка                          | slot                       | a place for a video in a week                                                  |
| энергия                         | energy                     | how hard a video is to make (1 or 2)                                           |
| черновик поста                  | post draft                 |                                                                                |
| автопостинг, очередь публикаций | autopost, publishing queue |                                                                                |
| анонс                           | announcement               | a post about a new video (`src/lib/announce.ts`)                               |
| живой текст                     | live text                  | text in Tyoma's voice (`docs/LIVE-TEXT.md`)                                    |
| рукописная строка               | handwritten line           | a lowercase line signed «~тёма»                                                |
| фото-слот                       | photo slot                 | `<PhotoSlot>`                                                                  |

### Site and services

| Russian            | English              | Meaning                                                                     |
| ------------------ | -------------------- | --------------------------------------------------------------------------- |
| сайт-визитка       | site                 | daetotyoma.com                                                              |
| админка            | admin                | `/admin/`, Pages functions                                                  |
| раздел · страница  | section · page       | the admin map in `functions/_lib/nav.mjs`                                   |
| короткая ссылка    | short link (go link) | the go worker                                                               |
| переход            | click                | one visit through a short link                                              |
| маячок             | beacon               | `public/t.js` and its events                                                |
| посещаемость       | traffic              | visits by day                                                               |
| поведение          | behavior             | what people do on the site                                                  |
| реестр команд      | command registry     | `functions/_lib/commands.mjs`; the admin and MCP are two views of a command |
| команда (реестра)  | command              | one entry of the registry; not the team                                     |
| ресурс             | resource             | an MCP resource (`docs://…`, `team://…`)                                    |
| окно в чате        | MCP app window       | `src/mcp-apps/`                                                             |
| каталог фраз       | phrase catalog       | `src/i18n/<lang>/<area>.json`, `shared/phrases/<lang>/…`                    |
| область (каталога) | area                 | one catalog file                                                            |
| фраза              | phrase               | one catalog entry; a string or plural forms                                 |
| подстановка        | placeholder          | `{name}` in a phrase                                                        |
| отказ              | refusal              | a coded error `{ error: "area.name", params }` (`shared/refusal.mjs`)       |
| край               | edge                 | the place that turns a code into a phrase (`call()`, `spoken`)              |
| псевдоязык         | pseudo-locale        | `qps`                                                                       |
| вход               | sign-in              | password, Google or OAuth                                                   |
| секрет             | secret               | listed only in `docs/SECRETS.md`                                            |
| деплой             | deploy               | a merge to `main`                                                           |
| сборка             | build                |                                                                             |
| утверждённый текст | approved text        | a page text Tyoma approved (`docs/DECISIONS.md`)                            |
| журнал решений     | decision log         | `docs/DECISIONS.md`                                                         |
