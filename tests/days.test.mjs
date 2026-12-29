// Calendar days (shared/days.mjs): the Vienna day of a moment, day arithmetic, and no new private copies of either. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { addDays, viennaDay } from "../shared/days.mjs";

test("viennaDay: ms, ISO and Date give one day; midnight in Vienna is 23:00 UTC in winter and 22:00 in summer", () => {
  const winter = "2026-12-09T23:00:00.000Z";
  assert.equal(viennaDay(winter), "2026-12-10");
  assert.equal(viennaDay(Date.parse(winter)), "2026-12-10");
  assert.equal(viennaDay(new Date(winter)), "2026-12-10");
  assert.equal(viennaDay("2026-12-09T22:59:59.999Z"), "2026-12-09");
  assert.equal(viennaDay("2026-06-18T22:00:00.000Z"), "2026-06-19");
  assert.equal(viennaDay("2026-06-18T21:59:59.999Z"), "2026-06-18");
});

test("addDays: over a month, a year, a leap day and the days the clocks change; back and by zero", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-03-28", 2), "2026-03-30");
  assert.equal(addDays("2026-10-24", 2), "2026-10-26");
  assert.equal(addDays("2027-01-01", -1), "2026-12-31");
  assert.equal(addDays("2026-12-24", 0), "2026-12-24");
});

/** Files that still define a helper of their own under these names. Only shrinks: a file cleaned up is removed from the list.
 *  board, wake and team are guarded files (changed only with Tyoma's word); viennaDay of publish and admin-usage returns more than the day. */
const LEFT = [
  "functions/_lib/admin-usage.mjs: viennaDay",
  "functions/_lib/publish.mjs: viennaDay",
  "functions/_lib/team.mjs: addDays",
  "functions/_lib/team.mjs: dayIn",
  "workers/go/src/board.mjs: addDays",
  "workers/go/src/board.mjs: viennaDay",
  "workers/go/src/wake.mjs: viennaDate",
];

test("no new copies of the day helpers in shared, functions and workers", () => {
  const found = [];
  for (const root of ["shared", "functions", "workers"])
    for (const file of fs.readdirSync(root, { recursive: true })) {
      const name = path.join(root, String(file));
      if (!/\.m?js$/.test(name) || name.includes("node_modules") || name === path.join("shared", "days.mjs")) continue;
      const code = fs.readFileSync(name, "utf8");
      for (const m of code.matchAll(
        /^(?:export )?(?:const|function) (addDays|dayIn|vienna(?:Day|Date|Today|DayOf))\b/gm,
      ))
        found.push(`${name.split(path.sep).join("/")}: ${m[1]}`);
    }
  assert.deepEqual(found.sort(), LEFT);
});
