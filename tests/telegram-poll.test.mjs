// Опрос в постах Telegram (parseTgPoll в workers/social/src/lib.mjs, эпик №501, задача №520).
// ВНИМАНИЕ: tests/fixtures/telegram-poll.html собран по образцу разметки t.me/s (tgme_widget_message_poll*), а не снят с живого опроса:
// в канале опросов ещё не было. После первого опроса заменить фикстуру снимком страницы и сверить доли и «voters».
// Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseTelegramPage, parseTgPoll } from "../workers/social/src/lib.mjs";

const read = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const page = parseTelegramPage(read("telegram-poll.html"), "da_eto_tyoma");
const post = (id) => page.posts.find((p) => p.id === id);

test("опрос: вопрос, варианты, доли и число проголосовавших", () => {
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

test("доли не видны — варианты без percent, голосов нет — null, а не ноль", () => {
  assert.deepEqual(post(9002).poll, {
    question: "Опрос без итога",
    options: [{ text: "Да" }, { text: "Нет" }],
    total_votes: null,
  });
});

test("«<1%» не превращается в число; голоса по вариантам не выводятся из долей", () => {
  const o = post(9001).poll.options;
  assert.ok(!("percent" in o[2]));
  assert.ok(o.every((x) => !("votes" in x)));
});

test("пост без опроса — без поля poll", () => {
  assert.ok(!("poll" in post(9003)));
  assert.equal(post(9003).text, "Обычный пост без опроса");
  assert.equal(parseTgPoll(""), null);
  assert.equal(parseTgPoll(null), null);
  assert.equal(parseTgPoll('<div class="tgme_widget_message_poll"></div>'), null);
});

test("снимок настоящей страницы: опросов нет, поле poll не появляется", () => {
  const real = parseTelegramPage(read("telegram.html"), "da_eto_tyoma");
  assert.ok(real.posts.length > 0 && real.posts.every((p) => !("poll" in p)));
});
