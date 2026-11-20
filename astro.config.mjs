// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Домен по имени репозитория; если он другой — поменять только эту строку.
export default defineConfig({
  site: 'https://daetotyoma.com',
  // служебные /admin/ и /developers/ в карту сайта не попадают; /links/ живёт на link.daetotyoma.com (на сайте — редирект туда)
  integrations: [sitemap({ filter: (page) => !page.includes('/admin/') && !page.includes('/developers/') && !/\/links\/?$/.test(page) })],
  // Скрипты всегда внешними файлами, а не инлайном: так работает строгая Content-Security-Policy (script-src 'self')
  vite: { build: { assetsInlineLimit: 0 } },
  // /developers/ рендерит docs/*.md и README воркеров как есть; подсветка кода дала бы инлайновые стили — обходимся моноширинным
  markdown: { syntaxHighlight: false },
});
