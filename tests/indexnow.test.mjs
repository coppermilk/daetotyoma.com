// IndexNow: the key in public/ matches the script's key, the request body has only addresses of our own host from the sitemap.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { INDEXNOW_KEY, indexNowBody, sitemapLocs, liveUrls, waitForCommit } from "../scripts/indexnow.mjs";

test("the IndexNow key file is in public/ and contains the key", () => {
  assert.match(INDEXNOW_KEY, /^[0-9a-f]{32}$/);
  assert.equal(fs.readFileSync(`public/${INDEXNOW_KEY}.txt`, "utf8").trim(), INDEXNOW_KEY);
});

test("request body: own host, keyLocation, no foreign or repeated entries", () => {
  const body = indexNowBody("https://daetotyoma.com", [
    "https://daetotyoma.com/",
    "https://daetotyoma.com/",
    "https://evil.example/",
    "https://daetotyoma.com/media-kit/",
  ]);
  assert.deepEqual(body, {
    host: "daetotyoma.com",
    key: INDEXNOW_KEY,
    keyLocation: `https://daetotyoma.com/${INDEXNOW_KEY}.txt`,
    urlList: ["https://daetotyoma.com/", "https://daetotyoma.com/media-kit/"],
  });
});

test("sitemap: /sitemap.xml → addresses; a sitemap index goes through its parts (№337)", async () => {
  const urlset =
    "<urlset><url><loc>https://daetotyoma.com/</loc></url><url><loc>https://daetotyoma.com/a?x=1&amp;y=2</loc></url></urlset>";
  const want = ["https://daetotyoma.com/", "https://daetotyoma.com/a?x=1&y=2"];
  assert.deepEqual(sitemapLocs(urlset), want);
  const one = { "https://daetotyoma.com/sitemap.xml": urlset };
  assert.deepEqual(await liveUrls("https://daetotyoma.com", async (u) => ({ text: async () => one[String(u)] })), want);
  const index = {
    "https://daetotyoma.com/sitemap.xml":
      "<sitemapindex><sitemap><loc>https://daetotyoma.com/sitemap-0.xml</loc></sitemap></sitemapindex>",
    "https://daetotyoma.com/sitemap-0.xml": urlset,
  };
  assert.deepEqual(
    await liveUrls("https://daetotyoma.com", async (u) => ({ text: async () => index[String(u)] })),
    want,
  );
});

test("waits for the commit in /version.json and gives up on timeout", async () => {
  let n = 0;
  const fetchFn = async () => ({ json: async () => ({ commit: ++n >= 3 ? "abc1234" : "old0000" }) });
  const quiet = console.log;
  console.log = () => {};
  try {
    assert.equal(await waitForCommit("abc1234", { fetchFn, sleep: async () => {}, timeoutMs: 60_000 }), true);
    assert.equal(await waitForCommit("zzz9999", { fetchFn, sleep: async () => {}, timeoutMs: 0 }), false);
  } finally {
    console.log = quiet;
  }
});

test("/media-kit/: an English title for search (№377)", () => {
  // the title lives in the catalog of the page; the page fills in the handle without "@"
  const words = JSON.parse(fs.readFileSync("src/i18n/en/kitPage.json", "utf8"));
  assert.equal(words.fullTitle, "Tyoma ({nick}) — comedian & sketch actor in Vienna · Media kit");
  const src = fs.readFileSync("src/pages/media-kit.astro", "utf8");
  assert.match(src, /const t = phrases\('kitPage', LOCALE\);/);
  assert.match(src, /fullTitle=\{fill\(t\.fullTitle, \{ nick: kit\.handle\.replace\(\/\^@\/, ""\) \}\)\}/);
});

test("one sitemap: parts merge into a urlset without repeats (№337)", async () => {
  const { mergeUrlsets } = await import("../scripts/sitemap-single.mjs");
  const a = "<urlset><url><loc>https://daetotyoma.com/</loc><lastmod>2026-12-01</lastmod></url></urlset>";
  const b =
    "<urlset><url><loc>https://daetotyoma.com/</loc></url><url><loc>https://daetotyoma.com/film/</loc><lastmod>2026-12-01</lastmod></url></urlset>";
  const xml = mergeUrlsets([a, b]);
  assert.match(
    xml,
    /^<\?xml version="1\.0" encoding="UTF-8"\?><urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/,
  );
  assert.deepEqual(sitemapLocs(xml), ["https://daetotyoma.com/", "https://daetotyoma.com/film/"]);
  assert.equal(xml.match(/<lastmod>/g).length, 2);
});

test("sitemap: language alternates (xhtml:link) are kept and get their namespace", async () => {
  const { mergeUrlsets } = await import("../scripts/sitemap-single.mjs");
  const alt =
    '<url><loc>https://daetotyoma.com/</loc><xhtml:link rel="alternate" hreflang="ru-RU" href="https://daetotyoma.com/"/><xhtml:link rel="alternate" hreflang="en-US" href="https://daetotyoma.com/en/"/></url>';
  const xml = mergeUrlsets([`<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml">${alt}</urlset>`]);
  assert.match(
    xml,
    /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9" xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml">/,
  );
  assert.match(xml, /hreflang="en-US" href="https:\/\/daetotyoma\.com\/en\/"/);
  assert.deepEqual(sitemapLocs(xml), ["https://daetotyoma.com/"]);
});

test('the sitemap is exactly /sitemap.xml: robots.txt, <link rel="sitemap"> and llms.txt (№337)', () => {
  assert.match(fs.readFileSync("public/robots.txt", "utf8"), /^Sitemap: https:\/\/daetotyoma\.com\/sitemap\.xml$/m);
  assert.match(
    fs.readFileSync("src/layouts/BaseLayout.astro", "utf8"),
    /<link rel="sitemap" href="\/sitemap\.xml" \/>/,
  );
  // the line of llms.txt: the address is in the endpoint, the words are in its catalog (src/i18n/ru/llms.json)
  assert.match(fs.readFileSync("src/pages/llms.txt.ts", "utf8"), /page\(t\.machines\.sitemap, "\/sitemap\.xml"\)/);
  assert.equal(JSON.parse(fs.readFileSync("src/i18n/ru/llms.json", "utf8")).machines.sitemap, "{url} — карта сайта");
});
