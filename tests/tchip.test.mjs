// Shared team avatars and chips (functions/_lib/tchip.mjs): colour by department from the Fragment backdrops, two Cyrillic letters,
// a black tile for the admin and CEO, states, the green "online" dot, someone else's name — only escaped. Team members are the test
// snapshot tests/fixtures/team.mjs (the site's code has no departments or roles).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  glyphOf,
  look,
  av,
  chip,
  deptTone,
  isTop,
  lookForAuthor,
  guestLook,
  ghostLook,
  DEPT_TONES,
  NEUTRAL,
  TOP_LETTER,
} from "../functions/_lib/tchip.mjs";
import { ADMIN_CSS } from "./setup/admin-css.mjs";
const CSS = ADMIN_CSS; // avatar and chip styles are in the shared file
import { LIVE_MS } from "../shared/org.mjs";
import { DEPARTMENTS, CHART } from "./fixtures/team.mjs";

const ADMIN = { id: "admin", name: "Тёма", kind: "owner", state: "active", mode: "human" };
const STAFF = [ADMIN, ...CHART.map((r) => ({ ...r, state: "active", has_token: true }))];
const NOW = Date.parse("2026-11-26T12:00:00Z");
const agent = (o = {}) => ({
  id: "a",
  name: "Аналитик",
  kind: "worker",
  dept: "audience",
  state: "active",
  has_token: true,
  last_seen_at: new Date(NOW - 60_000).toISOString(),
  ...o,
});

test("буквы: две кириллические из имени, предлоги и латиница пропускаются, у одного слова — его первые две", () => {
  assert.equal(glyphOf("Руководитель дохода"), "РД");
  assert.equal(glyphOf("Менеджер по партнёрствам"), "МП", "предлог «по» пропущен");
  assert.equal(glyphOf("SMM и комьюнити"), "КО", "латиница и «и» пропущены, слово одно — две буквы");
  assert.equal(glyphOf("Бухгалтер / Steuerberater"), "БУ");
  assert.equal(glyphOf("Стратег-CEO"), "СТ");
  assert.equal(glyphOf("Тёма"), "ТЁ");
  assert.equal(glyphOf("Бренд-стратег"), "БС");
  assert.equal(glyphOf("Analyst"), "AN", "без кириллицы — первые буквы как есть");
  assert.equal(glyphOf(""), "?");
  assert.equal(glyphOf("Разработчик Astro", "astro-dev"), "АС", "ручная пара там, где имена дают одинаковые");
});

test("буквы не повторяются на всём тестовом штате (повтор — ручная пара в GLYPH_OVERRIDES)", () => {
  const seen = new Map();
  for (const r of STAFF) {
    const g = glyphOf(r.name, r.id);
    assert.ok(!seen.has(g), `«${g}»: ${seen.get(g)} и ${r.id}`);
    seen.set(g, r.id);
  }
});

test("цвет: отделы из Fragment, админ и CEO — одна чёрная плитка, уволенная и роль без отдела — нейтральные", () => {
  assert.deepEqual(DEPT_TONES, {
    hq: "#c9d1e0",
    revenue: "#ffc933",
    audience: "#e66bff",
    content: "#5b8cff",
    site: "#2fd0ff",
  });
  for (const d of DEPARTMENTS) assert.ok(DEPT_TONES[d.id], `у отдела ${d.id} есть цвет`);
  assert.equal(new Set(Object.values(DEPT_TONES)).size, 5, "цвета отделов разные");
  for (const c of Object.values(DEPT_TONES))
    assert.ok(!["#39ff88", "#ff4d4d", "#ff3d9a"].includes(c), "зелёный, красный и розовый (акцент) — не цвета людей");
  const ceo = STAFF.find((r) => r.kind === "ceo");
  assert.ok(isTop(ADMIN) && isTop(ceo) && !isTop(STAFF.find((r) => r.kind === "lead")), "верх штата: админ и CEO");
  assert.deepEqual(
    [look(ADMIN).top, look(ADMIN).color, look(ceo).top, look(ceo).color],
    [true, TOP_LETTER, true, TOP_LETTER],
    "у админа и CEO одинаково",
  );
  assert.equal(look(STAFF.find((r) => r.id === "site-lead")).color, DEPT_TONES.site);
  assert.equal(look(agent({ dept: null })).color, NEUTRAL, "без отдела");
  assert.equal(look(agent({ dept: "новый-отдел" })).color, NEUTRAL, "отдел, которому цвет не назначен");
  assert.equal(
    deptTone(agent({ dept: "zzz", dept_name: "Контент" })),
    DEPT_TONES.content,
    "отдел с другим id находится по названию",
  );
  assert.equal(look(agent({ state: "fired" })).color, NEUTRAL, "уволенная — серая");
});

