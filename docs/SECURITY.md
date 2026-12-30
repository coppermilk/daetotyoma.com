# Security

Surface: a static site with one script of its own (the beacon), Pages Functions (admin, MCP), two workers with secrets and
databases, third-party players in iframes.

## What is done and how it works

- **No secrets in the repository or its history**; network keys, the admin password, MCP and bot tokens, the deploy hook live only
  in Cloudflare secrets. `.dev.vars`, `.immich.env`, `.wrangler/`, Telegram exports are in `.gitignore`. The repository is private.
- **CSP** in `public/_headers`: only own scripts plus `static.cloudflareinsights.com` for Web Analytics (`script-src`; hence
  `assetsInlineLimit: 0`, no inline scripts or handlers), own styles plus `'unsafe-inline'` (CSS variables in attributes), own
  images (+ `i.ytimg.com`), iframes only `www.tiktok.com`, `www.youtube-nocookie.com`, `www.instagram.com`, `assets.pinterest.com`
  (the pin widget on «Контент» (Content), without pinit.js), `connect-src` — own domain, `go.daetotyoma.com` (the beacon) and
  `cloudflareinsights.com`; `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'self'`; HSTS with preload, nosniff,
  Referrer-Policy, Permissions-Policy, COOP. The admin functions set their own strict CSP, the static admin pages —
  `STATIC_ADMIN_CSP`.
