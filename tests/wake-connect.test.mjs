// Connecting roles to the wake: the starting task addresses (shared/wake.mjs) work for a run, the rows and the Connection block of the
// role card (functions/_lib/wake.mjs) tell the truth about the state and neither accept nor show tokens, the wake and wake_test commands
// go only to the go worker. No network or database. Run: npm test.
import { test } from "node:test";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  ROUTINES,
  FIRE_RE,
  ROLE_ID_RE,
  fireUrl,
  routinePage,
  TOKENS_VAR,
  envName,
  parseRoutine,
  routineFor,
  routineMap,
} from "../shared/wake.mjs";
import { wakeRows, nextStep } from "../functions/_lib/wake.mjs";
import { COMMANDS, command } from "../functions/_lib/commands.mjs";
import { roleBody, cronWords, nextRuns, parseCron, saveRoleTab } from "../functions/_lib/role.mjs";
/** The role card is a page (role.mjs); in tests — all tabs in a row. */
const rolePanel = (o) => roleBody({ tab: "all", tasks: [], ...o });
/** The Run tab of one role: row — a wakeRows row (null — the state was not received). */
const wakeBlock = ({ row = null, id, dry = false, routine = null }) => {
  const me = {
    id,
    name: row?.name || id,
    kind: "worker",
    mode: "agent",
    state: row?.state || "active",
    has_token: true,
    reports_to: "admin",
    routine: routine ?? row?.routine_card ?? null,
  };
  const roles = [{ id: "admin", name: "админ", kind: "owner", state: "active" }, me];
  return roleBody({
    t: { roles, departments: [], days: 30 },
    roles,
    base: "/admin/dashboard",
    id,
    tab: "launch",
    wake: row ? { row, dry } : null,
    tasks: [],
  });
};
import { tokenHtml } from "../functions/_lib/team.mjs";
import { PAGES } from "../functions/_lib/nav.mjs";
import { t as phrase } from "../shared/phrases/admin.mjs";

test("ROUTINES: starting addresses, one per role, ids fit the run address (a new role needs no line: the address is in its card)", () => {
  const trigs = Object.values(ROUTINES);
  assert.equal(new Set(trigs).size, trigs.length, "one routine for two roles");
  for (const [id, trig] of Object.entries(ROUTINES)) {
    assert.match(id, ROLE_ID_RE);
    assert.match(trig, /^trig_[A-Za-z0-9]{20,}$/, id);
    assert.match(fireUrl(trig), FIRE_RE, id);
    assert.equal(routinePage(trig), `https://claude.ai/code/routines/${trig}`);
  }
  assert.equal(TOKENS_VAR, "WAKE_TOKENS");
  const keys = Object.keys(ROUTINES).map((r) => r.toLowerCase());
  assert.equal(new Set(keys).size, keys.length, "two role ids give one line in the tokens file");
});

const role = (id, extra = {}) => ({
  id,
  name: `Роль ${id}`,
  kind: "worker",
  mode: "agent",
  dept: "site",
  phase: 1,
  state: "active",
  has_token: true,
  last_seen_at: null,
  ...extra,
});
const TOKEN = "sk-ant-oat01-" + "q".repeat(30);
const wake = (extra = {}) => ({
  dry: false,
  quiet: "23-7",
  tokens: { analyst: { shape: "ok" } },
  last_fire: {},
  ...extra,
});
const one = (r, w) => wakeRows({ roles: [r], wake: w })[0];

test("wakeRows: people, the owner and fired roles are left out; address, environment and secret follow the role id", () => {
  const rows = wakeRows({
    roles: [
      role("analyst"),
      role("mail", { kind: "human", mode: "human" }),
      role("admin", { kind: "owner", mode: "human" }),
      role("smm", { state: "fired" }),
    ],
    wake: wake(),
  });
  assert.deepEqual(
    rows.map((r) => r.id),
    ["analyst"],
  );
  const r = rows[0];
  assert.equal(r.routine_url, `https://claude.ai/code/routines/${ROUTINES.analyst}`);
  assert.equal(r.env, "site:analyst");
  assert.equal(r.token_secret, "WAKE_TOKENS");
  assert.equal(r.token_key, "analyst");
});