test("разметка аватарки: размеры, одна буква на xs, состояния, точка «на связи», чужое имя экранируется", () => {
  const l = look(agent(), NOW);
  assert.equal(av(l, "md"), '<span class="av md on" style="--c:#e66bff" aria-hidden="true">АН</span>');
  assert.equal(
    av(l, "xs"),
    '<span class="av xs on" style="--c:#e66bff" aria-hidden="true">А</span>',
    "на xs — одна буква",
  );
  assert.ok(av(look(ADMIN), "lg").startsWith('<span class="av lg top"'));
  assert.ok(av(look(agent({ state: "planned", last_seen_at: null }), NOW)).includes('class="av md planned"'));
  assert.ok(
    av(look(agent({ state: "paused" }), NOW)).includes('class="av md paused"') &&
      !av(look(agent({ state: "paused" }), NOW)).includes(" on"),
    "на паузе — не на связи",
  );
  assert.ok(av(look(agent({ state: "fired" }), NOW)).includes('class="av md fired"'));
  assert.ok(
    av(ghostLook()).includes('class="av md ghost"') && av(ghostLook()).includes(">?</span>"),
    "неизвестная роль — «?»",
  );
  const evil = chip(look(agent({ name: "<img src=x onerror=1>" }), NOW), "<img src=x onerror=1>", {
    tag: "a",
    attrs: ' href="/x"',
  });
  assert.ok(
    !evil.includes("<img") &&
      evil.includes("&lt;img src=x onerror=1&gt;") &&
      evil.startsWith('<a class="tc" href="/x" style="--dc:'),
    "имя — только текстом",
  );
});

test("«на связи»: только агент с токеном и входом за последние пять минут; чип говорит об этом читалке", () => {
  assert.equal(look(agent(), NOW).live, true);
  assert.equal(look(agent({ last_seen_at: new Date(NOW - LIVE_MS - 1000).toISOString() }), NOW).live, false);
  assert.equal(look(ADMIN, NOW).live, false, "человеку точка не положена: у него нет входа по токену");
  assert.ok(chip(look(agent(), NOW), "Аналитик").includes('<span class="sr-only"> (на связи)</span>'));
  assert.ok(!chip(look(agent({ last_seen_at: null }), NOW), "Аналитик").includes("на связи"));
});

test("автор записи: роль из «Штата», человек без роли — админ, подпись без роли — серая, неизвестная роль — призрак", () => {
  const roles = [ADMIN, agent({ id: "analyst" })];
  assert.equal(lookForAuthor({ role: "analyst", author: "Аналитик" }, roles, NOW).color, DEPT_TONES.audience);
  assert.deepEqual(
    [
      lookForAuthor({ role: null, human: true, author: "админ" }, roles, NOW).glyph,
      lookForAuthor({ role: null, human: true, author: "админ" }, roles, NOW).top,
    ],
    ["ТЁ", true],
  );
  assert.equal(
    lookForAuthor({ role: null, human: true, author: "админ" }, [], NOW).top,
    true,
    "без списка ролей человек всё равно админ",
  );
  assert.deepEqual(lookForAuthor({ role: null, human: false, author: "письмо" }, roles, NOW), guestLook("письмо"));
  assert.equal(lookForAuthor({ role: "gone", author: "кто-то" }, roles, NOW).ghost, true, "роли нет в «Штате» — «?»");
  assert.equal(
    lookForAuthor({ role: "gone", author: "кто-то" }, [], NOW).ghost,
    undefined,
    "список ролей не пришёл — не пугаем «?»",
  );
});

