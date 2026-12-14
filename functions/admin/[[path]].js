// Админка daetotyoma.com/admin — пять разделов, 15 страниц (карта — functions/_lib/nav.mjs; Cloudflare Pages Functions вместе со статическим сайтом):
//   /admin/                      открывает первый экран (302 на /admin/today/)
//   /admin/today/                Сегодня: что ждёт Тёму, что сломалось, цели, что вышло и выйдет
//   /admin/team/                 Команда: /board/ доска (архив и заявки — её виды; /board/task/<№> — задача), /staff/ штат
//                                (/staff/<id>/ — роль), /spend/ расход (лимиты и стоп, токены, активность), /docs/ документы
//                                (статика; /docs/start/ — что получает агент, /docs/competitors/ — конкуренты), /commands/ команды
//                                (/commands/<имя>/ — форма команды, /commands/access/ — матрица прав)
//   /admin/content/              Контент: /video/ все скетчи (статика сборки; /video/<ключ>/ — скетч, /video/posts/ — посты канала),
//                                /plan/ контент-план (content_plan, content_plan_set), /queue/ очередь публикаций (команды autopost_*)
//   /admin/analytics/            Аналитика: /growth/ рост и аудитория, /site/ сайт (/site/people/<код> — один человек), /links/ ссылки
//   /admin/settings/             Настройки: /connections/ подключения (/connections/sources/ — цепочки данных), /status/ состояние:
//                                версии и журнал (/status/<проект>/ — история проекта), /site-pages/ страницы сайта
//   /admin/search/               поиск по админке (поле в шапке)
//   /admin/assets/               общие файлы оболочки: admin.css, admin.js, шрифты *.woff2 (без пароля, с кэшем)
//   POST /admin/dashboard…       запись на доску и в штат (адреса будильника и форм); /admin/dashboard/N и /task/N.json|.txt|.md —
//                                тред для машин; в браузере задача открывается под доской
//   PUT /admin/versions/<project> с ключом VERSIONS_KEY — отчёт деплоя; PUT /admin/versions/<project>/<вид> — сообщение во входящие
//   /developers/                 Документация: markdown из репозитория по списку RESOURCES и таблица реестра (публично, без пароля)
//   /admin/api/                  оглавление команд чтения со схемами; /admin/api/<команда>?параметры — команда как JSON (агенты без MCP, скрипты)
// Прежние адреса страниц (/admin/overview/, /admin/feeds/…, /admin/system/…, /admin/publish/…, /admin/dashboard?view=…) отвечают
// редиректом — nav.mjs, moved().
// Данные берутся только через реестр команд functions/_lib/commands.mjs (он же — инструменты MCP, functions/mcp.js): роутер
// превращает маршрут в команду, отрисовщики (_lib/*.mjs) рисуют результат. Всё под одним паролем DASHBOARD_PASSWORD (секрет
// проекта Pages) или вход через Google из списка ADMIN_GOOGLE_EMAILS (/admin/auth/*, _lib/google-login.mjs); паролем команды ходят в воркеры. После 10 неверных паролей с одного IP — 429 на час.
// Статические файлы сборки под /admin/ (content/video/, team/docs/, *.json, *.csv) отдаются после пароля через ASSETS.
import { touchAdmin } from "../_lib/presence.mjs";
import { keyMatches } from "../../shared/auth.mjs";
import { loginQuery } from "../../shared/connections.mjs";
import { LINK_DOMAIN } from "../../shared/site.mjs";
import { adminLocaleOf, inLocale, LANG_COOKIE } from "../../shared/phrases/admin.mjs";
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
import { HOME, href, moved, MOVED_PERMANENT } from "../_lib/nav.mjs";
import { limitInput } from "../_lib/limit.mjs";
import { commandsGet, commandsPost } from "../_lib/commands-page.mjs";
import { planPage, planPost } from "../_lib/plan-page.mjs";
import { loadPlan, followersNow } from "../_lib/plan.mjs";
import { phrasesResponse } from "../_lib/client-phrases.mjs";

