// Role rating in Staff: the formula and places (shared/org.mjs), the badge on a graph node and the card row. Counting by the
// board — tests/board-db.test.mjs ("role rating"); the formula in words — docs/BOARD.md, «Рейтинг ролей».
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ratingScore, rankRoles, rated, RATING_WEIGHTS, MOVED_RE } from "../shared/org.mjs";
import { roleNumbers } from "../functions/_lib/team.mjs";
import { orgSection } from "../functions/_lib/org.mjs";
import { ADMIN_CSS } from "./setup/admin-css.mjs";
const ORG_CSS = ADMIN_CSS; // staff styles are in the shared file

const R = (id, kind, stats = {}, extra = {}) => ({
  id,
  name: id,
  kind,
  reports_to: kind === "owner" ? null : "admin",
  state: "active",
  mode: "agent",
  has_token: true,
  stats,
  ...extra,
});

test("score: weights as in docs/BOARD.md", () => {
  assert.deepEqual(RATING_WEIGHTS, { first_time: 3, metric_moved: 2, returned: -2, overdue: -1 });
  assert.equal(ratingScore({ first_time: 4, metric_moved: 1, returned: 2, overdue: 3 }), 12 + 2 - 4 - 3);
  assert.equal(ratingScore({}), 0);
  const doc = readFileSync(new URL("../docs/BOARD.md", import.meta.url), "utf8");
  assert.ok(
    doc.includes("## Рейтинг ролей") &&
      doc.includes("с первого раза × 3 + сдвиг метрики × 2 − возвраты × 2 − просрочки × 1"),
    "the formula is written in docs/BOARD.md",
  );
});

test("places: by score, on a tie — more first-time, fewer returns, id; people, the owner and planned roles are outside the rating", () => {
  const roles = [
    R("admin", "owner"),
    R("mail", "human"),
    R("helper", "worker", { first_time: 9 }, { mode: "human" }),
    R("plan", "worker", { first_time: 9 }, { state: "planned" }),
    R("gone", "worker", { first_time: 9 }, { state: "fired" }),
    R("b", "worker", { first_time: 2 }),
    R("a", "worker", { first_time: 2 }),
    R("c", "worker", { first_time: 3, returned: 1, overdue: 1 }),
    R("d", "lead", { metric_moved: 3 }),
    R("e", "worker", { first_time: 0, metric_moved: 0 }, { state: "paused" }),
  ];
  assert.deepEqual(
    roles.filter(rated).map((r) => r.id),
    ["b", "a", "c", "d", "e"],
  );
  const rank = rankRoles(roles);
  // a, b, c, d have 6 each: c (3 the first time) is above a and b (2 each, equal — by id), d (0) is below
  assert.deepEqual([...rank.keys()], ["c", "a", "b", "d", "e"]);
  assert.deepEqual(rank.get("a"), { score: 6, place: 2, of: 5 });
  // with equal score and "first time", the one with fewer returns is higher
  assert.deepEqual(
    [
      ...rankRoles([
        R("x", "worker", { first_time: 2, returned: 1, metric_moved: 1 }),
        R("y", "worker", { first_time: 2 }),
      ]).keys(),
    ],
    ["y", "x"],
  );
  assert.equal(rank.get("e").place, 5, "paused — hired, in the rating");
});

test("a «before → after» number in a report", () => {
  for (const t of ["переходы 19 → 40", "письма 3->6", "CTR 1,5% → 2,1%", "досмотр 40 % → 55 %"])
    assert.ok(MOVED_RE.test(t), t);
  for (const t of ["сделано", "см. №300 → PR", "было много → стало больше"]) assert.ok(!MOVED_RE.test(t), t);
});

test("Staff: the place on the graph node and the score breakdown in the card", () => {
  const lead = R(
    "lead",
    "lead",
    { first_time: 2, metric_moved: 1, returned: 1, overdue: 1, approved: 3, done: 3 },
    { rating: { score: 4, place: 1, of: 2 } },
  );
  const work = R("work", "worker", {}, { reports_to: "lead", rating: { score: 0, place: 2, of: 2 } });
  const html = orgSection({
    t: { days: 30, roles: [R("admin", "owner"), R("ceo", "ceo", {}, { rating: undefined }), lead, work] },
  });
  assert.ok(
    html.includes(
      '<span class="og-st og-rank top" title="рейтинг за 30 дней: 1-е место из 2, балл 4">место 1 из 2</span>',
    ),
    "first place is accented",
  );
  assert.ok(
    html.includes('<span class="og-st og-rank" title="рейтинг за 30 дней: 2-е место из 2, балл 0">место 2 из 2</span>'),
  );
  assert.ok(ORG_CSS.includes(".og-rank"), "the badge style exists");
  const nums = roleNumbers(lead, 30);
  assert.ok(
    nums.startsWith(
      '<div class="muted og-rate">рейтинг: <b>1-е место из 2</b> · балл +4 = с первого раза 2×3 + сдвиг метрики 1×2 − возвраты 1×2 − просрочки 1</div>',
    ),
    nums,
  );
  assert.ok(nums.includes("принято 3 (с первого раза 2)") && nums.includes('<span class="down">просрочено 1</span>'));
  assert.ok(!roleNumbers(R("x", "worker"), 30).includes("рейтинг:"), "no place — no rating line");
});
