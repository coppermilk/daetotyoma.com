// Скрытые страницы сайта (задача №323): переключатель «показывать страницу» в админке («Версии» → «Страницы сайта», команда site_page)
// пишет список путей в KV ADMIN_KV; здесь он применяется без пересборки. Скрытая страница отдаёт 404 (страница 404 сборки),
// на остальных страницах её пункт меню (ссылки с атрибутом data-page) вырезается из HTML, а из sitemap — её адрес.
// Ничего не скрыто или KV нет — запрос идёт дальше как есть. Статику, админку, MCP и OAuth не трогаем; список путей,
// на которых функции вообще запускаются, — public/_routes.json. Правила и разбор путей — shared/pages.mjs.
import { readHidden, isHidden, stripSitemap } from "../shared/pages.mjs";

const SKIP = /^\/(admin|mcp|oauth|developers|_astro|assets|icons|video)(\/|$)/;
const FILE = /\.(js|mjs|css|json|txt|png|jpe?g|webp|avif|gif|svg|ico|mp4|webm|vtt|srt|csv|woff2?|webmanifest)$/i;
const SITEMAP = /^\/sitemap[^/]*\.xml$/;

export async function onRequest({ request, env, next }) {
  if (request.method !== "GET" && request.method !== "HEAD") return next();
  const url = new URL(request.url);
  const path = url.pathname;
  if (SKIP.test(path) || FILE.test(path)) return next();
  const hidden = await readHidden(env);
  if (!hidden.length) return next();
  if (!SITEMAP.test(path) && isHidden(path, hidden)) {
    const page = await env.ASSETS.fetch(new Request(new URL("/404.html", url), request));
    const headers = new Headers(page.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(request.method === "HEAD" ? null : page.body, { status: 404, headers });
  }
  const res = await next();
  if (SITEMAP.test(path) && res.ok) {
    const headers = new Headers(res.headers);
    headers.delete("Content-Length");
    return new Response(stripSitemap(await res.text(), hidden, url.origin), { status: res.status, headers });
  }
  if (!/text\/html/i.test(res.headers.get("content-type") || "")) return res;
  const selector = hidden.map((h) => `[data-page="${h}"]`).join(", ");
  return new HTMLRewriter().on(selector, { element: (el) => el.remove() }).transform(res);
}
