// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Домен по имени репозитория; если он другой — поменять только эту строку.
export default defineConfig({
  site: 'https://daetotyoma.com',
  integrations: [sitemap()],
});
