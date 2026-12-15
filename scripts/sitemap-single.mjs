// The sitemap as one file, /sitemap.xml: there are about ten pages, a sitemap index is not needed. @astrojs/sitemap
// writes sitemap-index.xml and sitemap-N.xml; after the build their <url> entries are merged into one urlset
// dist/sitemap.xml and the files themselves are deleted. The old addresses /sitemap-index.xml and /sitemap-N.xml answer
// 301 to /sitemap.xml (functions/_middleware.js).
import { readdir, readFile, writeFile, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const SITEMAP_FILE = "sitemap.xml";

/** <url>…</url> blocks from the sitemaps; repeated addresses once. */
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
  // language alternates (<xhtml:link hreflang>) live in the xhtml namespace — declare it only when it is needed
  const xhtml = urls.some((u) => u.includes("xhtml:")) ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : "";
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${xhtml}>${urls.join("")}</urlset>`;
}

/** Astro integration: after the build, one dist/sitemap.xml instead of the index and parts. */
export function singleSitemap() {
  return {
    name: "single-sitemap",
    hooks: {
      "astro:build:done": async ({ dir, logger }) => {
        const out = fileURLToPath(dir);
        const parts = (await readdir(out)).filter((f) => /^sitemap-\d+\.xml$/.test(f)).sort();
        if (!parts.length) throw new Error("single-sitemap: @astrojs/sitemap не записал sitemap-N.xml");
        const xml = mergeUrlsets(await Promise.all(parts.map((f) => readFile(path.join(out, f), "utf8"))));
        await writeFile(path.join(out, SITEMAP_FILE), xml);
        for (const f of [...parts, "sitemap-index.xml"]) await unlink(path.join(out, f)).catch(() => {});
        logger.info(`${SITEMAP_FILE}: ${(xml.match(/<url>/g) || []).length} адресов из ${parts.join(", ")}`);
      },
    },
  };
}
