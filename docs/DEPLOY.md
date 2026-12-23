# Cloudflare: how the site is deployed and what the account must have

Everything lives in Tyoma's one Cloudflare account, zone `daetotyoma.com`. Three projects: the site (Pages), the worker
`daetotyoma-go` (`workers/go`), the worker `daetotyoma-social` (`workers/social`). Deploys go from the `main` branch of the
`coppermilk/daetotyoma.com` repository. Other hosting is not supported: the admin, MCP, `link.daetotyoma.com` and the `/links/`
redirect are Pages Functions.

## Site: the Pages project

- Build: `npm run build` (before it, prebuild fetches the feeds from the social worker), folder `dist`, Node from `.nvmrc`. The site
  domain is derived from `data/links.json` (`shared/site.mjs`, `site` in `astro.config.mjs`) — canonical, OG, sitemap, llms.txt and
  the media kit depend on it.
- Custom domains: `daetotyoma.com`, `www.daetotyoma.com`, `link.daetotyoma.com` (the «Ссылки» (Links) page lives only there: without
  the header and footer, with a button to the site; `/links/` on the main domain is a 301 there, `functions/links/index.js`; the root
  of `link.` is replaced by `functions/index.js`). HTTPS and «Always Use HTTPS» are on.
- Headers — `public/_headers` (cache of `/_astro/` for a year, CSP, HSTS, nosniff, Referrer-Policy, Permissions-Policy); the admin
  sets its own.
- **Response charset.** Pages serves a file from `dist` with its own type: `text/*` — with `charset=utf-8`, but JSON, XML, the
  manifest, SVG and JS — without it, and a phone shows Cyrillic as mojibake; a header from the `Response` of an Astro endpoint does
  not get into the static build. So there is one rule, by extension, not by file: a `/*.<extension>` block with
  `Content-Type: <type>; charset=utf-8` in `public/_headers` for each text type from `TEXT_TYPES` (`scripts/lib/charset.mjs` — the
  binary extensions are there too). HTML cannot be covered by the rule (addresses «/folder/»); Pages serves it with a charset itself.
  A second `Content-Type` on the same path is not allowed: Pages would join the values with a comma. The build check is
  `scripts/charset-check.mjs` in `postbuild` (and `npm run charset`): each text file of `dist` has exactly one such type, the body
  reads as UTF-8 without mojibake (UTF-8 read as latin-1), and a new extension without a class in `charset.mjs` fails the build.
  Live — `npm run charset:live` (below, «Check after deploy»). The functions (admin, MCP, `/tgedit.json`) and the workers set the
  type with a charset in their own `Response`.
