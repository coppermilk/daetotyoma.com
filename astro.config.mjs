// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import { SITE_URL } from "./shared/site.mjs";
import { DEFAULT_LOCALE, INTL_LOCALES, LOCALES } from "./shared/i18n.mjs";
import { singleSitemap } from "./scripts/sitemap-single.mjs";

// The site address comes from shared/site.mjs (data/links.json, short_links.domain): change it there, not here.
export default defineConfig({
  site: SITE_URL,
  // The language is the address (docs/ARCHITECTURE.md, «Мультиязычность»): Russian without a prefix, the rest /en/…, /de/…; a page
  // exists in a language only when its phrase catalog does (shared/routes.mjs). No redirects by browser language.
  i18n: { locales: [...LOCALES], defaultLocale: DEFAULT_LOCALE, routing: { prefixDefaultLocale: false } },
  // the service pages /admin/ and /developers/ stay out of the sitemap; /links/ lives on link.daetotyoma.com (the site redirects there)
  // lastmod is the build date: pages are built from fresh feeds on every rebuild
  // the sitemap is one file /sitemap.xml (urlset): singleSitemap merges the @astrojs/sitemap parts after the build
  integrations: [
    sitemap({
      lastmod: new Date(),
      filter: (page) => !page.includes("/admin/") && !page.includes("/developers/") && !/\/links\/?$/.test(page),
      // language versions / ↔ /en/ ↔ /de/: every address in the sitemap gets <xhtml:link rel="alternate" hreflang> (in <head> the same is
      // done by BaseLayout from the route registry); the sitemap pairs addresses by the language prefix
      i18n: { defaultLocale: DEFAULT_LOCALE, locales: { ...INTL_LOCALES } },
    }),
    singleSitemap(),
  ],
  // Scripts are always external files, never inline: that is what the strict Content-Security-Policy (script-src 'self') needs
  vite: { build: { assetsInlineLimit: 0 } },
  // /developers/ renders docs/*.md and the workers' README as is; syntax highlighting would add inline styles, so plain monospace
  markdown: { syntaxHighlight: false },
});
