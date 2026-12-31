// Admin of daetotyoma.com/admin — five sections, 15 pages (map — functions/_lib/nav.mjs; Cloudflare Pages Functions next to the static site):
//   /admin/                      opens the first screen (302 to /admin/today/)
//   /admin/today/                Today: what waits for Tyoma, what broke, goals, what came out and will come out
//   /admin/team/                 Team: /board/ board (archive and requests are its views; /board/task/<№> — a task), /staff/ staff
//                                (/staff/<id>/ — a role), /spend/ usage (limits and stop, tokens, activity), /docs/ documents
//                                (static; /docs/start/ — what an agent gets, /docs/competitors/ — competitors), /commands/ commands
//                                (/commands/<name>/ — a command's form, /commands/access/ — rights matrix)
//   /admin/content/              Content: /video/ all sketches (build static; /video/<key>/ — a sketch, /video/posts/ — channel posts),
//                                /plan/ content plan (content_plan, content_plan_set), /queue/ publishing queue (autopost_* commands)
//   /admin/analytics/            Analytics: /growth/ growth and audience, /site/ site (/site/people/<code> — one person), /links/ links
//   /admin/settings/             Settings: /connections/ connections (/connections/sources/ — data chains), /status/ status:
//                                versions and log (/status/<project>/ — project history), /site-pages/ site pages
//   /admin/search/               admin search (the field in the header)
//   /admin/assets/               shared shell files: admin.css, admin.js, fonts *.woff2 (no password, cached)
//   POST /admin/dashboard…       writes to the board and staff (wake and form addresses); /admin/dashboard/N and /task/N.json|.txt|.md —
//                                a thread for machines; in the browser a task opens under the board
//   PUT /admin/versions/<project> with key VERSIONS_KEY — a deploy report; PUT /admin/versions/<project>/<kind> — a message to the inbox
//   /developers/                 Documentation: markdown from the repository by the RESOURCES list and the registry table (public, no password)
//   /admin/api/                  index of read commands with schemas; /admin/api/<command>?params — a command as JSON (agents without MCP, scripts)
// Former page addresses (/admin/overview/, /admin/feeds/…, /admin/system/…, /admin/publish/…, /admin/dashboard?view=…) answer
// with a redirect — nav.mjs, moved().
// Data come only through the command registry functions/_lib/commands.mjs (also the MCP tools, functions/mcp.js): the router
// turns a route into a command, renderers (_lib/*.mjs) draw the result. Everything is under one password DASHBOARD_PASSWORD (a Pages
// project secret) or Google sign-in from the ADMIN_GOOGLE_EMAILS list (/admin/auth/*, _lib/google-login.mjs); commands call the
// workers with the password. After 10 wrong passwords from one IP — 429 for an hour.
// Static build files under /admin/ (content/video/, team/docs/, *.json, *.csv) are served after the password through ASSETS.
import { touchAdmin } from "../_lib/presence.mjs";
import { keyMatches } from "../../shared/auth.mjs";
import { loginQuery } from "../../shared/connections.mjs";
import { LINK_DOMAIN } from "../../shared/site.mjs";
import { adminLocaleOf, inLocale, LANG_COOKIE, t } from "../../shared/phrases/admin.mjs";
import { PSEUDO, markContent } from "../../shared/pseudo.mjs";
import {
  gate,
  page,
  back,
  text,
  esc,
  when,
  workerFetch,
  workerProblem,
  workerTransport,
  call,
  socialUrl,
  GO_NAME,
  SOCIAL_NAME,
  STATIC_ADMIN_CSP,
  foreignForm,
  authorized,
  safeEqual,
  throttle,
} from "../_lib/html.mjs";
import { context, command, run, cached, clampDays, COMMANDS, RESOURCES, PROMPTS } from "../_lib/commands.mjs";
import { writeCookie, serverTiming } from "../_lib/cache.mjs";
import { todayPage, setAck } from "../_lib/today.mjs";
import { setMark, readAcks } from "../_lib/acks.mjs";
import { sketchPage, sketchAction } from "../_lib/video.mjs";
import { feedsPage } from "../_lib/feeds.mjs";
import { connectionsPage } from "../_lib/connections.mjs";
import { growthPage } from "../_lib/growth.mjs";
import { audiencePage } from "../_lib/audience.mjs";
import { block, bodyOf, staleNote } from "../_lib/components.mjs";
import { spendPage } from "../_lib/spend.mjs";
import { statusPage } from "../_lib/status.mjs";
import { sitePage, visitorPage, trafficCsv } from "../_lib/site.mjs";
import { linksList, linkDetail } from "../_lib/links.mjs";
import { boardAdmin } from "../_lib/board-http.mjs";
import { prefers } from "../_lib/board.mjs";
import { historyPage } from "../_lib/versions.mjs";
import { competitorsPage } from "../_lib/competitors-page.mjs";
import { sitePagesPage } from "../_lib/site-pages.mjs";
import { handleGoogleLogin } from "../_lib/google-login.mjs";
import { queuePage, publishAt, ownCaptions } from "../_lib/publish.mjs";
import { searchPage } from "../_lib/search.mjs";
import { noteVisit, noteHit, flushCommands, HIT_BYTES } from "../_lib/admin-usage.mjs";
import { HOME, href, moved, navName, MOVED_PERMANENT } from "../_lib/nav.mjs";
import { limitInput } from "../_lib/limit.mjs";
import { commandsGet, commandsPost } from "../_lib/commands-page.mjs";
import { planPage, planPost } from "../_lib/plan-page.mjs";
import { loadPlan, followersNow } from "../_lib/plan.mjs";
import { phrasesResponse } from "../_lib/client-phrases.mjs";

