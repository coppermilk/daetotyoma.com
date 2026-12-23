// Visibility for AI agents: robots.txt, verification meta tags, the "AI assistants" sources. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { sourceApp } from "../workers/go/src/index.mjs";
import { APP_NAMES } from "../functions/_lib/ui.mjs";

const robots = fs.readFileSync("public/robots.txt", "utf8");
const groups = robots.split(/\n\s*\n/).map((g) => g.split("\n").filter((l) => l && !l.startsWith("#")));

test("robots.txt: AI bots named explicitly, only the admin closed, /developers/ open (X-Robots-Tag hides it)", () => {
  const bots = [
    "GPTBot",
    "OAI-SearchBot",
    "ChatGPT-User",
    "ClaudeBot",
    "Claude-SearchBot",
    "Claude-User",
    "PerplexityBot",
    "Perplexity-User",
    "Google-Extended",
    "Applebot-Extended",
    "Googlebot",
    "Applebot",
    "DuckDuckBot",
    "Meta-ExternalAgent",
    "Bytespider",
    "CCBot",
    "cohere-ai",
    "MistralAI-User",
    "Twitterbot",
    "TelegramBot",
    "anthropic-ai",
  ];
  for (const bot of bots) {
    const g = groups.find((x) => x.includes(`User-agent: ${bot}`));
    assert.ok(g, `${bot}: no group`);
    assert.ok(g.includes("Allow: /"), `${bot}: no explicit allow`);
    assert.ok(
      g.includes("Disallow: /admin/"),
      `${bot}: the bot's group replaces the general one — the closed paths repeated`,
    );
  }
  assert.ok(
    !/Disallow: \/developers/.test(robots),
    "llms.txt invites agents to /developers/ — a ban in robots.txt would contradict it",
  );
  assert.match(
    fs.readFileSync("public/_headers", "utf8"),
    /\/developers\/\*\n  X-Robots-Tag: noindex, nofollow/,
    "a header removes /developers/ from search results",
  );
  assert.match(robots, /^Sitemap: https:\/\/daetotyoma\.com\/sitemap\.xml$/m);
});

test("Bing verification meta tag: a field in data/links.json and output in BaseLayout", () => {
  assert.ok("bing" in JSON.parse(fs.readFileSync("data/links.json", "utf8")).verification);
  assert.match(fs.readFileSync("src/layouts/BaseLayout.astro", "utf8"), /name="msvalidate\.01"/);
});

test('click source: AI assistants are a separate "ai" source with a name in the admin', () => {
  for (const host of [
    "chatgpt.com",
    "chat.openai.com",
    "www.perplexity.ai",
    "gemini.google.com",
    "claude.ai",
    "copilot.microsoft.com",
    "alice.yandex.ru",
  ])
    assert.equal(sourceApp("Mozilla/5.0", host.replace(/^www\./, "")), "ai", host);
  assert.equal(sourceApp("Mozilla/5.0", "google.com"), "web");
  assert.equal(sourceApp("Mozilla/5.0", ""), "direct");
  assert.equal(sourceApp("Mozilla/5.0", "notchatgpt.com"), "web");
  assert.ok(APP_NAMES.ai);
});
