// The donations page and the "show page" switch: the page list (shared/pages.mjs), the registry commands site_pages and
// site_page, the Pages middleware (functions/_middleware.js): 404 for a hidden page, the sitemap without it, the menu item cut out. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  PAGES,
  HIDEABLE,
  HIDDEN_KEY,
  DONATE_PATH,
  MENU,
  TABS,
  pagePath,
  cleanHidden,
  isHidden,
  stripSitemap,
} from "../shared/pages.mjs";
import { DONATE_URL, LINKS_URL } from "../shared/site.mjs";
import { run } from "../functions/_lib/commands.mjs";
import { onRequest } from "../functions/_middleware.js";

const fakeKv = (init) => {
  const store = new Map(init ? [[HIDDEN_KEY, JSON.stringify(init)]] : []);
  return {
    store,
    get: async (k, opt) => {
      const v = store.get(k);
      if (v == null) return null;
      return opt === "json" || opt?.type === "json" ? JSON.parse(v) : v;
    },
    put: async (k, v) => {
      store.set(k, v);
    },
  };
};
const owner = (env) => ({ env, role: { id: "admin", kind: "owner" } });

test("donations: the Revolut link from data/links.json → the support page second to last in the menu (Contacts last), hideable", () => {
  const links = JSON.parse(fs.readFileSync(new URL("../data/links.json", import.meta.url), "utf8"));
  assert.equal(DONATE_URL, links.donate.revolut);
  assert.match(DONATE_URL, /^https:\/\/revolut\.me\//);
  assert.deepEqual(PAGES.at(-2), { href: DONATE_PATH, label: "Поддержать" });
  assert.deepEqual(PAGES.at(-1), { href: "/contact/", label: "Контакты" });
  assert.ok(HIDEABLE.includes(DONATE_PATH));
});

test("menu has five items, section pages are tabs, languages RU · EN · DE (audit 09.12.2026)", () => {
  assert.deepEqual(
    MENU.map((m) => m.label),
    ["Скетчи", "Брендам", "Актёр", "Обо мне", "Контакты"],
  );
  const known = new Set(PAGES.map((p) => p.href));
  for (const m of MENU) {
    assert.ok(known.has(m.href), `${m.href} is in the page list`);
    assert.ok(m.section.includes(m.href));
  }
  // every page removed from the menu is reachable: as a section tab or from the footer
  for (const [section, tabs] of Object.entries(TABS)) {
    assert.ok(
      MENU.some((m) => m.href === section),
      `tabs belong to the menu item ${section}`,
    );
    for (const t of tabs) assert.ok(known.has(t.href), `${t.href} is in the page list`);
  }
  const inMenuOrTabs = new Set([
    ...MENU.map((m) => m.href),
    ...Object.values(TABS)
      .flat()
      .map((t) => t.href),
  ]);
  for (const p of PAGES.filter((x) => !x.fixed && x.href !== DONATE_PATH))
    assert.ok(inMenuOrTabs.has(p.href), `${p.href} is not lost: a menu item or a tab`);
  // the language switcher is not a list here any more: tests/routes.test.mjs (the route registry, shared/routes.mjs)
});

test("the home page and Links cannot be hidden", () => {
  assert.ok(!HIDEABLE.includes("/"));
  assert.ok(!HIDEABLE.includes(LINKS_URL));
});

test("paths: slash, index.html and case reduce to the menu form", () => {
  assert.equal(pagePath("/events"), "/events/");
  assert.equal(pagePath("/events/index.html"), "/events/");
  assert.equal(pagePath("/Events/"), "/events/");
  assert.deepEqual(cleanHidden(["/donate", "/events/", "/", "/nope/", "/events", 7]), ["/events/", "/donate/"]);
  assert.deepEqual(cleanHidden(null), []);
  assert.ok(isHidden("/events", ["/events/"]));
  // a hidden page is hidden in every language: its address under /<language>/ is the same page
  assert.ok(isHidden("/en/events/", ["/events/"]));
  assert.ok(isHidden("/de/events/index.html", ["/events/"]));
  assert.ok(!isHidden("/en/", ["/events/"]));
  assert.ok(!isHidden("/en/content/", ["/events/"]));
  assert.ok(!isHidden("/", ["/events/"]));
  assert.ok(!isHidden("/content/", ["/events/"]));
});

test("sitemap without hidden pages", () => {
  const xml =
    "<urlset><url><loc>https://daetotyoma.com/</loc></url><url><loc>https://daetotyoma.com/events/</loc></url><url><loc>https://daetotyoma.com/donate/</loc></url></urlset>";
  const out = stripSitemap(xml, ["/events/", "/donate/"], "https://daetotyoma.com");
  assert.equal(out, "<urlset><url><loc>https://daetotyoma.com/</loc></url></urlset>");
  assert.equal(stripSitemap(xml, [], "https://daetotyoma.com"), xml);
});

test("site_page: hide and show only by Tyoma, only hideable paths, the list in KV", async () => {
  const kv = fakeKv();
  const env = { ADMIN_KV: kv };
  const agent = await run(
    "site_page",
    { env, role: { id: "astro-dev", kind: "agent" } },
    { path: "/events/", show: false },
  );
  assert.equal(agent.ok, false);
  const home = await run("site_page", owner(env), { path: "/", show: false });
  assert.equal(home.ok, false);
  const hide = await run("site_page", owner(env), { path: "/donate", show: false });
  assert.equal(hide.ok, true, hide.error);
  assert.deepEqual(JSON.parse(kv.store.get(HIDDEN_KEY)), ["/donate/"]);
  await run("site_page", owner(env), { path: "/events/", show: false });
  const list = await run("site_pages", { env }, {});
  assert.deepEqual(list.data.hidden, ["/events/", "/donate/"]);
  assert.equal(list.data.pages.find((p) => p.path === "/events/").hidden, true);
  assert.equal(list.data.pages.find((p) => p.path === "/").hideable, false);
  const show = await run("site_page", owner(env), { path: "/events/", show: true });
  assert.equal(show.ok, true);
  assert.deepEqual(JSON.parse(kv.store.get(HIDDEN_KEY)), ["/donate/"]);
});

test("site_page without KV gives a clear refusal; site_pages gives storage=false", async () => {
  const r = await run("site_page", owner({}), { path: "/events/", show: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /ADMIN_KV/);
  const l = await run("site_pages", { env: {} }, {});
  assert.equal(l.data.storage, false);
});

const mw = async (
  path,
  hidden,
  { method = "GET", body = "<html></html>", type = "text/html; charset=utf-8", status = 200 } = {},
) => {
  let passed = false;
  const env = {
    ADMIN_KV: fakeKv(hidden),
    ASSETS: {
      fetch: async (req) =>
        new Response(`404 page ${new URL(req.url).pathname}`, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
    },
  };
  const next = async () => {
    passed = true;
    return new Response(body, { status, headers: { "Content-Type": type } });
  };
  const res = await onRequest({ request: new Request(`https://daetotyoma.com${path}`, { method }), env, next });
  return { res, passed };
};

test("middleware: a hidden page is 404 with the build's 404 page, no cache", async () => {
  const { res, passed } = await mw("/donate/", ["/donate/"]);
  assert.equal(res.status, 404);
  assert.equal(passed, false);
  assert.equal(await res.text(), "404 page /404.html");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("middleware: nothing hidden, static files, admin and POST pass through", async () => {
  for (const [path, hidden, method] of [
    ["/donate/", [], "GET"],
    ["/_astro/x.css", ["/donate/"], "GET"],
    ["/admin/pages/", ["/donate/"], "GET"],
    ["/mcp", ["/donate/"], "POST"],
    ["/t.js", ["/donate/"], "GET"],
  ]) {
    const { res, passed } = await mw(path, hidden, { method });
    assert.equal(passed, true, path);
    assert.equal(res.status, 200, path);
  }
});

test("middleware: sitemap without the hidden page", async () => {
  const body =
    "<urlset><url><loc>https://daetotyoma.com/</loc></url><url><loc>https://daetotyoma.com/donate/</loc></url></urlset>";
  const { res } = await mw("/sitemap.xml", ["/donate/"], { body, type: "application/xml" });
  assert.equal(await res.text(), "<urlset><url><loc>https://daetotyoma.com/</loc></url></urlset>");
});

test("middleware: /sitemap-index.xml and /sitemap-N.xml redirect 301 to /sitemap.xml (№337)", async () => {
  for (const [path, hidden] of [
    ["/sitemap-index.xml", []],
    ["/sitemap-0.xml", []],
    ["/sitemap-0.xml", ["/donate/"]],
    ["/sitemap-12.xml", []],
  ]) {
    const { res, passed } = await mw(path, hidden);
    assert.equal(res.status, 301, path);
    assert.equal(res.headers.get("location"), "https://daetotyoma.com/sitemap.xml", path);
    assert.equal(passed, false, path);
  }
});

test("middleware: a 404 at an .xml address is text/html, a live .xml is untouched (№337)", async () => {
  for (const [path, hidden] of [
    ["/feed.xml", []],
    ["/sitemap-x.xml", []],
    ["/sitemap-x.xml", ["/donate/"]],
    ["/x/y.XML", ["/donate/"]],
  ]) {
    const { res } = await mw(path, hidden, {
      body: "<html>404</html>",
      type: "application/xml; charset=utf-8",
      status: 404,
    });
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8", path);
    assert.equal(await res.text(), "<html>404</html>", path);
  }
  const { res } = await mw("/sitemap.xml", [], { body: "<urlset/>", type: "application/xml; charset=utf-8" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/xml; charset=utf-8");
});

test("middleware: on a visible page cuts the menu item by data-page (HTMLRewriter)", async () => {
  const seen = [];
  globalThis.HTMLRewriter = class {
    on(sel, h) {
      seen.push(sel);
      this.h = h;
      return this;
    }
    transform(r) {
      return r;
    }
  };
  try {
    const { res } = await mw("/events/", ["/contact/", "/donate/"]);
    assert.equal(res.status, 200);
    assert.deepEqual(seen, ['[data-page="/donate/"], [data-page="/contact/"]']);
  } finally {
    delete globalThis.HTMLRewriter;
  }
});

test("header and footer mark hideable items with data-page; functions do not run on static files", () => {
  const header = fs.readFileSync(new URL("../src/components/Header.astro", import.meta.url), "utf8");
  assert.match(header, /data-page=\{hideable\(item\.href\)/);
  const footer = fs.readFileSync(new URL("../src/components/Footer.astro", import.meta.url), "utf8");
  // the link goes to the page in the language of this one, the key of the switch stays the Russian address
  assert.match(footer, /href=\{to\('\/contact\/'\)\} data-page="\/contact\/"/);
  const routes = JSON.parse(fs.readFileSync(new URL("../public/_routes.json", import.meta.url), "utf8"));
  assert.equal(routes.version, 1);
  assert.ok(routes.exclude.includes("/_astro/*"));
  assert.ok(routes.include.length + routes.exclude.length <= 100);
});
