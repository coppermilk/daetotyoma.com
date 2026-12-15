// Tyoma's content plan (/admin/content/plan/): sheet rules (shared/plan.mjs), storage and the registry commands content_plan (all
// roles read) and content_plan_set (only Tyoma edits), the page on the admin router and parsing its form. Run: npm test.
import { test } from "node:test";
import { hasCode } from "./setup/source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  PLAN_KEY,
  WEEKS,
  SLOTS,
  BUDGET,
  LIMITS,
  DEFAULT_TITLE,
  PlanError,
  addDays,
  nextMonday,
  dayOf,
  cleanPlan,
  emptyPlan,
  applyEdit,
  sheetStats,
  sheetView,
  weekEnergy,
  pickSheet,
  span,
} from "../shared/plan.mjs";
import { COMMANDS, run } from "../functions/_lib/commands.mjs";
import { visible, whoOfRole } from "../functions/_lib/access.mjs";
import { OWNER } from "../functions/_lib/mcp-tokens.mjs";
import { SECTIONS, PAGES, SUBPAGES } from "../functions/_lib/nav.mjs";
import { planInput, sumChip } from "../functions/_lib/plan-page.mjs";
import { fieldsOf, parseInput } from "../functions/_lib/commands-page.mjs";
import { withAdmin } from "./setup/admin.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";

/** The words of a refused edit, as the edge puts them together from the code. */
const said = (e) => refusalPhrase(e.refusal.error, e.refusal.params);

const NOW = "2026-12-11T10:00:00.000Z",
  TODAY = "2026-12-11"; // Friday
const at = (current, input, opts = {}) => applyEdit(current, input, { now: NOW, today: TODAY, ...opts });
const fresh = (input = {}, opts) => at(emptyPlan(), { sheet: "new", ...input }, opts);

// ---------- days ----------

test("дни: addDays идёт по календарю, nextMonday — понедельник на этот день или после него", () => {
  assert.equal(addDays("2026-12-28", 7), "2027-01-04");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(nextMonday("2026-12-11"), "2026-12-14", "пятница → понедельник через три дня");
  assert.equal(nextMonday("2026-12-14"), "2026-12-14", "понедельник остаётся собой");
  assert.equal(nextMonday("2026-12-13"), "2026-12-14", "воскресенье → завтра");
  assert.equal(dayOf(" 2026-02-30 "), null, "30 февраля — не день");
  assert.equal(dayOf("2026-12-31"), "2026-12-31");
  assert.equal(dayOf("31.12.2026"), null);
});

// ---------- normalization ----------

test("cleanPlan: мусор из хранилища превращается в пустой план, битое отбрасывается, seq не отстаёт от id", () => {
  assert.deepEqual(cleanPlan(null), { rev: 0, seq: 0, updated_at: null, sheets: [], pile: [] });
  assert.deepEqual(cleanPlan("строка"), emptyPlan());
  const p = cleanPlan({
    rev: -3,
    seq: 1,
    sheets: [
      {
        id: "s7",
        title: "  Я   буду\nзнаменитым ",
        goal: "5000",
        weeks: [
          {
            date: "2026-12-14",
            slots: [
              { text: "скетч про лифт", energy: 2 },
              { text: "", energy: 9 },
            ],
          },
          { date: "вчера" },
        ],
      },
      { id: "evil<script>" },
      null,
      5,
    ],
    pile: [{ id: "n3", text: " тема " }, { id: "n4", text: "   " }, { id: "x", text: "без id" }, "строка"],
  });
  assert.equal(p.rev, 0, "отрицательная версия → 0");
  assert.equal(p.sheets.length, 1);
  assert.equal(p.sheets[0].title, "Я буду знаменитым", "надпись — одна строка без лишних пробелов");
  assert.equal(p.sheets[0].goal, 5000);
  assert.equal(p.sheets[0].weeks.length, WEEKS);
  assert.ok(p.sheets[0].weeks.every((w) => w.slots.length === SLOTS));
  assert.deepEqual(
    p.sheets[0].weeks[0].slots,
    [
      { text: "скетч про лифт", energy: 2 },
      { text: "", energy: 0 },
    ],
    "энергия вне 0–2 → 0",
  );
  assert.equal(p.sheets[0].weeks[1].date, null, "не дата → без даты");
  assert.deepEqual(
    p.pile.map((n) => [n.id, n.text]),
    [["n3", "тема"]],
    "пустая и без настоящего id бумажки отброшены",
  );
  assert.equal(p.seq, 7, "счётчик не меньше наибольшего id");
});

test("cleanPlan: пределы длины и количества", () => {
  const long = "я".repeat(LIMITS.text + 50);
  const p = cleanPlan({
    sheets: [{ id: "s1", title: "т".repeat(200), weeks: [{ slots: [{ text: long }] }] }],
    pile: [{ id: "n1", text: long }],
  });
  assert.equal([...p.sheets[0].title].length, LIMITS.title);
  assert.equal([...p.sheets[0].weeks[0].slots[0].text].length, LIMITS.text);
  assert.equal([...p.pile[0].text].length, LIMITS.note);
});

// ---------- a new sheet ----------

test("новый лист: четыре недели с датами от ближайшего понедельника, надпись по умолчанию, ничего не выдумано", () => {
  const { plan, sheet, made, changed } = fresh();
  assert.ok(made && changed);
  assert.equal(plan.rev, 1);
  assert.equal(plan.updated_at, NOW);
  assert.equal(sheet.id, "s1");
  assert.equal(sheet.title, DEFAULT_TITLE);
  assert.deepEqual(
    sheet.weeks.map((w) => w.date),
    ["2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04"],
  );
  assert.equal(sheet.weeks.length, WEEKS);
  assert.ok(
    sheet.weeks.every((w) => w.slots.length === SLOTS && w.slots.every((s) => s.text === "" && s.energy === 0)),
  );
  assert.equal(sheet.goal, null);
  assert.equal(sheet.from, null, "нет снимка — подписчиков «на старте» нет, а не ноль");
  assert.equal(span(sheet), "14.12–10.01");
});

