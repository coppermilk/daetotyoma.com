#!/usr/bin/env node
/**
 * Локальный предпросмотр админки с демо-данными: один процесс Node без Cloudflare, пароля и сети.
 *
 *   node scripts/admin-preview.mjs                порт 8799, печатает список адресов
 *   node scripts/admin-preview.mjs --port 9000    свой порт
 *   node scripts/admin-preview.mjs --net          пускать наружу запросы, которых предпросмотр не знает (по умолчанию — ответ 503)
 *   node scripts/admin-preview.mjs --empty        без демо-данных: пустые состояния страниц
 *   node scripts/admin-preview.mjs --pseudo       пускать псевдоязык: любая страница с ?lang=qps (что осталось русским — зашито в код)
 *   node scripts/admin-preview.mjs --dist <папка> страницы сборки — из другой папки: псевдосборка scripts/admin-pseudo-build.mjs
 *
 * Что внутри:
 *  - страницы — настоящий роутер functions/admin/[[path]].js; пароль (выдуманный) и Sec-Fetch-Site подставляются сами, входа нет;
 *  - воркер go — его же обработчик в этом процессе, база D1 понарошку поверх node:sqlite (tests/setup/d1.mjs), в памяти;
 *  - воркер social — его же обработчик, KV — Map в памяти; в сети он не ходит: вход /autocomment.json подменён ответом из сида;
 *  - статика сборки (/admin/video/, /admin/publish/telegram/, /admin/team/rules/, /admin/system/docs/, /admin/*.json, /_astro/) — из
 *    dist/ (нет dist — сначала NODE_USE_ENV_PROXY=1 npm run build); стили и скрипты оболочки (/admin/assets/*, /admin/*.js) читаются
 *    из public/admin/ заново при каждом запросе и отдаются без кэша: правка admin.css видна после обновления страницы;
 *  - демо-данные — scripts/lib/admin-seed.mjs (всё выдумано), при каждом старте заново: что нажато в предпросмотре, живёт до перезапуска.
 * Правки functions/_lib/*.mjs требуют перезапуска (Node кэширует модули): старт — меньше секунды. Чтобы не перезапускать руками:
 *   node --watch scripts/admin-preview.mjs        Node сам перезапускает процесс при правке любого импортированного файла
 * (демо-данные при этом сеются заново, нажатое в предпросмотре пропадает).
 * Будильник ролей — в сухом режиме, адрес платформы закрыт всегда: предпросмотр никого не будит. Снимки страниц — scripts/admin-shots.mjs.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SITE_URL, GO_URL, SOCIAL_URL, LINK_DOMAIN } from "../shared/site.mjs";
import { FIRE_TOKEN_PREFIX, ROUTINES } from "../shared/wake.mjs";
import { seedGo, seedSocial, seedAdminKv, autocommentFixture, externalFixture } from "./lib/admin-seed.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let DIST = path.join(root, "dist"); // the build's pages and files; startPreview({ dist }) points it at another build
const PUBLIC = path.join(root, "public");
const GO = "https://go.preview",
  SOCIAL = "https://social.preview";
const PASSWORD = "preview-not-a-secret-0000000000"; // выдуманный: один на «сайт» и оба «воркера», наружу не уходит
const BASIC = `Basic ${Buffer.from(`preview:${PASSWORD}`).toString("base64")}`;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".mp4": "video/mp4",
};
/** Файлы оболочки админки, которые правят руками: всегда свежие из public/, мимо dist/ и без кэша. */
const LIVE = /^\/admin\/(assets\/[^/]+|[a-z0-9-]+\.js)$/;

