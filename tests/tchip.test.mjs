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

test("letters: two Cyrillic letters from the name, prepositions and Latin skipped, one word gives its first two", () => {
  assert.equal(glyphOf("Руководитель дохода"), "РД");
  assert.equal(glyphOf("Менеджер по партнёрствам"), "МП", "the preposition is skipped");
  assert.equal(glyphOf("SMM и комьюнити"), "КО", "Latin and the conjunction are skipped, one word gives two letters");
  assert.equal(glyphOf("Бухгалтер / Steuerberater"), "БУ");
  assert.equal(glyphOf("Стратег-CEO"), "СТ");
  assert.equal(glyphOf("Тёма"), "ТЁ");
  assert.equal(glyphOf("Бренд-стратег"), "БС");
  assert.equal(glyphOf("Analyst"), "AN", "without Cyrillic: the first letters as they are");
  assert.equal(glyphOf(""), "?");
  assert.equal(glyphOf("Разработчик Astro", "astro-dev"), "АС", "a manual pair where names give the same letters");
});

test("letters do not repeat across the test staff (a repeat needs a manual pair in GLYPH_OVERRIDES)", () => {
  const seen = new Map();
  for (const r of STAFF) {
    const g = glyphOf(r.name, r.id);
    assert.ok(!seen.has(g), `«${g}»: ${seen.get(g)} and ${r.id}`);
    seen.set(g, r.id);
  }
});

test("colour: departments from Fragment, the admin and CEO share one black tile, a fired role and a role without a department are neutral", () => {
  assert.deepEqual(DEPT_TONES, {
    hq: "#c9d1e0",
    revenue: "#ffc933",
    audience: "#e66bff",
    content: "#5b8cff",
    site: "#2fd0ff",
  });
  for (const d of DEPARTMENTS) assert.ok(DEPT_TONES[d.id], `department ${d.id} has a colour`);
  assert.equal(new Set(Object.values(DEPT_TONES)).size, 5, "department colours differ");
  for (const c of Object.values(DEPT_TONES))
    assert.ok(!["#39ff88", "#ff4d4d", "#ff3d9a"].includes(c), "green, red and pink (accent) are not people colours");
  const ceo = STAFF.find((r) => r.kind === "ceo");
  assert.ok(
    isTop(ADMIN) && isTop(ceo) && !isTop(STAFF.find((r) => r.kind === "lead")),
    "top of the staff: the admin and CEO",
  );
  assert.deepEqual(
    [look(ADMIN).top, look(ADMIN).color, look(ceo).top, look(ceo).color],
    [true, TOP_LETTER, true, TOP_LETTER],
    "the same for the admin and CEO",
  );
  assert.equal(look(STAFF.find((r) => r.id === "site-lead")).color, DEPT_TONES.site);
  assert.equal(look(agent({ dept: null })).color, NEUTRAL, "no department");
  assert.equal(look(agent({ dept: "новый-отдел" })).color, NEUTRAL, "a department with no colour assigned");
  assert.equal(
    deptTone(agent({ dept: "zzz", dept_name: "Контент" })),
    DEPT_TONES.content,
    "a department with another id is found by name",
  );
  assert.equal(look(agent({ state: "fired" })).color, NEUTRAL, "a fired role is grey");
});

test("avatar markup: sizes, one letter at xs, states, the online dot, a foreign name is escaped", () => {
  const l = look(agent(), NOW);
  assert.equal(av(l, "md"), '<span class="av md on" style="--c:#e66bff" aria-hidden="true">АН</span>');
  assert.equal(
    av(l, "xs"),
    '<span class="av xs on" style="--c:#e66bff" aria-hidden="true">А</span>',
    "one letter at xs",
  );
  assert.ok(av(look(ADMIN), "lg").startsWith('<span class="av lg top"'));
  assert.ok(av(look(agent({ state: "planned", last_seen_at: null }), NOW)).includes('class="av md planned"'));
  assert.ok(
    av(look(agent({ state: "paused" }), NOW)).includes('class="av md paused"') &&
      !av(look(agent({ state: "paused" }), NOW)).includes(" on"),
    "paused is not online",
  );
  assert.ok(av(look(agent({ state: "fired" }), NOW)).includes('class="av md fired"'));
  assert.ok(
    av(ghostLook()).includes('class="av md ghost"') && av(ghostLook()).includes(">?</span>"),
    "an unknown role is ?",
  );
  const evil = chip(look(agent({ name: "<img src=x onerror=1>" }), NOW), "<img src=x onerror=1>", {
    tag: "a",
    attrs: ' href="/x"',
  });
  assert.ok(
    !evil.includes("<img") &&
      evil.includes("&lt;img src=x onerror=1&gt;") &&
      evil.startsWith('<a class="tc" href="/x" style="--dc:'),
    "the name only as text",
  );
});

