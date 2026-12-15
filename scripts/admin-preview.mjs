#!/usr/bin/env node
/**
 * Local admin preview with demo data: one Node process without Cloudflare, password or network.
 *
 *   node scripts/admin-preview.mjs                port 8799, prints the list of addresses
 *   node scripts/admin-preview.mjs --port 9000    a port of your own
 *   node scripts/admin-preview.mjs --net          let out requests the preview does not know (default — a 503 answer)
 *   node scripts/admin-preview.mjs --empty        no demo data: empty page states
 *   node scripts/admin-preview.mjs --pseudo       allow the pseudo-locale: any page with ?lang=qps (what stays Russian is hard-coded)
 *   node scripts/admin-preview.mjs --dist <dir>   build pages from another folder: the pseudo-build scripts/admin-pseudo-build.mjs
 *
 * Inside:
 *  - pages — the real router functions/admin/[[path]].js; the (made-up) password and Sec-Fetch-Site are filled in, no sign-in;
 *  - the go worker — its own handler in this process, a pretend D1 database over node:sqlite (tests/setup/d1.mjs), in memory;
 *  - the social worker — its own handler, KV is a Map in memory; it does not go to the network: the /autocomment.json
 *    input is replaced with an answer from the seed;
 *  - build static files (/admin/video/, /admin/publish/telegram/, /admin/team/rules/, /admin/system/docs/, /admin/*.json,
 *    /_astro/) — from dist/ (no dist — first NODE_USE_ENV_PROXY=1 npm run build); the shell's styles and scripts
 *    (/admin/assets/*, /admin/*.js) are read from public/admin/ anew on every request and served without cache: an edit
 *    of admin.css shows after a page reload;
 *  - demo data — scripts/lib/admin-seed.mjs (all made up), anew on every start: what is clicked in the preview lives
 *    until restart.
 * Edits of functions/_lib/*.mjs need a restart (Node caches modules): start takes under a second. To avoid restarting by hand:
 *   node --watch scripts/admin-preview.mjs        Node restarts the process itself on an edit of any imported file
 * (the demo data is seeded anew then, what was clicked in the preview is gone).
 * The role wake runs in dry mode, the platform address is always closed: the preview wakes no one. Page screenshots —
 * scripts/admin-shots.mjs.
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
const PASSWORD = "preview-not-a-secret-0000000000"; // made up: one for the "site" and both "workers", does not go out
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
/** Admin shell files edited by hand: always fresh from public/, bypassing dist/ and without cache. */
const LIVE = /^\/admin\/(assets\/[^/]+|[a-z0-9-]+\.js)$/;

/** Pretend KV: get(key, "json" | { type }), put, delete, list — over a Map (values are strings, as in the real KV). */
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
/** The workers' Cache API (caches.default) does not exist in Node: password brute-force counters and the GitHub answer cache live in process memory. */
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
/** The social worker imports data/comment-bank.json without a type attribute (that is how wrangler bundles); Node does not take such an import without a hint. */
function jsonImports() {
  const hook = `import { readFile } from "node:fs/promises"; import { fileURLToPath } from "node:url";
export async function load(url, context, next) {
  if (!url.startsWith("file:") || !url.endsWith(".json") || context.importAttributes?.type) return next(url, context);
  return { format: "module", shortCircuit: true, source: "export default " + (await readFile(fileURLToPath(url), "utf8")) };
}`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
}

/** Static file for an address: folder → index.html, address without extension → <address>.html; null — no such file. */
function fileFor(dir, pathname) {
  const rel = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\]|\.\.[/\\]?)+/, "");
  const base = path.join(dir, rel);
  if (!base.startsWith(dir)) return null;
  for (const f of [base, path.join(base, "index.html"), `${base.replace(/[/\\]$/, "")}.html`])
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
  return null;
}
/** Static answer: the admin shell from public/, the rest from dist/, then public/; 404 — the build's 404 page.
 *  dist: false — as without a build (build pages and snapshots are not served). */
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

/** Videos and projects from the build — so that links and watch-throughs in the demo have real video titles; no build — the seed uses made-up ones. */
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
 * Preview pages: [{ key, path, note }] — the key goes into the screenshot name (scripts/admin-shots.mjs), the path has
 * the numbers from the seed. seed — what the seed returned (task ids, a person's code, a link name); facts — what was
 * found in the build.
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
 * Start the preview: { base, pages, warnings, close }. port 0 — any free one; net — let unknown requests out;
 * seed: false — no demo data; pseudo — allow the admin pseudo-locale (?lang=qps, shared/pseudo.mjs); build: false — do
 * not take dist/ even if it exists (the same pages with and without a build: the pseudo-locale test); dist — the build
 * folder instead of dist/ (the pseudo-build scripts/admin-pseudo-build.mjs).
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

  // "go worker": an in-memory database with the worker's schema; the wake in dry mode, made-up run tokens (the
  // «Подключение» block is green)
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
  // "social worker": KV and video storage in memory, picking a file from Drive "configured" (the button shows, Drive itself
  // will not open)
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

  // Network: worker addresses (the preview's and production ones from shared/site.mjs) — into this process; the site —
  // static dist/; the rest — 503 or out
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

  // Demo data: the seed's requests go to the worker without ctx.waitUntil — the wake stays silent while seeding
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
      if (cookies.length) headers["set-cookie"] = cookies.map((c) => c.replace(/;\s*Secure/i, "")); // http://127.0.0.1: no Secure
      if (LIVE.test(url.pathname)) headers["cache-control"] = "no-store"; // a style edit shows at once, even at an address with ?v=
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

/** Value of a command-line flag: --port 9000 or --port=9000; a flag without a value — true; no flag — undefined. */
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