/** KV понарошку: get(ключ, "json" | { type }), put, delete, list — поверх Map (значения — строки, как в настоящем KV). */
function kvShim(map = new Map()) {
  return {
    map,
    get: async (k, o) => {
      const v = map.get(k);
      if (v == null) return null;
      if ((typeof o === "string" ? o : o?.type) !== "json") return v;
      try {
        return JSON.parse(v);
      } catch {
        return null;
      }
    },
    put: async (k, v) => {
      map.set(k, typeof v === "string" ? v : JSON.stringify(v));
    },
    delete: async (k) => {
      map.delete(k);
    },
    list: async ({ prefix = "" } = {}) => ({
      keys: [...map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}
/** Cache API воркеров (caches.default) — в Node его нет: счётчики перебора пароля и кэш ответа GitHub живут в памяти процесса. */
function cachesShim() {
  const store = new Map(),
    key = (r) => (typeof r === "string" ? r : r.url);
  return {
    default: {
      match: async (r) => store.get(key(r))?.clone(),
      put: async (r, res) => {
        store.set(key(r), res.clone());
      },
      delete: async (r) => store.delete(key(r)),
    },
  };
}
/** Воркер social импортирует data/comment-bank.json без атрибута типа (так собирает wrangler); Node без подсказки такой импорт не берёт. */
function jsonImports() {
  const hook = `import { readFile } from "node:fs/promises"; import { fileURLToPath } from "node:url";
export async function load(url, context, next) {
  if (!url.startsWith("file:") || !url.endsWith(".json") || context.importAttributes?.type) return next(url, context);
  return { format: "module", shortCircuit: true, source: "export default " + (await readFile(fileURLToPath(url), "utf8")) };
}`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
}

/** Файл статики по адресу: папка → index.html, адрес без расширения → <адрес>.html; null — нет такого. */
function fileFor(dir, pathname) {
  const rel = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\]|\.\.[/\\]?)+/, "");
  const base = path.join(dir, rel);
  if (!base.startsWith(dir)) return null;
  for (const f of [base, path.join(base, "index.html"), `${base.replace(/[/\\]$/, "")}.html`])
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
  return null;
}
/** Ответ статикой: оболочка админки — из public/, остальное — из dist/, потом public/; 404 — страница 404 сборки.
 *  dist: false — как без сборки (страницы и снимки сборки не отдаются). */
function staticResponse(pathname, method = "GET", dist = true) {
  const fromDist = (p) => (dist ? fileFor(DIST, p) : null);
  const file = LIVE.test(pathname)
    ? fileFor(PUBLIC, pathname) || fromDist(pathname)
    : fromDist(pathname) || fileFor(PUBLIC, pathname);
  const missing = !file && fromDist("/404.html");
  if (!file && !missing)
    return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const body = method === "HEAD" ? null : fs.readFileSync(file || missing);
  return new Response(body, {
    status: file ? 200 : 404,
    headers: {
      "Content-Type": TYPES[path.extname(file || missing)] || "application/octet-stream",
      "Cache-Control": "no-store",
    },
  });
}

/** Ролики и проекты из сборки — чтобы у ссылок и досмотров в демо были настоящие названия роликов; нет сборки — сид берёт выдуманные. */
function buildFacts() {
  const read = (rel) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(DIST, rel), "utf8"));
    } catch {
      return null;
    }
  };
  const rows = [...(read("admin/videos.json")?.videos || [])]
    .sort((a, b) => (b.views || 0) - (a.views || 0))
    .slice(0, 12);
  const videos = [];
  for (const [i, row] of rows.entries()) {
    const platform =
      ["youtube", "tiktok", "instagram"].filter((p) => row.by?.[p]?.id && /^https:/.test(row.by[p].url || ""))[i % 3] ||
      null;
    if (platform)
      videos.push({
        platform,
        id: String(row.by[platform].id),
        url: row.by[platform].url,
        sketch: String(row.by.youtube?.id || ""),
      });
  }
  return {
    videos,
    projects: read("admin/data.json")?.projects || [],
    sketch: videos.find((v) => /^[A-Za-z0-9_-]{3,40}$/.test(v.sketch))?.sketch || null,
  };
}

/**
 * Страницы предпросмотра: [{ key, path, note }] — ключ идёт в имя снимка (scripts/admin-shots.mjs), путь — с номерами из сида.
 * seed — что вернул сид (ids задач, код человека, имя ссылки); facts — что нашлось в сборке.
 */
