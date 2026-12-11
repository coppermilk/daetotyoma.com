// Справочник премиум-эмодзи (docs/TG-EMOJI.md, ресурс docs://tg-emoji, задача №174): данные — data/tg-emoji/core.json,
// документ — их зеркало: карточки и указатель «намерение → номера» собирает scripts/tg-emoji.mjs (№182). Запуск: npm test.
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

test("core.json: 69 эмодзи по порядку, id уникальны, у каждого смысл и «когда ставить»", () => {
  assert.equal(core.emoji.length, 69);
  assert.equal(core.count, core.emoji.length);
  assert.deepEqual(
    core.emoji.map((e) => e.n),
    Array.from({ length: 69 }, (_, i) => i + 1),
  );
  assert.equal(new Set(core.emoji.map((e) => e.id)).size, 69, "id не повторяются");
  for (const e of core.emoji) {
    assert.match(e.id, /^\d{18,20}$/, `№${e.n}: custom_emoji_id — число`);
    assert.ok(e.fallback && e.name_ru, `№${e.n}: нужны fallback и name_ru`);
    for (const k of ["visual", "best_use", "avoid_when", "example"])
      assert.ok(typeof e[k] === "string" && e[k].trim(), `№${e.n}: пустое ${k}`);
    assert.ok(e.example.includes("{e}"), `№${e.n}: в примере есть место эмодзи {e}`);
    assert.ok(
      Array.isArray(e.intents) && e.intents.length && e.intents.every((i) => /^[a-z_]+$/.test(i)),
      `№${e.n}: intents — непустой список`,
    );
    assert.ok(e.tone === null || TONES.includes(e.tone), `№${e.n}: тон из правил набора или null`);
    assert.ok(CATEGORIES.includes(e.category), `№${e.n}: категория набора`);
  }
});

test("docs/TG-EMOJI.md — зеркало core.json и ресурс MCP docs://tg-emoji", () => {
  assert.equal(renderDoc(doc, core), doc, "карточки и указатель отстали от данных: npm run emoji");
  const cards = [...doc.matchAll(/^### (\d+) · (.+)$/gm)];
  assert.deepEqual(
    cards.map((c) => Number(c[1])),
    core.emoji.map((e) => e.n),
    "по карточке на эмодзи",
  );
  const index = [...doc.matchAll(/^\| `([a-z_]+)` \| ([\d, ]+) \|$/gm)].map(([, i, ns]) => [
    i,
    ns.split(", ").map(Number),
  ]);
  assert.deepEqual(index, [...intentIndex(core)], "указатель «намерение → номера» совпадает с intents");
  for (const e of core.emoji) for (const i of e.intents) assert.ok(intentIndex(core).get(i).includes(e.n));
  for (const t of TONES) {
    const line = doc.match(new RegExp(`^\\| \`${t}\` — .+? \\| (.+) \\|$`, "m"));
    assert.ok(line, `в документе есть тон ${t}`);
    assert.deepEqual(
      line[1]
        .split(", ")
        .map(Number)
        .sort((a, b) => a - b),
      core.emoji.filter((e) => e.tone === t).map((e) => e.n),
      `тон ${t}: номера совпадают`,
    );
  }
  assert.ok(doc.includes('<tg-emoji emoji-id="'), "документ показывает вставку");
  assert.ok(RESOURCES.some((r) => r.uri === "docs://tg-emoji" && r.file === "docs/TG-EMOJI.md"));
});

test("№5 и №44 — дословно с файлом Тёмы (тред #777)", () => {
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

test("shared/tg-emoji.gen.mjs — зеркало core.json (npm run emoji)", () => {
  assert.equal(fs.readFileSync(GEN, "utf8"), renderGen(core));
});