- Variables and secrets (Settings → Variables and Secrets, Production): `DASHBOARD_PASSWORD` (Secret, required: the admin password —
  a person's sign-in; while the password is not turned off at the workers, the value is the same as at both workers — the rollback
  `WORKER_TRANSPORT=http` rests on it), `BUILD_KEY` (Secret: the build key, the same value at both workers — «Trust boundaries»
  below), `VERSIONS_KEY` (Secret; required if the NAS and Windows send reports to «Состояние» (Status) — without it they get 401, and
  the «Состояние» page says so in red; it does not work on the team board), the optional `GITHUB_TOKEN` (Secret: the fallback read
  path for the «в main на GitHub» (on main on GitHub) row; the main one is the go worker's token). Bindings (Settings → Bindings):
  the services `GO_API` → `daetotyoma-go` and `SOCIAL_API` → `daetotyoma-social`, both to the `Internal` entry point (the functions
  call the workers through them, without an address and without the password), and KV `ADMIN_KV` → `daetotyoma-admin` — the site's
  own namespace (since 11.12.2026; before that the site shared the `SOCIAL` namespace with the social worker): the wrong-password
  counter, the list of hidden site pages, Tyoma's content plan (key `content:plan`), rights edits, merge overrides and admin
  counters — without it the «Настройки» → «Страницы сайта» (Settings → Site pages) switch says there is nowhere to hide pages, and
  «Контент-план» (Content plan) that the plan has nowhere to live. Nothing else: the site and worker addresses are not set here, they
  are derived from `data/links.json`. The full list of secrets and settings of all three parts is `docs/SECRETS.md`.
- Pages functions and static files: `functions/_middleware.js` (hidden pages, «Страницы сайта» (Site pages) in the admin; the
  sitemap is one file `/sitemap.xml`, the old `/sitemap-index.xml` and `/sitemap-N.xml` are a 301 to it; a 404 on `.xml` addresses
  has the type `text/html`, not `application/xml` from `public/_headers`) sits at the root, so the functions run on all addresses
  except those listed in `public/_routes.json` (`exclude`: `/_astro/*`, images, videos, `t.js` and other static files) — Cloudflare
  serves those without a function. A new static folder in `public/` — a line in `exclude` (the limit is 100 rules for both lists).
- Email Routing: no rule is needed for the board — the go worker rejects mail.
- There is one deploy hook; its address is in the social worker's `DEPLOY_HOOK_URL` secret (rebuild after a feed sync).
- Web Analytics: Settings → Metrics → Enabled; the site tag of the Pages site is the value of `CF_SITE_TAG` in
  `workers/go/wrangler.toml`.

## Worker `daetotyoma-go` (short links, beacon events, traffic archive)

- Custom domains: `go.`, `tiktok.`, `youtube.`, `instagram.`, `pinterest.`, `telegram.`, `letterboxd.daetotyoma.com`; Route
  `*.daetotyoma.com/*`. wrangler creates the domains and DNS itself at deploy; `workers.dev` is off.
- Binding D1 `DB` → database `daetotyoma-go` (clicks, events, archive; **do not touch or delete**). Workflow `daetotyoma-mcp-tasks`
  (binding `MCP_TASKS`, MCP tasks): created by itself at deploy from `[[workflows]]` in `wrangler.toml`, nothing is needed by hand;
  rollback — remove the block and `npx wrangler workflows delete daetotyoma-mcp-tasks`. Cron `*/15 * * * *` (every 15 minutes — the
  role wake round; daily work — only at 02:30 UTC).
- Variables from `wrangler.toml`: `CF_SITE_TAG`; only in the dashboard (`keep_vars`): `CF_ACCOUNT_ID`, `CF_ZONE_ID`. Secrets:
  `DASHBOARD_PASSWORD`, `VISITOR_SALT` (required: the salt of the per-day person code, a long random string; without it codes are not
  counted and the team board does not accept notes), `CF_API_TOKEN` (a Custom token with only the rights Account Analytics · Read and
  Zone Analytics · Read), `WAKE_TOKENS` (optional: one JSON file with the routine run tokens of all roles, sample —
  `wake-tokens.example.json`; routine addresses are kept in the role cards in «Штат» (Staff) (the starting ones — in the repository,
  `shared/wake.mjs`); `workers/go/README.md` → «Будильник ролей»; without them the wake is silent, the board works; the variables
  `WAKE_DRY_RUN`, `WAKE_QUIET`, `WAKE_NONSTOP` — there too). Addresses, the link domain and social profiles are not put in
  variables: `shared/site.mjs` derives them from `data/links.json`. Locally `.dev.vars` also has `DEV=1`, so that the beacon accepts
  events from `localhost`.
- **Wildcard and service subdomains.** The route `*.daetotyoma.com/*` catches all subdomains of the zone; it needs one DNS record
  that wrangler does not create: type A, name `*`, address `192.0.2.1`, Proxy on. Subdomains of other services (`link`, `www` — the
  site, `social` — the feed worker) are passed to the origin by the worker according to the `SERVICE_SUBDOMAINS` list in
  `shared/site.mjs`. A new service subdomain goes there at once and go is redeployed, otherwise the shortener's 404 answers instead
  of the service.

## Worker `daetotyoma-social` (network feeds)

- Custom domain `social.daetotyoma.com` (`routes` in `wrangler.toml`), `workers.dev` is off; binding KV `SOCIAL` →
  `daetotyoma-social` (tokens, feeds, history — **do not touch**).
- Crons `0 3 * * *` (the night in one run), `*/5 15-20 * * MON,THU` (weekdays by name: Cloudflare counts them from 1 = Sunday), `0 * * * *`. The account is on the paid Workers plan: up to 1000
  crons per account, there are four now (go 1 + social 3).
- Variables from `wrangler.toml`: `FRESH_SLOTS`, `FRESH_TZ`, `FRESH_WATCH_HOURS`, `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_USER_ID`,
  `TELEGRAM_PAGES`. Secrets: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`,
  `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `DEPLOY_HOOK_URL`, `DASHBOARD_PASSWORD`,
  `GOOGLE_PICKER_KEY` (picking a video from Drive in «Автопостинг» (Autopost)). The Telegram channel, the site and worker addresses,
  the link domain — from `data/links.json`. The feeds are open by Tyoma's decision, they have no closing secret. App registration —
  `workers/social/README.md`.
- **Autopost** (stage 1, task №374): binding R2 `AUTOPOST` → bucket `daetotyoma-autopost` — a temporary copy of the video until
  publishing. The bucket is created once before deploying the worker with this binding:
  `npx wrangler r2 bucket create daetotyoma-autopost` (otherwise the social deploy fails). The bucket has no public address yet — Meta
  needs one at stage 2. The Picker key: Google Cloud Console → the project of the `YOUTUBE_CLIENT_ID` client → enable Google Picker
  API and Google Drive API → «Credentials» → «Create credentials» → «API key», restrictions — HTTP referrer
  `https://daetotyoma.com/*` and the Google Picker API; in the same OAuth client — the JavaScript origin `https://daetotyoma.com`; the
  key — `npx wrangler secret put GOOGLE_PICKER_KEY` in `workers/social`. Rollback: remove the `[[r2_buckets]]` block and redeploy;
  the queue in KV does not get in the way.
- **Correspondence files** (task №647): binding R2 `FILES` in `workers/go` → bucket `daetotyoma-files` — attachments to notes, kept
  90 days after deletion. The bucket is created once before deploying the go worker:
  `npx wrangler r2 bucket create daetotyoma-files` (otherwise the go deploy fails). Without the binding the file commands answer
  `files.storage_missing`. Rollback: remove the `[[r2_buckets]]` block and redeploy; the `files` table in D1 is harmless.

## Trust boundaries: bindings, build key, switches

The order of turning on (`docs/ARCHITECTURE.md`, phase 1). Each step separately, after each — «Check after deploy»; until a step is
done, the old path by address with the password works.

1. **The `Internal` entry points** of both workers — in the code (`workers/go/src/internal.mjs`, `workers/social/src/main.mjs`),
   shipped with a normal deploy. Without them a binding cannot be declared: Cloudflare will not link a service to an entry point it
   does not have yet.
2. **The workers' bindings to each other** — `[[services]]` blocks in their `wrangler.toml` (`GO_API` at social, `SOCIAL_API` at
   go, `entrypoint = "Internal"`); deploy — by a merge to `main`.
