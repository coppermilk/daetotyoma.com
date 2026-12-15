// Блок «Файлы» админки (задача №686): список, пустое состояние, поля загрузки, удаление с подтверждением.
import test from "node:test";
import assert from "node:assert/strict";
import { filesBlock, FILES_SHOWN } from "../functions/_lib/files-page.mjs";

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

test("строка файла: имя экранировано, размер, ссылка «Открыть» и заметка", () => {
  const { html } = filesBlock({ files: [file()], base, roles: [], back: "" });
  assert.ok(html.includes("эскиз &lt;b&gt;.png") && !html.includes("<b>.png"));
  assert.ok(html.includes("2,5 МБ") && html.includes("Тёма"));
  assert.ok(html.includes(`href="${base}/files/fabcdefghij2/open"`));
  assert.ok(html.includes(`href="${base}/3123"`));
});

test("удаление — форма внутри подтверждения, с пометкой про 90 дней", () => {
  const { html } = filesBlock({ files: [file()], base, roles: [], back: "3123" });
  assert.match(html, /<details class="file-del">[\s\S]*action="\/admin\/dashboard\/files\/fabcdefghij2\/delete"/);
  assert.ok(html.includes("уйдут через 90 дней") && html.includes('name="back" value="3123"'));
});

test("пусто — empty(); без JS форма загрузки скрыта", () => {
  const { html } = filesBlock({ files: [], base, roles: [], back: "" });
  assert.ok(html.includes("Файлов пока нет") && html.includes('id="file-form" hidden'));
  assert.ok(html.includes("png, jpg, webp, pdf, txt, json, md") && html.includes("10 МБ"));
});

test("в треде заметка скрыта в поле и не спрашивается; на доске номер — свободное поле", () => {
  const thread = filesBlock({ files: [], noteId: 77, base, roles: [], back: "77" }).html;
  assert.ok(thread.includes('<input type="hidden" name="note_id" value="77">'));
  assert.ok(filesBlock({ files: [], base, roles: [], back: "" }).html.includes('name="note_id" inputmode="numeric"'));
});

test("больше порции — показаны первые 50 и пометка", () => {
  const many = Array.from({ length: FILES_SHOWN + 1 }, (_, i) => file({ id: `f${String(i).padStart(10, "a")}` }));
  const { html } = filesBlock({ files: many, base, roles: [], back: "" });
  assert.equal((html.match(/<tr><td class="file-name">/g) || []).length, FILES_SHOWN);
  assert.ok(html.includes("Показаны последние 50"));
});

test("список не получен — причина на странице, не пустая страница", () => {
  const { html } = filesBlock({ files: null, error: "нет связи", base, roles: [], back: "" });
  assert.ok(html.includes("Файлы не получены: нет связи"));
});