const STATIC =
  /^\/(content\/video|team\/docs|videos\.csv|videos\.json|data\.json|links\.json|posts\.json|audience\.json|docs\.json|docs-index\.json|docs\.js|more\.js|board\.js|files\.js|staff\.js|access\.js|autopost\.js|plan\.js|limit\.js|mention\.js|md\.js|subtitles\.json|subtitles)(\/.*)?$/;
/** Team views at their own addresses: path after /admin → board handler view (archive and requests are views of the board, ?view=). */
const TEAM_VIEWS = { "/team/board": "board", "/team/staff": "staff", "/team/commands/access": "access" };
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const asJson = (r) =>
  new Response(
    JSON.stringify(r.ok ? r.data : { error: r.error, code: r.code, params: r.params, data: r.data }, null, 1),
    {
      status: r.ok ? 200 : 502,
      headers: JSON_HEADERS,
    },
  );
const NAME = "([a-z0-9-]+(?:\\/[a-z0-9]+)?)"; // short link name: custom or folder/code
// Old section addresses → new ones (so bookmarks do not break)
const MOVED = [
  [/^\/videos$/, "/admin/content/video/"],
  [/^\/posts$/, "/admin/content/video/posts/"],
  [/^\/youtube(?:\.json)?$/, "/admin/analytics/growth/"],
  [/^\/traffic$/, "/admin/analytics/site/"],
  [/^\/traffic\.csv$/, "/admin/analytics/site.csv"],
  [/^\/traffic\.json$/, "/admin/api/traffic"],
  [/^\/behavior$/, "/admin/analytics/site/"],
  [/^\/behavior\.json$/, "/admin/api/behavior"],
  [/^\/behavior\/([a-f0-9]{8,16})$/, "/admin/analytics/site/people/$1"],
  [/^\/links$/, "/admin/analytics/links/"],
  [/^\/links\.csv$/, "/admin/analytics/links.csv"],
  [/^\/links\/(.+)$/, "/admin/analytics/links/$1"],
];
// Write forms: route → registry command, where to take the input and where to return
const FORMS = [
  {
    path: "/refresh",
    name: "refresh",
    back: href("settings.connections.sources"),
    backOf: (f) => (f?.get("from") === "connections" ? href("settings.connections") : ""),
    input: (f) => ({ platform: f?.get("platform") || "all" }),
  },
  {
    path: "/feeds/traffic-sync",
    name: "traffic_sync",
    back: href("settings.connections.sources"),
    input: (f) => ({ backfill: f?.get("backfill") === "1" }),
  },
  {
    path: "/analytics/links",
    name: "create_link",
    back: "/admin/analytics/links/",
    input: (f) => ({ url: f?.get("url"), slug: f?.get("slug"), note: f?.get("note") }),
  },
  { path: "/analytics/links/sync", name: "sync_links", back: "/admin/analytics/links/", input: () => ({}) },
  // time — «nearest slot», «today at 17:00» or a custom «ДД.ММ.ГГГГ ЧЧ:ММ» in Vienna time (publishAt); caption — shared and per network
  {
    path: "/autopost",
    name: "autopost_add",
    back: href("content.queue"),
    input: (f) => ({
      file_id: f?.get("file_id"),
      access_token: f?.get("access_token"),
      networks: f?.getAll("networks") || [],
      at: publishAt(f),
      caption: f?.get("caption"),
      captions: ownCaptions(f),
    }),
  },
  {
    path: "/publish/approve",
    name: "post_approve",
    back: href("content.queue"),
    input: (f) => ({
      id: f?.get("id"),
      verdict: f?.get("verdict"),
      rev: f?.get("rev") || undefined,
      reason: f?.get("reason") || undefined,
    }),
  },
  {
    path: "/publish/release",
    name: "post_release",
    back: href("content.queue"),
    input: (f) => ({ id: f?.get("id") }),
  },
  {
    path: "/autopost/cancel",
    name: "autopost_cancel",
    back: href("content.queue"),
    input: (f) => ({ id: f?.get("id") }),
  },
  {
    path: "/autopost/check",
    name: "autopost_check",
    back: `${href("settings.connections")}`,
    hash: "#drive",
    input: () => ({}),
  },
  {
    path: "/autopost/settings",
    name: "autopost_settings",
    back: `${href("settings.connections")}`,
    hash: "#drive",
    input: (f) => ({
      folder: f?.get("folder") || "",
      days: (f?.getAll("days") || []).map(Number),
      from: f?.get("from"),
      to: f?.get("to"),
      networks: f?.getAll("networks") || [],
      publish: f?.get("publish") === "1",
    }),
  },
  {
    path: "/pages",
    name: "site_page",
    back: href("settings.site-pages"),
    input: (f) => ({ path: f?.get("path"), show: f?.get("show") === "1" }),
  },
  { path: "/limit", name: "team_limit", back: href("team.spend"), hash: "#limit", input: limitInput },
  {
    path: "/analytics/site/sync",
    name: "traffic_sync",
    back: "/admin/analytics/site/",
    input: (f) => ({ backfill: f?.get("backfill") === "1" }),
  },
];