3. **The site bindings** `GO_API` and `SOCIAL_API` — in the Pages project settings (Settings → Bindings → Service binding) or with
   the Pages settings file downloaded by `wrangler pages download config`: a hand-written file would wipe the variables that are not
   in it. A binding works from the next deployment, not at once. Which path the site uses now is shown by the `transport` field of
   the `versions` command (`go`, `social`: `binding` or `http`) and by a row in «Состояние» → «Для разработчика» (Status → For
   developers).
4. **The build key** `BUILD_KEY` — one and the same value as a secret at go, social and the Pages project (at Pages both the build
   and the post feed function read it). A long random string; do not copy it to chats or files. Order: first the workers, then
   Pages. The first build with the key reads the previous post feed from a deployment that does not know the key yet — it gets a
   refusal, and the post ids of old sketches may change (`docs/ANNOUNCE.md`: the poster will publish them again). So for one
   deployment the variable `ANNOUNCE_PREVIOUS=https://daetotyoma.com/posts.json` (an open copy of the same feed) is set next to the
   key; after the deployment the variable is deleted, and the next build reads `/admin/posts.json` with the key. The check — the
   build log lines `[go] коротких ссылок: N` and `[announce] в предыдущем фиде N постов` without the warnings «не прочитан» and «не
   получены».
