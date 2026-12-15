// Live text (docs/LIVE-TEXT.md, the docs://live-text resource): the document is in place, MCP serves it,
// the channel text rules (docs://tg-emoji) and docs://mcp link to it. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RESOURCES } from "../functions/_lib/commands.mjs";

const root = new URL("../", import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");

test("docs/LIVE-TEXT.md is the MCP resource docs://live-text, the text rules link to it", () => {
  const doc = read("docs/LIVE-TEXT.md");
  for (const h of [
    "## Главное",
    "## Признаки и чем заменить",
    "## Проверка перед отправкой",
    "## Как мерить",
    "## Что нравится и за что привязываются",
    "## Источники",
  ]) {
    assert.ok(doc.includes(h), `the document has no section ${h}`);
  }
  const likes = doc.slice(doc.indexOf("## Что нравится и за что привязываются"), doc.indexOf("\n## Источники"));
  for (const h of ["### Рекомендуется", "### Нельзя", "### Источники к этому разделу"]) {
    assert.ok(likes.includes(h), `the «Что нравится» section has no ${h}`);
  }
  assert.ok(
    doc.indexOf("## Как мерить") < doc.indexOf("## Что нравится и за что привязываются"),
    "the «Что нравится» section comes after «Как мерить»",
  );
  const r = RESOURCES.find((x) => x.uri === "docs://live-text");
  assert.ok(
    r && r.file === "docs/LIVE-TEXT.md" && r.internal === true,
    "docs://live-text is an internal resource with docs/LIVE-TEXT.md",
  );
  assert.ok(read("docs/TG-EMOJI.md").includes("docs://live-text"), "the channel text rules link to the document");
  assert.ok(read("docs/MCP.md").includes("docs://live-text"), "docs://mcp names the resource");
});
