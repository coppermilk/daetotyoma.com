// Цвет графиков админки по итогу (shared/trend.mjs): конец выше начала — up (зелёный), ниже — down (красный), равно — flat.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trendOf } from "../shared/trend.mjs";
import { line, spark } from "../functions/_lib/ui.mjs";

const pts = (vs) => vs.map((v, i) => ({ d: `2026-12-${String(i + 1).padStart(2, "0")}`, v }));

test("trendOf: конец против начала, а не последний шаг", () => {
  assert.equal(trendOf([1, 2, 3]), "up");
  assert.equal(trendOf([3, 2, 1]), "down");
  assert.equal(trendOf([5, 5]), "flat");
  assert.equal(trendOf([1, 9, 4, 2]), "up", "сначала вверх, потом вниз — но конец выше начала");
  assert.equal(trendOf([4, 9, 3]), "down", "сначала вверх, потом вниз ниже старта — красный");
  assert.equal(trendOf([1]), "flat");
  assert.equal(trendOf([]), "flat");
  assert.equal(trendOf(null), "flat");
  assert.equal(trendOf([null, 2, "x", 5]), "up", "пустые значения пропускаются");
});

test("линия по дням и спарклайн получают класс и градиент по итогу", () => {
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

test("стили: зелёный и красный — токены --ok и --bad, градиенты есть и в шапке страницы", () => {
  const css = readFileSync(new URL("../public/admin/assets/admin.css", import.meta.url), "utf8");
  assert.match(css, /\.chart\.line\.up path\{stroke:var\(--ok\)/);
  assert.match(css, /\.chart\.line\.down path\{stroke:var\(--bad\)/);
  assert.match(css, /\.kspark\.down polyline\{stroke:var\(--bad\)\}/);
  const html = readFileSync(new URL("../functions/_lib/html.mjs", import.meta.url), "utf8");
  for (const k of ["up", "down", "flat"]) assert.match(html, new RegExp(`id="g-area-${k}"`));
});