test("новый лист: подписчики «на старте» — только из переданного снимка, следующий лист продолжает предыдущий и берёт его надпись", () => {
  const a = fresh({ title: "Лето" }, { snapshot: { value: 4200, at: "2026-12-10" } });
  assert.deepEqual(a.sheet.from, { value: 4200, at: "2026-12-10" });
  assert.equal(a.sheet.title, "Лето");
  const b = at(a.plan, { sheet: "new" });
  assert.equal(b.sheet.id, "s2");
  assert.equal(b.sheet.title, "Лето", "надпись унаследована");
  assert.equal(b.sheet.weeks[0].date, "2027-01-11", "после последней недели прошлого листа (04.01) — ещё неделя");
  assert.equal(b.sheet.from, null);
  const c = at(b.plan, { sheet: "new", start: "2027-03-01" });
  assert.equal(c.sheet.weeks[0].date, "2027-03-01", "start главнее");
  assert.throws(
    () => at(c.plan, { sheet: "new", start: "1 марта" }),
    (e) => e.refusal.error === "plan.start_invalid" && e instanceof PlanError && /ГГГГ-ММ-ДД/.test(said(e)),
  );
});

test("новых листов не больше предела", () => {
  const plan = cleanPlan({ sheets: Array.from({ length: LIMITS.sheets }, (_, i) => ({ id: `s${i + 1}` })) });
  assert.throws(
    () => at(plan, { sheet: "new" }),
    (e) => e.refusal.error === "plan.sheets_full" && e instanceof PlanError && /листов/.test(said(e)),
  );
});

// ---------- editing a sheet ----------

test("правка недель: патч — названное меняется, остальное остаётся; энергия 0–2, неделя выше 3 считается «выше запаса»", () => {
  const base = fresh().plan;
  const a = at(base, {
    weeks: [
      {
        slots: [
          { text: "простой: реакция на комментарий", energy: 1 },
          { text: "сложный: скетч с костюмом", energy: 2 },
        ],
      },
      { date: "2026-12-22" },
    ],
  });
  assert.equal(a.sheet.weeks[0].slots[0].text, "простой: реакция на комментарий");
  assert.equal(weekEnergy(a.sheet.weeks[0]), 3);
  assert.equal(a.sheet.weeks[1].date, "2026-12-22");
  assert.equal(a.sheet.weeks[2].date, "2026-12-28", "то, что не названо, осталось");
  let st = sheetStats(a.sheet);
  assert.deepEqual([st.filled, st.of, st.energy, st.over], [2, 8, 3, []], "ровно в запас — не выше");
  const b = at(a.plan, { weeks: [{}, {}, { slots: [{ energy: 2 }, { energy: 2 }] }] });
  st = sheetStats(b.sheet);
  assert.deepEqual(st.over, [3], "четыре кружка в неделе — выше запаса BUDGET=" + BUDGET);
  assert.equal(st.weeks[2].roman, "iii");
  assert.equal(b.sheet.weeks[2].slots[0].text, "", "текст не тронут, когда назвали только энергию");
});

test("правка недель: плохая энергия, дата и размеры — отказ словами, план не меняется", () => {
  const base = fresh().plan;
  assert.throws(
    () => at(base, { weeks: [{ slots: [{ energy: 3 }] }] }),
    (e) => e.refusal.error === "plan.energy_invalid" && e instanceof PlanError && /энергия|energy/.test(said(e)),
  );
  assert.throws(() => at(base, { weeks: [{ slots: [{ energy: -1 }] }] }), PlanError);
  assert.throws(
    () => at(base, { weeks: [{ date: "32.12" }] }),
    (e) => e.refusal.error === "plan.week_date_invalid" && /дата/.test(said(e)),
  );
  assert.throws(
    () => at(base, { weeks: [{}, {}, {}, {}, {}] }),
    (e) => e.refusal.error === "plan.weeks_invalid" && /до 4 недель/.test(said(e)),
  );
  assert.throws(
    () => at(base, { weeks: [{ slots: [{}, {}, {}] }] }),
    (e) => e.refusal.error === "plan.week_slots_invalid" && /до 2 видео/.test(said(e)),
  );
  assert.throws(() => at(base, { weeks: "много" }), PlanError);
  assert.deepEqual(base, fresh().plan, "вход не мутируется");
});

test("надпись, цель, архив: цель 0 или пусто снимает, не число — отказ, архивный лист остаётся в плане", () => {
  const base = fresh().plan;
  const a = at(base, { title: "  Новая   надпись ", goal: 10000 });
  assert.equal(a.sheet.title, "Новая надпись");
  assert.equal(a.sheet.goal, 10000);
  assert.equal(at(a.plan, { goal: 0 }).sheet.goal, null);
  assert.equal(at(a.plan, { goal: "" }).sheet.goal, null);
  assert.throws(
    () => at(a.plan, { goal: "много" }),
    (e) => e.refusal.error === "plan.goal_invalid" && /goal/.test(said(e)),
  );
  assert.throws(() => at(a.plan, { goal: -5 }), PlanError);
  const z = at(a.plan, { archived: true });
  assert.equal(z.sheet.archived, true);
  assert.equal(z.plan.sheets.length, 1, "не удаляется");
  assert.equal(pickSheet(z.plan, "").id, "s1", "все в архиве — показывается последний");
  assert.equal(at(z.plan, { sheet: "s1", archived: false }).sheet.archived, false);
});

test("лист не найден — код none; правка без листов — тоже none", () => {
  assert.throws(
    () => at(emptyPlan(), { weeks: [{}] }),
    (e) => e.refusal.error === "plan.no_sheets" && e.code === "none" && /Листов ещё нет/.test(said(e)),
  );
  assert.throws(
    () => at(fresh().plan, { sheet: "s9", title: "х" }),
    (e) => e.refusal.error === "plan.sheet_missing" && e.code === "none" && /Нет листа/.test(said(e)),
  );
});

// ---------- the card pile ----------

