// Admin entry and menu: the sections, the logo and /admin/ lead to the first screen of the section map
// (functions/_lib/nav.mjs), each page belongs to one section. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SECTIONS, header, bottomNav, sectionOf, HOME } from "../functions/_lib/html.mjs";
import { PAGES, BAR } from "../functions/_lib/nav.mjs";
import { t } from "../shared/phrases/admin.mjs";

const PASSWORD = "p".repeat(24);
const auth = { authorization: `Basic ${Buffer.from(`tema:${PASSWORD}`).toString("base64")}` };

async function withRouter(fn) {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 503 }); // workers unreachable: pages are drawn anyway
  try {
    const env = { DASHBOARD_PASSWORD: PASSWORD, ADMIN_KV: { get: async () => null, put: async () => {} } }; // the wrong-password counter — in memory
    return await fn((path, headers = auth) =>
      onRequest({
        request: new Request(`https://daetotyoma.com${path}`, { headers: { accept: "text/html", ...headers } }),
        env,
      }),
    );
  } finally {
    globalThis.fetch = real;
  }
}

test("menu: five sections and 15 pages, a page has one section and one address; the logo leads to the first screen; the current section and page are marked", () => {
  assert.deepEqual(
    SECTIONS.map((s) => s.name),
    [t("nav.content"), t("nav.today"), t("nav.team"), t("nav.analytics"), t("nav.settings")],
    "sections in Tyoma's order: Content first, before Today (11.12.2026)",
  );
  assert.equal(PAGES.length, 15);
  assert.equal(new Set(PAGES.map((p) => p.id)).size, PAGES.length, "page ids do not repeat");
  assert.equal(new Set(PAGES.map((p) => p.href)).size, PAGES.length, "page addresses do not repeat");
  assert.equal(HOME, SECTIONS[0].pages[0].href);
  assert.equal(
    HOME,
    "/admin/content/plan/",
    "the admin opens on the Content plan: the first page of the first section",
  );
  assert.equal(sectionOf("/admin/analytics/site/").section.name, t("nav.analytics"));
  assert.equal(
    sectionOf("/admin/analytics/site/people/abcdef12").page.id,
    "analytics.site",
    "a detail page belongs to its list",
  );
  assert.equal(sectionOf("team.staff").section.name, t("nav.team"));
  assert.equal(sectionOf("/admin/nope/").page.id, PAGES[0].id, "an unknown address gives the first screen");
  const h = header("team.staff");
  assert.ok(h.includes(`<a class="brand" href="${HOME}">`), "the logo leads to the first screen");
  assert.ok(
    /class="cur" aria-current="page">Команда<\/a>/.test(h) && /class="cur" aria-current="page">Штат<\/a>/.test(h),
    "the section and the page are marked",
  );
  assert.equal(h.match(/aria-current="page"/g).length, 2, "exactly one section and one page");
  assert.ok(
    h.includes('<a class="skip" href="#main">') &&
      h.includes('action="/admin/search/"') &&
      h.includes(t("shell.create")),
    "the «skip to content» link, search and «+ Create» are in the header of every page",
  );
  assert.ok(!header("search").includes("aria-current"), "search is outside the sections");
  const bar = bottomNav("analytics.links");
  assert.deepEqual(
    BAR,
    ["content", "today", "team"],
    "the phone bottom bar follows the top menu order: Content, Today, Team",
  );
  assert.ok(
    /data-i="content"[^>]*>Контент<\/a><a [^>]*data-i="today"[^>]*>Сегодня<\/a><a [^>]*data-i="team"[^>]*>Команда<\/a>/.test(
      bottomNav("today"),
    ),
    "bar order: Content, Today, Team",
  );
  assert.ok(
    bottomNav("today").includes(t("nav.settings")) &&
      bottomNav("today").includes(t("nav.analytics")) &&
      /<details>/.test(bottomNav("today")),
    "Analytics and Settings are under More",
  );
  assert.ok(
    /<details class="cur"><summary data-i="more">Ещё<\/summary>/.test(bar) &&
      /class="cur" aria-current="page">Ссылки<\/a>/.test(bar),
    "phone: the other sections are under More",
  );
  assert.equal((bottomNav("today").match(/<a [^>]*class="cur"/g) || []).length, 1);
});