export function previewPages(seed = {}, facts = {}) {
  const id = (k) => seed.ids?.[k] || null;
  return [
    { key: "today", path: "/admin/today/" },
    { key: "board", path: "/admin/team/board/?scope=all" },
    { key: "board-me", path: "/admin/team/board/" },
    { key: "board-archive", path: "/admin/team/board/?view=archive" },
    { key: "board-tools", path: "/admin/team/board/?view=tools" },
    { key: "board-search", path: `/admin/team/board/?q=${encodeURIComponent("ссылок")}` },
    ...(id("card")?.no ? [{ key: "task", path: `/admin/team/board/task/${id("card").no}` }] : []),
    ...(id("adm")?.no ? [{ key: "task-epic", path: `/admin/team/board/task/${id("adm").no}` }] : []),
    ...(id("note-admin") ? [{ key: "note", path: `/admin/dashboard/${id("note-admin").id}` }] : []),
    { key: "staff", path: "/admin/team/staff/" },
    { key: "role", path: `/admin/team/staff/${seed.role || "admin"}/` },
    { key: "role-all", path: `/admin/team/staff/${seed.role || "admin"}/?tab=all` },
    { key: "role-agent", path: "/admin/team/staff/coding-agent/?tab=launch" },
    { key: "role-org", path: "/admin/team/staff/coding-agent/?tab=org" },
    { key: "spend", path: "/admin/team/spend/" },
    { key: "spend-week", path: "/admin/team/spend/?days=7" },
    { key: "docs", path: "/admin/team/docs/", build: true },
    { key: "docs-start", path: "/admin/team/docs/start/", build: true },
    { key: "competitors", path: "/admin/team/docs/competitors/" },
    { key: "commands", path: "/admin/team/commands/" },
    { key: "commands-calls", path: "/admin/team/commands/?calls=1" },
    { key: "command-read", path: "/admin/team/commands/links/?limit=5" },
    { key: "command-write", path: "/admin/team/commands/poll/" },
    { key: "access", path: "/admin/team/commands/access/" },
    { key: "plan", path: "/admin/content/plan/?sheet=s1" },
    { key: "video", path: "/admin/content/video/", build: true },
    ...(facts.sketch ? [{ key: "video-one", path: `/admin/content/video/${facts.sketch}/`, build: true }] : []),
    { key: "video-posts", path: "/admin/content/video/posts/", build: true },
    { key: "queue", path: "/admin/content/queue/" },
    { key: "growth", path: "/admin/analytics/growth/" },
    { key: "site", path: "/admin/analytics/site/" },
    ...(seed.visitor ? [{ key: "visitor", path: `/admin/analytics/site/people/${seed.visitor}` }] : []),
    { key: "links", path: "/admin/analytics/links/" },
    { key: "links-all", path: "/admin/analytics/links/?all=1" },
    ...(seed.link ? [{ key: "link", path: `/admin/analytics/links/${seed.link}` }] : []),
    { key: "connections", path: "/admin/settings/connections/" },
    { key: "sources", path: "/admin/settings/connections/sources/" },
    { key: "status", path: "/admin/settings/status/" },
    { key: "status-log", path: "/admin/settings/status/?log=edits&days=30" },
    ...(facts.projects?.some((p) => p.id === "minion2-nas")
      ? [{ key: "version-history", path: "/admin/settings/status/minion2-nas/" }]
      : []),
    { key: "site-pages", path: "/admin/settings/site-pages/" },
    { key: "search", path: `/admin/search/?q=${encodeURIComponent("подписчик")}` },
  ];
}

/**
 * Поднять предпросмотр: { base, pages, warnings, close }. port 0 — любой свободный; net — пускать незнакомые запросы наружу;
 * seed: false — без демо-данных; pseudo — пускать псевдоязык админки (?lang=qps, shared/pseudo.mjs); build: false — не брать
 * dist/, даже если он есть (одинаковые страницы со сборкой и без: тест псевдоязыка); dist — папка сборки вместо dist/
 * (псевдосборка scripts/admin-pseudo-build.mjs).
 */
