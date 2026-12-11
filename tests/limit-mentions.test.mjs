// Агент о лимитах Claude не знает (№302, №402, №403): в описаниях инструментов MCP — описание команды и её параметров, их каждый агент
// видит в tools/list — и в регламенте docs/TEAM.md (ресурс team://rules) нет слов о лимитах токенов, подписки или окна. Размеры («лимит 8 КБ», «Лимит 4000 символов») — можно.
// Без сети и базы. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COMMANDS } from "../functions/_lib/commands.mjs";

const CLAUDE_LIMIT =
  /исчерпа\S*\s+лимит|лимит\S*\s+(токен|Claude|подписк|окн)|(токен\S*|Claude)\s+лимит|лимит\S*\s+исчерпа/i;

/** Все строки описаний в схеме параметров, с путём до них. */
function descriptions(node, path, out) {
  if (!node || typeof node !== "object") return out;
  if (typeof node.description === "string") out.push([path, node.description]);
  for (const [key, value] of Object.entries(node))
    if (value && typeof value === "object") descriptions(value, `${path}.${key}`, out);
  return out;
}

test("описания команд реестра и их параметров не говорят о лимитах Claude", () => {
  const found = [];
  for (const c of COMMANDS) {
    const texts = [[`${c.name}.description`, c.description ?? ""], ...descriptions(c.input, `${c.name}.input`, [])];
    for (const [path, text] of texts)
      if (CLAUDE_LIMIT.test(text)) found.push(`${path}: …${text.match(CLAUDE_LIMIT)[0]}…`);
  }
  assert.deepEqual(found, []);
});

test("регламент docs/TEAM.md не говорит о лимитах Claude", () => {
  const rules = readFileSync(new URL("../docs/TEAM.md", import.meta.url), "utf8");
  const found = rules
    .split("\n")
    .flatMap((line, i) => (CLAUDE_LIMIT.test(line) ? [`docs/TEAM.md:${i + 1}: …${line.match(CLAUDE_LIMIT)[0]}…`] : []));
  assert.deepEqual(found, []);
});

test("проверка ловит фразу «до исчерпания лимитов» и пропускает размеры", () => {
  assert.ok(CLAUDE_LIMIT.test("Команда работает без пауз до исчерпания лимитов (решение Тёмы 01.12)."));
  assert.ok(CLAUDE_LIMIT.test("стоп по лимиту токенов Claude"));
  assert.ok(!CLAUDE_LIMIT.test("Лимит 4000 символов; повтор того же текста за 10 минут не плодит дубли."));
  assert.ok(!CLAUDE_LIMIT.test("вне лимита 8 КБ"));
});