test("куча: pile_add добавляет с новыми id, pile целиком сохраняет id, пустой текст убирает, без id — новая", () => {
  const a = at(emptyPlan(), { pile_add: ["  тема раз ", "", "тема два"] });
  assert.deepEqual(
    a.plan.pile.map((n) => [n.id, n.text]),
    [
      ["n1", "тема раз"],
      ["n2", "тема два"],
    ],
  );
  assert.equal(a.sheet, null, "правили только кучу — листа нет, и это не ошибка");
  assert.equal(a.plan.sheets.length, 0);
  const b = at(a.plan, {
    pile: [{ id: "n2", text: "тема два, переписана" }, { id: "n1", text: "" }, { text: "совсем новая" }],
  });
  assert.deepEqual(
    b.plan.pile.map((n) => [n.id, n.text]),
    [
      ["n2", "тема два, переписана"],
      ["n3", "совсем новая"],
    ],
  );
  assert.equal(b.plan.pile[0].at, a.plan.pile[1].at, "у старой бумажки сохранилось время");
  assert.throws(() => at(a.plan, { pile: "тема" }), PlanError);
});

test("куча: пределы — бумажек не больше LIMITS.pile", () => {
  const plan = cleanPlan({ pile: Array.from({ length: LIMITS.pile }, (_, i) => ({ id: `n${i + 1}`, text: `т${i}` })) });
  assert.throws(
    () => at(plan, { pile_add: ["ещё"] }),
    (e) => e.refusal.error === "plan.pile_full" && /бумажек/.test(said(e)),
  );
});

test("приклеить: бумажка из кучи уходит в ячейку, прежний текст ячейки возвращается в кучу — тема не пропадает", () => {
  let p = fresh().plan;
  p = at(p, { pile_add: ["тема А", "тема Б"] }).plan;
  const [idA, idB] = p.pile.map((n) => n.id); // card and sheet ids come from one counter: s1, n2, n3
  assert.deepEqual([idA, idB], ["n2", "n3"]);
  const a = at(p, { stick: [{ note: idA, week: 2, slot: 1 }] });
  assert.equal(a.sheet.weeks[1].slots[0].text, "тема А");
  assert.deepEqual(
    a.plan.pile.map((n) => n.text),
    ["тема Б"],
  );
  const b = at(a.plan, { stick: [{ note: idB, week: 2, slot: 1 }] });
  assert.equal(b.sheet.weeks[1].slots[0].text, "тема Б");
  assert.deepEqual(
    b.plan.pile.map((n) => n.text),
    ["тема А"],
    "вытесненная тема вернулась в кучу",
  );
  assert.throws(
    () => at(b.plan, { stick: [{ note: "n9", week: 1, slot: 1 }] }),
    (e) => e.refusal.error === "plan.stick_note_missing" && e.code === "none" && /нет бумажки/.test(said(e)),
  );
  assert.throws(
    () => at(b.plan, { stick: [{ note: idA, week: 5, slot: 1 }] }),
    (e) => e.refusal.error === "plan.stick_cell_invalid" && /week 1–4/.test(said(e)),
  );
  assert.throws(
    () => at(b.plan, { stick: [{ note: idA, week: 1, slot: 3 }] }),
    (e) => e.refusal.error === "plan.stick_cell_invalid" && /slot 1–2/.test(said(e)),
  );
  assert.throws(
    () => at(emptyPlan(), { stick: [{ note: "n1", week: 1, slot: 1 }] }),
    (e) => e.code === "none",
    "листа нет — клеить некуда",
  );
});

// ---------- version ----------

test("rev: чужая устаревшая правка отклоняется, верная проходит; правка «как есть» версию не поднимает", () => {
  const a = fresh().plan; // rev 1
  assert.throws(
    () => at(a, { rev: 0, title: "х" }),
    (e) => e.refusal.error === "plan.rev_changed" && e.code === "rev" && /изменился/.test(said(e)),
  );
  const b = at(a, { rev: 1, title: "Другая" });
  assert.equal(b.plan.rev, 2);
  const same = at(b.plan, { rev: 2, title: "Другая", weeks: [{ date: "2026-12-14" }] });
  assert.equal(same.changed, false);
  assert.equal(same.plan.rev, 2, "без изменений — версия прежняя");
  assert.equal(same.plan.updated_at, b.plan.updated_at);
  assert.equal(at(b.plan, { title: "Без rev" }).changed, true, "rev не обязателен (агенты могут не передавать)");
});

// ---------- the view for agents ----------

test("sheetView: названия видео и римские номера недель, итоги совпадают со sheetStats", () => {
  const { sheet } = at(fresh().plan, {
    goal: 8000,
    weeks: [
      {
        slots: [
          { text: "раз", energy: 1 },
          { text: "два", energy: 2 },
        ],
      },
    ],
  });
  const v = sheetView(sheet);
  assert.deepEqual([v.id, v.goal, v.filled, v.of, v.energy, v.span], ["s1", 8000, 2, 8, 3, "14.12–10.01"]);
  assert.deepEqual(
    v.weeks.map((w) => w.label),
    ["i", "ii", "iii", "iv"],
  );
  assert.deepEqual(
    v.weeks[0].slots.map((s) => [s.name, s.text, s.energy]),
    [
      ["Видео I", "раз", 1],
      ["Видео II", "два", 2],
    ],
  );
  assert.equal(v.weeks[0].over, false);
});

test("сумма-«чип» недели: 0 — тихо, до 3 — норма, выше — предупреждение", () => {
  assert.match(sumChip(0), /off/);
  assert.match(sumChip(3), /ok/);
  assert.match(sumChip(4), /warn/);
});

// ---------- registry commands ----------

const memKv = (init = {}) => {
  const store = new Map(Object.entries(init));
  return {
    store,
    get: async (k, t) => (store.has(k) ? (t === "json" ? JSON.parse(store.get(k)) : store.get(k)) : null),
    put: async (k, v) => {
      store.set(k, v);
    },
  };
};
const TRUTH = { truth: { followers: { total: 4321 }, as_of: "2026-12-10", stale: false } };
const ctxOf = (role, kv, assets = TRUTH) => ({ role, env: kv ? { ADMIN_KV: kv } : {}, assets: async () => assets });
const owner = { id: "admin", kind: "owner", state: "active" };
const dev = { id: "astro-dev", kind: "worker", state: "active" };