test("wakeRows: what the flags say and what to do next, in chain order", () => {
  const planned = one(role("analyst", { state: "planned", has_token: false }), wake());
  assert.equal(planned.hired, false);
  assert.match(planned.next, /Не нанята/);
  assert.match(one(role("analyst", { state: "paused" }), wake()).next, /пауз/);
  assert.match(one(role("analyst", { has_token: false }), wake()).next, /ключа для сайта/);
  const noToken = one(role("designer"), wake());
  assert.equal(noToken.lamps.token, "none");
  assert.match(noToken.next, /WAKE_TOKENS/);
  assert.match(noToken.next, /"designer"/);
  const odd = one(role("analyst"), wake({ tokens: { analyst: { shape: "odd" } } }));
  assert.equal(odd.lamps.token, "odd");
  assert.match(odd.next, /sk-ant-oat01-/);
  const noFire = one(role("analyst"), wake());
  assert.equal(noFire.lamps.fire, "none");
  assert.match(noFire.next, /проверить пуск/i);
  const bad = one(
    role("analyst"),
    wake({ last_fire: { analyst: { at: 5, state: "failed", http: 401, event: "manual" } } }),
  );
  assert.equal(bad.lamps.fire, "bad");
  assert.match(bad.next, /HTTP 401/);
  const noSeen = one(
    role("analyst"),
    wake({ last_fire: { analyst: { at: 5, state: "sent", http: 200, event: "manual" } } }),
  );
  assert.equal(noSeen.lamps.mcp, "none");
  assert.match(noSeen.next, /ни разу не вошла/);
  const ready = one(
    role("analyst", { last_seen_at: "2026-11-24T10:00:00Z" }),
    wake({ last_fire: { analyst: { at: 5, state: "sent", http: 200, event: "manual" } } }),
  );
  assert.equal(ready.ready, true);
  assert.match(ready.next, /Подключена/);
});

test("wakeRows: the tokens file did not parse; roles show a tokens file error with the reason, not a missing token", () => {
  const r = one(
    role("analyst"),
    wake({ file: { present: true, error: "не JSON: нужен объект", roles: [], unknown: [], bad: [] } }),
  );
  assert.equal(r.lamps.token, "broken");
  assert.equal(r.ready, false);
  assert.match(r.next, /не разобран.*не JSON/);
  assert.match(r.next, /WAKE_TOKENS/);
  assert.match(wakeBlock({ row: r, id: "analyst" }), /файл токенов: ошибка/);
});

test("wakeRows: the worker did not answer; token and fire are unknown, the role is not ready; a role outside the registry has no address", () => {
  const dead = one(role("analyst"), null);
  assert.equal(dead.lamps.token, "unknown");
  assert.equal(dead.lamps.fire, "unknown");
  assert.equal(dead.ready, false);
  const custom = one(role("custom-role"), wake());
  assert.equal(custom.routine_url, null);
  assert.equal(custom.lamps.address, "none");
  assert.match(custom.next, /Адрес рутины/);
  // an old worker without the tokens field: the token and run flags are "unknown", not "present"
  assert.equal(one(role("analyst"), { dry: false }).lamps.token, "unknown");
});

test("Connection block: an external routine link, names, the fire check only for hired roles, foreign text escaped, no tokens", () => {
  const rows = wakeRows({
    roles: [
      role("analyst", { name: "Ана<script>", last_seen_at: "2026-11-24T10:00:00Z" }),
      role("designer", { state: "paused" }),
    ],
    wake: wake({ last_fire: { analyst: { at: Date.now(), state: "sent", http: 200, event: "manual" } } }),
  });
  const html = wakeBlock({ row: rows[0], id: "analyst", base: "/admin/dashboard", dry: true });
  assert.ok(
    html.includes(
      `href="https://claude.ai/code/routines/${ROUTINES.analyst}" target="_blank" rel="noopener noreferrer"`,
    ),
    "the routine link",
  );
  assert.ok(html.includes("site:analyst") && html.includes("WAKE_TOKENS") && html.includes("wake-tokens.example.json"));
  assert.ok(
    /<details class="rp-confirm"><summary class="btn ghost">Проверить пуск<\/summary>[^]*?action="\/admin\/dashboard\/wake\/analyst\/test"[^]*?Да, запустить роль/.test(
      html,
    ),
    "the fire check needs a second click to confirm: it costs usage",
  );
  assert.match(html, /сухом режиме/);
  assert.match(html, /На этой вкладке, блок «Ключ роли»/, "the steps refer to this tab, not a separate page");
  assert.ok(
    /<details class="rp-tech"><summary>Технические детали<\/summary>[^]*WAKE_TOKENS/.test(html) &&
      !/WAKE_TOKENS|trig_|cron/.test(
        html
          .split('<details class="rp-tech">')[0]
          .replace(/href="[^"]*"/g, "")
          .replace(/placeholder="[^"]*"/g, ""),
      ),
    "cron, trig_ and WAKE_TOKENS appear only in the technical details",
  );
  assert.ok(!html.includes("<script") && !/\son[a-z]+=/.test(html), "no scripts and no handlers in attributes (CSP)");
  assert.ok(!html.includes(TOKEN) && !html.includes("sk-ant-oat01-" + "q"), "no tokens");
  const paused = wakeBlock({ row: rows[1], id: "designer", base: "/admin/dashboard" });
  assert.ok(!paused.includes("/wake/designer/test"), "no fire check while paused");
  const none = wakeBlock({ row: null, id: "analyst" });
  assert.ok(
    none.includes(`routines/${ROUTINES.analyst}`) && none.includes(phrase("role.wakeFailed")),
    "no state: only the link and an honest note",
  );
  assert.ok(
    !wakeBlock({ row: null, id: "custom-role" }).includes("routines/"),
    "no link for a role outside the registry",
  );
});

