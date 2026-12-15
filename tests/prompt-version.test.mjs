// The role prompt template and the run start: the first line "template vN", the order start → thread in tokenPrompt (curl — after
// initialize) and MCP_INSTRUCTIONS, the version check and the team rules hash in the catchup answer (the Pages wrapper,
// functions/_lib/commands.mjs). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tokenPrompt, PROMPT_VERSION, parsePromptVersion, promptCheck, rulesHash } from "../functions/_lib/team.mjs";
import { COMMANDS, MCP_INSTRUCTIONS } from "../functions/_lib/commands.mjs";

const ROLE = { id: "astro-dev", name: "Разработчик Astro", kind: "worker", dept: "site" };
const before = (text, a, b) => text.indexOf(a) >= 0 && text.indexOf(b) > text.indexOf(a);

test("tokenPrompt: the first line is the current template version, start with start → thread (with curl — initialize first), team rules only when the hash changes", () => {
  const p = tokenPrompt({ role: ROLE });
  assert.equal(p.split("\n")[0], `шаблон v${PROMPT_VERSION}`);
  assert.ok(Number.isInteger(PROMPT_VERSION) && PROMPT_VERSION >= 1);
  // native tools: the client does initialize itself, step 2 — start, then the thread; the curl fallback — initialize first
  assert.ok(/\n2\. start /.test(p) && before(p, "\n2. start", "\n3. Тред"), "order start → thread");
  assert.ok(!/\n2\. catchup/.test(p), "step 2 is not catchup");
  assert.match(p, /curl'ом \([^)]*первым — initialize\)/);
  assert.ok(!p.includes("tools/list"), "tools/list is no longer a required start");
  assert.ok(p.includes("prompt_version") && p.includes("rules_hash") && p.includes("brief_hash"));
  assert.ok(p.includes("только если rules_changed или хеша нет в памятке"), "team rules by hash");
  assert.ok(before(p, "\n2. start", "team://rules перечитай"), "team rules after start, by hash");
  assert.ok(
    /brief и skills приходят, только если изменились/.test(p) &&
      p.includes("threads — треды, которые назвал будильник"),
    "brief and skills only on change, wake threads in the answer",
  );
  assert.ok(
    /memo[^\n]*регламент: <rules_hash из start>[^\n]*бриф: <brief_hash из start>/.test(p),
    "at the end — a memo with the team rules hash and the brief hash, both from start",
  );
  assert.ok(/\(start, board, board_post/.test(p), "start is named in the tool list");
  assert.ok(!p.includes("catchup"), "catchup is no longer named in the template (since v5)");
});

test("MCP_INSTRUCTIONS: the same start order, without tools/list → team://rules → team", () => {
  assert.ok(
    before(MCP_INSTRUCTIONS, "Запуск роли команды: initialize → start", "тред, который назвал будильник"),
    "order initialize → start → thread",
  );
  assert.ok(MCP_INSTRUCTIONS.includes("хеш в ответе start изменился") && MCP_INSTRUCTIONS.includes("иначе не читай"));
  assert.ok(
    MCP_INSTRUCTIONS.includes("memo с rules_hash и brief_hash из start"),
    "memo with both hashes, as in the template",
  );
  assert.ok(!MCP_INSTRUCTIONS.includes("tools/list"));
});

test("a role does not read about catchup: neither in the server instruction nor in the team://rules team rules (since v5 the start is start everywhere)", () => {
  assert.ok(!MCP_INSTRUCTIONS.includes("catchup"), "server instruction: catchup not named");
  const team = readFileSync(new URL("../docs/TEAM.md", import.meta.url), "utf8");
  assert.ok(!team.includes("catchup"), "docs/TEAM.md: catchup not named");
  assert.ok(team.includes("`initialize` → `start`"), "team rules: order initialize → start → thread");
});

test('template version: parsing the number and the "template is out of date" line', () => {
  assert.deepEqual(
    [
      parsePromptVersion(3),
      parsePromptVersion("v3"),
      parsePromptVersion("шаблон v3"),
      parsePromptVersion(""),
      parsePromptVersion(undefined),
    ],
    [3, 3, 3, null, null],
  );
  assert.deepEqual(promptCheck(PROMPT_VERSION), { prompt_version: PROMPT_VERSION, prompt_outdated: null });
  assert.deepEqual(
    promptCheck(undefined),
    { prompt_version: PROMPT_VERSION, prompt_outdated: null },
    "no version passed — not a word",
  );
  assert.equal(
    promptCheck(`v${PROMPT_VERSION + 5}`).prompt_outdated,
    `шаблон устарел: v${PROMPT_VERSION + 5} → v${PROMPT_VERSION}`,
  );
});

test("rulesHash: short, stable, changes when the text changes", async () => {
  const a = await rulesHash("# Регламент команды\nтекст");
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.equal(await rulesHash("# Регламент команды\nтекст"), a);
  assert.notEqual(await rulesHash("# Регламент команды\nтекст."), a);
});

test('catchup: gives prompt_version, rules_hash of the team://rules text, "template is out of date" and rules_changed', async () => {
  const catchup = COMMANDS.find((c) => c.name === "catchup");
  const RULES = "# Регламент команды\nправила";
  const go = {
    role: "astro-dev",
    since: "2026-11-27T00:00:00Z",
    memo: null,
    counts: { queue: 0, overdue: 0, review: 0, handed: 0, replies: 0, events: 0 },
  };
  const ctx = {
    role: { id: "astro-dev", kind: "worker" },
    callGo: async () => ({ ok: true, status: 200, data: go }),
    assets: async (p) => (p === "/admin/docs.json" ? { docs: { team: { uri: "team://rules", text: RULES } } } : null),
  };
  const hash = await rulesHash(RULES);
  const old = await catchup.run(ctx, { prompt_version: "v0", rules_hash: "deadbeef" });
  assert.ok(old.ok, old.error);
  assert.equal(old.data.prompt_version, PROMPT_VERSION);
  assert.equal(old.data.rules_hash, hash, "the hash is of the same text resources/read gives");
  assert.equal(old.data.prompt_outdated, `шаблон устарел: v0 → v${PROMPT_VERSION}`);
  assert.equal(old.data.rules_changed, true);
  assert.match(catchup.summary(old.data), /^шаблон устарел: v0 → v\d+; регламент изменился/);
  const fresh = await catchup.run(ctx, { prompt_version: String(PROMPT_VERSION), rules_hash: hash });
  assert.deepEqual([fresh.data.prompt_outdated, fresh.data.rules_changed], [null, false]);
  assert.match(catchup.summary(fresh.data), /^с 2026-11-27/);
  const first = await catchup.run(ctx, {});
  assert.ok(
    !("rules_changed" in first.data) && first.data.rules_hash === hash,
    "no hash in the memo — just the current hash",
  );
  const changed = await catchup.run(
    { ...ctx, assets: async () => ({ docs: { team: { text: RULES + "!" } } }) },
    { rules_hash: hash },
  );
  assert.equal(changed.data.rules_changed, true, "the team rules changed — a different hash");
});