const STATIC =
  /^\/(content\/video|team\/docs|videos\.csv|videos\.json|data\.json|links\.json|posts\.json|audience\.json|docs\.json|docs-index\.json|docs\.js|more\.js|board\.js|staff\.js|access\.js|autopost\.js|plan\.js|limit\.js|mention\.js|md\.js|subtitles\.json|subtitles)(\/.*)?$/;
/** Виды «Команды» на своих адресах: путь после /admin → вид обработчика доски (архив и заявки — виды самой доски, ?view=). */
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
const NAME = "([a-z0-9-]+(?:\\/[a-z0-9]+)?)"; // имя короткой ссылки: своё или папка/код
// Старые адреса разделов → новые (чтобы закладки не ломались)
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
// Формы записи: маршрут → команда реестра, откуда брать вход и куда вернуться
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
  // время — «ближайший слот», «сегодня в 17:00» или своё «ДД.ММ.ГГГГ ЧЧ:ММ» по Вене (publishAt); подпись — общая и своя для сети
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

/** Обёртка: после ответа сбросить в счётчик то, что команды набрали за запрос (поверхности — admin-usage.mjs), не задерживая ответ. */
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
/** После своей записи (любой POST и PUT, кроме счётчика нажатий) — cookie со временем записи: копии команд, снятые раньше, страницы
 *  свежими не считают (cache.mjs). Отказы (401, 403, 429) и ответы машинам по ключу cookie не получают. */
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
  // Отчёт о версии от скриптов деплоя (NAS, Windows): PUT|POST /admin/versions/<project> с ключом VERSIONS_KEY,
  // ключ только в заголовке (X-Board-Key или Bearer), до общего пароля; остальное в «Версиях» — под паролем
  const report = sub.match(/^\/versions\/([a-z0-9][a-z0-9._-]{0,39})$/);
  if (report && (request.method === "PUT" || request.method === "POST"))
    return versionReport(request, env, url, report[1]);
  // Сообщение во входящие (№170, №184): PUT /admin/versions/<project>/<вид> — nas-update шлёт файлы outbox ключом VERSIONS_KEY,
  // апплеты IFTTT — ключом IFTTT_KEY (только виды IFTTT: письмо, новый ролик)
  const message = sub.match(/^\/versions\/([a-z0-9][a-z0-9._-]{0,39})\/([a-z0-9-]{1,32})$/);
  if (message && (request.method === "PUT" || request.method === "POST"))
    return inboxReport(request, env, message[1], message[2], waitUntil);
  // Общие файлы оболочки (/admin/assets/admin.css, admin.js, шрифты): без пароля — их подключают экран входа и публичная /developers/;
  // секретов в них нет. Адрес с версией (?v=) кэшируется надолго, без версии — на пять минут.
  if (sub.startsWith("/assets/")) return shellAsset(request, env, url, sub);
  // Phrases of the client scripts (/admin/phrases.<language>.js, client-phrases.mjs): before the password too, as the shell
  // files are, since the sign-in screen loads them; words of the interface only, no data
  const phrasesFile = sub.match(/^\/phrases\.([a-z]{2,3})\.js$/);
  if (phrasesFile && (request.method === "GET" || request.method === "HEAD"))
    return (
      phrasesResponse(phrasesFile[1], { pseudo: env.ADMIN_PSEUDO === "1", versioned: url.searchParams.has("v") }) ??
      text("not found", 404)
    );
  // Вход через Google и выход (№332): до пароля — сюда приходят ещё без входа
  const login = await handleGoogleLogin(request, env, sub);
  if (login) return login;
  // The site build reads the previous post feed with its own narrow key (BUILD_KEY, Bearer): this address, GET only.
  // A wrong key falls through to the common gate and is counted as a failed attempt.
  const buildRead = request.method === "GET" && sub === "/posts.json" && keyMatches(request, env.BUILD_KEY);
  const blocked = buildRead ? null : await gate(env, request);
  if (blocked) return blocked;
  // Счётчик кнопок и ссылок (admin-usage.mjs): скрипт оболочки сообщает, что было на странице и что нажали. Только со своих страниц;
  // ответ пустой и сразу — запись идёт следом, на «Тёма в админке» и журнал переходов сообщение не влияет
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
  else await noteVisit(env, request, path); // журнал использования админки (admin-usage.mjs)
  await touchAdmin(env, request); // «Тёма в админке»: зелёная точка у роли admin (functions/_lib/presence.mjs)
  // Команда (/admin/dashboard*): под паролем — Тёма; агентам сюда не нужно, у них MCP по токену роли (ключ VERSIONS_KEY на доску не действует)
  // Страница без номера в браузере переехала в /admin/team/… (moved); записи, треды и форматы для машин остаются здесь.
  if (/^\/dashboard(\/|$)/.test(sub)) {
    const rest = sub.slice("/dashboard".length);
    if (!rest && request.method === "GET" && prefers(request, url) === "html")
      return movedTo(moved("/dashboard", url.searchParams));
    // задача в браузере живёт под доской (/admin/team/board/task/<№>); форматы для машин (.json, .txt, .md) и записи — здесь
    if (request.method === "GET" && /^\/task\/\d{1,9}$/.test(rest) && prefers(request, url) === "html")
      return movedTo(moved(sub, url.searchParams));
    return boardAdmin(request, env, url, rest);
  }
  // Виды «Команды» на своих адресах: /admin/team/board|staff/ и /admin/team/commands/access/ — тот же обработчик доски
  if (request.method === "GET" && TEAM_VIEWS[sub]) return boardAdmin(request, env, url, "", { view: TEAM_VIEWS[sub] });
  // Задача — под доской: /admin/team/board/task/<№> (тред, тот же обработчик; записи идут на /admin/dashboard/<id>/…)
  const taskPage = request.method === "GET" && sub.match(/^\/team\/board\/task\/(\d{1,9})$/);
  if (taskPage) return boardAdmin(request, env, url, `/task/${taskPage[1]}`);
  // Карточка роли — своя страница: /admin/team/staff/<id роли>/ (role.mjs); записи по-прежнему идут на /admin/dashboard/team/<id>/…
  const rolePage = request.method === "GET" && sub.match(/^\/team\/staff\/([a-z][a-z0-9_-]{1,31})$/);
  if (rolePage) return boardAdmin(request, env, url, "", { view: "role", role: rolePage[1] });
  const ctx = context(env, request);
  const { social } = ctx;

  // Страница скетча /admin/content/video/<id>/ — живая (функция); библиотека /admin/content/video/ и посты канала …/posts/ — статика ниже
  const sketch = sub.match(/^\/content\/video\/(?!posts$)([A-Za-z0-9_-]{3,40})(?:\/(merge|split|unmerge))?$/);
  const msg = url.searchParams.get("msg") || "";
  // «Конкуренты» — страница раздела «Документы» (функция, а не статика сборки)
  if (sub === "/team/docs/competitors" && request.method === "GET") {
    const r = await run("competitors", ctx);
    return competitorsPage({ d: r.ok ? r.data : null, msg, error: r.ok ? "" : r.error });
  }
  if (sketch && !sketch[2] && request.method === "GET") return sketchPage({ id: sketch[1], ctx, run, url });
  // Статика сборки под /admin/ — после пароля (адреса страницы скетча и её действий — не статика)
  if (STATIC.test(sub) && !sketch) {
    const res = await env.ASSETS.fetch(request);
    const h = new Headers(res.headers);
    h.set("Cache-Control", "no-store");
    h.set("X-Robots-Tag", "noindex, nofollow");
    // Pages отдаёт статические .json/.csv без charset, и телефон показывает кириллицу кракозябрами — говорим явно
    if (/\.json$/.test(sub)) h.set("Content-Type", "application/json; charset=utf-8");
    if (/\.vtt$/.test(sub)) h.set("Content-Type", "text/vtt; charset=utf-8"); // субтитры роликов (data/subtitles/)
    if (/\.srt$/.test(sub)) h.set("Content-Type", "text/plain; charset=utf-8");
    if (/\.csv$/.test(sub)) h.set("Content-Type", "text/csv; charset=utf-8");
    if (/text\/html/.test(res.headers.get("content-type") || "")) h.set("Content-Security-Policy", STATIC_ADMIN_CSP); // страницы админки, а не сайта
    return new Response(res.body, { status: res.status, headers: h });
  }

  if (request.method === "POST") {
    // Формы только со своих страниц: чужой сайт не сможет нажать «Обновить» или удалить ссылку паролем из кэша браузера
    // (foreignForm: Sec-Fetch-Site, Origin — запасной признак). Отказ — словами, куда идти, а не голое «origin»
    const foreign = foreignForm(request, url);
    if (foreign)
      return text(
        `Нажатие не принято: ${foreign}. Откройте админку по адресу ${url.origin}/admin/ и нажмите ещё раз.`,
        403,
      );
    const form = await request.formData().catch(() => null);
    // Склейка со страницы скетча: «Склеить с…», «Разделить», «убрать решение» (команда video_merge; video.mjs)
    if (sketch?.[2])
      return back(
        `${href("content.video")}${sketch[1]}/`,
        await sketchAction({ id: sketch[1], what: sketch[2], form, ctx, run }),
      );
    // «Сегодня»: принять тревогу к сведению на сутки или вернуть её (отметка вида в KV сайта, today.mjs)
    if (sub === "/today/ack" || sub === "/today/unack")
      return back(href("today"), await setAck(env, form?.get("key"), sub === "/today/ack"));
    // «закрыть»: тревога «Сегодня» или ошибка «Очереди» уходит, пока причина та же; «вернуть» снимает отметку (acks.mjs)
    if (sub === "/today/close")
      return back(href("today"), await setMark(env, form?.get("key"), "close", { sig: form?.get("sig") || "" }));
    if (sub === "/content/queue/close" || sub === "/content/queue/reopen")
      return back(
        `${href("content.queue")}#list`,
        await setMark(env, form?.get("key"), sub.endsWith("/close") ? "close" : "open", {
          sig: form?.get("sig") || "",
        }),
      );
    // «Система» → «Команды»: форма из схемы любой команды реестра (commands-page.mjs); необратимое спрашивает подтверждение и причину
    const cmd = sub.match(/^\/team\/commands\/([a-z0-9_]+)$/);
    if (cmd) return commandsPost({ ctx, form, name: cmd[1] });
    // «Контент-план»: сохранить лист, завести новый, убрать в архив и вернуть (plan-page.mjs → команда content_plan_set)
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
            : { error: r.error || "Не удалось сохранить" },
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
      return back("/admin/analytics/links/", r.ok ? r.summary : `Не удалилась: ${r.error}`);
    }
    return text("not found", 404);
  }

  for (const [re, to] of MOVED)
    if (re.test(sub))
      return new Response(null, {
        status: 301,
        headers: { Location: sub.replace(re, to) + url.search, "Cache-Control": "no-store" },
      });
  // Переезд страниц (этап 2 плана рефакторинга): прежний адрес → новый, запрос сохраняется; сюда доходят только GET
  const to = moved(sub, url.searchParams);
  if (to) return movedTo(to);

  const days = clampDays(url.searchParams.get("days"));
  // Оглавление для агентов без MCP: все команды чтения со схемами входа, ресурсы и промпты — одним запросом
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
  // Любая команда чтения как JSON: /admin/api/<команда>?параметр=значение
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
  // Вход в админку — первый экран карты разделов (nav.mjs, HOME): туда же ведёт логотип (план рефакторинга, решение Тёмы 01.12.2026)
  if (sub === "/")
    return new Response(null, {
      status: 302,
      headers: { Location: `${HOME}${url.search}`, "Cache-Control": "no-store" },
    });
  const cmds = sub.match(/^\/team\/commands(?:\/([a-z0-9_]+))?$/);
  if (cmds) return commandsGet({ ctx, url, name: cmds[1] || "" });
  if (sub === "/search") return searchPage({ q: url.searchParams.get("q"), ctx, run, commands: COMMANDS });
  if (sub === "/content/plan") {
    // план живёт в KV; не прочитался — страница говорит об этом, а не показывает пустой план (он вышел бы поверх настоящего)
    let plan = null,
      error = "";
    if (!env.ADMIN_KV) error = "У сайта нет привязки KV ADMIN_KV: контент-плану негде жить (docs/DEPLOY.md)";
    else
      try {
        plan = await loadPlan(env);
      } catch (e) {
        error = `не прочитался: ${e.message}`;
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
    // пять источников параллельно, каждый — со своим исходом и сроком: не ответил один — страница говорит, чего не хватает.
    // Ответы живут полминуты-минуту (cache.mjs): страница не ходит в воркеры при каждом открытии, своя запись сбрасывает копии
    const started = Date.now(),
      fresh = url.searchParams.get("fresh") === "1";
    const soft = (name, ttl) =>
      Promise.race([
        cached(name, ctx, {}, { ttl, fresh }),
        new Promise((res) => setTimeout(() => res({ ok: false, error: "не успел ответить" }), 9_000)),
      ]);
    const [q, dr, ac, te, cn, acks] = await Promise.all([
      soft("autopost_queue", 30),
      soft("post_drafts", 30),
      soft("autocomment", 30),
      soft("tgedit", 60),
      soft("connections", 60),
      readAcks(env),
    ]);
    const errors = [
      [q, "очередь роликов"],
      [dr, "черновики постов"],
      [ac, "автокомментарий"],
      [te, "правки канала"],
      [cn, "подключения"],
    ]
      .filter(([r]) => !r.ok)
      .map(([r, name]) => `${name}: ${r.error}`);
    const stale = [
      [q, "очередь роликов"],
      [dr, "черновики постов"],
      [ac, "автокомментарий"],
      [te, "правки канала"],
      [cn, "подключения"],
    ]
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
  // Вход в сеть: один адрес для всех экранов (shared/connections.mjs). С привязкой к воркеру social сайт сам берёт у него начало
  // входа и отправляет браузер в сеть; пока привязки нет — на вход воркера, где он спросит пароль.
  const netLogin = request.method === "GET" && sub.match(/^\/settings\/connections\/login\/([a-z]{2,20})$/);
  if (netLogin) return networkLogin(env, netLogin[1], url);
  if (sub === "/settings/connections") {
    // сети и очередь публикаций (права публикации, подхват с Диска) — короткими копиями; не ответил источник — последняя удачная копия
    const fresh = url.searchParams.get("fresh") === "1";
    const [c, q] = await Promise.all([
      cached("connections", ctx, {}, { ttl: 60, fresh }),
      cached("autopost_queue", ctx, {}, { ttl: 30, fresh }),
    ]);
    const stale = [
      [c, "подключения"],
      [q, "очередь публикаций"],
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
    // «Рост» и «Аудитория» — одна страница: сколько их и кто они (шаг 8 плана упрощения); аудитория — вторым блоком, свёрнута
    const window = Math.min(Math.max(Number(url.searchParams.get("days")) || 90, 1), 730);
    const [r, a] = await Promise.all([run("growth", ctx, { days: window }), cached("audience", ctx, {}, { ttl: 300 })]);
    const audience = block(
      "audience",
      "Аудитория: кто смотрит и подписывается",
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
          `${body}${staleNote(a.cache?.from === "stale" ? [{ name: "аудитория", at: a.cache.at, error: a.cache.error }] : [])}${audience.html}`,
          opts,
        ),
    });
  }
  if (sub === "/analytics/site") {
    const r = await run("site", ctx, { days });
    const names = new Map(); // названия роликов для блока «Ролики на сайте» — из сборки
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
    if (!r.ok) return text(`не удалось получить архив: ${r.error}`, 502);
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
        "Сайт",
        `<h1>Нет такого человека</h1><p class="muted">${esc(r.error)}</p><p><a href="/admin/analytics/site/">К сайту</a></p>`,
        { current: "/admin/analytics/site/", status: 404 },
      );
    return visitorPage({ v: r.data });
  }
  if (sub === "/analytics/links") {
    const [r, st] = await Promise.all([run("links", ctx), run("links_stats", ctx, { days })]);
    // Форма «Сократить ссылку» видна всегда, даже когда воркер не ответил: тогда под ней объяснение, что не так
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
        "Ссылки",
        `<h1>Такой ссылки нет</h1><p class="muted">${esc(r.error)}</p><p><a href="/admin/analytics/links/">Ко всем ссылкам</a></p>`,
        { current: "/admin/analytics/links/", status: 404 },
      );
    return linkDetail({ d: r.data });
  }
  return page("Нет такого раздела", `<h1>Нет такого раздела</h1><p><a href="/admin/">В админку</a></p>`, {
    status: 404,
  });
}

