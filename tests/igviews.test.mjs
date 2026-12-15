// Last known Instagram reel views for the Content top (src/lib/igviews.ts): when insights do not answer,
// the videos are ranked by the snapshot data/instagram-views.json instead of dropping out. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { viewsOf, carryViews } from "../src/lib/igviews.ts";

const items = [
  { id: "a", views: null },
  { id: "b", views: null },
  { id: "new", views: null },
];
const snap = { as_of: "2026-11-20T12:20:41.156Z", views: { a: 100, b: 50 } };

test("фид без просмотров + снимок → просмотры из снимка по id, новый ролик без них", () => {
  const r = carryViews(items, snap);
  assert.equal(r.carried, true);
  assert.equal(r.as_of, snap.as_of);
  assert.deepEqual(
    r.items.map((i) => i.views),
    [100, 50, null],
  );
});

test("фид с просмотрами → как есть, снимка не трогаем; без снимка — как есть", () => {
  const fresh = [
    { id: "a", views: 120 },
    { id: "b", views: null },
  ];
  assert.deepEqual(carryViews(fresh, snap), { items: fresh, carried: false, as_of: null });
  assert.deepEqual(carryViews(items, null), { items, carried: false, as_of: null });
  assert.deepEqual(carryViews(items, { as_of: null, views: {} }), { items, carried: false, as_of: null });
});

test("viewsOf: просмотры по id, null без единого просмотра", () => {
  assert.deepEqual(
    viewsOf([
      { id: "a", views: 1 },
      { id: "b", views: null },
    ]),
    { a: 1 },
  );
  assert.equal(viewsOf(items), null);
});

test("снимок в репозитории: есть, с датой и просмотрами рилсов", () => {
  const s = JSON.parse(fs.readFileSync(new URL("../data/instagram-views.json", import.meta.url), "utf8"));
  assert.ok(s.as_of && Object.keys(s.views).length >= 50, "data/instagram-views.json — последние известные просмотры");
  assert.ok(Object.values(s.views).every((v) => Number.isInteger(v) && v >= 0));
});