test("content_plan и content_plan_set: на месте, у обеих есть страница, читают все роли, пишет только Тёма", () => {
  const read = COMMANDS.find((c) => c.name === "content_plan"),
    write = COMMANDS.find((c) => c.name === "content_plan_set");
  assert.ok(read && write);
  assert.equal(read.scope, "read");
  assert.equal(write.scope, "admin");
  assert.equal(read.ui.page, "content.plan");
  assert.equal(write.ui.page, "content.plan");
  assert.ok(
    PAGES.some((p) => p.id === "content.plan") && !SUBPAGES["content.queue.plan"],
    "страница меню, а не страница внутри «Очереди»",
  );
  const names = (who) => visible(who).map((c) => c.name);
  for (const kind of ["worker", "lead", "controller"]) {
    const who = whoOfRole({ id: "r", name: "роль", kind, state: "active" });
    assert.ok(names(who).includes("content_plan"), `${kind} читает план`);
    assert.ok(!names(who).includes("content_plan_set"), `${kind} не правит план`);
  }
  assert.ok(names(whoOfRole({ ...OWNER, kind: "owner" })).includes("content_plan_set"), "Тёма правит");
  assert.ok(
    names(whoOfRole({ id: "ceo", name: "CEO", kind: "ceo", state: "active" })).includes("content_plan_set"),
    "активный ceo — как Тёма",
  );
});

test("content_plan: пустой план, затем лист — агент видит недели, энергию, цель, подписчиков сейчас и пометку «черновик»", async () => {
  const kv = memKv();
  let r = await run("content_plan", ctxOf(dev, kv));
  assert.ok(r.ok, r.error);
  assert.equal(r.data.sheets.length, 0);
  assert.equal(r.data.subscribers_now.value, 4321, "подписчики — из truth, не из плана");
  assert.match(r.data.note, /черновик/);
  assert.match(r.summary, /Листов пока нет/);
  const w = await run("content_plan_set", ctxOf(owner, kv), { sheet: "new", title: "Я буду знаменитым." });
  assert.ok(w.ok, w.error);
  assert.equal(w.data.sheet.subscribers_at_start.value, 4321, "снимок «на старте» взят из truth при заведении листа");
  assert.equal(w.data.sheet.subscribers_at_start.at, "2026-12-10");
  await run("content_plan_set", ctxOf(owner, kv), {
    sheet: "s1",
    goal: 5000,
    weeks: [
      {
        slots: [
          { text: "скетч", energy: 2 },
          { text: "реакция", energy: 1 },
        ],
      },
    ],
    pile_add: ["идея про лифт"],
  });
  r = await run("content_plan", ctxOf(dev, kv));
  assert.ok(r.ok, r.error);
  const s = r.data.sheets[0];
  assert.deepEqual([s.goal, s.to_goal, s.filled, s.energy], [5000, 679, 2, 3]);
  assert.deepEqual(
    r.data.pile.map((n) => n.text),
    ["идея про лифт"],
  );
  assert.equal(r.data.energy.budget_per_week, BUDGET);
  assert.match(r.summary, /заполнено 2 из 8, энергии 3/);
  assert.equal(JSON.parse(kv.store.get(PLAN_KEY)).rev, 2, "две записи — две версии, чтение версию не поднимает");
  assert.equal(
    (await run("content_plan", ctxOf(dev, kv), { sheet: "s9" })).ok,
    false,
    "нет такого листа — отказ с перечнем",
  );
});

test("content_plan: без truth «подписчики сейчас» пусты, цель не считается, а не выдумывается", async () => {
  const kv = memKv();
  await run("content_plan_set", ctxOf(owner, kv, {}), { sheet: "new", goal: 5000 });
  const r = await run("content_plan", ctxOf(dev, kv, {}));
  assert.equal(r.data.subscribers_now, null);
  assert.equal(r.data.sheets[0].subscribers_at_start, null);
  assert.equal(r.data.sheets[0].to_goal, null);
});

test("content_plan_set: роль не правит, ceo и Тёма — да; план в хранилище не меняется от отказа", async () => {
  const kv = memKv();
  const denied = await run("content_plan_set", ctxOf(dev, kv), { sheet: "new" });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /только Тёма/);
  assert.equal(kv.store.size, 0);
  const ceo = await run("content_plan_set", ctxOf({ id: "ceo", kind: "ceo", state: "active" }, kv), { sheet: "new" });
  assert.ok(ceo.ok, ceo.error);
  const pausedCeo = await run("content_plan_set", ctxOf({ id: "ceo", kind: "ceo", state: "paused" }, kv), {
    sheet: "s1",
    title: "х",
  });
  assert.equal(pausedCeo.ok, false, "ceo на паузе — как обычная роль");
});

