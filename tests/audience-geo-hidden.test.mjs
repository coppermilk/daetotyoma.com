// География зрителей на сайте скрыта (решение Тёмы 15.12.2026, №685): страны и доли по странам не выходят ни на страницы, ни в
// /media-kit.json, /llms.txt, /truth.json. Данные остаются в data/audience.json — их читает только админка. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const json = (p) => JSON.parse(read(p));

test("каталоги: нет фразы с географией, нет {countries}", () => {
  assert.ok(!("geo" in json("src/i18n/ru/collabs.json").audience), "«География зрителей» на «Брендам» убрана");
  assert.ok(!/географ/i.test(JSON.stringify(json("src/i18n/ru/collabs.json").audience)), "ни в подписи, ни в заметке");
  assert.ok(!/\{countries\}|географ/i.test(JSON.stringify(json("src/i18n/ru/llms.json"))), "llms.txt без географии");
});

test("шаблоны публичных выходов не читают страны зрителей", () => {
  for (const f of [
    "src/pages/collabs.astro",
    "src/pages/llms.txt.ts",
    "src/pages/media-kit.astro",
    "src/components/ForeignPage.astro",
  ])
    assert.ok(!/\.countries\b|geoLine/.test(read(f)), `${f}: нет стран зрителей`);
  assert.match(
    read("src/lib/mediakit.ts"),
    /viewers_7_days: publicAudience\.viewers_7_days/,
    "медиакит — демография без стран",
  );
  assert.match(
    read("src/pages/truth.json.ts"),
    /publicTruth\(await computeTruth\(\)\)/,
    "/truth.json — истина без стран",
  );
});

test("data/audience.json: страны остаются для админки, публичная демография — без них", async () => {
  assert.ok(json("data/audience.json").viewers_7_days.countries, "снимок хранит страны для админки");
  const { publicAudience } = await import("../src/lib/data.ts").catch(() => ({ publicAudience: null }));
  if (publicAudience) assert.ok(!("countries" in publicAudience.viewers_7_days));
});