test("online: only an agent with a token and a sign-in in the last five minutes; the chip tells the screen reader", () => {
  assert.equal(look(agent(), NOW).live, true);
  assert.equal(look(agent({ last_seen_at: new Date(NOW - LIVE_MS - 1000).toISOString() }), NOW).live, false);
  assert.equal(look(ADMIN, NOW).live, false, "a person gets no dot: no token sign-in");
  assert.ok(chip(look(agent(), NOW), "Аналитик").includes('<span class="sr-only"> (на связи)</span>'));
  assert.ok(!chip(look(agent({ last_seen_at: null }), NOW), "Аналитик").includes("на связи"));
});

test("note author: a role from the staff, a person without a role is the admin, a signature without a role is grey, an unknown role is a ghost", () => {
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
    "without the role list a person is still the admin",
  );
  assert.deepEqual(lookForAuthor({ role: null, human: false, author: "письмо" }, roles, NOW), guestLook("письмо"));
  assert.equal(
    lookForAuthor({ role: "gone", author: "кто-то" }, roles, NOW).ghost,
    true,
    "the role is not in the staff: ?",
  );
  assert.equal(
    lookForAuthor({ role: "gone", author: "кто-то" }, [], NOW).ghost,
    undefined,
    "the role list did not arrive: no scary ?",
  );
});

test("styles: the avatar is a circle in three sizes; no old tiles in the shared CSS", () => {
  assert.ok(
    /\.av\{[^}]*width:24px;height:24px;border-radius:50%/.test(CSS) &&
      /\.av\.xs\{[^}]*width:16px;height:16px;border-radius:50%/.test(CSS) &&
      /\.av\.lg\{[^}]*width:32px;height:32px;border-radius:50%/.test(CSS),
    "three sizes, all circles (decision 01.12.2026)",
  );
  assert.ok(
    /\.av\.on::after\{[^}]*border-radius:50%[^}]*#39ff88/.test(CSS) &&
      !/animation/.test(CSS.match(/\.av\.on::after\{[^}]*\}/)[0]),
    "the dot is neon green, round, not animated",
  );
  assert.ok(
    /\.av\{[^}]*box-shadow:0 0 10px/.test(CSS) && /\.av\.xs\{[^}]*box-shadow:none/.test(CSS),
    "glow on md and lg, a flat tile at xs",
  );
  assert.ok(/\.av\.top\{[^}]*#2a2c33,#0b0c10/.test(CSS), "the black tile of the admin and CEO");
  assert.ok(!CSS.includes(".note-av") && !CSS.includes("mn-chip"), "old avatars removed");
});

test("a role chip carries its id for the quick view; a guest and a ghost do not; the shell script opens the panel and returns focus", async () => {
  const { readFileSync } = await import("node:fs");
  const r = { id: "site-lead", name: "Руководитель сайта", kind: "lead", state: "active", dept: "site" };
  assert.ok(
    chip(look(r, NOW), r.name).startsWith(
      '<a class="tc" data-role="site-lead" href="/admin/team/staff/site-lead/" style="--dc:#2fd0ff">',
    ),
    "a role chip is always a link to its card and carries the department colour (--dc): it lights up under the cursor like a staff node",
  );
  assert.ok(
    chip(look(r, NOW), r.name, { tag: "summary" }).startsWith('<summary class="tc" data-role="site-lead" style='),
    "the caller's own tag (changing the assignee) stays as given",
  );
  assert.ok(
    chip(guestLook("письмо"), "письмо").startsWith('<span class="tc" style='),
    "a guest without a role is text, nothing to link to",
  );
  assert.ok(
    chip(look(r, NOW), r.name, { tag: "a", attrs: ' href="/admin/team/staff/site-lead/"' }).startsWith(
      '<a class="tc" data-role="site-lead" href="/admin/team/staff/site-lead/" style="--dc:',
    ),
    "without script the chip link leads to the role page",
  );
  assert.ok(
    !chip(guestLook("Гость"), "Гость").includes("data-role") && !chip(ghostLook(), "нет такой").includes("data-role"),
  );
  assert.ok(
    !chip({ ...look(r, NOW), id: '"><b>' }, "x").includes("data-role"),
    "only a real role id goes into the attribute",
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
    "a chip inside a button, link or menu leaves the action to the container",
  );
  assert.ok(
    /e\.metaKey \|\| e\.ctrlKey \|\| e\.shiftKey/.test(js),
    "with Ctrl or ⌘ the link opens as usual, in a new tab",
  );
  const { ADMIN_CSS } = await import("./setup/admin-css.mjs");
  assert.ok(
    /dialog\.rq\{[^}]*position:fixed/.test(ADMIN_CSS) &&
      /max-width:600px\)\{[^]*dialog\.rq\{inset:auto 0 0 0!important/.test(ADMIN_CSS),
    "on a phone the panel is a bottom sheet",
  );
});