5. **Close the password from outside** — the variable `API_PASSWORD=off` at go and at social, once steps 2–4 are confirmed: the
   workers' logs have no password sign-ins. Each such sign-in is written by both workers to the log as the line
   `auth: password <method> <path>` (`passwordLoginLine` in `shared/auth.mjs`; the build key and the binding entry do not write it).
   Where to look: Cloudflare → worker → Observability, search for `auth: password` over a week — the time in which all crons and
   weekly role runs go through; no lines — turn it off. From this step, signing in to networks is only by the button in
   «Подключения» (Connections) (the sign-in address in the admin), and the worker's `/login/<network>` redirects there too; a local
   build on Tyoma's computer reads closed data only with `BUILD_KEY` in the environment.
6. **Remove the password from the workers** — delete the `DASHBOARD_PASSWORD` secret at go and at social when the database has no
   fingerprints of the old kind left in the owner's OAuth connections
   (`SELECT COUNT(*) FROM oauth_grants WHERE revoked_at IS NULL AND pw NOT LIKE 'p2:%'` — zero). From this step the password lives
   in one place — at the Pages project, and changing it is one action.
7. **The site signing key** `ADMIN_SESSION_KEY` at the Pages project (`openssl rand -hex 32`), if not set yet: with it the MCP
   confirmation key does not depend on the password.
8. **The site's own KV namespace** — `daetotyoma-admin` instead of the one shared with the social worker. The site's keys are
   recognized by their name prefix: `usage:`, `content:`, `site:`, `access:`, `video:`, `commands:`, `today:`, `auth:`; the workers
   do not read these keys. Moving: create the namespace, copy the site's keys with their expiration, compare byte for byte, switch
   the `ADMIN_KV` binding, deploy, after the deployment carry over what managed to change in the old namespace.

Account state as of 11.12.2026: steps 1–4, 7 and 8 are done (`versions`: `transport` — `binding` at go and at social; the build
reads with the key; the site has its own KV namespace, 25 keys moved and compared). Steps 5 and 6 wait for a week of logs without
the `auth: password` line: the social worker has had request logs on only since that date. The copies of the site's keys in the
`SOCIAL` namespace are left as the rollback point of step 8; they can be deleted after the same week.

Rollback of any step: `WORKER_TRANSPORT=http` at the Pages project returns the site to the address with the password without a code
deploy (the variable, like a binding, works from the next deployment: Deployments → Retry deployment); remove `API_PASSWORD` — the
worker accepts the password again; remove `BUILD_KEY` at Pages — the build takes the password, as before; point `ADMIN_KV` back to
the `SOCIAL` namespace — the site reads the old copies of its keys. Fastest of all is rolling back the deployment in the Pages
dashboard (Deployments → Rollback): the previous deployment lives with its own bindings and variables.

## DNS (all with Proxy on)