test("role card: the connection is inside it as the Run block (link, lamps, fire check); a planned role and a person have no block; the token window links to the routine", () => {
  const roles = [
    role("admin", { kind: "owner", mode: "human", has_token: false }),
    role("analyst", { reports_to: "admin", name: "Ана<b>" }),
    role("designer", { state: "planned", has_token: false, reports_to: "admin" }),
    role("mail", { kind: "human", mode: "human", has_token: false, reports_to: "admin" }),
  ];
  const t = { roles, departments: [], days: 30 };
  const row = one(roles[1], wake());
  const card = rolePanel({ t, roles, base: "/admin/dashboard", id: "analyst", wake: { row, dry: false } });
  assert.ok(
    card.includes('<h2 class="rp-tabname">Запуск</h2><section><h2 class="first">Запуск</h2>') &&
      card.includes(`https://claude.ai/code/routines/${ROUTINES.analyst}`),
  );
  assert.ok(
    !card.includes("Запуск и доступ") && !card.includes(">Подключение</h2>"),
    "the tab and the block are called Run",
  );
  assert.ok(
    card.includes("<h2>Ключ роли</h2>") && !/токен роли/i.test(card),
    "the role's sign-in is called role key, not role token",
  );
  const launch = roleBody({
    t,
    roles,
    base: "/admin/dashboard",
    id: "analyst",
    wake: { row, dry: false },
    tab: "launch",
    tasks: [],
  });
  assert.ok(
    launch.includes('<a href="/admin/team/staff/analyst/?tab=launch" class="cur" aria-current="page">Запуск</a>'),
    "the tab in the address is ?tab=launch",
  );
  assert.ok(card.includes('class="rp-check"') && card.includes("/admin/dashboard/wake/analyst/test"));
  assert.ok(!card.includes("view=wake"), "no separate connection page");
  for (const label of [
    phrase("role.lampAddress"),
    phrase("role.lampToken"),
    phrase("role.lampFire"),
    phrase("role.lampMcp"),
  ])
    assert.ok(card.includes(label), `checklist: ${label}`);
  assert.match(
    rolePanel({ t, roles, base: "/admin/dashboard", id: "analyst" }),
    new RegExp(phrase("role.wakeFailed")),
    "without state: a link and a note, the card does not crash",
  );
  for (const [id, why] of [
    ["designer", "planned: too early to connect"],
    ["mail", "a person has no routine"],
  ]) {
    const other = rolePanel({ t, roles, base: "/admin/dashboard", id });
    assert.ok(
      !other.includes(">Запуск</h2>") &&
        !other.includes(">Подключение</h2>") &&
        !other.includes('class="rp-check"') &&
        !other.includes("routines/") &&
        !other.includes(">Запуск</a>"),
      why,
    );
  }
  const page = tokenHtml({
    role: { id: "analyst", name: "Аналитик", kind: "worker" },
    token: "dt_x",
    base: "/admin/dashboard",
  });
  assert.ok(page.includes(`https://claude.ai/code/routines/${ROUTINES.analyst}`) && page.includes("site:analyst"));
  assert.ok(
    page.includes("<h1>Роль «Аналитик»: ключ</h1>") &&
      page.includes("<b>Ключ показывается один раз</b>") &&
      page.includes("«новый ключ» в карточке роли"),
    "the window says key, not token",
  );
  assert.ok(
    page.includes("Кто ты, сайт знает по токену окружения"),
    "the agent instruction text is not renamed: it still says token",
  );
  assert.ok(
    !tokenHtml({ role: { id: "custom-role", name: "Новая", kind: "worker" }, token: "dt_x" }).includes("routines/"),
    "a role outside the registry keeps the old text",
  );
  assert.ok(
    !PAGES.some((p) => /подключение|будильник/i.test(p.name) && p.section === "team"),
    "the role connection is a block of its card, not a menu page",
  );
});

