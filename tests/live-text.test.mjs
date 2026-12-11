// Живой текст (docs/LIVE-TEXT.md, ресурс docs://live-text, задача №192): документ на месте, отдаётся MCP,
// на него ссылаются правила текстов канала (docs://tg-emoji) и docs://mcp. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RESOURCES } from "../functions/_lib/commands.mjs";

const root = new URL("../", import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");

test("docs/LIVE-TEXT.md — ресурс MCP docs://live-text, на него ссылаются правила текстов", () => {
  const doc = read("docs/LIVE-TEXT.md");
  for (const h of [
    "## Главное",
    "## Признаки и чем заменить",
    "## Проверка перед отправкой",
    "## Как мерить",
    "## Что нравится и за что привязываются",
    "## Источники",
  ]) {
    assert.ok(doc.includes(h), `в документе нет раздела ${h}`);
  }
  const likes = doc.slice(doc.indexOf("## Что нравится и за что привязываются"), doc.indexOf("\n## Источники"));
  for (const h of ["### Рекомендуется", "### Нельзя", "### Источники к этому разделу"]) {
    assert.ok(likes.includes(h), `в разделе «Что нравится» нет ${h}`);
  }
  assert.ok(
    doc.indexOf("## Как мерить") < doc.indexOf("## Что нравится и за что привязываются"),
    "раздел «Что нравится» — после «Как мерить»",
  );
  const r = RESOURCES.find((x) => x.uri === "docs://live-text");
  assert.ok(
    r && r.file === "docs/LIVE-TEXT.md" && r.internal === true,
    "docs://live-text — внутренний ресурс с docs/LIVE-TEXT.md",
  );
  assert.ok(read("docs/TG-EMOJI.md").includes("docs://live-text"), "правила текстов канала ссылаются на документ");
  assert.ok(read("docs/MCP.md").includes("docs://live-text"), "docs://mcp называет ресурс");
});
