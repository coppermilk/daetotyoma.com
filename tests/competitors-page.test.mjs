import test from "node:test";
import assert from "node:assert/strict";
import { competitorsPage } from "../functions/_lib/competitors-page.mjs";

const card = {
  id: "mikaila",
  name: "Mikaila <b>",
  tiktok: "https://tiktok.com/@m",
  site: "javascript:alert(1)",
  strengths: ["живой <i>голос</i>"],
  borrow: "письмо в конце",
  example_url: "https://example.com/x",
  example_opened: "2026-12-01",
  author_name: "ceo",
  updated_at: "2026-12-02T10:00:00Z",
};

test("страница конкурентов: карточка показана, чужой текст экранирован, не-http адрес не становится ссылкой", async () => {
  const html = await competitorsPage({ d: { cards: [card] } }).text();
  assert.ok(html.includes("письмо в конце") && html.includes("2026-12-02"));
  assert.ok(!html.includes("<b>Mikaila") && !html.includes("<i>голос"), "разметка из карточки экранирована");
  assert.ok(!html.includes('href="javascript:'), "javascript: — не ссылка");
  assert.ok(html.includes('href="https://tiktok.com/@m"'));
});

test("страница конкурентов: пустой список и ошибка воркера показаны словами", async () => {
  assert.ok((await competitorsPage({ d: { cards: [] } }).text()).includes("Карточек пока нет"));
  assert.ok((await competitorsPage({ d: null, error: "нет ответа" }).text()).includes("нет ответа"));
});
