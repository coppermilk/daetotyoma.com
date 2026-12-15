import test from "node:test";
import assert from "node:assert/strict";
import { competitorsPage } from "../functions/_lib/competitors-page.mjs";
import { t } from "../shared/phrases/admin.mjs";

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

test("competitors page: the card is shown, foreign text escaped, a non-http address does not become a link", async () => {
  const html = await competitorsPage({ d: { cards: [card] } }).text();
  assert.ok(html.includes("письмо в конце") && html.includes("2026-12-02"));
  assert.ok(!html.includes("<b>Mikaila") && !html.includes("<i>голос"), "markup from the card is escaped");
  assert.ok(!html.includes('href="javascript:'), "javascript: is not a link");
  assert.ok(html.includes('href="https://tiktok.com/@m"'));
});

test("competitors page: an empty list and a worker error are shown in words", async () => {
  assert.ok((await competitorsPage({ d: { cards: [] } }).text()).includes(t("competitors.noCards")));
  assert.ok((await competitorsPage({ d: null, error: "нет ответа" }).text()).includes("нет ответа"));
});