test("wake and wake_test commands: only Tyoma, only the go worker, no tokens in the answer", async () => {
  const calls = [];
  const ctx = (kind, wakeData, teamRoles) => ({
    role: { kind, id: kind, name: kind },
    callGo: async (path, init = {}) => {
      calls.push(`${init.method || "GET"} ${path}`);
      return path.startsWith("/api/team")
        ? { ok: true, status: 200, data: { roles: teamRoles, departments: [] } }
        : path === "/api/wake"
          ? { ok: !!wakeData, status: wakeData ? 200 : 503, data: wakeData }
          : { ok: true, status: 200, data: { result: { role: "analyst", state: "sent", http: 200 } } };
    },
  });
  for (const name of ["wake", "wake_test"])
    assert.equal(command(name).scope, "admin", `${name}: not available to agents`);
  assert.ok(COMMANDS.some((c) => c.name === "wake") && COMMANDS.some((c) => c.name === "wake_test"));
  const w = await command("wake").run(ctx("owner", wake({ tokens: { analyst: { shape: "ok" } } }), [role("analyst")]));
  assert.ok(w.ok);
  assert.equal(w.data.hired, 1);
  assert.equal(w.data.rows[0].id, "analyst");
  assert.ok(w.data.worker_known);
  assert.ok(!JSON.stringify(w.data).includes("sk-ant-"), "no tokens in the answer");
  assert.match(command("wake").summary(w.data), /подключено 0 из 1/);
  const down = await command("wake").run(ctx("owner", null, [role("analyst")]));
  assert.ok(down.ok && !down.data.worker_known, "the worker did not answer /api/wake; the card is still built");
  const only = await command("wake").run(ctx("owner", wake(), [role("analyst"), role("designer")]), { id: "Analyst" });
  assert.deepEqual(
    only.data.rows.map((r) => r.id),
    ["analyst"],
    "id gives only this role's row",
  );
  assert.equal(only.data.hired, 2, "counters cover the whole staff");
  assert.equal((await command("wake_test").run(ctx("lead", null, []), { id: "analyst" })).ok, false, "not the owner");
  assert.equal((await command("wake_test").run(ctx("owner", null, []), { id: "Bad Id" })).ok, false, "malformed id");
  calls.length = 0;
  const t = await command("wake_test").run(ctx("owner", null, []), { id: "analyst" });
  assert.ok(t.ok);
  assert.deepEqual(calls, ["POST /api/wake/analyst"]);
  assert.match(command("wake_test").summary(t.data), /запуск принят/);
});

// ---------- the tokens file: the sample and the check ----------
const ROOT = new URL("../", import.meta.url).pathname;

test("wake-tokens.example.json: a line per role in ROUTINES, empty values, the real file stays out of git", () => {
  const ex = JSON.parse(fs.readFileSync(ROOT + "wake-tokens.example.json", "utf8"));
  assert.deepEqual(
    Object.keys(ex).sort(),
    Object.keys(ROUTINES).sort(),
    "the sample and the routine registry differ: a role was added to one and not the other",
  );
  assert.ok(
    Object.values(ex).every((v) => v === ""),
    "the sample has no tokens, only empty strings",
  );
  assert.match(fs.readFileSync(ROOT + ".gitignore", "utf8"), /^wake-tokens\.json$/m);
  assert.ok(
    !fs.existsSync(ROOT + "wake-tokens.json") ||
      !/\bwake-tokens\.json\b/.test(execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })),
    "the real tokens file is not committed",
  );
});

