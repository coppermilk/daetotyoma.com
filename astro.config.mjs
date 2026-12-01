// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { SITE_URL } from './shared/site.mjs';

// Адрес сайта — из shared/site.mjs (data/links.json, short_links.domain): правится там, не здесь.
export default defineConfig({
  site: SITE_URL,
  // служебные /admin/ и /developers/ в карту сайта не попадают; /links/ живёт на link.daetotyoma.com (на сайте — редирект туда)
  // lastmod — дата сборки: страницы собираются из свежих фидов при каждой пересборке (№337)
  integrations: [sitemap({ lastmod: new Date(), filter: (page) => !page.includes('/admin/') && !page.includes('/developers/') && !/\/links\/?$/.test(page) })],
  // Скрипты всегда внешними файлами, а не инлайном: так работает строгая Content-Security-Policy (script-src 'self')
  vite: { build: { assetsInlineLimit: 0 } },
  // /developers/ рендерит docs/*.md и README воркеров как есть; подсветка кода дала бы инлайновые стили — обходимся моноширинным
  markdown: { syntaxHighlight: false },
});