/** Возврат после формы на адрес с якорем блока объединённой страницы. */
const redirectTo = (to) => new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
/** Редирект со старого адреса страницы: временный, пока переезд не принят (MOVED_PERMANENT в nav.mjs). */
const movedTo = (to) =>
  new Response(null, { status: MOVED_PERMANENT ? 301 : 302, headers: { Location: to, "Cache-Control": "no-store" } });

/** Общий файл оболочки из сборки: только стили, скрипты и шрифты из public/admin/assets/, с кэшем (версия в адресе — навсегда). */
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

/** Потоковая выгрузка CSV из воркера go (не команда: большой файл отдаётся как есть, без разбора). */
async function proxy(env, url, filename) {
  const res = await workerFetch(env, url, { signal: AbortSignal.timeout(25_000) }).catch(() => null);
  if (!res || !res.ok)
    return text(`не удалось получить выгрузку: ${workerProblem({ status: res?.status || 0 }, GO_NAME)}`, 502);
  return new Response(res.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

// ---------- отчёт о версии по ключу: PUT|POST /admin/versions/<project> ----------
// Ключ только в заголовке: адрес с ключом остаётся в истории браузера и логах прокси.
const reportKey = (request) =>
  request.headers.get("x-board-key") ||
  (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ||
  "";
/** Ключи входа и отправитель, которого каждый называет во входящих: машины (NAS, Windows) или апплеты IFTTT. */
const reportKeys = (env) => ({ VERSIONS_KEY: [env.VERSIONS_KEY, "machine"], IFTTT_KEY: [env.IFTTT_KEY, "ifttt"] });
/** Пропуск по ключу из names или паролю админки: { blocked } — ответ-отказ, иначе { isAdmin, sender } (пароль — как машина). */
async function reportAccess(request, env, names = ["VERSIONS_KEY"]) {
  const key = reportKey(request),
    keys = reportKeys(env);
  const sender = key
    ? (names.map((name) => keys[name]).find(([value]) => value && safeEqual(key, value))?.[1] ?? null)
    : null;
  const isAdmin = await authorized(env, request);
  // Отказ называет причину, но не имена секретов и не настройки сайта: их видит любой. Не задан ли ключ на сайте — пишет
  // страница «Версии» админки (keyNote); счётчик перебора (10 с IP — час) остаётся.
  const why = key
    ? "Ключ отчётов не принят: проверьте, что на NAS или Windows тот же ключ, что на сайте (без пробелов и переносов); если ключ верный — загляните в «Версии» админки"
    : "Отчёт о версии: нужен ключ (заголовок X-Board-Key или Authorization: Bearer) или пароль админки";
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
      /* строка так и останется строкой */
    }
  }
  const ctx = context(env, request, { actor: isAdmin ? "admin" : "key" });
  const r = await run("version_report", ctx, { ...body, project });
  return new Response(JSON.stringify(r.ok ? { ok: true, ...r.data } : { ok: false, error: r.error }, null, 1), {
    status: r.ok ? 201 : r.error?.includes("project:") || r.error?.includes("event:") ? 400 : 502,
    headers: JSON_HEADERS,
  });
}

// Тело — JSON { host, sent_at, body }; ответ воркера (201, 400, 413, 422, 429) уходит отправителю как есть: nas-update и IFTTT
// пишут его в свой журнал. Новый ролик, по которому воркер разрешил пересборку (refresh), синхронизирует свою сеть в фоне:
// IFTTT ждёт ответа секунды, синхронизация идёт до 90 с.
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
    return back(href("settings.connections"), `Вход не начат: ${r.data?.error || workerProblem(r, SOCIAL_NAME)}`);
  return new Response(null, {
    status: 302,
    headers: {
      Location: r.data.location,
      "Set-Cookie": `social_state=${r.data.state}; Domain=${LINK_DOMAIN}; Path=/callback; Max-Age=${Number(r.data.max_age) || 600}; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
}