test("npm run wake:tokens: the sample passes (nothing filled in is not an error), tokens stay out of the output, a broken file exits 1", () => {
  const tmp = fs.mkdtempSync(ROOT.replace(/\/$/, "") + "/.wt-");
  try {
    const run = (name, body) => {
      const f = `${tmp}/${name}`;
      fs.writeFileSync(f, body);
      try {
        return { code: 0, out: execFileSync("node", ["scripts/wake-tokens.mjs", f], { cwd: ROOT, encoding: "utf8" }) };
      } catch (e) {
        return { code: e.status, out: String(e.stdout) + String(e.stderr) };
      }
    };
    const SECRET = "sk-ant-oat01-" + "Z".repeat(30);
    const good = run("good.json", JSON.stringify({ strateg: SECRET, lawyer: "" }));
    assert.equal(good.code, 0);
    assert.match(good.out, /токенов принято: 1 из/);
    assert.ok(!good.out.includes(SECRET), "the token is not printed");
    const odd = run("odd.json", JSON.stringify({ strateg: "x".repeat(30), nobody: SECRET }));
    assert.equal(odd.code, 1);
    assert.match(odd.out, /странный/);
    assert.match(odd.out, /нет стартового адреса/);
    assert.ok(!odd.out.includes(SECRET));
    const broken = run("broken.json", '{ "strateg": "x", }');
    assert.equal(broken.code, 1);
    assert.match(broken.out, /не принят/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- the routine address is edited in the admin: the card in the database outranks the starting list ----------
const NEW = "trig_01NEWNEWNEWNEWNEWNEWNEWN";

test("parseRoutine: an id or a routine link; empty returns to the starting one; other sites and garbage are rejected", () => {
  assert.deepEqual(parseRoutine(NEW), { trig: NEW });
  assert.deepEqual(parseRoutine(`  https://claude.ai/code/routines/${NEW}?x=1 `), { trig: NEW });
  assert.deepEqual(parseRoutine(`https://api.anthropic.com/v1/claude_code/routines/${NEW}/fire`), { trig: NEW });
  assert.deepEqual(parseRoutine(""), { trig: null });
  assert.deepEqual(parseRoutine(undefined), { trig: null });
  for (const bad of [
    "https://evil.example/routines/" + NEW,
    `http://claude.ai/code/routines/${NEW}`,
    "trig_x",
    "routine 123",
    `${NEW} && curl`,
    `https://claude.ai/code/routines/${NEW}/../x`,
  ]) {
    assert.ok(parseRoutine(bad).error, `${bad} → error`);
  }
  assert.match(fireUrl(parseRoutine(NEW).trig), FIRE_RE, "an accepted address always fits what the worker accepts");
});

test("routineFor and routineMap: the card address outranks the starting one, empty means starting, a role outside the list with a card address is included", () => {
  assert.deepEqual(routineFor({ id: "analyst" }), { trig: ROUTINES.analyst, source: "start" });
  assert.deepEqual(routineFor({ id: "analyst", routine: NEW }), { trig: NEW, source: "card" });
  assert.deepEqual(routineFor({ id: "brand-new", routine: NEW }), { trig: NEW, source: "card" });
  assert.deepEqual(routineFor({ id: "brand-new" }), { trig: null, source: null });
  const m = routineMap([
    { id: "analyst", routine: NEW },
    { id: "brand-new", routine: NEW },
    { id: "smm", routine: null },
  ]);
  assert.equal(m.get("analyst"), NEW);
  assert.equal(m.get("brand-new"), NEW);
  assert.equal(m.get("smm"), ROUTINES.smm);
  assert.equal(ROUTINES.analyst === NEW, false, "the map does not alter the starting list");
});

test("wakeRows and the Connection block: the address source is shown, the routine address field posts to save and has no tokens", () => {
  const start = one(role("analyst"), wake());
  assert.equal(start.routine, ROUTINES.analyst);
  assert.equal(start.routine_source, "start");
  assert.equal(start.routine_card, null);
  const card = one(role("analyst", { routine: NEW }), wake());
  assert.equal(card.routine, NEW);
  assert.equal(card.routine_source, "card");
  assert.equal(card.routine_url, `https://claude.ai/code/routines/${NEW}`);
  const fresh = one(role("brand-new", { routine: NEW }), wake());
  assert.equal(fresh.lamps.address, "ok", "a role outside the scheme with a card address has an address");
  const html = wakeBlock({ row: card, id: "analyst", base: "/admin/dashboard" });
  assert.ok(
    html.includes('action="/admin/dashboard/team/analyst/save/launch"') &&
      html.includes('name="routine"') &&
      html.includes(`value="${NEW}"`),
    "the tab form and the current address",
  );
  assert.match(html, /задан в этой карточке/);
  assert.match(html, /пустое поле — стартовый адрес из репозитория/);
  const html2 = wakeBlock({ row: start, id: "analyst", base: "/admin/dashboard" });
  assert.match(html2, /стартовый, из репозитория/);
  assert.ok(html2.includes(`placeholder="${ROUTINES.analyst}"`) && html2.includes('value=""'));
  assert.ok(!html.includes("<script") && !/\son[a-z]+=/.test(html), "no scripts and no handlers in attributes (CSP)");
  assert.ok(!html.includes("sk-ant-"), "no tokens in the form");
  assert.match(
    wakeBlock({ row: null, id: "brand-new", routine: NEW }),
    new RegExp(`routines/${NEW}`),
    "without state the link comes from the card",
  );
  const evil = one(role("analyst", { routine: 'trig_"><img src=x>' }), wake());
  assert.ok(!wakeBlock({ row: evil, id: "analyst" }).includes("<img"), "a foreign value is escaped");
});

test("the role card and the token window take the address from the card; team_update knows the routine field", () => {
  const roles = [
    role("admin", { kind: "owner", mode: "human", has_token: false }),
    role("analyst", { reports_to: "admin", routine: NEW }),
  ];
  const html = rolePanel({
    t: { roles, departments: [], days: 30 },
    roles,
    base: "/admin/dashboard",
    id: "analyst",
    wake: { row: one(roles[1], wake()), dry: false },
  });
  assert.ok(html.includes(`routines/${NEW}`) && html.includes("/admin/dashboard/team/analyst/save/launch"));
  assert.ok(
    tokenHtml({ role: { id: "brand-new", name: "Новая", kind: "worker", routine: NEW }, token: "dt_x" }).includes(
      `routines/${NEW}`,
    ),
  );
  assert.ok("routine" in command("team_update").input.properties);
  assert.match(command("team_update").description, /routine/);
});

test("schedule in words, next runs; a bad cron is not passed off as a schedule", () => {
  assert.equal(cronWords("0 9,15 * * 1-5"), "пн–пт в 09:00 и 15:00 по Вене");
  assert.equal(cronWords("30 10 * * 1,3,5"), "пн, ср, пт в 10:30 по Вене");
  assert.equal(cronWords("0 8 * * *"), "каждый день в 08:00 по Вене");
  assert.equal(cronWords("15 * * * 6,0"), "сб, вс каждый час в :15 по Вене");
  assert.equal(cronWords(""), "только по событиям доски");
  for (const bad of ["каждый час", "0 9 1 * *", "* * * * *", "0 25 * * 1", "0 9 * * 8-9"])
    assert.equal(cronWords(bad), null, bad);
  assert.deepEqual(parseCron("0 9,15 * * 1-5"), { minute: 0, hours: [9, 15], days: [1, 2, 3, 4, 5] });
  // Tuesday 01.12.2026, 19:08 Vienna time: next — Wednesday 09:00 and 15:00, Thursday 09:00 (winter, UTC+1)
  assert.deepEqual(nextRuns("0 9,15 * * 1-5", Date.parse("2026-12-01T18:08:00Z")), [
    "2026-12-02T08:00:00.000Z",
    "2026-12-02T14:00:00.000Z",
    "2026-12-03T08:00:00.000Z",
  ]);
  assert.deepEqual(
    nextRuns("0 9 * * 1", Date.parse("2026-12-05T10:00:00Z"), 2),
    ["2026-12-07T08:00:00.000Z", "2026-12-14T08:00:00.000Z"],
    "Saturday → the next two Mondays",
  );
  assert.deepEqual(nextRuns("", Date.now()), []);
  const roles = [
    role("admin", { kind: "owner", mode: "human", has_token: false }),
    role("analyst", { reports_to: "admin", wake_cron: "0 9,15 * * 1-5", model: "opus" }),
  ];
  const html = roleBody({
    t: { roles, departments: [], days: 30 },
    roles,
    base: "/admin/dashboard",
    id: "analyst",
    tab: "launch",
    wake: { row: one(roles[1], wake()), dry: false },
    tasks: [],
    now: Date.parse("2026-12-01T18:08:00Z"),
  });
  assert.ok(
    html.includes("пн–пт в 09:00 и 15:00 по Вене") && html.includes("Ближайшие запуски"),
    "the schedule in words, next runs beside it",
  );
  assert.ok(
    html.includes("Задаётся в рутине") &&
      !/<input name="model"(?![^>]*type="hidden")/.test(html.replace('<input type="hidden" name="model"', "")),
    "no Model field that changes nothing",
  );
});

test("saving a tab with one button: only what changed is written; an error in one part does not hide success in another", async () => {
  const roles = [
    { id: "admin", name: "админ", kind: "owner", state: "active" },
    {
      id: "analyst",
      name: "Аналитик",
      kind: "worker",
      state: "active",
      skills: ["a"],
      routine: "trig_old",
      wake_cron: "0 9 * * 1-5",
      model: "",
    },
  ];
  const calls = [];
  const run = async (name, ctx, input) => {
    calls.push([name, input]);
    if (name === "team") return { ok: true, data: { roles, skill_pool: ["a", "b"] } };
    if (name === "role_brief") return { ok: true, data: { brief: { text: "старый бриф" } } };
    if (name === "team_skills" && input.skills.includes("b")) return { ok: false, error: "скилл b недоступен" };
    return { ok: true, data: {}, summary: "ок" };
  };
  const same = await saveRoleTab({
    id: "analyst",
    tab: "instructions",
    f: { text: "старый бриф\r\n", skill_a: "1" },
    ctx: {},
    run,
  });
  assert.deepEqual([same.ok, same.text], [true, phrase("role.noChanges")]);
  assert.ok(
    !calls.some(([n]) => n === "team_brief" || n === "team_skills"),
    "nothing changed: no write commands are called",
  );
  calls.length = 0;
  const both = await saveRoleTab({
    id: "analyst",
    tab: "instructions",
    f: { text: "новый бриф", skill_a: "1", skill_b: "on" },
    ctx: {},
    run,
  });
  assert.equal(both.ok, false);
  assert.match(both.text, /Сохранено: бриф\. Не сохранилось — скиллы: скилл b недоступен/);
  assert.deepEqual(
    calls.filter(([n]) => n.startsWith("team_")).map(([n]) => n),
    ["team_brief", "team_skills"],
  );
  calls.length = 0;
  const launch = await saveRoleTab({
    id: "analyst",
    tab: "launch",
    f: { routine: "trig_old", cron: "0 9,15 * * 1-5", model: "" },
    ctx: {},
    run,
  });
  assert.deepEqual([launch.ok, launch.text], [true, "Аналитик: сохранено — расписание"]);
  assert.deepEqual(
    calls.filter(([n]) => n.startsWith("team_")),
    [["team_wake", { id: "analyst", cron: "0 9,15 * * 1-5", model: "" }]],
    "the routine address did not change: left untouched",
  );
  assert.equal((await saveRoleTab({ id: "zzz", tab: "launch", f: {}, ctx: {}, run })).text, phrase("role.noSuchRole"));
  assert.equal((await saveRoleTab({ id: "analyst", tab: "org", f: {}, ctx: {}, run })).ok, false);
});

test("wakeRows: an Actions agent role connects with the worker's GitHub token, not a routine", () => {
  const agent = {
    id: "coding-agent",
    name: "Агент",
    kind: "worker",
    mode: "agent",
    state: "active",
    has_token: true,
    last_seen_at: null,
    model: "cloudflare/dynamic/ergo",
  };
  const row = (tokens) => wakeRows({ roles: [agent], wake: { tokens, last_fire: {} } })[0];
  const none = row({});
  assert.equal(none.via, "actions");
  assert.equal(none.lamps.address, "ok", "the agent has no routine, no address needed");
  assert.equal(none.lamps.token, "none");
  assert.equal(none.routine_url, null);
  assert.match(none.next, /GITHUB_TOKEN/);
  const ok = row({ "coding-agent": { shape: "ok", via: "actions" } });
  assert.equal(ok.lamps.token, "ok");
  assert.match(ok.next, /workflow agent/);
  assert.equal(
    wakeRows({ roles: [{ ...agent, model: null }], wake: { tokens: {}, last_fire: {} } })[0].via,
    "routine",
    "default is the subscription, a routine",
  );
  assert.equal(
    wakeRows({ roles: [{ ...agent, id: "analyst" }], wake: { tokens: {}, last_fire: {} } })[0].via,
    "routine",
  );
});
