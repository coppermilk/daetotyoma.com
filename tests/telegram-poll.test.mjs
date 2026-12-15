// Polls in Telegram posts (parseTgPoll in workers/social/src/lib.mjs).
// NOTE: tests/fixtures/telegram-poll.html is built after the t.me/s markup (tgme_widget_message_poll*), not captured from a live poll:
// the channel had no polls yet. After the first poll, replace the fixture with a page capture and check the shares and "voters".
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseTelegramPage, parseTgPoll } from "../workers/social/src/lib.mjs";

const read = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const page = parseTelegramPage(read("telegram-poll.html"), "da_eto_tyoma");
const post = (id) => page.posts.find((p) => p.id === id);

test("poll: question, options, shares and the number of voters", () => {
  assert.deepEqual(post(9001).poll, {
    question: "Какой скетч снимать & монтировать первым?",
    options: [
      { text: "Про «чёрный пиджак»", percent: 62 },
      { text: "Про кота & лампу", percent: 37.5 },
      { text: "Другое" },
    ],
    total_votes: 1234,
  });
  assert.equal(post(9001).views, "1.8K");
});

test("shares not visible — options without percent, no votes — null, not zero", () => {
  assert.deepEqual(post(9002).poll, {
    question: "Опрос без итога",
    options: [{ text: "Да" }, { text: "Нет" }],
    total_votes: null,
  });
});

test('"<1%" does not turn into a number; votes per option are not derived from shares', () => {
  const o = post(9001).poll.options;
  assert.ok(!("percent" in o[2]));
  assert.ok(o.every((x) => !("votes" in x)));
});

test("a post without a poll — no poll field", () => {
  assert.ok(!("poll" in post(9003)));
  assert.equal(post(9003).text, "Обычный пост без опроса");
  assert.equal(parseTgPoll(""), null);
  assert.equal(parseTgPoll(null), null);
  assert.equal(parseTgPoll('<div class="tgme_widget_message_poll"></div>'), null);
});

test("snapshot of the real page: no polls, the poll field does not appear", () => {
  const real = parseTelegramPage(read("telegram.html"), "da_eto_tyoma");
  assert.ok(real.posts.length > 0 && real.posts.every((p) => !("poll" in p)));
});
