// Карта сайта одним файлом /sitemap.xml (№337, поправка Тёмы #1778): страниц десяток, индекс карт не нужен. @astrojs/sitemap
// пишет sitemap-index.xml и sitemap-N.xml; после сборки их <url> сливаются в один urlset dist/sitemap.xml, а сами файлы удаляются.
// Старые адреса /sitemap-index.xml и /sitemap-N.xml отдают 301 на /sitemap.xml (functions/_middleware.js).
import { readdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const SITEMAP_FILE = 'sitemap.xml';

/** Блоки <url>…</url> из карт; повторы адресов — один раз. */
export function mergeUrlsets(xmls) {
  const seen = new Set();
  const urls = [];
  for (const xml of xmls) {
    for (const [block] of String(xml).matchAll(/<url>[\s\S]*?<\/url>/g)) {
      const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1];
      if (loc && seen.has(loc)) continue;
      if (loc) seen.add(loc);
      urls.push(block);
    }
  }
  // языковые альтернативы (<xhtml:link hreflang>) живут в пространстве имён xhtml — объявляем его, только если оно нужно
  const xhtml = urls.some((u) => u.includes('xhtml:')) ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${xhtml}>${urls.join('')}</urlset>`;
}

/** Интеграция Astro: после сборки — один dist/sitemap.xml вместо индекса и частей. */
export function singleSitemap() {
  return {
    name: 'single-sitemap',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const out = fileURLToPath(dir);
        const parts = (await readdir(out)).filter((f) => /^sitemap-\d+\.xml$/.test(f)).sort();
        if (!parts.length) throw new Error('single-sitemap: @astrojs/sitemap не записал sitemap-N.xml');
        const xml = mergeUrlsets(await Promise.all(parts.map((f) => readFile(path.join(out, f), 'utf8'))));
        await writeFile(path.join(out, SITEMAP_FILE), xml);
        for (const f of [...parts, 'sitemap-index.xml']) await unlink(path.join(out, f)).catch(() => {});
        logger.info(`${SITEMAP_FILE}: ${(xml.match(/<url>/g) || []).length} адресов из ${parts.join(', ')}`);
      },
    },
  };
}