/** Wrapper: after the response, flush what the commands collected during the request into the counter (surfaces — admin-usage.mjs) without delaying the response. */
export async function onRequest(args) {
  // the language of the request (shared/phrases/admin.mjs): every page and phrase of this request is rendered in it
  const locale = adminLocaleOf(args.request, args.env);
  const env = locale === PSEUDO ? pseudoEnv(args.env) : args.env;
  const res = langCookie(
    args.request,
    locale,
    wrote(args.request, await inLocale(locale, () => handle({ ...args, env }))),
  );
  const flush = flushCommands(args.env, args.request);
  if (args.waitUntil) args.waitUntil(flush);
  else await flush;
  return res;
}
/** A pseudo-locale page (shared/pseudo.mjs) shows what came from data as content: the KV and the JSON of the build answer
 *  with each run of Cyrillic marked (the workers' answers are marked in call()). Only where ADMIN_PSEUDO=1 lets it in. */
function pseudoEnv(env) {
  const out = { ...env };
  const kv = env.ADMIN_KV;
  if (kv)
    out.ADMIN_KV = {
      ...kv,
      get: async (key, type) => markContent(await kv.get(key, type)),
      list: (o) => kv.list(o),
      put: (...a) => kv.put(...a),
      delete: (k) => kv.delete(k),
    };
  const assets = env.ASSETS;
  if (assets)
    out.ASSETS = {
      fetch: async (input, init) => {
        const res = await assets.fetch(input, init);
        if (!/json/.test(res.headers.get("content-type") || "")) return res;
        const data = await res.json().catch(() => undefined);
        return data === undefined
          ? res
          : new Response(JSON.stringify(markContent(data)), { status: res.status, headers: res.headers });
      },
    };
  return out;
}
/** ?lang= chose a language: the cookie keeps it for the next pages (and the scripts' own requests). */
function langCookie(request, locale, res) {
  if (new URL(request.url).searchParams.get("lang") !== locale) return res;
  const h = new Headers(res.headers);
  h.append("Set-Cookie", `${LANG_COOKIE}=${locale}; Path=/admin; Max-Age=31536000; SameSite=Lax; Secure; HttpOnly`);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
/** After one's own write (any POST and PUT except the click counter) — a cookie with the write time: command copies taken earlier are
 *  not considered fresh by pages (cache.mjs). Refusals (401, 403, 429) and key-authenticated machine responses get no cookie. */
function wrote(request, res) {
  if (request.method === "GET" || request.method === "HEAD" || [401, 403, 404, 405, 429].includes(res.status))
    return res;
  if (/\/admin\/(usage\/hit|versions\/)/.test(new URL(request.url).pathname)) return res;
  const h = new Headers(res.headers);
  h.append("Set-Cookie", writeCookie());
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

async function handle({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const sub = path.slice("/admin".length) || "/";
  // Version report from deploy scripts (NAS, Windows): PUT|POST /admin/versions/<project> with key VERSIONS_KEY,
  // the key only in a header (X-Board-Key or Bearer), before the shared password; the rest of «Versions» is under the password
  const report = sub.match(/^\/versions\/([a-z0-9][a-z0-9._-]{0,39})$/);
  if (report && (request.method === "PUT" || request.method === "POST"))
    return versionReport(request, env, url, report[1]);
  // Message to the inbox: PUT /admin/versions/<project>/<kind> — nas-update sends outbox files with key VERSIONS_KEY,
  // IFTTT applets with key IFTTT_KEY (IFTTT kinds only: mail, new video)
  const message = sub.match(/^\/versions\/([a-z0-9][a-z0-9._-]{0,39})\/([a-z0-9-]{1,32})$/);
  if (message && (request.method === "PUT" || request.method === "POST"))
    return inboxReport(request, env, message[1], message[2], waitUntil);
  // Shared shell files (/admin/assets/admin.css, admin.js, fonts): no password — the sign-in screen and the public /developers/ use
  // them; they hold no secrets. An address with a version (?v=) is cached long, without a version — for five minutes.
  if (sub.startsWith("/assets/")) return shellAsset(request, env, url, sub);
  // Phrases of the client scripts (/admin/phrases.<language>.js, client-phrases.mjs): before the password too, as the shell
  // files are, since the sign-in screen loads them; words of the interface only, no data
  const phrasesFile = sub.match(/^\/phrases\.([a-z]{2,3})\.js$/);
  if (phrasesFile && (request.method === "GET" || request.method === "HEAD"))
    return (
      phrasesResponse(phrasesFile[1], { pseudo: env.ADMIN_PSEUDO === "1", versioned: url.searchParams.has("v") }) ??
      text("not found", 404)
    );
  // Google sign-in and sign-out: before the password — requests arrive here not signed in yet
  const login = await handleGoogleLogin(request, env, sub);
  if (login) return login;
  // The site build reads the previous post feed with its own narrow key (BUILD_KEY, Bearer): this address, GET only.
  // A wrong key falls through to the common gate and is counted as a failed attempt.
  const buildRead = request.method === "GET" && sub === "/posts.json" && keyMatches(request, env.BUILD_KEY);
  const blocked = buildRead ? null : await gate(env, request);
  if (blocked) return blocked;
  // Button and link counter (admin-usage.mjs): the shell script reports what was on the page and what was pressed. Only from own pages;
  // the answer is empty and immediate — the write follows; the message does not affect «Tyoma in the admin» or the click log
  if (sub === "/usage/hit" && request.method === "POST") {
    if (foreignForm(request, url)) return new Response(null, { status: 403 });
    const raw = await request.text().catch(() => "");
    let body = null;
    try {
      body = raw.length <= HIT_BYTES ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    const job = noteHit(env, request, body);
    if (waitUntil) waitUntil(job);
    else await job;
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  if (waitUntil) waitUntil(noteVisit(env, request, path));
  else await noteVisit(env, request, path); // admin usage log (admin-usage.mjs)
  await touchAdmin(env, request); // «Tyoma in the admin»: the green dot at the admin role (functions/_lib/presence.mjs)
  // Team (/admin/dashboard*): under the password — Tyoma; agents do not need it, they have MCP by role token (VERSIONS_KEY does not work on the board)
  // A page without a number in the browser moved to /admin/team/… (moved); writes, threads and machine formats stay here.
  if (/^\/dashboard(\/|$)/.test(sub)) {
    const rest = sub.slice("/dashboard".length);
    if (!rest && request.method === "GET" && prefers(request, url) === "html")
      return movedTo(moved("/dashboard", url.searchParams));
    // a task in the browser lives under the board (/admin/team/board/task/<№>); machine formats (.json, .txt, .md) and writes — here
    if (request.method === "GET" && /^\/task\/\d{1,9}$/.test(rest) && prefers(request, url) === "html")
      return movedTo(moved(sub, url.searchParams));
    return boardAdmin(request, env, url, rest);
  }
  // Team views at their own addresses: /admin/team/board|staff/ and /admin/team/commands/access/ — the same board handler
  if (request.method === "GET" && TEAM_VIEWS[sub]) return boardAdmin(request, env, url, "", { view: TEAM_VIEWS[sub] });
  // A task is under the board: /admin/team/board/task/<№> (a thread, the same handler; writes go to /admin/dashboard/<id>/…)
  const taskPage = request.method === "GET" && sub.match(/^\/team\/board\/task\/(\d{1,9})$/);
  if (taskPage) return boardAdmin(request, env, url, `/task/${taskPage[1]}`);
  // A role card is its own page: /admin/team/staff/<role id>/ (role.mjs); writes still go to /admin/dashboard/team/<id>/…
  const rolePage = request.method === "GET" && sub.match(/^\/team\/staff\/([a-z][a-z0-9_-]{1,31})$/);
  if (rolePage) return boardAdmin(request, env, url, "", { view: "role", role: rolePage[1] });
  const ctx = context(env, request);
  const { social } = ctx;

  // The sketch page /admin/content/video/<id>/ is live (a function); the library /admin/content/video/ and channel posts …/posts/ are static below
  const sketch = sub.match(/^\/content\/video\/(?!posts$)([A-Za-z0-9_-]{3,40})(?:\/(merge|split|unmerge))?$/);
  const msg = url.searchParams.get("msg") || "";
  // «Competitors» is a page of the «Documents» section (a function, not build static)
  if (sub === "/team/docs/competitors" && request.method === "GET") {
    const r = await run("competitors", ctx);
    return competitorsPage({ d: r.ok ? r.data : null, msg, error: r.ok ? "" : r.error });
  }
  if (sketch && !sketch[2] && request.method === "GET") return sketchPage({ id: sketch[1], ctx, run, url });
  // Build static under /admin/ — after the password (the sketch page and its actions are not static)
  if (STATIC.test(sub) && !sketch) {
    const res = await env.ASSETS.fetch(request);
    const h = new Headers(res.headers);
    h.set("Cache-Control", "no-store");
    h.set("X-Robots-Tag", "noindex, nofollow");
    // Pages serves static .json/.csv without a charset, and a phone shows Cyrillic as mojibake — say it explicitly
    if (/\.json$/.test(sub)) h.set("Content-Type", "application/json; charset=utf-8");
    if (/\.vtt$/.test(sub)) h.set("Content-Type", "text/vtt; charset=utf-8"); // video subtitles (data/subtitles/)
    if (/\.srt$/.test(sub)) h.set("Content-Type", "text/plain; charset=utf-8");
    if (/\.csv$/.test(sub)) h.set("Content-Type", "text/csv; charset=utf-8");
    if (/text\/html/.test(res.headers.get("content-type") || "")) h.set("Content-Security-Policy", STATIC_ADMIN_CSP); // admin pages, not site pages
    return new Response(res.body, { status: res.status, headers: h });
  }

  if (request.method === "POST") {
    // Forms only from own pages: a foreign site cannot press «Refresh» or delete a link with the password cached by the browser
    // (foreignForm: Sec-Fetch-Site, Origin as a fallback). The refusal says in words where to go, not a bare «origin»
    const foreign = foreignForm(request, url);
    if (foreign) return text(t("router.pressRefused", { why: foreign, origin: url.origin }), 403);
    const form = await request.formData().catch(() => null);
    // Merge from the sketch page: merge with…, split, remove the decision (command video_merge; video.mjs)
    if (sketch?.[2])
      return back(
        `${href("content.video")}${sketch[1]}/`,
        await sketchAction({ id: sketch[1], what: sketch[2], form, ctx, run }),
      );
    // Today: acknowledge an alert for a day or bring it back (a kind mark in the site KV, today.mjs)
    if (sub === "/today/ack" || sub === "/today/unack")
      return back(href("today"), await setAck(env, form?.get("key"), sub === "/today/ack"));
    // close: a Today alert or a queue error goes away while the cause is the same; return removes the mark (acks.mjs)
    if (sub === "/today/close")
      return back(href("today"), await setMark(env, form?.get("key"), "close", { sig: form?.get("sig") || "" }));
    if (sub === "/content/queue/close" || sub === "/content/queue/reopen")
      return back(
        `${href("content.queue")}#list`,
        await setMark(env, form?.get("key"), sub.endsWith("/close") ? "close" : "open", {
          sig: form?.get("sig") || "",
        }),
      );
    // Commands: a form from the schema of any registry command (commands-page.mjs); irreversible ones ask for confirmation and a reason
    const cmd = sub.match(/^\/team\/commands\/([a-z0-9_]+)$/);
    if (cmd) return commandsPost({ ctx, form, name: cmd[1] });
    // Content plan: save the sheet, start a new one, archive and restore (plan-page.mjs → command content_plan_set)
    const plan = sub.match(/^\/content\/plan\/(save|new|archive)$/);
    if (plan) return planPost({ ctx, run, form, action: plan[1], json: url.searchParams.get("json") === "1" });
    const f = FORMS.find((x) => x.path === sub);
    if (f) {
      const r = await run(f.name, ctx, f.input(form));
      if (f.name === "team_limit") {
        const q = new URLSearchParams(
          r.ok
            ? {
                saved: when(Date.now(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
              }
            : { error: r.error || t("router.notSaved") },
        );
        return new Response(null, {
          status: 303,
          headers: { Location: `${f.back}?${q}${f.hash || ""}`, "Cache-Control": "no-store" },
        });
      }
      return redirectTo(
        `${f.backOf?.(form) || f.back}?msg=${encodeURIComponent(r.ok ? r.summary : r.error)}${f.hash || ""}`,
      );
    }
    const del = sub.match(new RegExp(`^/analytics/links/${NAME}/delete$`));
    if (del) {
      const r = await run("delete_link", ctx, { name: del[1] });
      return back("/admin/analytics/links/", r.ok ? r.summary : t("router.notDeleted", { error: r.error }));
    }
    return text("not found", 404);
  }

  for (const [re, to] of MOVED)
    if (re.test(sub))
      return new Response(null, {
        status: 301,
        headers: { Location: sub.replace(re, to) + url.search, "Cache-Control": "no-store" },
      });
  // Moved pages: former address → new one, the query is kept; only GET reaches here
  const to = moved(sub, url.searchParams);
  if (to) return movedTo(to);

  const days = clampDays(url.searchParams.get("days"));
  // Index for agents without MCP: all read commands with input schemas, resources and prompts — in one request
  if (sub === "/api") {
    const list = COMMANDS.filter((c) => c.scope === "read").map((c) => ({
      name: c.name,
      title: c.title,
      description: c.description,
      input: c.input,
      url: `${url.origin}/admin/api/${c.name}`,
    }));
    return new Response(
      JSON.stringify(
        {
          about:
            "Команды чтения админки daetotyoma.com: GET /admin/api/<команда>?параметр=значение под паролем админки. Те же команды — инструменты MCP на /mcp (токен), запись только там и в формах админки.",
          commands: list,
          resources: RESOURCES.map(({ uri, title, description }) => ({ uri, title, description })),
          prompts: PROMPTS.map(({ name, title, description }) => ({ name, title, description })),
          mcp: `${url.origin}/mcp`,
          docs: `${url.origin}/developers/`,
        },
        null,
        1,
      ),
      { headers: JSON_HEADERS },
    );
  }
  // Any read command as JSON: /admin/api/<command>?param=value
  const api = sub.match(/^\/api\/([a-z_]+)$/);
  if (api) {
    const c = command(api[1]);
    if (!c || c.scope !== "read")
      return new Response(JSON.stringify({ error: "нет такой команды чтения" }), {
        status: 404,
        headers: JSON_HEADERS,
      });
    return asJson(await run(c.name, ctx, Object.fromEntries(url.searchParams)));
  }
  // Admin entry is the first screen of the section map (nav.mjs, HOME); the logo leads there too
  if (sub === "/")
    return new Response(null, {
      status: 302,
      headers: { Location: `${HOME}${url.search}`, "Cache-Control": "no-store" },
    });
  const cmds = sub.match(/^\/team\/commands(?:\/([a-z0-9_]+))?$/);
  if (cmds) return commandsGet({ ctx, url, name: cmds[1] || "" });
  if (sub === "/search") return searchPage({ q: url.searchParams.get("q"), ctx, run, commands: COMMANDS });
  if (sub === "/content/plan") {
    // the plan lives in KV; if it was not read, the page says so instead of showing an empty plan (it would be saved over the real one)
    let plan = null,
      error = "";
    if (!env.ADMIN_KV) error = t("router.planNoStorage");
    else
      try {
        plan = await loadPlan(env);
      } catch (e) {
        error = t("router.planUnreadable", { error: e.message });
      }
    return planPage({
      plan,
      error,
      sheetId: url.searchParams.get("sheet") || "",
      followers: plan ? await followersNow(ctx) : null,
      msg,
    });
  }
  if (sub === "/content/queue") {
    // five sources in parallel, each with its own outcome and timeout: if one did not answer, the page says what is missing.
    // Answers live half a minute to a minute (cache.mjs): the page does not call the workers on every open; one's own write drops the copies
    const started = Date.now(),
      fresh = url.searchParams.get("fresh") === "1";
    const soft = (name, ttl) =>
      Promise.race([
        cached(name, ctx, {}, { ttl, fresh }),
        new Promise((res) => setTimeout(() => res({ ok: false, error: t("router.tooSlow") }), 9_000)),
      ]);
    const [q, dr, ac, te, cn, acks] = await Promise.all([
      soft("autopost_queue", 30),
      soft("post_drafts", 30),
      soft("autocomment", 30),
      soft("tgedit", 60),
      soft("connections", 60),
      readAcks(env),
    ]);
    const sources = [
      [q, t("router.srcQueue")],
      [dr, t("router.srcDrafts")],
      [ac, t("router.srcAutocomment")],
      [te, t("router.srcEdits")],
      [cn, t("router.srcConnections")],
    ];
    const errors = sources.filter(([r]) => !r.ok).map(([r, name]) => `${name}: ${r.error}`);
    const stale = sources
      .filter(([r]) => r.cache?.from === "stale")
      .map(([r, name]) => ({ name, at: r.cache.at, error: r.cache.error }));
    return queuePage({
      acks,
      q: q.ok ? q.data : null,
      drafts: dr.ok ? dr.data : null,
      autocomment: ac.ok ? ac.data : null,
      tgedit: te.ok ? te.data : null,
      connections: cn.ok ? cn.data : null,
      errors,
      stale,
      status: url.searchParams.get("status") || "",
      week: url.searchParams.get("week") || "",
      msg,
      timing: serverTiming(ctx, started),
    });
  }
  if (sub === "/today") return todayPage({ ctx, run, url, env });
  if (sub === "/team/spend") return spendPage({ ctx, cached, url, request });
  if (sub === "/settings/status") return statusPage({ ctx, cached, url });
  // Network sign-in: one address for all screens (shared/connections.mjs). With a binding to the social worker the site takes the start
  // of sign-in from it and sends the browser to the network; without the binding — to the worker's sign-in, where it asks for the password.
  const netLogin = request.method === "GET" && sub.match(/^\/settings\/connections\/login\/([a-z]{2,20})$/);
  if (netLogin) return networkLogin(env, netLogin[1], url);
  if (sub === "/settings/connections") {
    // networks and the publishing queue (publish rights, pickup from Drive) — as short copies; a source did not answer — the last good copy
    const fresh = url.searchParams.get("fresh") === "1";
    const [c, q] = await Promise.all([
      cached("connections", ctx, {}, { ttl: 60, fresh }),
      cached("autopost_queue", ctx, {}, { ttl: 30, fresh }),
    ]);
    const stale = [
      [c, t("router.srcConnections")],
      [q, t("router.srcPublishQueue")],
    ]
      .filter(([r]) => r.cache?.from === "stale")
      .map(([r, name]) => ({ name, at: r.cache.at, error: r.cache.error }));
    return connectionsPage({
      c: c.ok ? c.data : null,
      q: q.ok ? q.data : null,
      msg,
      error: c.ok ? "" : c.error,
      stale,
      status: c.ok ? 200 : 503,
    });
  }
  if (sub === "/settings/connections/sources") {
    const r = await run("feeds", ctx);
    return feedsPage({ f: r.ok ? r.data : null, msg, socialUrl: social, error: r.ok ? "" : r.error });
  }
  if (sub === "/settings/site-pages") {
    const r = await run("site_pages", ctx);
    return sitePagesPage({ p: r.ok ? r.data : null, msg, error: r.ok ? "" : r.error });
  }
  const hist = sub.match(/^\/settings\/status\/([a-z0-9][a-z0-9._-]{0,39})$/);
  if (hist) {
    const [r, data] = await Promise.all([
      run("version_history", ctx, { project: hist[1], limit: 50 }),
      ctx.assets("/admin/data.json"),
    ]);
    return historyPage({
      h: r.ok ? r.data : null,
      project: hist[1],
      projects: data?.projects || [],
      msg,
      error: r.ok ? "" : r.error,
    });
  }
  if (sub === "/analytics/growth") {
    // Growth and audience are one page: how many and who they are; audience is the second block, collapsed
    const window = Math.min(Math.max(Number(url.searchParams.get("days")) || 90, 1), 730);
    const [r, a] = await Promise.all([run("growth", ctx, { days: window }), cached("audience", ctx, {}, { ttl: 300 })]);
    const audience = block(
      "audience",
      t("router.audienceBlock"),
      audiencePage({ a: a.ok ? a.data : null, error: a.ok ? "" : a.error, wrap: bodyOf }),
      { open: false },
    );
    return growthPage({
      g: r.ok ? r.data : null,
      days: window,
      msg,
      error: r.ok ? "" : r.error,
      wrap: (title, body, opts) =>
        page(
          title,
          `${body}${staleNote(a.cache?.from === "stale" ? [{ name: t("router.srcAudience"), at: a.cache.at, error: a.cache.error }] : [])}${audience.html}`,
          opts,
        ),
    });
  }
  if (sub === "/analytics/site") {
    const r = await run("site", ctx, { days });
    const names = new Map(); // video titles for the «Videos on the site» block — from the build
    if (r.ok && r.data?.behavior?.videos?.length) {
      const vj = await ctx.assets("/admin/videos.json");
      for (const row of vj?.videos || [])
        for (const [platform, b] of Object.entries(row.by || {}))
          if (b?.id) names.set(`${platform}:${b.id}`, row.title);
    }
    return sitePage({ s: r.ok ? r.data : null, days, msg, error: r.ok ? "" : r.error, names });
  }
  if (sub === "/analytics/site.csv") {
    const r = await run("traffic", ctx, { days: 3660 });
    if (!r.ok) return text(t("router.archiveFailed", { error: r.error }), 502);
    return new Response(trafficCsv(r.data), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="traffic.csv"',
        "Cache-Control": "no-store",
      },
    });
  }
  const who = sub.match(/^\/analytics\/site\/people\/([a-f0-9]{8,16})$/);
  if (who) {
    const r = await run("visitor", ctx, { code: who[1] });
    if (!r.ok)
      return page(
        navName("analytics.site"),
        `<h1>${t("router.noPerson")}</h1><p class="muted">${esc(r.error)}</p><p><a href="/admin/analytics/site/">${t("router.toSite")}</a></p>`,
        { current: "/admin/analytics/site/", status: 404 },
      );
    return visitorPage({ v: r.data });
  }
  if (sub === "/analytics/links") {
    const [r, st] = await Promise.all([run("links", ctx), run("links_stats", ctx, { days })]);
    // The «Shorten link» form is always visible, even when the worker did not answer: then an explanation below it
    return linksList({
      rows: r.ok ? r.data.links : null,
      stats: st.ok ? st.data : null,
      days,
      q: url.searchParams.get("q") || "",
      pageNo: Number(url.searchParams.get("page")) || 1,
      msg,
      error: r.ok ? "" : r.error,
      newUrl: url.searchParams.get("url") || "",
      all: url.searchParams.get("all") === "1",
    });
  }
  if (sub === "/analytics/links.csv") return proxy(env, `${ctx.go}/api/export.csv`, "clicks.csv");
  const csv = sub.match(new RegExp(`^/analytics/links/${NAME}\\.csv$`));
  if (csv) return proxy(env, `${ctx.go}/api/links/${csv[1]}/clicks.csv`, `clicks-${csv[1]}.csv`);
  const one = sub.match(new RegExp(`^/analytics/links/${NAME}$`));
  if (one) {
    const r = await run("link", ctx, { name: one[1] });
    if (!r.ok)
      return page(
        navName("analytics.links"),
        `<h1>${t("router.noLink")}</h1><p class="muted">${esc(r.error)}</p><p><a href="/admin/analytics/links/">${t("router.allLinks")}</a></p>`,
        { current: "/admin/analytics/links/", status: 404 },
      );
    return linkDetail({ d: r.data });
  }
  return page(
    t("router.noSection"),
    `<h1>${t("router.noSection")}</h1><p><a href="/admin/">${t("router.toAdmin")}</a></p>`,
    {
      status: 404,
    },
  );
}

/** Return after a form to the address with the block anchor of the combined page. */
const redirectTo = (to) => new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
/** Redirect from an old page address: temporary until the move is accepted (MOVED_PERMANENT in nav.mjs). */
const movedTo = (to) =>
  new Response(null, { status: MOVED_PERMANENT ? 301 : 302, headers: { Location: to, "Cache-Control": "no-store" } });

/** A shared shell file from the build: only styles, scripts and fonts from public/admin/assets/, cached (a version in the address — forever). */
const ASSET_TYPES = { css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", woff2: "font/woff2" };
async function shellAsset(request, env, url, sub) {
  if (!/^\/assets\/[a-z0-9-]+\.(css|js|woff2)$/.test(sub) || !["GET", "HEAD"].includes(request.method))
    return text("not found", 404);
  const res = await env.ASSETS.fetch(
    new Request(`${url.origin}/admin${sub}`, { method: request.method, headers: request.headers }),
  );
  if (!res.ok && res.status !== 304) return text("not found", 404);
  const h = new Headers(res.headers);
  h.set("Cache-Control", url.searchParams.get("v") ? "public, max-age=31536000, immutable" : "public, max-age=300");
  h.set("Content-Type", ASSET_TYPES[sub.split(".").pop()]);
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Robots-Tag", "noindex, nofollow");
  return new Response(res.body, { status: res.status, headers: h });
}

/** Streaming CSV export from the go worker (not a command: a big file is passed through as is, without parsing). */
async function proxy(env, url, filename) {
  const res = await workerFetch(env, url, { signal: AbortSignal.timeout(25_000) }).catch(() => null);
  if (!res || !res.ok)
    return text(t("router.exportFailed", { why: workerProblem({ status: res?.status || 0 }, GO_NAME) }), 502);
  return new Response(res.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

// ---------- version report by key: PUT|POST /admin/versions/<project> ----------
// The key only in a header: an address with the key stays in the browser history and proxy logs.
const reportKey = (request) =>
  request.headers.get("x-board-key") ||
  (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ||
  "";
/** Sign-in keys and the sender each one names in the inbox: machines (NAS, Windows) or IFTTT applets. */
const reportKeys = (env) => ({ VERSIONS_KEY: [env.VERSIONS_KEY, "machine"], IFTTT_KEY: [env.IFTTT_KEY, "ifttt"] });
/** Pass by a key from names or the admin password: { blocked } — a refusal response, else { isAdmin, sender } (password counts as machine). */
async function reportAccess(request, env, names = ["VERSIONS_KEY"]) {
  const key = reportKey(request),
    keys = reportKeys(env);
  const sender = key
    ? (names.map((name) => keys[name]).find(([value]) => value && safeEqual(key, value))?.[1] ?? null)
    : null;
  const isAdmin = await authorized(env, request);
  // The refusal names the reason but not secret names or site settings: anyone sees it. Whether the key is set on the site is shown
  // by the admin «Versions» page (keyNote); the brute-force counter (10 per IP — an hour) stays.
  const why = key ? t("router.reportKeyRejected") : t("router.reportKeyMissing");
  const deny = () => text(why, 401, { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' });
  return {
    blocked: await throttle(
      env,
      request,
      () => isAdmin || !!sender,
      deny,
      () => !!(request.headers.get("authorization") || key),
    ),
    isAdmin,
    sender: sender || "machine",
  };
}

async function versionReport(request, env, url, project) {
  const { blocked, isAdmin } = await reportAccess(request, env);
  if (blocked) return blocked;
  let body = {};
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("json")) body = (await request.json().catch(() => null)) || {};
  else {
    const f = await request.formData().catch(() => null);
    if (f) body = Object.fromEntries(f.entries());
  }
  if (body && typeof body === "object" && !Array.isArray(body) && typeof body.details === "string") {
    try {
      body.details = JSON.parse(body.details);
    } catch {
      /* the line stays a line */
    }
  }
  const ctx = context(env, request, { actor: isAdmin ? "admin" : "key" });
  const r = await run("version_report", ctx, { ...body, project });
  return new Response(JSON.stringify(r.ok ? { ok: true, ...r.data } : { ok: false, error: r.error }, null, 1), {
    status: r.ok ? 201 : r.error?.includes("project:") || r.error?.includes("event:") ? 400 : 502,
    headers: JSON_HEADERS,
  });
}

// Body is JSON { host, sent_at, body }; the worker's answer (201, 400, 413, 422, 429) goes to the sender as is: nas-update and IFTTT
// write it to their log. A new video for which the worker allowed a rebuild (refresh) syncs its network in the background:
// IFTTT waits seconds for an answer, the sync runs up to 90 s.
async function inboxReport(request, env, project, kind, waitUntil) {
  const { blocked, isAdmin, sender } = await reportAccess(request, env, ["VERSIONS_KEY", "IFTTT_KEY"]);
  if (blocked) return blocked;
  const input = await request.json().catch(() => null);
  const ctx = context(env, request, { actor: isAdmin ? "admin" : sender === "ifttt" ? "ifttt" : "key" });
  const r = await run("inbox_report", ctx, {
    ...(input && typeof input === "object" && !Array.isArray(input) ? input : {}),
    project,
    kind,
  });
  const m = r.ok ? r.data.message : null;
  if (m?.refresh && waitUntil) waitUntil(run("refresh", ctx, { platform: m.network }));
  return new Response(JSON.stringify(r.ok ? { ok: true, ...r.data } : { ok: false, error: r.error }, null, 1), {
    status: r.ok ? 201 : r.data?.code || 502,
    headers: JSON_HEADERS,
  });
}

/**
 * The login of a network, started from the admin. Over the service binding the worker social returns where to send the
 * browser and the one-time state; the site puts the state into a cookie the worker's callback address will receive
 * (Domain — the site's domain, Path=/callback) and redirects to the network. Without the binding — to the worker's own
 * login address, which asks for the password as before.
 */
async function networkLogin(env, network, url) {
  const query = loginQuery(url.searchParams);
  const social = socialUrl(env);
  if (workerTransport(env, social) !== "binding")
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${social}/login/${network}${query}${query ? "&" : "?"}from=admin`,
        "Cache-Control": "no-store",
      },
    });
  const r = await call(env, `${social}/login/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ network, query }),
  });
  if (!r.ok || !r.data?.location || !/^[A-Za-z0-9.]{8,80}$/.test(String(r.data.state || "")))
    return back(
      href("settings.connections"),
      t("router.loginNotStarted", { why: r.data?.error || workerProblem(r, SOCIAL_NAME) }),
    );
  return new Response(null, {
    status: 302,
    headers: {
      Location: r.data.location,
      "Set-Cookie": `social_state=${r.data.state}; Domain=${LINK_DOMAIN}; Path=/callback; Max-Age=${Number(r.data.max_age) || 600}; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
}