test("стили: аватарка — круг трёх размеров; старых плиток в общем CSS нет", () => {
  assert.ok(
    /\.av\{[^}]*width:24px;height:24px;border-radius:50%/.test(CSS) &&
      /\.av\.xs\{[^}]*width:16px;height:16px;border-radius:50%/.test(CSS) &&
      /\.av\.lg\{[^}]*width:32px;height:32px;border-radius:50%/.test(CSS),
    "три размера, все — круг (решение 01.12.2026)",
  );
  assert.ok(
    /\.av\.on::after\{[^}]*border-radius:50%[^}]*#39ff88/.test(CSS) &&
      !/animation/.test(CSS.match(/\.av\.on::after\{[^}]*\}/)[0]),
    "точка неоново-зелёная, круглая, без анимации",
  );
  assert.ok(
    /\.av\{[^}]*box-shadow:0 0 10px/.test(CSS) && /\.av\.xs\{[^}]*box-shadow:none/.test(CSS),
    "свечение у md и lg, у xs плоская плитка",
  );
  assert.ok(/\.av\.top\{[^}]*#2a2c33,#0b0c10/.test(CSS), "чёрная плитка админа и CEO");
  assert.ok(!CSS.includes(".note-av") && !CSS.includes("mn-chip"), "старые аватарки убраны");
});

test("чип роли несёт её id для быстрого просмотра; гость и «призрак» — без него; скрипт оболочки открывает панель и возвращает фокус", async () => {
  const { readFileSync } = await import("node:fs");
  const r = { id: "site-lead", name: "Руководитель сайта", kind: "lead", state: "active", dept: "site" };
  assert.ok(
    chip(look(r, NOW), r.name).startsWith(
      '<a class="tc" data-role="site-lead" href="/admin/team/staff/site-lead/" style="--dc:#2fd0ff">',
    ),
    "чип роли — всегда ссылка на её карточку и несёт цвет отдела (--dc): им он подсвечивается под курсором, как узел «Штата»",
  );
  assert.ok(
    chip(look(r, NOW), r.name, { tag: "summary" }).startsWith('<summary class="tc" data-role="site-lead" style='),
    "свой тег вызывающего (смена исполнителя) остаётся как задан",
  );
  assert.ok(
    chip(guestLook("письмо"), "письмо").startsWith('<span class="tc" style='),
    "гость без роли — текстом, ссылаться некуда",
  );
  assert.ok(
    chip(look(r, NOW), r.name, { tag: "a", attrs: ' href="/admin/team/staff/site-lead/"' }).startsWith(
      '<a class="tc" data-role="site-lead" href="/admin/team/staff/site-lead/" style="--dc:',
    ),
    "без скрипта чип-ссылка ведёт на страницу роли",
  );
  assert.ok(
    !chip(guestLook("Гость"), "Гость").includes("data-role") && !chip(ghostLook(), "нет такой").includes("data-role"),
  );
  assert.ok(
    !chip({ ...look(r, NOW), id: '"><b>' }, "x").includes("data-role"),
    "в атрибут попадает только настоящий id роли",
  );
  const js = readFileSync(new URL("../public/admin/assets/admin.js", import.meta.url), "utf8");
  for (const need of [
    ".tc[data-role]",
    "showModal()",
    "chip.focus()",
    "Открыть карточку",
    "aria-haspopup",
    "/admin/api/team",
    "/admin/api/runs?role=",
  ])
    assert.ok(js.includes(need), `admin.js: ${need}`);
  assert.ok(
    js.includes('closest("a,button,summary,label,[role=button]")'),
    "чип внутри кнопки, ссылки или меню оставляет действие контейнеру",
  );
  assert.ok(
    /e\.metaKey \|\| e\.ctrlKey \|\| e\.shiftKey/.test(js),
    "с Ctrl или ⌘ ссылка открывается как обычно — в новой вкладке",
  );
  const { ADMIN_CSS } = await import("./setup/admin-css.mjs");
  assert.ok(
    /dialog\.rq\{[^}]*position:fixed/.test(ADMIN_CSS) &&
      /max-width:600px\)\{[^]*dialog\.rq\{inset:auto 0 0 0!important/.test(ADMIN_CSS),
    "на телефоне панель — нижний лист",
  );
});
