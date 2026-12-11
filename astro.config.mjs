// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import { SITE_URL } from "./shared/site.mjs";
import { DEFAULT_LOCALE, INTL_LOCALES, LOCALES } from "./shared/i18n.mjs";
import { singleSitemap } from "./scripts/sitemap-single.mjs";

// Адрес сайта — из shared/site.mjs (data/links.json, short_links.domain): правится там, не здесь.
export default defineConfig({
  site: SITE_URL,
  // Язык — это адрес (docs/ARCHITECTURE.md, «Мультиязычность»): русский без префикса, остальные — /en/…, /de/…; страница на
  // языке есть, только когда есть каталог её фраз (shared/routes.mjs). Перенаправлений по языку браузера нет.
  i18n: { locales: [...LOCALES], defaultLocale: DEFAULT_LOCALE, routing: { prefixDefaultLocale: false } },
  // служебные /admin/ и /developers/ в карту сайта не попадают; /links/ живёт на link.daetotyoma.com (на сайте — редирект туда)
  // lastmod — дата сборки: страницы собираются из свежих фидов при каждой пересборке (№337)
  // карта — один файл /sitemap.xml (urlset): singleSitemap сливает части @astrojs/sitemap после сборки
  integrations: [
    sitemap({
      lastmod: new Date(),
      filter: (page) => !page.includes("/admin/") && !page.includes("/developers/") && !/\/links\/?$/.test(page),
      // языковые версии: / ↔ /en/ ↔ /de/ — в карте у каждого адреса <xhtml:link rel="alternate" hreflang> (в <head> то же делает
      // BaseLayout по реестру маршрутов); пары карта находит по префиксу языка в адресе
      i18n: { defaultLocale: DEFAULT_LOCALE, locales: { ...INTL_LOCALES } },
    }),
    singleSitemap(),
  ],
  // Скрипты всегда внешними файлами, а не инлайном: так работает строгая Content-Security-Policy (script-src 'self')
  vite: { build: { assetsInlineLimit: 0 } },
  // /developers/ рендерит docs/*.md и README воркеров как есть; подсветка кода дала бы инлайновые стили — обходимся моноширинным
  markdown: { syntaxHighlight: false },
});