export async function startPreview({
  port = 8799,
  net = false,
  seed = true,
  pseudo = false,
  build = true,
  dist = null,
} = {}) {
  if (dist) DIST = path.resolve(dist);
  jsonImports();
  globalThis.caches ??= cachesShim();
  const at = (rel) => pathToFileURL(path.join(root, rel)).href;
  const [{ migratedEnv }, goWorker, socialWorker, { onRequest }] = await Promise.all([
    import(at("tests/setup/d1.mjs")),
    import(at("workers/go/src/index.mjs")).then((m) => m.default),
    import(at("workers/social/src/index.mjs")).then((m) => m.default),
    import(at("functions/admin/[[path]].js")),
  ]);
  const hasDist = build && fs.existsSync(path.join(DIST, "admin", "data.json")),
    facts = hasDist ? buildFacts() : { videos: [], projects: [], sketch: null };
  const background = {
    waitUntil: (p) => {
      Promise.resolve(p).catch((err) => console.warn(`[preview] фоновая работа: ${err?.message || err}`));
    },
    passThroughOnException() {},
  };

  // «Воркер go»: база в памяти со схемой воркера; будильник в сухом режиме, токены запуска выдуманные (блок «Подключение» зелёный)
  const go = await migratedEnv();
  Object.assign(go, {
    DASHBOARD_PASSWORD: PASSWORD,
    VISITOR_SALT: "preview-salt",
    WAKE_DRY_RUN: "1",
    WAKE_QUIET: "off",
    WAKE_TOKENS: JSON.stringify(
      Object.fromEntries(
        Object.keys(ROUTINES)
          .filter((id) => id !== "support")
          .map((id) => [id, `${FIRE_TOKEN_PREFIX}preview-not-a-token`]),
      ),
    ),
    CF_API_TOKEN: "preview",
    CF_ACCOUNT_ID: "preview",
    CF_ZONE_ID: "preview",
    CF_SITE_TAG: "preview",
  });
  // «Воркер social»: KV и хранилище роликов в памяти, выбор файла с Диска «настроен» (кнопка видна, сам Диск не откроется)
  const socialKv = kvShim(),
    social = {
      SOCIAL: socialKv,
      DASHBOARD_PASSWORD: PASSWORD,
      AUTOPOST: { put: async () => {}, delete: async () => {} },
      YOUTUBE_CLIENT_ID: "000000000000-preview.apps.googleusercontent.com",
      GOOGLE_PICKER_KEY: "preview",
    };
  const adminKv = kvShim();
  const site = {
    DASHBOARD_PASSWORD: PASSWORD,
    GO_URL: GO,
    SOCIAL_URL: SOCIAL,
    VERSIONS_KEY: "preview-versions-key-000000000000",
    ADMIN_KV: adminKv,
    ...(pseudo ? { ADMIN_PSEUDO: "1" } : {}),
    ASSETS: {
      fetch: async (input) => {
        const r = typeof input === "string" || input instanceof URL ? new Request(input) : input;
        return staticResponse(new URL(r.url).pathname, r.method, build);
      },
    },
  };

  // Сеть: адреса воркеров (предпросмотра и боевые из shared/site.mjs) — в этот процесс; сайт — статика dist/; остальное — 503 или наружу
  const real = globalThis.fetch,
    host = (u) => new URL(u).hostname;
  const GO_HOSTS = new Set([host(GO), host(GO_URL)]),
    SOCIAL_HOSTS = new Set([host(SOCIAL), host(SOCIAL_URL)]),
    SITE_HOSTS = new Set([host(SITE_URL), `www.${LINK_DOMAIN}`]);
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  globalThis.fetch = async (input, init) => {
    let request;
    try {
      request = input instanceof Request && !init ? input : new Request(input, init);
    } catch {
      return real(input, init);
    }
    const url = new URL(request.url),
      now = Date.now();
    if (/^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname)) return real(input, init);
    if (url.hostname === "api.anthropic.com")
      return json({ error: "admin-preview: запуск рутин из предпросмотра закрыт" }, 503);
    const known = GO_HOSTS.has(url.hostname) || SOCIAL_HOSTS.has(url.hostname) || SITE_HOSTS.has(url.hostname);
    const fixture = (known && url.pathname === "/version.json") || !known ? externalFixture(url, now) : null;
    if (fixture) return json(fixture);
    if (GO_HOSTS.has(url.hostname)) return goWorker.fetch(request, go, background);
    if (SOCIAL_HOSTS.has(url.hostname))
      return url.pathname === "/autocomment.json"
        ? json(autocommentFixture(now))
        : socialWorker.fetch(request, social, background);
    if (SITE_HOSTS.has(url.hostname)) return staticResponse(url.pathname, request.method, build);
    return net
      ? real(input, init)
      : json(
          { error: `admin-preview: внешняя сеть выключена (флаг --net), запрос к ${url.hostname} не отправлен` },
          503,
        );
  };

  // Демо-данные: запросы сида идут в воркер без ctx.waitUntil — будильник при посеве молчит
  let seeded = { warnings: [] };
  if (seed) {
    const api = async (method, p, body, headers = {}) => {
      const res = await goWorker.fetch(
        new Request(`${GO}${p}`, {
          method,
          headers: { Authorization: BASIC, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
          body: body ? JSON.stringify(body) : undefined,
        }),
        go,
        {},
      );
      return { status: res.status, data: await res.json().catch(() => null) };
    };
    seedSocial(socialKv.map);
    await seedAdminKv(adminKv);
    seeded = await seedGo({ api, db: go.DB.raw, videos: facts.videos, projects: facts.projects });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
      if (url.pathname === "/") {
        res.writeHead(302, { Location: "/admin/" });
        res.end();
        return;
      }
      const admin = url.pathname === "/admin" || url.pathname.startsWith("/admin/");
      let out;
      if (admin) {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers))
          if (!["host", "connection", "content-length", "transfer-encoding"].includes(k))
            headers.set(k, Array.isArray(v) ? v.join(", ") : v);
        if (!headers.has("authorization")) headers.set("authorization", BASIC);
        if (!headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
        out = await onRequest({
          request: new Request(url, { method: req.method, headers, body, redirect: "manual" }),
          env: site,
          waitUntil: background.waitUntil,
        });
      } else out = staticResponse(url.pathname, req.method, build);
      const headers = {};
      for (const [k, v] of out.headers)
        if (k !== "set-cookie" && k !== "content-length" && k !== "content-encoding") headers[k] = v;
      const cookies = out.headers.getSetCookie?.() || [];
      if (cookies.length) headers["set-cookie"] = cookies.map((c) => c.replace(/;\s*Secure/i, "")); // http://127.0.0.1: без Secure
      if (LIVE.test(url.pathname)) headers["cache-control"] = "no-store"; // правка стилей видна сразу, даже по адресу с ?v=
      res.writeHead(out.status, headers);
      res.end(req.method === "HEAD" || !out.body ? undefined : Buffer.from(await out.arrayBuffer()));
    } catch (err) {
      console.error(`[preview] ${req.method} ${req.url}: ${err?.stack || err}`);
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`admin-preview: страница упала\n\n${err?.stack || err}`);
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const warnings = [
    ...(hasDist
      ? []
      : [
          "нет dist/: страницы сборки («Видео», «Telegram», «Правила», «Документация») и цифры «Роста» не откроются — NODE_USE_ENV_PROXY=1 npm run build",
        ]),
    ...seeded.warnings,
  ];
  return {
    base,
    pages: previewPages(seeded, facts).filter((p) => hasDist || !p.build),
    warnings,
    close: () => {
      globalThis.fetch = real;
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Значение флага командной строки: --port 9000 или --port=9000; флаг без значения — true; нет флага — undefined. */
export function flag(argv, name) {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  if (argv[i].includes("=")) return argv[i].slice(name.length + 3);
  return argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { base, pages, warnings } = await startPreview({
    port: Number(flag(argv, "port")) || 8799,
    net: !!flag(argv, "net"),
    seed: !flag(argv, "empty"),
    pseudo: !!flag(argv, "pseudo"),
    dist: typeof flag(argv, "dist") === "string" ? flag(argv, "dist") : null,
  });
  console.log(
    `Предпросмотр админки: ${base}/admin/  (демо-данные${flag(argv, "empty") ? " выключены" : ""}, внешняя сеть ${flag(argv, "net") ? "открыта" : "закрыта"}; остановить — Ctrl+C)\n`,
  );
  for (const p of pages) console.log(`  ${p.key.padEnd(16)} ${base}${p.path}`);
  if (warnings.length) console.log(`\nЗамечания:\n${warnings.map((w) => `  - ${w}`).join("\n")}`);
}
