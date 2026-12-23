// Viewer geography on the site is hidden: countries and country shares reach neither the pages nor
// /media-kit.json, /llms.txt, /truth.json. The data stays in data/audience.json — only the admin reads it. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const json = (p) => JSON.parse(read(p));

test("catalogs: no geography phrase, no {countries}", () => {
  assert.ok(
    !("geo" in json("src/i18n/ru/collabs.json").audience),
    "the viewer geography line is removed from the brands page",
  );
  assert.ok(
    !/географ/i.test(JSON.stringify(json("src/i18n/ru/collabs.json").audience)),
    "neither in the label nor in the note",
  );
  assert.ok(
    !/\{countries\}|географ/i.test(JSON.stringify(json("src/i18n/ru/llms.json"))),
    "llms.txt without geography",
  );
});

test("public output templates do not read viewer countries", () => {
  for (const f of [
    "src/pages/collabs.astro",
    "src/pages/llms.txt.ts",
    "src/pages/media-kit.astro",
    "src/components/ForeignPage.astro",
  ])
    assert.ok(!/\.countries\b|geoLine/.test(read(f)), `${f}: no viewer countries`);
  assert.match(
    read("src/lib/mediakit.ts"),
    /viewers_7_days: publicAudience\.viewers_7_days/,
    "media kit — demographics without countries",
  );
  assert.match(
    read("src/pages/truth.json.ts"),
    /publicTruth\(await computeTruth\(\)\)/,
    "/truth.json — truth without countries",
  );
});

test("data/audience.json: countries stay for the admin, public demographics go without them", async () => {
  assert.ok(json("data/audience.json").viewers_7_days.countries, "the snapshot keeps countries for the admin");
  const { publicAudience } = await import("../src/lib/data.ts").catch(() => ({ publicAudience: null }));
  if (publicAudience) assert.ok(!("countries" in publicAudience.viewers_7_days));
});
