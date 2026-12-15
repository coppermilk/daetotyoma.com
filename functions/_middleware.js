// Hidden site pages: the «show page» switch in the admin (Site pages, command site_page) writes a path list to KV ADMIN_KV;
// here it is applied without a rebuild. A hidden page answers 404 (the build's 404 page), on other pages its menu item (links with
// the data-page attribute) is cut from the HTML, and its address from the sitemap. Nothing hidden or no KV — the request goes on as
// is. Static files, the admin, MCP and OAuth are not touched; the list of paths where functions run at all is public/_routes.json.
// Rules and path parsing — shared/pages.mjs.
// Two more rules for search engines: the sitemap is one file /sitemap.xml, the old /sitemap-index.xml and /sitemap-N.xml answer 301
// to it (search engines may have remembered them); a 404 at an .xml address is served as text/html (otherwise the /*.xml rule in
// public/_headers labels the 404 page as application/xml).
import { readHidden, isHidden, stripSitemap } from "../shared/pages.mjs";

const SKIP = /^\/(admin|mcp|oauth|developers|_astro|assets|icons|video)(\/|$)/;
const FILE = /\.(js|mjs|css|json|txt|png|jpe?g|webp|avif|gif|svg|ico|mp4|webm|vtt|srt|csv|woff2?|webmanifest)$/i;
const SITEMAP = /^\/sitemap[^/]*\.xml$/;
const OLD_SITEMAP = /^\/sitemap-(index|\d+)\.xml$/;

const XML = /\.xml$/i;

/** A 404 at an .xml address — with type text/html: inside is the build's 404 page. */
function htmlNotFound(res) {
  if (res.status !== 404) return res;
  const headers = new Headers(res.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(res.body, { status: 404, headers });
}

export async function onRequest({ request, env, next }) {
  if (request.method !== "GET" && request.method !== "HEAD") return next();
  const url = new URL(request.url);
  const path = url.pathname;
  if (OLD_SITEMAP.test(path)) return Response.redirect(new URL("/sitemap.xml", url).href, 301);
  if (XML.test(path) && !SITEMAP.test(path)) return htmlNotFound(await next());
  if (SKIP.test(path) || FILE.test(path)) return next();
  const hidden = await readHidden(env);
  if (!hidden.length) return SITEMAP.test(path) ? htmlNotFound(await next()) : next();
  if (!SITEMAP.test(path) && isHidden(path, hidden)) {
    const page = await env.ASSETS.fetch(new Request(new URL("/404.html", url), request));
    const headers = new Headers(page.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(request.method === "HEAD" ? null : page.body, { status: 404, headers });
  }
  const res = await next();
  if (SITEMAP.test(path) && !res.ok) return htmlNotFound(res);
  if (SITEMAP.test(path) && res.ok) {
    const headers = new Headers(res.headers);
    headers.delete("Content-Length");
    return new Response(stripSitemap(await res.text(), hidden, url.origin), { status: res.status, headers });
  }
  if (!/text\/html/i.test(res.headers.get("content-type") || "")) return res;
  const selector = hidden.map((h) => `[data-page="${h}"]`).join(", ");
  return new HTMLRewriter().on(selector, { element: (el) => el.remove() }).transform(res);
}
