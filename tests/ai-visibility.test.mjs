// Видимость для ИИ-агентов (план «как ИИ и поисковые агенты найдут Тёму»): robots.txt, метатеги подтверждения, источники «ИИ-ассистенты». Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { sourceApp } from "../workers/go/src/index.mjs";
import { APP_NAMES } from "../functions/_lib/ui.mjs";

const robots = fs.readFileSync("public/robots.txt", "utf8");
const groups = robots.split(/\n\s*\n/).map((g) => g.split("\n").filter((l) => l && !l.startsWith("#")));

test("robots.txt: ИИ-боты названы явно, закрыта только админка, /developers/ открыт (его прячет X-Robots-Tag)", () => {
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
    assert.ok(g, `${bot}: нет группы`);
    assert.ok(g.includes("Allow: /"), `${bot}: нет явного разрешения`);
    assert.ok(g.includes("Disallow: /admin/"), `${bot}: группа бота заменяет общую — закрытое повторено`);
  }
  assert.ok(
    !/Disallow: \/developers/.test(robots),
    "llms.txt зовёт агентов на /developers/ — запрет в robots.txt противоречил бы",
  );
  assert.match(
    fs.readFileSync("public/_headers", "utf8"),
    /\/developers\/\*\n  X-Robots-Tag: noindex, nofollow/,
    "из поисковой выдачи /developers/ убирает заголовок",
  );
  assert.match(robots, /^Sitemap: https:\/\/daetotyoma\.com\/sitemap\.xml$/m);
});

test("метатег подтверждения Bing: поле в data/links.json и вывод в BaseLayout", () => {
  assert.ok("bing" in JSON.parse(fs.readFileSync("data/links.json", "utf8")).verification);
  assert.match(fs.readFileSync("src/layouts/BaseLayout.astro", "utf8"), /name="msvalidate\.01"/);
});

test("источник перехода: ИИ-ассистенты — отдельный источник «ai» с названием в админке", () => {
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
