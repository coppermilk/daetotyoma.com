// An agent does not know about Claude limits: MCP tool descriptions — the command's description and its params, which every agent
// sees in tools/list — and the team rules docs/TEAM.md (resource team://rules) have no words about token, subscription or window limits.
// Sizes (an 8 KB limit, a 4000-character limit) are fine. No network or database. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COMMANDS } from "../functions/_lib/commands.mjs";

const CLAUDE_LIMIT =
  /исчерпа\S*\s+лимит|лимит\S*\s+(токен|Claude|подписк|окн)|(токен\S*|Claude)\s+лимит|лимит\S*\s+исчерпа/i;

/** Every description string in the params schema, with its path. */
function descriptions(node, path, out) {
  if (!node || typeof node !== "object") return out;
  if (typeof node.description === "string") out.push([path, node.description]);
  for (const [key, value] of Object.entries(node))
    if (value && typeof value === "object") descriptions(value, `${path}.${key}`, out);
  return out;
}

test("registry command descriptions and their params say nothing about Claude limits", () => {
  const found = [];
  for (const c of COMMANDS) {
    const texts = [[`${c.name}.description`, c.description ?? ""], ...descriptions(c.input, `${c.name}.input`, [])];
    for (const [path, text] of texts)
      if (CLAUDE_LIMIT.test(text)) found.push(`${path}: …${text.match(CLAUDE_LIMIT)[0]}…`);
  }
  assert.deepEqual(found, []);
});

test("the team rules docs/TEAM.md say nothing about Claude limits", () => {
  const rules = readFileSync(new URL("../docs/TEAM.md", import.meta.url), "utf8");
  const found = rules
    .split("\n")
    .flatMap((line, i) => (CLAUDE_LIMIT.test(line) ? [`docs/TEAM.md:${i + 1}: …${line.match(CLAUDE_LIMIT)[0]}…`] : []));
  assert.deepEqual(found, []);
});

test("the check catches the until-limits-run-out phrase and lets sizes through", () => {
  assert.ok(CLAUDE_LIMIT.test("Команда работает без пауз до исчерпания лимитов (решение Тёмы 01.12)."));
  assert.ok(CLAUDE_LIMIT.test("стоп по лимиту токенов Claude"));
  assert.ok(!CLAUDE_LIMIT.test("Лимит 4000 символов; повтор того же текста за 10 минут не плодит дубли."));
  assert.ok(!CLAUDE_LIMIT.test("вне лимита 8 КБ"));
});
