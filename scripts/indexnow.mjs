// IndexNow: after a deploy of main, tells the IndexNow search engines (Bing, Yandex, Seznam, Naver…) every address from
// the sitemap. .github/workflows/indexnow.yml runs it after a push to main: first it waits until the live site's
// /version.json shows this commit (Cloudflare Pages built and published it), then one POST to api.indexnow.org. The
// response code goes to the job log. The key is not a secret: by the protocol it lies open as public/<key>.txt.
// Description — docs/DEPLOY.md, «Search: Search Console and Webmaster».
// Manual run: node scripts/indexnow.mjs [--commit <sha>] [--dry-run]
import { SITE_URL } from "../shared/site.mjs";

export const INDEXNOW_KEY = "d1d577effe3419c010c877028dfd56ad";
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
const LIMIT = 10000; // the protocol's limit of addresses per request

/** <loc> addresses from sitemap XML (both a sitemap index and a sitemap itself). */
export function sitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
}

/** IndexNow request body: only addresses of our own host, without repeats. */
export function indexNowBody(site, urls, key = INDEXNOW_KEY) {
  const base = new URL(site);
  const list = [...new Set(urls)].filter((u) => {
    try {
      return new URL(u).host === base.host;
    } catch {
      return false;
    }
  });
  return { host: base.host, key, keyLocation: new URL(`/${key}.txt`, base).href, urlList: list.slice(0, LIMIT) };
}

/** Every page from the live site's sitemap: /sitemap.xml → <loc> (if it is a sitemap index, its parts too). */
export async function liveUrls(site = SITE_URL, fetchFn = fetch) {
  const xml = await (await fetchFn(new URL("/sitemap.xml", site))).text();
  if (!/<sitemapindex/.test(xml)) return sitemapLocs(xml);
  const pages = [];
  for (const map of sitemapLocs(xml)) pages.push(...sitemapLocs(await (await fetchFn(map)).text()));
  return pages;
}

/** Waits until /version.json shows the commit (up to timeoutMs); true — it did. */
export async function waitForCommit(
  sha,
  {
    site = SITE_URL,
    fetchFn = fetch,
    timeoutMs = 20 * 60_000,
    stepMs = 30_000,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {},
) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const v = await (await fetchFn(new URL("/version.json", site), { cache: "no-store" })).json();
      if (v?.commit === sha) return true;
      console.log(`version.json: ${String(v?.commit).slice(0, 7)}, жду ${sha.slice(0, 7)}`);
    } catch (e) {
      console.log(`version.json: ${e.message}`);
    }
    if (Date.now() >= until) return false;
    await sleep(stepMs);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const commit = args.includes("--commit") ? args[args.indexOf("--commit") + 1] : null;
  const dry = args.includes("--dry-run");
  if (commit && !(await waitForCommit(commit))) {
    console.log(`IndexNow: деплой ${commit.slice(0, 7)} не появился на ${SITE_URL} за 20 мин — пинг не отправлен`);
    process.exit(1);
  }
  const key = await (await fetch(new URL(`/${INDEXNOW_KEY}.txt`, SITE_URL))).text();
  if (key.trim() !== INDEXNOW_KEY) {
    console.log(`IndexNow: файл ключа /${INDEXNOW_KEY}.txt на сайте не совпал с ключом — пинг не отправлен`);
    process.exit(1);
  }
  const body = indexNowBody(SITE_URL, await liveUrls());
  console.log(`IndexNow: ${body.urlList.length} адресов из карты сайта`);
  if (dry) {
    console.log(JSON.stringify(body, null, 2));
    return;
  }
  const res = await fetch(INDEXNOW_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
  console.log(`IndexNow: ответ ${res.status} ${res.statusText} ${(await res.text()).slice(0, 300)}`);
  // 200 — accepted, 202 — accepted, the key is still being checked; anything else fails the job
  if (res.status !== 200 && res.status !== 202) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