test("/admin/ after the password redirects to the first screen (with the query), without the password — 401; pages open with the new menu", async () => {
  await withRouter(async (hit) => {
    assert.equal((await hit("/admin/", {})).status, 401, "the password first");
    const root = await hit("/admin/");
    assert.equal(root.status, 302);
    assert.equal(root.headers.get("location"), HOME);
    assert.equal(root.headers.get("cache-control"), "no-store");
    assert.equal(
      (await hit("/admin/?msg=ok")).headers.get("location"),
      `${HOME}?msg=ok`,
      "the message reaches the page",
    );
    const first = await hit("/admin/today/");
    assert.equal(
      first.status,
      503,
      "no block received — a page with the reasons, but the response code is an error, not 200",
    );
    assert.match(
      first.headers.get("server-timing") || "",
      /board;dur=\d+;desc="fail".*total;dur=\d+/,
      "block timings are in Server-Timing",
    );
    const html = await first.text();
    assert.ok(/class="cur" aria-current="page">Сегодня<\/a>/.test(html), "on Today the menu marks its own section");
    assert.ok(
      html.indexOf(`>${t("nav.content")}</a>`) < html.indexOf(`>${t("nav.today")}</a>`) &&
        html.indexOf(`>${t("nav.today")}</a>`) < html.indexOf(`>${t("nav.team")}</a>`) &&
        html.indexOf(`>${t("nav.team")}</a>`) < html.indexOf(`>${t("nav.settings")}</a>`),
      "in the header Content comes before Today",
    );
    assert.ok(
      html.includes('<main id="main"') && html.includes('<nav class="bar"'),
      "the «skip to content» target and the phone bottom bar",
    );
    assert.ok(!/<style[\s>]/.test(html), "no inline CSS: styles come from the shared file");
    const csp = first.headers.get("content-security-policy");
    assert.ok(
      /script-src 'self';/.test(csp) &&
        /style-src 'self' 'unsafe-inline';/.test(csp) &&
        !/script-src[^;]*unsafe/.test(csp),
      "scripts and styles only as files from this origin",
    );
    const search = await hit("/admin/search/?q=табель");
    assert.equal(search.status, 200);
    assert.ok(
      (await search.text()).includes(t("search.was", { names: "Табель" })),
      "search finds a page by its former name",
    );
  });
});

// Shared shell files (/admin/assets/*) are open without a password: the sign-in screen and the public /developers/ load them.
test("the shared stylesheet is served without a password, with a version in the address — with a long cache; foreign files — 404", async () => {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const asked = [];
  const env = {
    DASHBOARD_PASSWORD: PASSWORD,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: {
      fetch: async (req) => {
        asked.push(new URL(req.url).pathname);
        return new Response("body{}", { status: 200 });
      },
    },
  };
  const get = (path) => onRequest({ request: new Request(`https://daetotyoma.com${path}`), env });
  const css = await get("/admin/assets/admin.css?v=abc");
  assert.equal(css.status, 200);
  assert.equal(css.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
  assert.equal(
    (await get("/admin/assets/admin.js")).headers.get("cache-control"),
    "public, max-age=300",
    "without a version — a short cache",
  );
  assert.deepEqual(asked, ["/admin/assets/admin.css", "/admin/assets/admin.js"]);
  assert.equal(
    (await get("/admin/assets/../data.json")).status,
    401,
    "no escaping the folder: the rest is behind the password",
  );
  assert.equal((await get("/admin/assets/secret.json")).status, 404);
});

// Admin scripts (public/admin/*.js) are served by the router after the password from the STATIC list: a new file without a line
// in the list answers 404 on the live site (the "@" hint, mention.js, broke that way). Here — every file of the folder: password
// required, then served from ASSETS.
test("every script in public/admin/ is served by the router after the password, and without it — 401", async () => {
  const { readdirSync } = await import("node:fs");
  const files = readdirSync(new URL("../public/admin/", import.meta.url)).filter((f) => f.endsWith(".js"));
  assert.ok(
    files.includes("board.js") && files.includes("mention.js") && files.includes("staff.js"),
    "the folder holds the expected scripts",
  );
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const asked = [];
  const env = {
    DASHBOARD_PASSWORD: PASSWORD,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: {
      fetch: async (req) => {
        asked.push(new URL(req.url).pathname);
        return new Response("// script", { status: 200, headers: { "content-type": "text/javascript" } });
      },
    },
  };
  for (const f of files) {
    const path = `/admin/${f}`;
    const anon = await onRequest({ request: new Request(`https://daetotyoma.com${path}`), env });
    assert.equal(anon.status, 401, `${f}: without the password — 401`);
    const res = await onRequest({ request: new Request(`https://daetotyoma.com${path}`, { headers: auth }), env });
    assert.equal(res.status, 200, `${f}: served after the password (the router STATIC list has a line for the file)`);
    assert.equal(res.headers.get("content-type"), "text/javascript");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.ok(asked.includes(path), `${f}: taken from ASSETS`);
  }
});