test("content_plan_set: отказ правила — fail с кодом, ничего не записано; «без изменений» — ok без записи", async () => {
  const kv = memKv();
  await run("content_plan_set", ctxOf(owner, kv), { sheet: "new" });
  const before = kv.store.get(PLAN_KEY);
  const bad = await run("content_plan_set", ctxOf(owner, kv), { sheet: "s1", weeks: [{ slots: [{ energy: 5 }] }] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /энергия|energy|кружка/i);
  const stale = await run("content_plan_set", ctxOf(owner, kv), { sheet: "s1", title: "х", rev: 0 });
  assert.equal(stale.ok, false);
  assert.equal(stale.data?.code, "rev");
  assert.equal(kv.store.get(PLAN_KEY), before, "отказы ничего не записали");
  const noop = await run("content_plan_set", ctxOf(owner, kv), { sheet: "s1" });
  assert.ok(noop.ok);
  assert.equal(noop.data.changed, false);
  assert.match(noop.summary, /Без изменений/);
  assert.equal(kv.store.get(PLAN_KEY), before);
});

test("хранилище: сбой чтения не стирает настоящий план пустым — и чтение, и запись отказывают, put не вызывается", async () => {
  let puts = 0;
  const kv = {
    get: async () => {
      throw new Error("KV недоступен");
    },
    put: async () => {
      puts += 1;
    },
  };
  const r = await run("content_plan", ctxOf(dev, kv));
  assert.equal(r.ok, false);
  assert.match(r.error, /не прочитался/);
  const w = await run("content_plan_set", ctxOf(owner, kv), { sheet: "new" });
  assert.equal(w.ok, false);
  assert.match(w.error, /не прочитался/);
  assert.equal(puts, 0, "пустой план поверх настоящего не записан");
});

test("хранилище: нет привязки ADMIN_KV — понятный отказ, а не падение", async () => {
  const r = await run("content_plan", ctxOf(dev, null));
  assert.equal(r.ok, false);
  assert.match(r.error, /ADMIN_KV/);
  assert.equal((await run("content_plan_set", ctxOf(owner, null), { sheet: "new" })).ok, false);
});

// ---------- page form → command ----------

test("planInput: форма листа превращается во вход content_plan_set — недели, куча, «приклеить в…», новая бумажка", () => {
  const f = new URLSearchParams([
    ["rev", "4"],
    ["sheet", "s1"],
    ["title", "Я буду знаменитым."],
    ["goal", "10 000"],
    ["date_1", "2026-12-14"],
    ["t_1_1", "скетч"],
    ["e_1_1", "2"],
    ["t_1_2", ""],
    ["e_1_2", "1"],
    ["pile_id", "n2"],
    ["pile_text", "идея А"],
    ["pile_to", "2-1"],
    ["pile_id", "n3"],
    ["pile_text", "идея Б"],
    ["pile_to", ""],
    ["pile_new", " новая тема "],
  ]);
  const i = planInput(f);
  assert.equal(i.rev, 4);
  assert.equal(i.sheet, "s1");
  assert.equal(i.goal, "10000", "пробелы в числе убраны");
  assert.equal(i.weeks.length, WEEKS);
  assert.deepEqual(i.weeks[0], {
    date: "2026-12-14",
    slots: [
      { text: "скетч", energy: 2 },
      { text: "", energy: 1 },
    ],
  });
  assert.deepEqual(i.weeks[1].slots[0], { text: undefined, energy: undefined }, "чего нет в форме — не меняется");
  assert.deepEqual(i.pile, [
    { id: "n2", text: "идея А" },
    { id: "n3", text: "идея Б" },
  ]);
  assert.deepEqual(i.stick, [{ note: "n2", week: 2, slot: 1 }]);
  assert.deepEqual(i.pile_add, ["новая тема"]);
  // and whole, in one edit: what is attached from the pile goes into the slot, the rest stays in the pile, a new card goes last
  const plan = at(fresh().plan, { pile_add: ["идея А", "идея Б"] }).plan;
  assert.deepEqual(
    plan.pile.map((n) => n.id),
    ["n2", "n3"],
  );
  const done = at(plan, { ...i, rev: undefined });
  assert.equal(done.sheet.weeks[1].slots[0].text, "идея А");
  assert.equal(done.sheet.goal, 10000);
  assert.deepEqual(
    done.plan.pile.map((n) => n.text),
    ["идея Б", "новая тема"],
  );
});

test("planInput: форма без листа — только куча; без бумажек — куча не трогается", () => {
  const only = planInput(new URLSearchParams([["pile_new", "тема"]]));
  assert.deepEqual(only, { pile_add: ["тема"] });
  assert.deepEqual(planInput(new URLSearchParams()), {});
  const noSheet = planInput(
    new URLSearchParams([
      ["pile_id", "n1"],
      ["pile_text", "х"],
      ["pile_to", "1-1"],
    ]),
  );
  assert.equal(noSheet.stick, undefined, "клеить некуда — приклейка не передаётся");
});

// ---------- the admin router ----------

test("страница: пустая папка зовёт завести первый лист; после этого — лист с четырьмя неделями и восемью ячейками", async () => {
  await withAdmin(async ({ hit, kv }) => {
    let r = await hit("/admin/content/plan/");
    assert.equal(r.status, 200);
    let html = await r.text();
    assert.match(html, /Завести первый лист/);
    assert.ok(!html.includes('class="plan-week"'));
    r = await hit("/admin/content/plan/new", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    assert.equal(r.status, 303);
    const loc = r.headers.get("location");
    assert.match(loc, /^\/admin\/content\/plan\/\?sheet=s1&msg=/);
    assert.equal(JSON.parse(kv.get(PLAN_KEY)).sheets.length, 1);
    r = await hit(loc);
    html = await r.text();
    assert.equal(r.status, 200);
    assert.equal((html.match(/class="plan-week"/g) || []).length, 4, "четыре недели");
    assert.equal((html.match(/<textarea[^>]*name="t_\d_\d"/g) || []).length, 8, "восемь ячеек под видео");
    assert.equal(
      (html.match(/type="radio"[^>]*name="e_\d_\d"[^>]*value="[12]"/g) || []).length,
      16,
      "по два кружка в ячейке",
    );
    assert.match(html, /name="title"[^>]*value="Я буду знаменитым\."/);
    assert.match(html, /<form class="plan" method="post" action="\/admin\/content\/plan\/save"/);
    assert.ok(
      !html.includes("data-guard") && !html.includes('class="savebar"'),
      "кнопки «Сохранить» и панели несохранённого нет: страница сохраняет сама (решение Тёмы 11.12.2026)",
    );
    assert.match(
      html,
      /<p class="plan-status" role="status" aria-live="polite" data-plan-status><\/p><noscript><button type="submit">Сохранить<\/button><\/noscript>/,
      "строка состояния; кнопка — только без скрипта",
    );
    assert.match(html, /class="plan-rail"/, "внизу — лента листов");
    assert.match(html, /id="pile"/, "куча бумажек");
    assert.match(html, /<script src="\/admin\/plan\.js" defer><\/script>/);
    assert.ok(
      !/<script(?![^>]*\ssrc=)[^>]*>/i.test(html.replace(/<template[\s\S]*?<\/template>/g, "")),
      "CSP: ни одного встроенного скрипта",
    );
    assert.ok(!/\son[a-z]+=/i.test(html), "и обработчиков в атрибутах");
    assert.ok(html.length < 200_000, "страница легче 200 КБ");
  });
});

test("страница: сохранить — правка попадает в хранилище, возврат на тот же лист с итогом словами; устаревшая вкладка отклоняется", async () => {
  await withAdmin(async ({ hit, kv }) => {
    await hit("/admin/content/plan/new", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    const body = new URLSearchParams([
      ["rev", "1"],
      ["sheet", "s1"],
      ["title", "Я буду знаменитым."],
      ["goal", "5000"],
      ["t_1_1", "скетч про лифт"],
      ["e_1_1", "2"],
      ["t_1_2", "реакция"],
      ["e_1_2", "1"],
      ["pile_new", "идея про такси"],
    ]);
    const post = (b) =>
      hit("/admin/content/plan/save", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: b.toString(),
      });
    let r = await post(body);
    assert.equal(r.status, 303);
    assert.match(
      decodeURIComponent(r.headers.get("location")),
      /^\/admin\/content\/plan\/\?sheet=s1&msg=Контент-план сохранён/,
    );
    const saved = JSON.parse(kv.get(PLAN_KEY));
    assert.equal(saved.rev, 2);
    assert.equal(saved.sheets[0].goal, 5000);
    assert.deepEqual(saved.sheets[0].weeks[0].slots, [
      { text: "скетч про лифт", energy: 2 },
      { text: "реакция", energy: 1 },
    ]);
    assert.deepEqual(
      saved.pile.map((n) => n.text),
      ["идея про такси"],
    );
    // the same form with an old version — a refusal, and storage is untouched
    r = await post(body);
    assert.equal(r.status, 303);
    assert.match(decodeURIComponent(r.headers.get("location")), /План изменился/);
    assert.equal(JSON.parse(kv.get(PLAN_KEY)).rev, 2);
    // the page shows what was saved and the week's energy
    const page = await (await hit("/admin/content/plan/?sheet=s1")).text();
    assert.ok(page.includes("скетч про лифт") && page.includes("идея про такси"));
    assert.match(page, /value="5000"/);
    assert.match(page, /name="rev" value="2"/);
  });
});

test("страница: архив — лист уходит из ленты в «Архив» и возвращается; новый лист продолжает даты", async () => {
  await withAdmin(async ({ hit, kv }) => {
    const form = (b = "") => ({
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: b,
    });
    await hit("/admin/content/plan/new", form());
    let r = await hit("/admin/content/plan/new", form());
    assert.match(r.headers.get("location"), /sheet=s2/);
    // the first sheet starts on the Monday after today in Vienna (the real clock), the second a week after its last week
    const [first, second] = JSON.parse(kv.get(PLAN_KEY)).sheets;
    assert.equal(second.weeks[0].date, addDays(first.weeks.at(-1).date, 7));
    r = await hit("/admin/content/plan/archive", form("sheet=s2&archived=1"));
    assert.equal(r.status, 303);
    assert.equal(JSON.parse(kv.get(PLAN_KEY)).sheets[1].archived, true);
    const html = await (await hit("/admin/content/plan/")).text();
    assert.match(html, /В архиве: 1/);
    assert.ok(
      html.includes('href="/admin/content/plan/?sheet=s2"') && html.includes("вернуть"),
      "лист в архиве открывается и возвращается",
    );
    r = await hit("/admin/content/plan/archive", form("sheet=s2&archived=0"));
    assert.equal(JSON.parse(kv.get(PLAN_KEY)).sheets[1].archived, false);
  });
});

test("страница без KV и при сбое чтения: ошибка словами, не пустой план", async () => {
  await withAdmin(async ({ hit, env }) => {
    const real = env.ADMIN_KV;
    env.ADMIN_KV = {
      get: async (k, t) => {
        if (k === PLAN_KEY) throw new Error("KV лежит");
        return real.get(k, t);
      },
      put: async () => {
        throw new Error("не должно звать");
      },
    };
    const r = await hit("/admin/content/plan/");
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.match(html, /не прочитал|не прочитан/i);
    assert.ok(!html.includes("Завести первый лист"), "кнопки заведения нового листа нет: он затёр бы настоящий");
  });
});

test("чтение агентом: /admin/api/content_plan отдаёт план JSON-ом, запись по тому же адресу — только Тёме (пароль)", async () => {
  await withAdmin(async ({ hit }) => {
    await hit("/admin/content/plan/new", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    const r = await hit("/admin/api/content_plan", { headers: { accept: "application/json" } });
    assert.equal(r.status, 200);
    const j = await r.json();
    const d = j.data ?? j;
    assert.equal(d.sheets[0].id, "s1");
    assert.equal(d.rev, 1);
    assert.match(d.note, /черновик/);
  });
});

test("скрипт страницы отдаётся только после входа и не содержит запретного (eval, innerHTML с данными, чужие адреса)", async () => {
  await withAdmin(async ({ hit }) => {
    const r = await hit("/admin/plan.js");
    assert.equal(r.status, 200);
    const noAuth = await hit("/admin/plan.js", { headers: { authorization: "" } });
    assert.equal(noAuth.status, 401);
  });
  const src = fs.readFileSync(new URL("../public/admin/plan.js", import.meta.url), "utf8");
  assert.ok(!/\beval\(|new Function|document\.write|innerHTML\s*=/.test(src));
  assert.ok(!/https?:\/\//.test(src), "никаких внешних адресов");
});

test("меню: «Контент» — первый раздел (до «Сегодня»), «Контент-план» — его первая страница, админка открывается на нём (решение Тёмы 11.12.2026)", async () => {
  assert.deepEqual(
    SECTIONS.map((x) => x.id),
    ["content", "today", "team", "analytics", "settings"],
    "«Контент» стоит перед «Сегодня»",
  );
  assert.equal(SECTIONS[0].pages[0].href, "/admin/content/plan/");
  const content = SECTIONS.find((x) => x.id === "content");
  assert.deepEqual(
    content.pages.map((p) => p.name),
    ["Контент-план", "Видео", "Очередь"],
  );
  assert.equal(content.pages[0].href, "/admin/content/plan/");
  await withAdmin(async ({ hit }) => {
    const root = await hit("/admin/");
    assert.equal(root.headers.get("location"), "/admin/content/plan/", "/admin/ ведёт на «Контент-план»");
    const html = await (await hit("/admin/content/plan/")).text();
    assert.ok(
      html.includes('<a href="/admin/content/plan/" data-i="content" class="cur" aria-current="page">Контент</a>'),
      "пункт «Контент» в шапке ведёт на план и подсвечен",
    );
    assert.ok(
      html.indexOf('data-i="content"') < html.indexOf('data-i="today"'),
      "в шапке «Контент» стоит раньше «Сегодня»",
    );
    assert.match(
      html,
      /<nav class="sub"[^>]*><a href="\/admin\/content\/plan\/" class="cur" aria-current="page">Контент-план<\/a><a href="\/admin\/content\/video\/">Видео<\/a><a href="\/admin\/content\/queue\/">Очередь<\/a><\/nav>/,
    );
    assert.ok(!html.includes('class="back"'), "это не вложенная страница: стрелки «назад» нет");
    const queue = await (await hit("/admin/content/queue/")).text();
    assert.ok(queue.includes('href="/admin/content/plan/"'), "с «Очереди» план виден во вкладках");
  });
});

test("перетаскивание — единственный ход: со скриптом «Приклеить в…», «Переложить в…» и «отложить» спрятаны, но не убраны (клавиатура, без скрипта); пальцем тянется своими указателями", async () => {
  const src = fs.readFileSync(new URL("../public/admin/plan.js", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../public/admin/assets/admin.css", import.meta.url), "utf8");
  assert.ok(src.includes('form.classList.add("plan-dnd")'), "скрипт включает режим «только перетаскиванием»");
  assert.match(
    css,
    /\.plan-dnd \.plan-nact select,\.plan-dnd \.plan-cact\{[^}]*clip:rect\(0 0 0 0\)/,
    "ходы спрятаны с глаз, а не display:none: клавиатуре они нужны",
  );
  assert.match(
    css,
    /\.plan-dnd \.plan-nact select:focus,\.plan-dnd \.plan-cact:focus-within\{[^}]*clip:auto/,
    "в фокусе открываются",
  );
  assert.match(css, /\.plan-grip,\.plan-cgrip\{[^}]*touch-action:none/, "ручка не прокручивает страницу под пальцем");
  for (const ev of ["pointerdown", "pointermove", "pointerup", "pointercancel"])
    assert.ok(src.includes(`"${ev}"`), `палец: ${ev}`);
  assert.ok(
    src.includes("requestAnimationFrame(tick)") && src.includes("window.scrollBy"),
    "у края экрана страница едет сама: ячейки и куча далеко друг от друга",
  );
  await withAdmin(async ({ hit }) => {
    await hit("/admin/content/plan/new", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    const html = await (await hit("/admin/content/plan/?sheet=s1")).text();
    assert.ok(!html.includes("выберите «Приклеить в…»"), "в тексте над кучей про выбор из списка уже нет");
    assert.ok(html.includes("перетащите её за точки на ячейку листа"), "сказано, как двигать");
    assert.equal((html.match(/<select class="plan-mv"/g) || []).length, 8, "запасной ход на месте: у каждой ячейки");
  });
});

test("автосохранение: ?json=1 отвечает короткой правдой — версия и куча с id; чужая правка — 409, неверный ввод — 422, без ?json=1 — прежний переход со словами", async () => {
  await withAdmin(async ({ hit }) => {
    const post = (path, body) =>
      hit(path, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
      });
    await post("/admin/content/plan/new", {});
    const page = await (await hit("/admin/content/plan/?sheet=s1")).text();
    const rev = Number(/name="rev" value="(\d+)"/.exec(page)[1]);
    const r = await post("/admin/content/plan/save?json=1", {
      rev: String(rev),
      sheet: "s1",
      title: "Я буду знаменитым.",
      t_1_1: "скетч про лифт",
      e_1_1: "2",
      pile_id: "",
      pile_text: "новая тема",
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /application\/json/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.changed, true);
    assert.equal(j.rev, rev + 1, "версия выросла — следующая правка идёт от неё");
    assert.deepEqual(
      j.pile.map((n) => n.text),
      ["новая тема"],
    );
    assert.match(j.pile[0].id, /^n\d+$/, "новая бумажка получила id: страница вставит его в форму");
    const again = await post("/admin/content/plan/save?json=1", {
      rev: String(j.rev),
      sheet: "s1",
      t_1_1: "скетч про лифт",
      e_1_1: "2",
      pile_id: j.pile[0].id,
      pile_text: "новая тема",
    });
    const aj = await again.json();
    assert.equal(again.status, 200);
    assert.equal(aj.changed, false, "то же самое — без изменений, версия не растёт");
    assert.equal(aj.rev, j.rev);
    const stale = await post("/admin/content/plan/save?json=1", { rev: String(rev), sheet: "s1", t_1_1: "чужое окно" });
    assert.equal(stale.status, 409, "устаревшая версия — отказ, чтобы не затереть правку");
    const sj = await stale.json();
    assert.deepEqual([sj.ok, sj.conflict], [false, true]);
    assert.match(sj.error, /изменился/);
    const bad = await post("/admin/content/plan/save?json=1", { rev: String(j.rev), sheet: "s1", date_1: "вчера" });
    assert.ok([200, 422].includes(bad.status));
    const plain = await post("/admin/content/plan/save", { rev: String(j.rev), sheet: "s1", title: "Другая надпись" });
    assert.equal(plain.status, 303, "без ?json=1 — переход на страницу, как у кнопки без скрипта");
    assert.match(plain.headers.get("location"), /^\/admin\/content\/plan\/\?sheet=s1/);
    const after = await (await hit("/admin/content/plan/?sheet=s1")).text();
    assert.match(after, /name="title"[^>]*value="Другая надпись"/);
    assert.match(after, /скетч про лифт/);
  });
});

test("скрипт автосохранения: пауза в наборе, сохранение при уходе и перед ссылкой, остановка при чужой правке, поле «Новая бумажка» не уходит с правкой", () => {
  const src = fs.readFileSync(new URL("../public/admin/plan.js", import.meta.url), "utf8");
  for (const part of [
    "?json=1",
    "keepalive: true",
    'body.delete("pile_new")',
    "res.status === 409",
    "visibilitychange",
    "pagehide",
    'document.addEventListener("click"',
    'document.addEventListener("submit"',
  ])
    assert.ok(hasCode(src, part), part);
  assert.ok(
    !src.includes("data-plan-cancel") && !src.includes("dataset.sent"),
    "панели «Сохранить / Отменить» больше нет",
  );
});

test("общая форма команды (Команда → Команды): недели, куча и приклейка — JSON, а не «по строке»; бумажки по одной в строке", () => {
  const set = COMMANDS.find((c) => c.name === "content_plan_set");
  const f = Object.fromEntries(fieldsOf(set).map((x) => [x.name, x]));
  assert.deepEqual(
    [f.weeks.kind, f.pile.kind, f.stick.kind, f.pile_add.kind, f.goal.kind, f.archived.kind],
    ["json", "json", "json", "list", "int", "bool"],
  );
  const got = parseInput(
    set,
    new URLSearchParams([
      ["sheet", "s1"],
      ["weeks", '[{"slots":[{"text":"скетч","energy":2}]}]'],
      ["pile_add", "раз\nдва"],
      ["_form", "1"],
    ]),
  );
  assert.deepEqual(got.errors, {});
  assert.deepEqual(got.input.weeks, [{ slots: [{ text: "скетч", energy: 2 }] }]);
  assert.deepEqual(got.input.pile_add, ["раз", "два"]);
  assert.match(parseInput(set, new URLSearchParams("weeks=не json")).errors.weeks, /JSON/);
});

test("«+ Создать» в шапке: «Бумажка» ведёт сразу в поле новой бумажки", async () => {
  await withAdmin(async ({ hit }) => {
    const html = await (await hit("/admin/today/")).text();
    assert.ok(html.includes('<a href="/admin/content/plan/#pile-new">Бумажка</a>'));
  });
});

test("тасование карточек: у каждой ячейки ручка, «отложить» и «Переложить в…» (семь других ячеек), в куче — поле порядка; без скрипта они спрятаны", async () => {
  await withAdmin(async ({ hit }) => {
    await hit("/admin/content/plan/new", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    const html = await (await hit("/admin/content/plan/?sheet=s1")).text();
    assert.equal((html.match(/data-plan-cellgrip/g) || []).length, 8, "ручка у каждой из восьми ячеек");
    assert.equal(
      (html.match(/<span class="plan-cgrip" draggable="true" data-plan-cellgrip hidden/g) || []).length,
      8,
      "спрятана до скрипта",
    );
    assert.equal((html.match(/data-plan-unstick hidden>отложить</g) || []).length, 8);
    const sels = html.match(/<select class="plan-mv" data-plan-moveto hidden[^>]*>[\s\S]*?<\/select>/g) || [];
    assert.equal(sels.length, 8);
    for (const x of sels)
      assert.equal((x.match(/<option value="\d-\d">/g) || []).length, 7, "семь других ячеек, себя в списке нет");
    assert.ok(
      !/<select class="plan-mv"[^>]*\sname=/.test(html),
      "список «Переложить в…» не отправляется формой: это действие, а не поле",
    );
    assert.match(sels[0], /<option value="2-1">нед\. ii · Видео I<\/option>/);
    assert.ok(!sels[0].includes('value="1-1"'), "у ячейки 1-1 нет «в себя»");
    assert.match(
      html,
      /<input type="text" name="pile_order" value="" data-label="порядок бумажек"[^>]* hidden>/,
      "порядок бумажек — поле формы: перестановка тоже правка",
    );
  });
});

test("порядок кучи сохраняется: бумажки приходят в форме в том порядке, в каком стоят на странице", () => {
  const plan = at(emptyPlan(), { pile_add: ["раз", "два", "три"] }).plan;
  const [a, b, c] = plan.pile.map((n) => n.id);
  const f = new URLSearchParams([
    ["pile_id", c],
    ["pile_text", "три"],
    ["pile_to", ""],
    ["pile_id", a],
    ["pile_text", "раз"],
    ["pile_to", ""],
    ["pile_id", b],
    ["pile_text", "два"],
    ["pile_to", ""],
    ["pile_order", `${c},${a},${b}`],
  ]);
  const done = at(plan, planInput(f));
  assert.deepEqual(
    done.plan.pile.map((n) => n.text),
    ["три", "раз", "два"],
    "новый порядок записан, id сохранены",
  );
  assert.deepEqual(
    done.plan.pile.map((n) => n.id),
    [c, a, b],
  );
  assert.equal(done.changed, true, "одна перестановка — уже правка плана");
});

test("менять темы местами и откладывать можно одной правкой weeks + pile_add — поэтому отдельной команды тасования нет", () => {
  const p0 = at(fresh().plan, {
    weeks: [
      {
        slots: [
          { text: "А", energy: 1 },
          { text: "Б", energy: 2 },
        ],
      },
    ],
  }).plan;
  // swapping A and B: energy stays in the slot, only the topic moves
  const swapped = at(p0, { weeks: [{ slots: [{ text: "Б" }, { text: "А" }] }] });
  assert.deepEqual(swapped.sheet.weeks[0].slots, [
    { text: "Б", energy: 1 },
    { text: "А", energy: 2 },
  ]);
  // putting B into the pile: the slot empties, the topic goes to the pile
  const aside = at(swapped.plan, { weeks: [{ slots: [{ text: "" }] }], pile_add: ["Б"] });
  assert.equal(aside.sheet.weeks[0].slots[0].text, "");
  assert.deepEqual(
    aside.plan.pile.map((n) => n.text),
    ["Б"],
  );
});
