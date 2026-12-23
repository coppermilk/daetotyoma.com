// One rule «who edits whose brief» (shared/brief-rights.mjs): the check follows the table, and every text that speaks of it
// carries the table's sentences or says nothing contradicting them. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { BRIEF_RIGHTS } from "../shared/brief-rights.mjs";
import { BRIEF_RULE, BRIEF_RULE_SENTENCES, BRIEF_RULE_NOT_GRANTABLE } from "../shared/phrases/ru/brief-rule.mjs";
import { mayEditBrief } from "../workers/go/src/team.mjs";
import { FORBIDDEN } from "../shared/grants.mjs";
import commands from "../shared/phrases/ru/admin/commands.mjs";
import mcp from "../shared/phrases/ru/admin/mcp.mjs";
import role from "../shared/phrases/ru/admin/role.mjs";
import teamRefusals from "../shared/phrases/ru/refusals/team.mjs";
import { tokenPrompt } from "../functions/_lib/team.mjs";

const owner = { id: "admin", kind: "owner", state: "active" };
const ceo = { id: "ceo", kind: "ceo", state: "active", reports_to: "admin" };
const lead = { id: "lead", kind: "lead", state: "active", reports_to: "ceo" };
const dev = { id: "dev", kind: "worker", state: "active", reports_to: "lead" };
const other = { id: "other", kind: "worker", state: "active", reports_to: "lead" };

test("every row of the table has a sentence, and the rule lists them all", () => {
  assert.deepEqual(Object.keys(BRIEF_RULE_SENTENCES).sort(), BRIEF_RIGHTS.map((r) => r.id).sort());
  for (const row of BRIEF_RIGHTS) assert.ok(BRIEF_RULE.includes(BRIEF_RULE_SENTENCES[row.id]), row.id);
  assert.ok(BRIEF_RULE.includes(BRIEF_RULE_NOT_GRANTABLE));
});

test("mayEditBrief: ceo any incl. own, a boss its reports, a role itself, nobody else", () => {
  assert.ok(mayEditBrief(owner, dev) && mayEditBrief(ceo, dev) && mayEditBrief(ceo, ceo));
  assert.ok(mayEditBrief(lead, dev) && mayEditBrief(dev, dev));
  assert.ok(!mayEditBrief(dev, other) && !mayEditBrief(dev, lead) && !mayEditBrief(lead, ceo));
  assert.ok(!mayEditBrief(ceo, owner) && !mayEditBrief(ceo, { ...dev, state: "fired" }));
});

test("a brief cannot be granted: team_brief is on the forbidden list", () => {
  assert.ok(FORBIDDEN.includes("team_brief"));
});

test("commands and instructions carry the rule and none says «only Tyoma edits a brief»", () => {
  for (const key of ["team_brief.description", "brief_propose.description", "role_brief.description"])
    assert.ok(commands[key].includes(BRIEF_RULE), key);
  assert.equal(teamRefusals.brief_denied, BRIEF_RULE);
  assert.equal(role.briefEditor, BRIEF_RULE);
  const stale =
    /(?:правит|правят) только Тёма|бриф себе — только Тёма|свой бриф[^.;]{0,30}не правит|бриф ceo[^.;]{0,30}только Тёма/i;
  const surfaces = { ...commands, ...mcp, ...role, ...teamRefusals };
  for (const [key, text] of Object.entries(surfaces)) {
    if (typeof text !== "string" || key.startsWith("team_hire") || key.startsWith("team_update")) continue;
    assert.ok(!stale.test(text.replaceAll(BRIEF_RULE, "")), `${key}: contradicts BRIEF_RIGHTS`);
  }
});

test("docs point at the table instead of repeating the rule", () => {
  for (const file of ["docs/MCP.md", "docs/SECURITY.md", "workers/go/README.md"])
    assert.ok(fs.readFileSync(file, "utf8").includes("BRIEF_RIGHTS"), file);
});

test("the role prompt template and docs/TEAM.md follow the table", () => {
  const prompt = tokenPrompt();
  assert.ok(
    prompt.includes("brief_propose") &&
      !/\u043f\u0440\u0430\u0432\u0438\u0442 \u0442\u043e\u043b\u044c\u043a\u043e \u0422\u0451\u043c\u0430/.test(
        prompt,
      ),
  );
  const team = fs.readFileSync("docs/TEAM.md", "utf8");
  assert.ok(team.includes("BRIEF_RIGHTS") && !/ceo \u043d\u0435 \u043f\u0440\u0430\u0432\u0438\u0442/.test(team));
});
