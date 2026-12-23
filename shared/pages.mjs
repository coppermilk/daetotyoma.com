// Site pages in the menu and the "show page" switch — one list for the site menu (src/lib/nav.ts), Pages functions
// (functions/_middleware.js, the site_pages / site_page registry commands) and tests.
// Hidden pages are a list of paths in KV ADMIN_KV under HIDDEN_KEY; only the site_page command (Tyoma) writes it, the
// middleware reads it: a hidden page returns 404, its menu item (data-page attribute) is cut from the HTML and its address
// from the sitemap. No build is needed.
import { LINKS_URL, DONATE_URL } from "./site.mjs";
import { splitLocale } from "./routes.mjs";

export const DONATE_PATH = "/donate/";
/** Key of the hidden page list in KV ADMIN_KV (a JSON array of paths like "/events/"). */
export const HIDDEN_KEY = "site:hidden-pages";

/** Every page the "show page" switch knows (admin, the site_pages / site_page commands), in section order; fixed — pages that
 *  cannot be hidden (home; «Ссылки» lives on its own subdomain). This is not the site menu: the menu is MENU below.
 *  «Контакты» is last, «Поддержать» right before it. «Поддержать» exists only when data/links.json has a Revolut link
 *  (donate.revolut): no link — no page and no item. */
export const PAGES = Object.freeze([
  { href: "/", label: "Главная", fixed: true },
  { href: "/content/", label: "Скетчи" },
  { href: "/collabs/", label: "Брендам" },
  { href: "/acting/", label: "Актёрство" },
  { href: "/premieres/", label: "Премьеры" },
  { href: "/events/", label: "Ивенты" },
  { href: "/about/", label: "Обо мне" },
  { href: "/backstage/", label: "За кадром" },
  { href: LINKS_URL, label: "Ссылки", fixed: true },
  ...(DONATE_URL ? [{ href: DONATE_PATH, label: "Поддержать" }] : []),
  { href: "/contact/", label: "Контакты" },
]);

/** Site menu — five items (ten items in two rows hid what matters). An item is highlighted on any page of its section (section:
 *  the page's path and everything below it). «Ссылки» and «Поддержать» are not linked from the site: they are for viewers
 *  (VIEWER_TEMPLATES below). The language is the RU · EN · DE switcher in the header. */
export const MENU = Object.freeze([
  { href: "/content/", label: "Скетчи", section: ["/content/", "/series/"] },
  { href: "/collabs/", label: "Брендам", section: ["/collabs/"] },
  { href: "/acting/", label: "Актёр", section: ["/acting/", "/premieres/", "/events/"] },
  { href: "/about/", label: "Обо мне", section: ["/about/", "/backstage/"] },
  { href: "/contact/", label: "Контакты", section: ["/contact/"] },
]);

/** Pages inside a menu section: a row of tabs above the heading (key — the MENU item's href). The pages keep their addresses. */
export const TABS = Object.freeze({
  "/acting/": Object.freeze([
    { href: "/acting/", label: "Актёрство" },
    { href: "/premieres/", label: "Премьеры" },
    { href: "/events/", label: "Ивенты" },
  ]),
  "/about/": Object.freeze([
    { href: "/about/", label: "Обо мне" },
    { href: "/backstage/", label: "За кадром" },
  ]),
});

/** Templates of the viewer pages: the Links page (link.<domain>) is for viewers — networks, Telegram, support, events — and so is
 *  Support (/donate/): one Revolut button, no link to it from the site, viewers come by its address. Every other
 *  template of the site (pages, components, the layout) is for brands, studios and casting: its one target action is the letter.
 *  This list is the single place that tells the two apart; tests/brand-funnel.test.mjs counts the calls to action that lead
 *  anywhere else on the brand side. A new entry here is Tyoma's decision, not a way to pass the test. */
export const VIEWER_TEMPLATES = Object.freeze([
  "src/pages/links.astro",
  "src/components/LinkButton.astro",
  "src/pages/[donate].astro",
]);

/** Whether a site template is a brand-side one (counted by the brand funnel lock): not a viewer template. */
export const isBrandTemplate = (file) => !VIEWER_TEMPLATES.includes(String(file).replace(/\\/g, "/"));

/** Paths that can be hidden from the admin. */
export const HIDEABLE = Object.freeze(PAGES.filter((p) => !p.fixed).map((p) => p.href));

/** A page path as in the menu: "/events", "/events/index.html" → "/events/". */
export function pagePath(pathname) {
  const p = String(pathname || "/")
    .replace(/\/index\.html?$/i, "/")
    .replace(/\/+$/, "");
  return `${p}/`.toLowerCase();
}

/** The list from KV → only known hideable paths, no duplicates, in menu order. */
export function cleanHidden(list) {
  const set = new Set((Array.isArray(list) ? list : []).map(pagePath));
  return HIDEABLE.filter((h) => set.has(h));
}

/** Whether the page at this address is hidden (the page and everything below it) — in any language: /en/events/ is hidden with /events/. */
export function isHidden(pathname, hidden) {
  const p = pagePath(splitLocale(pathname).path);
  return hidden.some((h) => p === h || p.startsWith(h));
}

/** The sitemap without hidden pages: removes the <url> blocks with their addresses. */
export function stripSitemap(xml, hidden, origin) {
  if (!hidden.length) return xml;
  return String(xml).replace(/<url>[\s\S]*?<\/url>/g, (block) => {
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1] || "";
    let path = "";
    try {
      path = new URL(loc, origin).pathname;
    } catch {
      return block;
    }
    return isHidden(path, hidden) ? "" : block;
  });
}

/** Hidden pages from KV (KV edge cache is 60 s: the switch reaches everyone within a minute). No KV or an error — nothing is hidden. */
export async function readHidden(env) {
  if (!env?.ADMIN_KV) return [];
  try {
    return cleanHidden(await env.ADMIN_KV.get(HIDDEN_KEY, { type: "json", cacheTtl: 60 }));
  } catch {
    return [];
  }
}