`daetotyoma.com`, `www`, `link` → the Pages project; `go`, `tiktok`, `youtube`, `instagram`, `pinterest`, `telegram`, `letterboxd`,
`social` — worker records (created by deploys); `*` → A `192.0.2.1`; mail — MX `route1/2/3.mx.cloudflare.net`, TXT SPF, DKIM/DMARC
(Email Routing: `hello@`, `casting@`, `pr@` → Tyoma's personal mail). Other records (hosting, test names) are garbage.

## CI: quality gates

`.github/workflows/ci.yml` runs on every PR and on `main`. Four jobs and the final `ci` — the `main` branch protection requires it
(Settings → Branches → `main` → Require status checks → `ci`); without a green `ci` a PR is not merged. The jobs need no secrets.

| Job      | What it checks                                                                                                                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test`   | `npm test`                                                                                                                                                                                                                          |
| `types`  | `npm run check` (`astro check`), `npm run typecheck` (`tsc` with `checkJs` over `shared/`, the command registry and everything they import; `tsconfig.check.json`) and `npm run format:check` (the code is formatted with Prettier) |
| `build`  | `npm run build` with `BUILD_OFFLINE=1`: a build without the network on the snapshot `data/truth.json`, then `truth-check` and `charset-check`; after the build `git diff --exit-code` — the build does not change tracked files     |
| `bundle` | both workers (`wrangler deploy --dry-run`) and the Pages functions (`wrangler pages functions build`) build; the wrangler version is pinned in the workflow, nothing is deployed                                                    |

The green Cloudflare build checkmarks on a PR are not tests: they only say that the preview built. Locally the same:
`npm test && npm run check && npm run typecheck && npm run format:check && BUILD_OFFLINE=1 npm run build`.

**Code format** — Prettier with one config (`.prettierrc.json`, the version is pinned in `package.json`): before a commit
`npm run format`. Only code is formatted (`.js`, `.mjs`, `.ts`); `.astro`, styles, markdown and data are not (page texts must not
change by a single byte). Generated files and fixtures are in `.prettierignore`. The commits of the first reformatting are listed in
`.git-blame-ignore-revs`: GitHub skips them in blame itself, locally — `git config blame.ignoreRevsFile .git-blame-ignore-revs`. The
snapshots in `data/` are updated by `npm run snapshot` (a build with live feeds and `SNAPSHOT_WRITE=1`); a normal build does not
touch them.

## Dependency updates

Dependabot (`.github/dependabot.yml`): on Mondays at 06:00 Vienna time — PRs with npm updates in the root, `workers/go` and
`workers/social`. The MCP SDK (`@modelcontextprotocol/*`) goes in a separate PR and is checked by `docs/MCP.md`, «Транспорт»; the
rest in one common PR. Exact versions stay exact (`versioning-strategy: increase`). The site lead merges after green `npm test` and
`npm run check`; a merge to `main` is a deploy. A major that breaks a peer of another dependency (`npm ci` fails with ERESOLVE) goes
into `ignore` of the same file with the reason in a comment; today `typescript` is there (majors — until `@astrojs/check` supports
them).

## Never touch

The D1 database `daetotyoma-go` (clicks and beacon events — 48 months, then daily sums: `workers/go/src/retention.mjs`), KV
`daetotyoma-social`, Email Routing records, DNS records of the site and the workers, plans and payments. Secrets — only in the
Cloudflare dashboard, do not copy them to chats or files.

## Check after deploy

| Address                                                                             | What should be there                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://daetotyoma.com/content/`                                                   | short videos from TikTok, Instagram and YouTube                                                                                                                                                                                                                                                                 |
| `https://link.daetotyoma.com/`                                                      | the «Ссылки» (Links) page without a redirect                                                                                                                                                                                                                                                                    |
| `https://social.daetotyoma.com/status`                                              | JSON with the network statuses (not the shortener's 404 page)                                                                                                                                                                                                                                                   |
| `https://go.daetotyoma.com/` and `https://telegram.daetotyoma.com/`                 | a redirect to the site and to the channel                                                                                                                                                                                                                                                                       |
| `https://tiktok.daetotyoma.com/<code>` and `https://podcast.daetotyoma.com/<code>`  | one and the same video (the second — wildcard)                                                                                                                                                                                                                                                                  |
| `https://go.daetotyoma.com/net-takoy`                                               | the site's ordinary 404                                                                                                                                                                                                                                                                                         |
| `https://daetotyoma.com/admin/`                                                     | without the password 401; with the password — a redirect to the first screen, «Контент-план» (Content plan) (`/admin/content/plan/`)                                                                                                                                                                            |
| `https://daetotyoma.com/admin/analytics/growth/`                                    | followers and growth by network                                                                                                                                                                                                                                                                                 |
| `https://daetotyoma.com/dashboard`                                                  | 404: there is no public board                                                                                                                                                                                                                                                                                   |
| `https://daetotyoma.com/admin/team/board/`                                          | «Команда» → «Доска» (Team → Board): without the password 401, with the password — the kanban board; «Штат» (Staff, the role graph) — `/admin/team/staff/`                                                                                                                                                       |
| `https://daetotyoma.com/admin/settings/connections/`                                | «Подключения» (Connections): TikTok, YouTube, Instagram show «ок»; the «откуда берётся» (where it comes from) chains — `/admin/settings/connections/sources/`: posts and videos have non-zero numbers, the link backup shows the number of links (0 means the build ran without the password)                   |
| `https://daetotyoma.com/admin/analytics/site/` → «Сеть (Cloudflare)»                | Web Analytics visits above zero; if 0 and there is a warning about `CF_SITE_TAG` — the go worker's tag is wrong                                                                                                                                                                                                 |
| `https://daetotyoma.com/version.json`, `social.…/version.json`, `go.…/version.json` | the commit and build time of each part; «Состояние» (Status) in the admin compares them with the NAS and Windows reports                                                                                                                                                                                        |
| `https://daetotyoma.com/llms.txt`, `/media-kit.json`, `/truth.json`                 | text and JSON with the same numbers as on the home page                                                                                                                                                                                                                                                         |
| `npm run charset:live` (from the repository root)                                   | «ок»: the sitemap, all its pages, the text files of `public/` and the endpoints `src/pages/*.<ext>.ts` — a type with `charset=utf-8`, the body in UTF-8. Exit 1 — a list of addresses; whoever ran it writes `version_report` (site, `event=error`, the first line of the list)                                 |
| `https://daetotyoma.com/media-kit/`                                                 | the media kit in English on one screen: the same numbers as in `/media-kit.json` (`src/lib/mediakit.ts` → `mediaKit()`), without the Russian menu and footer of the site («← daetotyoma.com» on top, the footer in English), under the numbers — the networks with links to the profiles; Ctrl+P — one A4 sheet |

## Search: Search Console and Webmaster

The site is new, so it is not in the Google index yet. For it to appear and rank first for «daetotyoma» and «da_eto_tyoma»:

1. Google Search Console → add a property. A domain property (`daetotyoma.com`) is verified with a TXT record in Cloudflare DNS; a
   prefix property (`https://daetotyoma.com/`) — with a meta tag: the code from «HTML tag» → `data/links.json` →
   `verification.google`, rebuild (`BaseLayout` will put `<meta name="google-site-verification">`). Yandex.Webmaster — the same
   through `verification.yandex`. Bing Webmaster Tools — `verification.bing` (the meta tag `msvalidate.01`; the property can be
   imported from Search Console). `robots.txt` explicitly allows AI bots (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot,
   Google-Extended, Applebot-Extended and others); in Cloudflare («Security» → «Bots» → «AI Crawl Control») AI bot blocking must be
   off, otherwise it overrides the rule from the file. The language versions `/en/` and `/de/` are linked by hreflang in `<head>` and
   in `sitemap.xml`. The public `POST /api/brief` lives in the go worker — after changes it must be redeployed.
2. In Search Console submit the sitemap `https://daetotyoma.com/sitemap.xml` and request indexing of the home page («URL
   Inspection» → «Request indexing»).
3. A link to `daetotyoma.com` in the TikTok, Instagram and YouTube bios, in the Telegram channel description and in the Letterboxd
   profile — the main signal for the brand query; on the site the profiles are already in `sameAs`.

4. IndexNow (Bing, Yandex and other search engines of the protocol; Google does not read it): after every push to `main` GitHub
   Actions (`.github/workflows/indexnow.yml` → `scripts/indexnow.mjs`) waits until `/version.json` shows this commit and sends all
   addresses from the sitemap to `api.indexnow.org`; the answer code (200 or 202 — accepted) is in the log of the «IndexNow» job. The
   key is public by the protocol — the file `public/<key>.txt`, the same key is `INDEXNOW_KEY` in the script; there are no secrets.
   By hand: `node scripts/indexnow.mjs --dry-run`.

The markup on the site side is ready: `WebSite` and `Person` with `alternateName` («da_eto_tyoma», «daetotyoma», «Да это Тёма»),
`ProfilePage` on the home page, the branded `<title>` of the home page, canonical, `robots.txt` and the sitemap
(`src/lib/seo.ts`, `BaseLayout`).

## Data updates

The feeds update themselves (at night and by the «Обновить» (Refresh) button in «Фиды» (Feeds)); `data/audience.json` — once a
quarter by hand from TikTok Studio; `data/links.json` — mail addresses and addresses; after page edits — `npm run build`,
`npm run shots`, `npm run todo`.
