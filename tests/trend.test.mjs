// Admin chart colour by result (shared/trend.mjs): end above start — up (green), below — down (red), equal — flat.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trendOf } from "../shared/trend.mjs";
import { line, spark } from "../functions/_lib/ui.mjs";

const pts = (vs) => vs.map((v, i) => ({ d: `2026-12-${String(i + 1).padStart(2, "0")}`, v }));

test("trendOf: the end against the start, not the last step", () => {
  assert.equal(trendOf([1, 2, 3]), "up");
  assert.equal(trendOf([3, 2, 1]), "down");
  assert.equal(trendOf([5, 5]), "flat");
  assert.equal(trendOf([1, 9, 4, 2]), "up", "up first, then down — but the end is above the start");
  assert.equal(trendOf([4, 9, 3]), "down", "up first, then down below the start — red");
  assert.equal(trendOf([1]), "flat");
  assert.equal(trendOf([]), "flat");
  assert.equal(trendOf(null), "flat");
  assert.equal(trendOf([null, 2, "x", 5]), "up", "empty values are skipped");
});

test("the daily line and the sparkline get a class and a gradient by the result", () => {
  const down = line(pts([10, 12, 7]), "падение");
  assert.match(down, /class="chart line down"/);
  assert.match(down, /url\(#g-area-down\)/);
  const up = line(pts([7, 6, 9]), "рост");
  assert.match(up, /class="chart line up"/);
  assert.match(line(pts([3, 5, 3]), "ровно"), /class="chart line flat"/);
  assert.match(spark([9, 8, 3]), /class="kspark down"/);
  assert.match(spark([1, 2, 3]), /class="kspark up"/);
  assert.match(spark([2, 5, 2]), /class="kspark flat"/);
});

test("styles: green and red are the --ok and --bad tokens, the gradients are in the page head too", () => {
  const css = readFileSync(new URL("../public/admin/assets/admin.css", import.meta.url), "utf8");
  assert.match(css, /\.chart\.line\.up path\{stroke:var\(--ok\)/);
  assert.match(css, /\.chart\.line\.down path\{stroke:var\(--bad\)/);
  assert.match(css, /\.kspark\.down polyline\{stroke:var\(--bad\)\}/);
  const html = readFileSync(new URL("../functions/_lib/html.mjs", import.meta.url), "utf8");
  for (const k of ["up", "down", "flat"]) assert.match(html, new RegExp(`id="g-area-${k}"`));
});
