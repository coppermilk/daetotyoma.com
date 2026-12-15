// The "where things are" reference: docs/MAP.md → the docs://map resource, the hash in start (map_hash, map_changed). Addresses
// in the «где» column must be alive: a reference that lies is worse than none. The control facts are those a role must not lose
// between runs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { COMMANDS, RESOURCES, LIVE_RESOURCES, MCP_INSTRUCTIONS } from "../functions/_lib/commands.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const MAP = read("docs/MAP.md");
const rows = MAP.split("\n")
  .filter((l) => l.startsWith("|") && !/^\|\s*(что|---)/.test(l))
  .map((l) =>
    l
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim()),
  );
const start = COMMANDS.find((c) => c.name === "start");

test("docs://map is an internal resource on docs/MAP.md, its address is named in the server instructions", () => {
  const r = RESOURCES.find((x) => x.uri === "docs://map");
  assert.ok(
    r && r.file === "docs/MAP.md" && r.internal === true,
    "the reference is internal: it is not on /developers/",
  );
  assert.ok(MCP_INSTRUCTIONS.includes("docs://map") && MCP_INSTRUCTIONS.includes("map_hash"));
});

test("reference rows: four columns, a DD.MM.YYYY date, the first row is Tyoma's drafts in @draft_tg", () => {
  assert.ok(rows.length >= 15, `rows: ${rows.length}`);
  for (const r of rows) {
    assert.equal(r.length, 4, `not four columns: ${r.join(" | ")}`);
    assert.ok(r.every(Boolean), `empty cell: ${r.join(" | ")}`);
    assert.match(r[3], /^\d{2}\.\d{2}\.\d{4}$/, r[0]);
  }
  assert.match(rows[0][0], /Черновики постов Тёмы/);
  assert.ok(rows[0][1].includes("@draft_tg") && rows[0][1].includes("`tg_drafts`"));
});

test("every address in the «где» column exists: a command, a file, a resource, an admin page, a script", () => {
  const cmds = new Set(COMMANDS.map((c) => c.name));
  const uris = new Set([...RESOURCES, ...LIVE_RESOURCES].map((r) => r.uri));
  const pkg = JSON.parse(read("package.json"));
  const admin = read("docs/ADMIN.md");
  const bad = [];
  for (const r of rows)
    for (const [, t] of r[1].matchAll(/`([^`]+)`/g)) {
      const ok =
        cmds.has(t) ||
        uris.has(t) ||
        t.startsWith("@") ||
        (/^(docs|data|scripts|src|shared)\//.test(t) && fs.existsSync(new URL(t, root))) ||
        ["AGENTS.md"].includes(t) ||
        (t.startsWith("/admin/") && admin.includes(t)) ||
        (t.startsWith("npm run ") && t.split(" ")[2] in pkg.scripts);
      if (!ok) bad.push(`${r[0]}: ${t}`);
    }
  assert.deepEqual(bad, [], `addresses missing from the repository or the registry: ${bad.join("; ")}`);
});

// 10 control facts: question → the reference row with the answer. A role that read the reference answers without a hint.
const FACTS = [
  ["Where are Tyoma's post drafts?", /Черновики постов[^|]*\|[^|]*@draft_tg/],
  ["What reads the drafts?", /`tg_drafts`/],
  ["How to attach a draft's photo to a post?", /draft_msg_id[^|]*`post_own`/],
  ["Who says «yes» to a channel post?", /audience-head или Тёма/],
  ["Where are the publishing queue and the videos from Drive?", /`autopost_queue`/],
  ["Where is the content plan and who edits it?", /\/admin\/content\/plan\/[^|]*\|\s*Тёма \(правит только он\)/],
  ["Where are the video subtitles?", /`subtitles`[^|]*`data\/subtitles\/`/],
  ["Where do the audience numbers come from?", /`src\/lib\/truth\.ts`/],
  ["Where are the team rules?", /`team:\/\/rules`/],
  ["Where are the team's roster and rights?", /команда `team`/],
];
test("control facts: the reference has a row answering every question", () => {
  for (const [q, re] of FACTS) assert.match(MAP, re, q);
  assert.equal(FACTS.length, 10);
});

test("the reference does not paste facts of other documents: no audience numbers and no secrets", () => {
  assert.ok(!/\b\d{3,}\s*(подписчик|просмотр)/i.test(MAP), "audience numbers come only from truth");
  assert.ok(!/dt_[a-f0-9]{8,}/.test(MAP));
});

test("start: map_hash always, map_changed only when a hash was passed; the reference text does not get into the answer", async () => {
  const mk = (text) => ({
    role: { id: "astro-dev", kind: "worker", skills: [] },
    client: { ua: "claude-code/2.1" },
    callGo: async (p) =>
      p.startsWith("/api/board/catchup")
        ? {
            ok: true,
            status: 200,
            data: {
              role: "astro-dev",
              since: "2026-12-11T10:00:00.000Z",
              counts: { queue: 0, overdue: 0, review: 0, handed: 0, replies: 0, events: 0 },
              queue: { items: [], more: 0 },
              events: { items: [], more: 0 },
              brief: null,
            },
          }
        : { ok: false, status: 404, data: { error: "not found" } },
    assets: async () => ({ docs: { team: { text: "# Регламент" }, map: { text } } }),
  });
  const first = await start.run(mk("# Где что лежит\nстрока"), { prompt_version: "5" });
  assert.ok(first.ok, first.error);
  assert.match(first.data.map_hash, /^[0-9a-f]{8}$/);
  assert.ok(!("map_changed" in first.data), "no hash passed — nothing to compare with");
  assert.ok(!JSON.stringify(first.data).includes("строка"), "the reference text is not pasted into the answer");
  const same = await start.run(mk("# Где что лежит\nстрока"), { map_hash: first.data.map_hash });
  assert.equal(same.data.map_changed, false);
  assert.equal(same.data.map_hash, first.data.map_hash);
  const changed = await start.run(mk("# Где что лежит\nновая строка"), { map_hash: first.data.map_hash });
  assert.equal(changed.data.map_changed, true);
  assert.notEqual(changed.data.map_hash, first.data.map_hash);
  assert.match(start.summary(changed.data), /справочник изменился.*docs:\/\/map/);
  const none = await start.run({ ...mk(""), assets: async () => ({ docs: { team: { text: "# Р" } } }) }, {});
  assert.ok(!("map_hash" in none.data), "no document in the build — no hash, no crash");
});
