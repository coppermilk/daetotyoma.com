// Реакции постов Telegram (parseTgReactions в workers/social/src/lib.mjs): обычные, кастомные, платные (звёзды) и пост без реакций.
// Настоящая разметка — снимок t.me/s от 20.11.2026 (tests/fixtures/telegram.html, пост 1160 — с платной); кастомные реакции и пост
// без блока — tests/fixtures/telegram-reactions.html. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseTelegramPage, parseTgReactions } from "../workers/social/src/lib.mjs";

const read = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const real = parseTelegramPage(read("telegram.html"), "da_eto_tyoma");
const synth = parseTelegramPage(read("telegram-reactions.html"), "da_eto_tyoma");
const post = (page, id) => page.posts.find((p) => p.id === id);

test("снимок t.me: реакции по эмодзи и сумма у каждого поста", () => {
  assert.deepEqual(post(real, 1147).reactions, {
    total: 11,
    paid: 0,
    by: [
      { emoji: "❤‍🔥", count: 5 },
      { emoji: "❤", count: 3 },
      { emoji: "🔥", count: 3 },
    ],
  });
  assert.deepEqual(post(real, 1156).reactions, { total: 7, paid: 0, by: [{ emoji: "❤‍🔥", count: 7 }] });
  assert.ok(
    real.posts.every(
      (p) => p.reactions && p.reactions.total === p.reactions.paid + p.reactions.by.reduce((n, r) => n + r.count, 0),
    ),
  );
});

test("платная реакция (звёзды) — в paid и в total, но не в by", () => {
  assert.deepEqual(post(real, 1160).reactions, {
    total: 14,
    paid: 1,
    by: [
      { emoji: "❤‍🔥", count: 8 },
      { emoji: "❤", count: 4 },
      { emoji: "⚡", count: 1 },
    ],
  });
  assert.deepEqual(post(synth, 9002).reactions, { total: 25, paid: 25, by: [] });
});

test("кастомная реакция — с custom_emoji_id, счётчик «1.2K» — числом", () => {
  assert.deepEqual(post(synth, 9001).reactions, {
    total: 1215,
    paid: 0,
    by: [
      { emoji: "👍", count: 1200 },
      { emoji: "😂", count: 12, custom_emoji_id: "5368324170671202286" },
      { emoji: "🔥", count: 3, custom_emoji_id: "5431456208487716895" },
    ],
  });
});

test("нет блока реакций — нули, а не null", () => {
  assert.deepEqual(post(synth, 9003).reactions, { total: 0, paid: 0, by: [] });
  assert.deepEqual(parseTgReactions(""), { total: 0, paid: 0, by: [] });
  assert.deepEqual(parseTgReactions(null), { total: 0, paid: 0, by: [] });
});
