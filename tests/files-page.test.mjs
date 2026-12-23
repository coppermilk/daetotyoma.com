// The admin Files block: the list, the empty state, upload fields, deletion with confirmation.
import test from "node:test";
import assert from "node:assert/strict";
import { filesBlock, FILES_SHOWN } from "../functions/_lib/files-page.mjs";
import { t } from "../shared/phrases/admin.mjs";

const file = (over = {}) => ({
  id: "fabcdefghij2",
  name: "эскиз <b>.png",
  mime: "image/png",
  size: 2_621_440,
  author_role: "admin",
  note_id: 3123,
  created_at: "2026-12-15T12:00:00.000Z",
  ...over,
});
const base = "/admin/dashboard";

test('file row: name escaped, size, the "Open" link and the note', () => {
  const { html } = filesBlock({ files: [file()], base, roles: [], back: "" });
  assert.ok(html.includes("эскиз &lt;b&gt;.png") && !html.includes("<b>.png"));
  assert.ok(html.includes("2,5 МБ") && html.includes("Тёма"));
  assert.ok(html.includes(`href="${base}/files/fabcdefghij2/open"`));
  assert.ok(html.includes(`href="${base}/3123"`));
});

test("deletion is a form inside a confirmation, with a note about 90 days", () => {
  const { html } = filesBlock({ files: [file()], base, roles: [], back: "3123" });
  assert.match(html, /<details class="file-del">[\s\S]*action="\/admin\/dashboard\/files\/fabcdefghij2\/delete"/);
  assert.ok(html.includes("уйдут через 90 дней") && html.includes('name="back" value="3123"'));
});

test("empty — empty(); without JS the upload form is hidden", () => {
  const { html } = filesBlock({ files: [], base, roles: [], back: "" });
  assert.ok(html.includes(t("files.emptyTitle")) && html.includes('id="file-form" hidden'));
  assert.ok(html.includes("png, jpg, webp, pdf, txt, json, md") && html.includes("10 МБ"));
});

test("in a thread the note is hidden in a field and not asked; on the board the number is a free field", () => {
  const thread = filesBlock({ files: [], noteId: 77, base, roles: [], back: "77" }).html;
  assert.ok(thread.includes('<input type="hidden" name="note_id" value="77">'));
  assert.ok(filesBlock({ files: [], base, roles: [], back: "" }).html.includes('name="note_id" inputmode="numeric"'));
});

test("more than a portion — the first 50 shown and a note", () => {
  const many = Array.from({ length: FILES_SHOWN + 1 }, (_, i) => file({ id: `f${String(i).padStart(10, "a")}` }));
  const { html } = filesBlock({ files: many, base, roles: [], back: "" });
  assert.equal((html.match(/<tr><td class="file-name">/g) || []).length, FILES_SHOWN);
  assert.ok(html.includes("Показаны последние 50"));
});

test("list not received — the reason on the page, not an empty page", () => {
  const { html } = filesBlock({ files: null, error: "нет связи", base, roles: [], back: "" });
  assert.ok(html.includes(t("files.failed", { error: "нет связи" })));
});
