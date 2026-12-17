// The premium emoji reference (docs/TG-EMOJI.md, the docs://tg-emoji resource): data — data/tg-emoji/core.json,
// the document is its mirror: scripts/tg-emoji.mjs builds the cards and the "intent → numbers" index. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RESOURCES } from "../functions/_lib/commands.mjs";
import { intentIndex, renderDoc, renderGen, GEN } from "../scripts/tg-emoji.mjs";

const root = new URL("../", import.meta.url);
const core = JSON.parse(fs.readFileSync(new URL("data/tg-emoji/core.json", root), "utf8"));
const doc = fs.readFileSync(new URL("docs/TG-EMOJI.md", root), "utf8");
const TONES = ["warm", "funny_ironic", "cute", "sad", "decor", "functional"];
const CATEGORIES = [
  "characters_fandom",
  "animals_memes",
  "hearts",
  "hands",
  "text_markers",
  "icons_objects",
  "sparkles_stars",
  "social_logos",
  "memes",
];

test('core.json: 70 emoji in order, unique ids, each with a meaning and "when to use"', () => {
  assert.equal(core.emoji.length, 70);
  assert.equal(core.count, core.emoji.length);
  assert.deepEqual(
    core.emoji.map((e) => e.n),
    Array.from({ length: 70 }, (_, i) => i + 1),
  );
  assert.equal(new Set(core.emoji.map((e) => e.id)).size, 70, "ids do not repeat");
  for (const e of core.emoji) {
    assert.match(e.id, /^\d{18,20}$/, `No.${e.n}: custom_emoji_id is a number`);
    assert.ok(e.fallback && e.name_ru, `No.${e.n}: fallback and name_ru are required`);
    for (const k of ["visual", "best_use", "avoid_when", "example"])
      assert.ok(typeof e[k] === "string" && e[k].trim(), `No.${e.n}: empty ${k}`);
    assert.ok(e.example.includes("{e}"), `No.${e.n}: the example has the emoji slot {e}`);
    assert.ok(
      Array.isArray(e.intents) && e.intents.length && e.intents.every((i) => /^[a-z_]+$/.test(i)),
      `No.${e.n}: intents is a non-empty list`,
    );
    assert.ok(e.tone === null || TONES.includes(e.tone), `No.${e.n}: a tone from the set's rules or null`);
    assert.ok(CATEGORIES.includes(e.category), `No.${e.n}: the set's category`);
  }
});

test("docs/TG-EMOJI.md mirrors core.json and the MCP resource docs://tg-emoji", () => {
  assert.equal(renderDoc(doc, core), doc, "cards and index lag behind the data: npm run emoji");
  const cards = [...doc.matchAll(/^### (\d+) · (.+)$/gm)];
  assert.deepEqual(
    cards.map((c) => Number(c[1])),
    core.emoji.map((e) => e.n),
    "a card per emoji",
  );
  const index = [...doc.matchAll(/^\| `([a-z_]+)` \| ([\d, ]+) \|$/gm)].map(([, i, ns]) => [
    i,
    ns.split(", ").map(Number),
  ]);
  assert.deepEqual(index, [...intentIndex(core)], 'the "intent → numbers" index matches intents');
  for (const e of core.emoji) for (const i of e.intents) assert.ok(intentIndex(core).get(i).includes(e.n));
  for (const t of TONES) {
    const line = doc.match(new RegExp(`^\\| \`${t}\` — .+? \\| (.+) \\|$`, "m"));
    assert.ok(line, `the document has tone ${t}`);
    assert.deepEqual(
      line[1]
        .split(", ")
        .map(Number)
        .sort((a, b) => a - b),
      core.emoji.filter((e) => e.tone === t).map((e) => e.n),
      `tone ${t}: numbers match`,
    );
  }
  assert.ok(doc.includes('<tg-emoji emoji-id="'), "the document shows the insertion");
  assert.ok(RESOURCES.some((r) => r.uri === "docs://tg-emoji" && r.file === "docs/TG-EMOJI.md"));
});

test("No.5 and No.44 verbatim as in Tyoma's file (thread #777)", () => {
  const card = (n) => doc.slice(doc.indexOf(`### ${n} · `), doc.indexOf(`### ${n + 1} · `));
  const five = card(5),
    fortyFour = card(44);
  assert.ok(five.includes("- **Когда ставить:** Объятия, уют, нежная дружба, «обнимаю», пожелание спокойной ночи."));
  assert.ok(five.includes("- **Не ставить:** Формальная переписка, конфликт."));
  assert.ok(five.includes("- **Пример:** Обнимаю тебя крепко {e}"));
  assert.ok(
    fortyFour.includes("- **Когда ставить:** Трогательная грусть, «я плачу, но улыбаюсь», безответная любовь, мольба."),
  );
  assert.ok(fortyFour.includes("- **Не ставить:** Шутки без драматизма; серьёзное горе."));
  assert.ok(fortyFour.includes("- **Пример:** Он не ответил на моё сообщение {e}"));
});

test("shared/tg-emoji.gen.mjs mirrors core.json (npm run emoji)", () => {
  assert.equal(fs.readFileSync(GEN, "utf8"), renderGen(core));
});
