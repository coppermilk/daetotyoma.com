// The role prompt template and the run start: the first line «шаблон vN», the order start → thread in tokenPrompt (curl — after
// initialize) and MCP_INSTRUCTIONS, the version check and the team rules hash in the catchup answer (the Pages wrapper,
// functions/_lib/commands.mjs). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tokenPrompt, PROMPT_VERSION, parsePromptVersion, promptCheck, rulesHash } from "../functions/_lib/team.mjs";
import { COMMANDS, MCP_INSTRUCTIONS } from "../functions/_lib/commands.mjs";

const ROLE = { id: "astro-dev", name: "Разработчик Astro", kind: "worker", dept: "site" };
const before = (text, a, b) => text.indexOf(a) >= 0 && text.indexOf(b) > text.indexOf(a);

test("tokenPrompt: первая строка — текущая версия шаблона, старт start → тред (curl'ом — сначала initialize), регламент только при смене хеша", () => {
  const p = tokenPrompt({ role: ROLE });
  assert.equal(p.split("\n")[0], `шаблон v${PROMPT_VERSION}`);
  assert.ok(Number.isInteger(PROMPT_VERSION) && PROMPT_VERSION >= 1);
  // native tools: the client does initialize itself, step 2 — start, then the thread; the curl fallback — initialize first
  assert.ok(/\n2\. start /.test(p) && before(p, "\n2. start", "\n3. Тред"), "порядок start → тред");
  assert.ok(!/\n2\. catchup/.test(p), "шаг 2 — не catchup");
  assert.match(p, /curl'ом \([^)]*первым — initialize\)/);
  assert.ok(!p.includes("tools/list"), "tools/list больше не обязательный старт");
  assert.ok(p.includes("prompt_version") && p.includes("rules_hash") && p.includes("brief_hash"));
  assert.ok(p.includes("только если rules_changed или хеша нет в памятке"), "регламент — по хешу");
  assert.ok(before(p, "\n2. start", "team://rules перечитай"), "регламент — после start, по хешу");
  assert.ok(
    /brief и skills приходят, только если изменились/.test(p) &&
      p.includes("threads — треды, которые назвал будильник"),
    "бриф и скиллы — только при смене, треды будильника — в ответе",
  );
  assert.ok(
    /memo[^\n]*регламент: <rules_hash из start>[^\n]*бриф: <brief_hash из start>/.test(p),
    "в конце — памятка с хешем регламента и хешем брифа, оба из start",
  );
  assert.ok(/\(start, board, board_post/.test(p), "в списке инструментов назван start");
  assert.ok(!p.includes("catchup"), "catchup в шаблоне больше не называется (с v5)");
});

test("MCP_INSTRUCTIONS: тот же порядок старта, без tools/list → team://rules → team", () => {
  assert.ok(
    before(MCP_INSTRUCTIONS, "Запуск роли команды: initialize → start", "тред, который назвал будильник"),
    "порядок initialize → start → тред",
  );
  assert.ok(MCP_INSTRUCTIONS.includes("хеш в ответе start изменился") && MCP_INSTRUCTIONS.includes("иначе не читай"));
  assert.ok(
    MCP_INSTRUCTIONS.includes("memo с rules_hash и brief_hash из start"),
    "памятка — с обоими хешами, как в шаблоне",
  );
  assert.ok(!MCP_INSTRUCTIONS.includes("tools/list"));
});

test("роль не читает про catchup: ни в инструкции сервера, ни в регламенте team://rules (с v5 старт — start везде)", () => {
  assert.ok(!MCP_INSTRUCTIONS.includes("catchup"), "инструкция сервера: catchup не назван");
  const team = readFileSync(new URL("../docs/TEAM.md", import.meta.url), "utf8");
  assert.ok(!team.includes("catchup"), "docs/TEAM.md: catchup не назван");
  assert.ok(team.includes("`initialize` → `start`"), "регламент: порядок initialize → start → тред");
});

test("версия шаблона: разбор номера и строка «шаблон устарел»", () => {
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
    "версию не передали — ни слова",
  );
  assert.equal(
    promptCheck(`v${PROMPT_VERSION + 5}`).prompt_outdated,
    `шаблон устарел: v${PROMPT_VERSION + 5} → v${PROMPT_VERSION}`,
  );
});

test("rulesHash: короткий, стабильный, меняется при смене текста", async () => {
  const a = await rulesHash("# Регламент команды\nтекст");
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.equal(await rulesHash("# Регламент команды\nтекст"), a);
  assert.notEqual(await rulesHash("# Регламент команды\nтекст."), a);
});

test("catchup: отдаёт prompt_version, rules_hash от текста team://rules, «шаблон устарел» и rules_changed", async () => {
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
  assert.equal(old.data.rules_hash, hash, "хеш — от того же текста, что отдаёт resources/read");
  assert.equal(old.data.prompt_outdated, `шаблон устарел: v0 → v${PROMPT_VERSION}`);
  assert.equal(old.data.rules_changed, true);
  assert.match(catchup.summary(old.data), /^шаблон устарел: v0 → v\d+; регламент изменился/);
  const fresh = await catchup.run(ctx, { prompt_version: String(PROMPT_VERSION), rules_hash: hash });
  assert.deepEqual([fresh.data.prompt_outdated, fresh.data.rules_changed], [null, false]);
  assert.match(catchup.summary(fresh.data), /^с 2026-11-27/);
  const first = await catchup.run(ctx, {});
  assert.ok(
    !("rules_changed" in first.data) && first.data.rules_hash === hash,
    "без хеша в памятке — просто текущий хеш",
  );
  const changed = await catchup.run(
    { ...ctx, assets: async () => ({ docs: { team: { text: RULES + "!" } } }) },
    { rules_hash: hash },
  );
  assert.equal(changed.data.rules_changed, true, "регламент поменялся — хеш другой");
});