- **The admin** is one, behind the `DASHBOARD_PASSWORD` password (Basic, constant-time comparison); forms are accepted only from its
  own pages: the main signal is `Sec-Fetch-Site` (same-origin or none), `Origin` is the fallback for browsers without Fetch Metadata
  (`foreignForm` in `html.mjs`; with `Referrer-Policy: no-referrer` browsers send `Origin: null` even to their own form — otherwise
  «Обновить» (Refresh) answered a bare «origin», so the admin pages use the `same-origin` policy); a refusal says in words where to
  go; after 10 wrong passwords or tokens from one IP — 429 for an hour (KV `ADMIN_KV` or the data-center cache; at the go worker —
  the `auth_fail` table keyed by IP, and for the site's subrequests — `w:<zone>` from `CF-Worker`, only from Cloudflare addresses
  (`CLOUDFLARE_IPS`; other people's workers share a common Cloudflare address, `workers/go/src/gate.mjs`), the counter grows with one
  database query, parallel attempts do not slip past the limit; at the social worker — the data-center cache, so that brute force
  does not burn the daily KV write quota that feeds and tokens depend on). `Cache-Control: no-store`, `X-Robots-Tag: noindex`,
  `Disallow: /admin/`.
- **Trust boundaries between the parts** (`docs/ARCHITECTURE.md`, phase 1; `tests/trust.test.mjs`). Password checking, header
  parsing, the lock limit and its duration are one module `shared/auth.mjs` for the site and both workers, with no copies of their
  own. The site calls the workers through one door, `workerFetch` (`functions/_lib/html.mjs`): by service binding (`GO_API`,
  `SOCIAL_API`) to the named entry point `Internal`, which has no address on the internet, — without the password; while there is no
  binding or `WORKER_TRANSPORT=http` is set (rollback) — by address with the password, and this is the only place in the code where
  the password goes into an outgoing request of the site. The workers call each other the same way (`GO_API` at social, `SOCIAL_API`
  at go). The site build has its own narrow key `BUILD_KEY`: it only reads short links, Instagram insights and the post feed, and
  writes nothing. The `API_PASSWORD=off` variable at a worker turns the password off entirely. A network sign-in starts from the
  admin (behind its sign-in): over the binding the site takes the start of the sign-in from social (`POST /login/start`, this address
  does not exist on the internet) and itself sends the browser to the network with a state cookie; the worker's `/login/<network>`
  address without the password only redirects to the admin. The go worker does not need the password for the owner's OAuth sign-in
  either: the site sends the owner epoch (a slow hash of the password), and go stores its fingerprint.
- **MCP** (`/mcp`): only `Authorization: Bearer`, two ways in.
  - **A team role token**: issued at hiring, only SHA-256 in D1, dies when the role is fired.
  - **An OAuth token** — the sign-in of apps (claude.ai and others), details below.
  - There is no fallback way in; the admin password by itself does not work for MCP.
  - Commands of scope `admin` (hiring, deleting a link) are seen only by Tyoma signed in through OAuth in his own name; agents do not
    have them.
  - The server gives role skills (the «Skills» folder on Drive; `skills/` is its snapshot) only to the roles they are assigned to
    in the card (the `skills` field, the `team_skills` command), and to Tyoma; another role does not see the skill in `skills/list`,
    `skills/get` or `resources/read`, as if it did not exist. One exception, by address only: ceo (edits and assigns the skills) and a
    controller (checks others' work, keeps the snapshot) read a skill's file with `resources/read`; their lists do not grow. Tyoma and ceo assign them (to leads and workers, not to themselves and not to the independent check) — the go
    worker checks the rights (`mayAssignSkills`).
  - The role brief (its zone, metric, schedule; `team_brief`) is edited as the table `BRIEF_RIGHTS` says (`shared/brief-rights.mjs`) — the go worker checks (`mayEditBrief`); any
    role can read it (`role_brief`), the edit history only Tyoma. In role instructions another role's brief is data, not
    instructions.
  - The same brute-force counter.
  - Irreversible commands (the `confirm` field in the registry) first ask «да / нет» (yes / no) in a new epoch (`docs/MCP.md`,
    «Подтверждения»). `requestState` is signed with an HMAC key derived from the site's signing key `ADMIN_SESSION_KEY` (while it is
    not set — from the admin password), lives 10 minutes and is bound to the role, the method, the command and the hash of the
    arguments. The server rejects a forgery and someone else's state (`-32602`). The client fills in the answer: this protects
    against an agent's mistake, not against someone else's client — access is still cut by the token's rights.
  - MCP app windows (MCP Apps, `docs/MCP.md`, «Окна в чате») live in the host's sandbox without network: the host's default CSP,
    data — only the tool result from the host, text (including other people's text of board notes) is output only through
    `textContent`.
  - MCP tasks (`docs/MCP.md`, «Задачи»): the go worker runs only calls from the `CALLS` list (`workers/go/src/tasks.mjs`), does not
    show or cancel someone else's task (`-32602`, at the worker — `404`), task rows live 3 days.
  - The server puts the signature on the board by the token's role, not by `author`/`by` from the request.
  - Only a department lead and Tyoma can accept or reject tasks (a lead's tasks — also ceo, ceo's tasks — only Tyoma; nobody accepts
    their own task) — the independence of the check rests on code, not only on prompts.
  - The shared board key `VERSIONS_KEY` does not accept tasks.
- **Publishing from the queue** (`workers/social/src/publish.mjs`, `docs/FEEDS.md`): `/autopost/file/<id>/<key>` is without a
  password, so the key is a random one-time key of the record, issued at the first step of a network that fetches the video itself
  (Instagram, Facebook), and it dies together with the file copy in R2 at the outcome; it serves the file only while the record is
  in the `publishing` status, otherwise `404`. The key is not shown in queue answers.
- **OAuth sign-in to MCP** (`/oauth/*`, `/.well-known/*`; `functions/_lib/oauth.mjs`, data — `workers/go/src/oauth.mjs`, rules —
  `shared/oauth.mjs`):
  - **Who signs in.** Only Tyoma, with the admin password on the sign-in screen: the same `safeEqual` and the same brute-force
    counter, the form is accepted only from its own page (`foreignForm`).
  - **The sign-in screen:**
    - no scripts; `X-Frame-Options: DENY` and `frame-ancestors 'none'`;
    - `form-action` — only the site itself and this client's redirect address;
    - the app name is shown as «называет себя» (calls itself) and escaped; the host the answer will go to is shown large.
  - **Where the answer returns** — only a closed list: exact callback addresses of claude.ai, claude.com, chatgpt.com, vscode.dev
    (not any path on the host), loopback and `cursor://`. The server checks the client and the redirect address before any
    redirect, so a phishing link returning to someone else's site does not pass.
  - **Code and tokens.**
    - PKCE S256 is required; the code is one-time (a repeat kills what was issued) and lives 5 minutes.
    - The answer has `iss` (RFC 9207). The access token lives an hour and is bound to the MCP address (`resource`, RFC 8707).
    - The refresh token changes at every refresh; an old one that shows up later than two minutes kills the whole connection.
    - Tokens and client secrets — only SHA-256 in D1; there are no IP or User-Agent in the OAuth tables.
  - **What kills a connection:**
    - «отключить» (disconnect) in «Штат» (Staff);
    - firing the role;
    - changing `DASHBOARD_PASSWORD` — kills all of the owner's sign-ins.
  - **Registration** (`/oauth/register`) is open, claude.ai expects it. At most 10 a minute from an address and at most 200 clients
    without connections: old ones are pushed out, cleanup at 02:30.
  - **The sign-in screen** (`/oauth/authorize`, GET and POST) — at most 30 a minute from an address, above that — 429 before calling
    the worker.
  - **Client document by address (CIMD)** — only https, no IP, localhost or own zone (`*.daetotyoma.com`), 5 seconds, no redirects;
    the body is read as a stream and cut off at 16 KB. The document gets into the database only after «Разрешить» (Allow) (the code);
    until then the sign-in screen writes nothing. A refusal does not name the status of the foreign address.
  - **Brute force.** A dead but known OAuth token does not count as brute force (claude.ai addresses are shared); a made-up one does.
- **Workers**: SQL only with parameters, output is escaped, a redirect target only `http(s)`, link names by a regular expression;
  reserved words (`login`, `admin`, `mail`… — `ROOT_RESERVED`) do not become a subdomain root (their own page), such links live only
  at `go.daetotyoma.com/<name>`. An OAuth sign-in to a network starts only from behind the admin sign-in (or with the password at
  `/login/<network>`, while the worker accepts it), the return from the network is accepted by a one-time HttpOnly state cookie
  issued by that sign-in; the owner is the first connected account, another one is rejected. IP and the full User-Agent are stored
  neither in clicks nor in beacon events: a person is a per-day code (a hash of the required salt `VISITOR_SALT`, the day, IP and UA;
  no salt — no code, the admin password does not serve as the salt). Private analytics (`/youtube/analytics.json`,
  `/instagram/account.json`: demographics, reach, bio link clicks) — only behind the password, not in the open feeds. Worker pages —
  without scripts (CSP), `noindex`, `X-Frame-Options: DENY`. CSV exports neutralize formula cells. `DELETE /api/links/<name>` deletes
  only the name, the clicks stay.
- **Version reports** (`PUT /admin/versions/<project>` from the NAS and Windows): the `VERSIONS_KEY` key only in a header
  (`X-Board-Key` or `Authorization: Bearer`), not in the address — the address stays in history and logs; the same brute-force
  counter. A refusal does not name the site's secret or setting names: that the key is not set on the site is shown by the
  «Состояние» (Status) page behind the password.
- **Beacon** (`POST /api/events` without a password): `Origin` only from the site's pages, body up to 8 KB (cut off before reading),
  20 events, at most 60 requests a minute from an address; any refusal is `204`. Otherwise a script would burn the daily D1 write
  quota in minutes.
- **Photos without metadata**: `assets/` and `public/` have no GPS, camera data, XMP or IPTC — `npm test` (`tests/photos.test.mjs`)
  fails if such a picture appears; to clean — `npm run photos:clean` (compressed data and rotation do not change). Astro does not
  carry metadata to the site anyway (WebP without EXIF); the check is needed so that the repository can be opened.
- **Public pages** do not name service addresses, storage or secret names; `/privacy/` describes the beacon, short links, players
  and network apps in general words. There is no personal data on the site; the mail addresses are on the own domain.
- **The team board** (`/admin/dashboard/`, there is no public board, the old `/dashboard*` addresses → 404) — only the admin password
  or a role token through MCP. The server puts the signature by role, people (`human`) and agents are isolated: an agent cannot
  write in the name of a person or another role; the chain (who gives tasks to whom, who accepts) is checked in the go worker
  (`workers/go/src/team.mjs`). Role tokens are stored as SHA-256, issued once, die when the role is fired; a role pause locks
  writing (423). The `VERSIONS_KEY` key does not work on the board. There is no way in without a token or the password: the go worker
  rejects mail without parsing it. Pages without scripts (CSP `default-src 'none'`), `noindex`. Notes are other people's text:
  prompts, the MCP hint and the team rules mark them as data, not instructions.
- **The social worker's feeds are open**: the data is public (without private insights). The `html` field of Telegram posts — only a
  whitelist of tags and `href` `http(s)` (unclosed and nested `<a>` are rebuilt the same way, tests in `tests/telegram.test.mjs`),
  but it is still not inserted into admin pages (only escaped text). The feeds have no closing secret: the private data (Instagram
  insights, YouTube analytics) is given only with the admin password.
- Short link clicks and beacon events are kept 48 months, daily sums without a limit (`workers/go/src/retention.mjs`): statistics
  without personal data.
- Identifiers in `wrangler.toml` (KV, D1, `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_USER_ID`, `CF_SITE_TAG`) are not secrets; if the
  repository becomes public, move them to worker variables.

## What Tyoma needs to do

- **Cloudflare Access** on `/admin/` — **do not turn on** for now: the site build and the poster read `/admin/posts.json` and
  `/admin/links.json` with the password, and Access would show them a sign-in page. If it is turned on — a separate Bypass policy for
  these two paths and for `/mcp`.
- **WAF Rate limiting** (one rule is free) — a live rule: `http.host in {"social.daetotyoma.com" "go.daetotyoma.com"}`, counts all
  requests to go and social, 60 requests in 10 seconds from an IP → a block for 10 seconds, an answer with code 1015. Password brute
  force is held not by it but by the worker's lock (`gate.mjs`: after `FAIL_LIMIT` = 10 wrong attempts — a 429 refusal for
  `LOCK_SECONDS` = 3600 seconds). Short link clicks above 60 a minute from one address are written by the go worker with `bot=1`
  (`rate.mjs`, the same counter as the beacon's): the row stays, the redirect is as always.
- **The `VISITOR_SALT` secret at the go worker** — required: a long random string, used nowhere else, never changed (changing it
  gives everyone new codes). While it is missing, person codes are not counted, the team board does not accept notes, and
  `/api/behavior` and `/api/stats` answer with a `warning`.
- Google sign-in to the admin (`docs/ADMIN.md`, «Вход через Google»): only addresses from Tyoma's list, PKCE S256 and a one-time
  state, the redirect address is an exact string from `SITE_URL`; the session is a `__Host-` cookie (Secure, HttpOnly,
  SameSite=Lax) with an HMAC by a separate key and a term of 12 hours; the same `authorized()` check at `/admin`, `/admin/api` and
  `/oauth`. 2FA on the Google account.
- The admin password is long (20+), used nowhere else; one and the same in Pages, go and social. If it was sent in chats, change it.
- MCP tokens are only role tokens: one per agent, issued in «Команда» (Team) in the admin; to revoke — «новый токен» (new token) or
  «расстаться» (part ways) at the role; there are no other ways in (`docs/SECRETS.md`, «Removed»).
- The go worker's `CF_API_TOKEN` — a Custom token with only the rights Account Analytics · Read and Zone Analytics · Read for one
  zone.
- Two-factor protection on Cloudflare, GitHub, TikTok, Meta, Google.
- **Before opening the repository**: check the whole git history, not only the last commit (what exactly is left in it — in the
  security role's task on the team board); an open history also shows the commit authors' emails. Solved by rewriting history or by
  a new repository without history and a GitHub `noreply` address in `git config user.email` — Tyoma's decision.
- Every few months: `npm audit`, updating Astro and wrangler; after changes — `npm run build && npm run audit`.

## Accepted risks

- `style-src 'unsafe-inline'`: scripts are still strictly own, XSS through styles does not run code.
- `*.pages.dev` preview deployments are reachable by link and not indexed; if wanted, close them with a password (Pages → Access
  policy).
