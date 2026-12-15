// The timesheet is the "activity by hour" block of Team → Usage (/admin/team/spend/#activity): the worker counts when roles
// worked, by hour of the day in Vienna (workers/go/src/timesheet.mjs), the page and the team_time command show it as squares,
// like GitHub contribution cells (functions/_lib/timesheet.mjs). Only facts from the database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { teamTime, viennaHourOf, viennaMidnight, TIME_DAYS } from "../workers/go/src/timesheet.mjs";
import { BOARD_SCHEMA, BOARD_EXTRA } from "../workers/go/src/board.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, seedTeam, hire, setState } from "../workers/go/src/team.mjs";
import { WAKE_SCHEMA } from "../workers/go/src/wake.mjs";
import {
  timeModel,
  timeBody,
  timeSummary,
  levelOf,
  ranges,
  TIME_DAYS as PAGE_DAYS,
} from "../functions/_lib/timesheet.mjs";
import { ADMIN_CSS } from "./setup/admin-css.mjs";
const TIME_CSS = ADMIN_CSS; // timesheet styles are in the shared file
import { PAGES } from "../functions/_lib/nav.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { t } from "../shared/phrases/admin.mjs";

/** An admin page through the router, as a browser behind the password asks for it (workers — the test's fake fetch). */
const ADMIN_PASSWORD = "p".repeat(24),
  ADMIN_STORE = new Map();
const ADMIN_KV = {
  get: async (k, type) =>
    ADMIN_STORE.has(k) ? (type === "json" ? JSON.parse(ADMIN_STORE.get(k)) : ADMIN_STORE.get(k)) : null,
  put: async (k, v) => {
    ADMIN_STORE.set(k, v);
  },
};
async function hitAdmin(path, env = {}) {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const headers = {
    accept: "text/html",
    "sec-fetch-site": "same-origin",
    authorization: `Basic ${Buffer.from(`tema:${ADMIN_PASSWORD}`).toString("base64")}`,
  };
  return onRequest({
    request: new Request(`https://daetotyoma.com${path}`, { headers }),
    env: {
      GO_URL: "https://go.test",
      SOCIAL_URL: "https://social.test",
      ADMIN_KV,
      ...env,
      DASHBOARD_PASSWORD: ADMIN_PASSWORD,
    },
  });
}

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
function d1() {
  const db = new sqlite.DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
  });
  return {
    db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      for (const s of list) await s.run();
    },
  };
}
async function freshEnv() {
  const DB = d1(),
    env = { DB };
  await DB.batch([...BOARD_SCHEMA, ...TEAM_SCHEMA, ...WAKE_SCHEMA].map((s) => DB.prepare(s)));
  for (const col of BOARD_EXTRA)
    await DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  for (const col of TEAM_EXTRA)
    await DB.prepare(`ALTER TABLE team_roles ADD COLUMN ${col}`)
      .run()
      .catch(() => {});
  await seedTeam(env);
  for (const r of [
    { id: "ceo", name: "ceo", kind: "ceo", reports_to: "admin" },
    { id: "dev", name: "разработчик", kind: "worker", reports_to: "ceo" },
    { id: "night", name: "ночной", kind: "worker", reports_to: "ceo" },
    { id: "gone", name: "ушедший", kind: "worker", reports_to: "ceo" },
  ]) {
    const h = await hire(env, { ...r, mode: "agent" }, "тест");
    if (h.status !== 201) throw new Error(`hire ${r.id}: ${h.body?.error}`);
  }
  await setState(env, "gone", "fire", { note: "тест" });
  return env;
}
const note = (env, role, at) =>
  env.DB.db
    .prepare(
      "INSERT INTO board_notes (board, kind, author, text, tags, source, voter, created_at, updated_at, role, human) VALUES ('admin', 'note', ?, 'заметка', '', 'post', ?, ?, ?, ?, 0)",
    )
    .run(role, `agent:${role}`, at, at, role);
const NOW = Date.parse("2026-11-25T09:30:00Z"); // 10:30 Vienna time (winter, UTC+1)

test("hours are Vienna time: UTC+1 in winter, UTC+2 in summer", () => {
  assert.equal(viennaHourOf("2026-11-25T06:57:51Z"), 7);
  assert.equal(viennaHourOf(Date.parse("2026-07-01T06:00:00Z")), 8);
  assert.equal(viennaHourOf("2026-11-25T23:10:00Z"), 0, "past midnight is the next hour of the day");
  assert.deepEqual(TIME_DAYS, PAGE_DAYS, "the worker's and the page's periods are the same");
});

test(
  "worker: notes, votes and runs by Vienna hour over the period; no planned, fired or tokenless human roles",
  { skip },
  async () => {
    const env = await freshEnv();
    note(env, "ceo", "2026-11-25T06:15:00Z"); // 07 Vienna time
    note(env, "ceo", "2026-11-24T06:40:00Z"); // 07, yesterday
    note(env, "dev", "2026-11-25T08:05:00Z"); // 09
    note(env, "night", "2026-11-24T22:30:00Z"); // 23
    note(env, "admin", "2026-11-25T07:00:00Z"); // Tyoma, 08
    note(env, "dev", "2026-11-10T08:05:00Z"); // beyond 7 days
    env.DB.db
      .prepare("INSERT INTO board_votes (note_id, voter, dir, created_at) VALUES (1, 'agent:dev', 1, ?)")
      .run("2026-11-25T08:20:00Z");
    env.DB.db
      .prepare(
        "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES ('dev', 'task_assigned', 3, ?, 'sent', 200, ''), ('dev', 'reply', 3, ?, 'deferred', null, '')",
      )
      .run(Date.parse("2026-11-25T08:00:00Z"), Date.parse("2026-11-25T08:10:00Z"));
    const t = await teamTime(env, 7, NOW);
    assert.deepEqual([t.days, t.tz, t.now_hour], [7, "Europe/Vienna", 10]);
    const by = Object.fromEntries(t.roles.map((r) => [r.id, r]));
    assert.deepEqual(
      Object.keys(by).sort(),
      ["admin", "ceo", "dev", "night"],
      "a fired role and mail (a human without a token) stay out of the timesheet",
    );
    assert.deepEqual([by.ceo.actions[7], by.ceo.total, by.ceo.active_hours, by.ceo.active_days], [2, 2, 1, 2]);
    assert.deepEqual(
      [by.dev.notes[9], by.dev.votes[9], by.dev.actions[9], by.dev.total],
      [1, 1, 2, 2],
      "an old note outside the period does not count, a vote does",
    );
    assert.deepEqual(
      [by.dev.wakes[9], by.dev.woken],
      [1, 1],
      "a wake run counts only when sent, a deferred one does not",
    );
    assert.equal(by.night.actions[23], 1);
    assert.equal(by.admin.actions[8], 1, "Tyoma is in the timesheet too, by his notes");
    assert.equal(
      (await teamTime(env, 30, NOW)).roles.find((r) => r.id === "dev").total,
      3,
      "over 30 days the old one is seen too",
    );
    assert.equal((await teamTime(env, 99, NOW)).days, 7, "an unknown period means a week");
    const day = await teamTime(env, 1, NOW);
    assert.equal(day.roles.find((r) => r.id === "ceo").total, 1, "for today, only today's");
  },
);

test(
  "today starts at midnight Vienna time: last evening does not land in hours that have not come yet (№319)",
  { skip },
  async () => {
    const env = await freshEnv();
    note(env, "night", "2026-11-24T22:30:00Z"); // yesterday 23:30 Vienna time — less than a day before NOW (10:30)
    note(env, "night", "2026-11-24T19:00:00Z"); // yesterday 20:00 Vienna time
    note(env, "dev", "2026-11-24T23:05:00Z"); // today 00:05 Vienna time
    const day = await teamTime(env, 1, NOW);
    assert.equal(day.since, "2026-11-24T23:00:00.000Z", "the start is midnight Vienna time");
    const by = Object.fromEntries(day.roles.map((r) => [r.id, r]));
    assert.deepEqual([by.night.total, by.dev.actions[0]], [0, 1]);
    for (const r of day.roles)
      assert.ok(
        r.actions.slice(day.now_hour + 1).every((n) => n === 0),
        `${r.id}: nothing in future hours`,
      );
    assert.equal(
      (await teamTime(env, 7, NOW)).roles.find((r) => r.id === "night").total,
      2,
      "over 7 days last evening is in place",
    );
  },
);

test("midnight in Vienna: winter, summer and clock-change days", () => {
  assert.equal(new Date(viennaMidnight(NOW)).toISOString(), "2026-11-24T23:00:00.000Z");
  assert.equal(
    new Date(viennaMidnight(Date.parse("2026-07-01T21:59:59Z"))).toISOString(),
    "2026-06-30T22:00:00.000Z",
    "summer UTC+2, 23:59:59",
  );
  assert.equal(
    new Date(viennaMidnight(Date.parse("2026-07-01T22:00:00Z"))).toISOString(),
    "2026-07-01T22:00:00.000Z",
    "exactly midnight",
  );
  assert.equal(
    new Date(viennaMidnight(Date.parse("2026-03-29T10:00:00Z"))).toISOString(),
    "2026-03-28T23:00:00.000Z",
    "spring: a 23-hour day",
  );
  assert.equal(
    new Date(viennaMidnight(Date.parse("2026-10-25T10:00:00Z"))).toISOString(),
    "2026-10-24T22:00:00.000Z",
    "autumn: a 25-hour day",
  );
});

test("ids time, depts and whois are not given to roles: they are team API addresses", { skip }, async () => {
  const env = await freshEnv();
  for (const id of ["time", "depts", "whois"])
    assert.equal(
      (await hire(env, { id, name: `роль ${id}`, kind: "worker", reports_to: "ceo", mode: "agent" }, "тест")).status,
      400,
      id,
    );
});

const role = (id, actions, o = {}) => ({
  id,
  name: id,
  kind: "worker",
  state: "active",
  mode: "agent",
  has_token: true,
  last_seen_at: null,
  actions: Object.assign(Array(24).fill(0), actions),
  wakes: Array(24).fill(0),
  total: Object.values(actions).reduce((s, n) => s + n, 0),
  woken: 0,
  active_hours: Object.keys(actions).length,
  active_days: 1,
  ...o,
});

test("model: levels as on GitHub, the night shift last, coverage, gaps across midnight, peak, who is online", () => {
  assert.deepEqual(
    [levelOf(0, 8), levelOf(1, 8), levelOf(2, 8), levelOf(5, 8), levelOf(8, 8), levelOf(3, 0)],
    [0, 1, 1, 3, 4, 0],
  );
  assert.deepEqual(
    ranges((h) => h >= 22 || h < 2),
    [[22, 2]],
    "across midnight as one span",
  );
  assert.deepEqual(
    ranges(() => true),
    [[0, 24]],
  );
  const now = Date.parse("2026-11-25T09:30:00Z");
  const m = timeModel(
    {
      days: 7,
      now_hour: 10,
      roles: [
        role("night", { 23: 2, 0: 1 }),
        role("morning", { 7: 4, 8: 8 }, { last_seen_at: new Date(now - 60_000).toISOString() }),
        role("idle", {}, { has_token: false }),
        role("day", { 8: 1, 12: 2 }, { last_seen_at: new Date(now - 3 * 3_600_000).toISOString() }),
      ],
    },
    now,
  );
  assert.deepEqual(
    m.rows.map((r) => r.id),
    ["morning", "day", "night", "idle"],
    "by the first working hour from the morning; idle roles last",
  );
  assert.deepEqual(m.rows[0].levels.slice(7, 9), [2, 4]);
  assert.deepEqual([m.coverage[8], m.covered, m.peak, m.peak_n], [2, 5, 8, 2]);
  assert.deepEqual(m.gaps, [
    [1, 7],
    [9, 12],
    [13, 23],
  ]);
  assert.deepEqual(
    m.live.map((r) => r.id),
    ["morning"],
    "online means a key login in the last 5 minutes",
  );
  assert.deepEqual(
    m.rows.map((r) => r.status),
    [
      t("timesheet.live"),
      t("timesheet.seen", { ago: t("timesheet.hoursAgo", { h: 3 }) }),
      t("timesheet.noLogins"),
      t("timesheet.noKey"),
    ],
  );
  const s = timeSummary(m);
  assert.match(s, /^за 7 дней: работали 3 из 4 в табеле \(Тёма и нанятые роли-агенты\), 18 действий на доске; /);
  assert.match(
    s,
    /покрытие 5 из 24 ч \(никого: 01:00–07:00, 09:00–12:00, 13:00–23:00\); пик 08:00–09:00 — 2 роли; на связи: morning/,
  );
  assert.match(
    timeSummary(timeModel({ days: 1, roles: [] })),
    /^за сегодня: работали 0 из 0 в табеле \(Тёма и нанятые роли-агенты\), 0 действий на доске; .*сейчас никто не на связи$/,
  );
});

test("markup: a foreign name is escaped, no scripts, periods, the current hour, on the phone the name is above the row", () => {
  const m = timeModel({
    days: 30,
    now_hour: 9,
    roles: [role("x", { 9: 3 }, { name: "<b>злой</b><script>alert(1)</script>" })],
  });
  const html = timeBody({ m });
  assert.ok(
    !html.includes("<b>злой") && html.includes("&lt;b&gt;злой&lt;/b&gt;&lt;script&gt;"),
    "the role name only as text",
  );
  assert.ok(!/<script/i.test(html) && !/\son[a-z]+=/i.test(html), "no scripts and no handlers (CSP)");
  assert.ok(
    html.includes(
      `<nav class="ts-days" aria-label="${t("timesheet.period")}"><a href="/admin/team/spend/?days=1">${t("periods.today")}</a><a href="/admin/team/spend/?days=7">${t("periods.days7")}</a><a href="/admin/team/spend/?days=30" class="cur" aria-current="true">${t("periods.days30")}</a><a href="/admin/team/spend/?days=90">${t("periods.days90")}</a></nav>`,
    ),
    "the period is links to Usage, the words come from the shared period vocabulary",
  );
  assert.ok(!timeBody({ m, nav: false }).includes('class="ts-days"'), "as a Usage block, without a switch of its own");
  assert.ok(
    html.includes(
      `<b>0<small title="${t("timesheet.sheetTitle")}"> ${t("timesheet.ofSheet", { rows: 1 })}</small></b><small>${t("timesheet.nobodyLoggedIn")}</small>`,
    ),
    "says «из N в табеле», not «ролей»; login is «по ключу»",
  );
  assert.equal(
    html.split('class="ts-c l4 now"').length - 1,
    1,
    "the brightest square is in the current hour, with a frame",
  );
  assert.ok(
    html.includes('title="&lt;b&gt;злой&lt;/b&gt;&lt;script&gt;alert(1)&lt;/script&gt; · 09:00–10:00: 3 действия"'),
  );
  assert.ok(
    html.includes('class="ts-n zero') && html.includes(t("timesheet.howMany")),
    "the coverage row with empty hours",
  );
  assert.ok(
    TIME_CSS.includes("--c:12px") &&
      /max-width:600px\)\{\.ts-card\{--c:11px;--g:2px\}\.ts-row\{grid-template-columns:repeat\(24,var\(--c\)\)\}\.ts-who\{grid-column:1\/-1;order:-1/.test(
        TIME_CSS,
      ),
    "small squares as on GitHub; on the phone the name is above the row",
  );
  assert.ok(timeBody({ m: timeModel({ roles: [] }) }).includes("В штате пока никого"));
});

test("today at midday: hours after the current one have no level squares, zeros or gaps (№319)", () => {
  const m = timeModel({ days: 1, now_hour: 10, roles: [role("dev", { 7: 2, 10: 1 }), role("idle", {})] });
  assert.deepEqual(
    [m.hours, m.covered, m.gaps],
    [
      11,
      2,
      [
        [0, 7],
        [8, 10],
      ],
    ],
    "gaps only in past hours",
  );
  assert.match(timeSummary(m), /за сегодня: .*покрытие 2 из 11 ч \(никого: 00:00–07:00, 08:00–10:00\)/);
  const html = timeBody({ m });
  assert.equal(
    html.split('class="ts-c fut"').length - 1,
    2 * 13,
    "every role has 13 future hours (11:00–24:00), empty",
  );
  assert.equal(html.split('class="ts-n fut"').length - 1, 13);
  assert.ok(
    html.includes(`title="${t("timesheet.future", { span: "23:00–24:00" })}"`) && html.includes('class="ts-c l2 now"'),
  );
  assert.ok(html.includes(`>${t("periods.today")}</a>`) && html.includes(t("timesheet.ofHours", { hours: 11 })));
  const week = timeModel({ days: 7, now_hour: 10, roles: [role("dev", { 23: 1 })] });
  assert.ok(!timeBody({ m: week }).includes(' fut"') && week.hours === 24, "over 7 days all 24 hours are past");
});

test("Activity is a block of the Usage page and the team_time command: Usage in the navigation, read only, a page with its own CSP, the old address moves", async () => {
  assert.deepEqual(
    PAGES.filter((p) => p.section === "team").map((p) => p.name),
    [t("nav.team.board"), t("nav.team.staff"), t("nav.team.spend"), t("nav.team.docs"), t("nav.team.commands")],
    "Time (Activity) is a block of the Usage page in the Team section",
  );
  const c = COMMANDS.find((x) => x.name === "team_time");
  assert.ok(c && c.scope === "read" && c.input.properties.days.enum.join() === "1,7,30");
  const real = globalThis.fetch,
    hit = (path) => hitAdmin(path);
  globalThis.fetch = async (u) => {
    const p = new URL(typeof u === "string" ? u : u.url).pathname;
    if (p === "/api/team/time")
      return new Response(
        JSON.stringify({
          days: 7,
          tz: "Europe/Vienna",
          since: "",
          generated_at: "",
          now_hour: 10,
          roles: [role("dev", { 9: 2 })],
        }),
        { headers: { "content-type": "application/json" } },
      );
    return new Response(JSON.stringify({ error: "нет" }), { status: 404 });
  };
  try {
    const was = await hit("/admin/team/activity/?days=7");
    assert.deepEqual(
      [was.status, was.headers.get("location")],
      [302, "/admin/team/spend/?days=7#activity"],
      "the old Activity address leads to the Usage block",
    );
    const res = await hit("/admin/team/spend/?days=7");
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("content-security-policy").includes("script-src 'self'"));
    assert.ok(
      html.includes(`<title>${t("nav.team.spend")} — ${t("shell.titleSuffix")}</title>`) &&
        html.includes(`aria-current="page">${t("nav.team.spend")}</a>`) &&
        !/>Активность<\/a>/.test(html),
      "the menu item is Usage, Activity has no item of its own",
    );
    assert.ok(
      html.includes(
        `<details class="blk" id="activity" open><summary><h2>${t("spend.activityTitle")}</h2></summary>`,
      ) &&
        html.includes(
          `<span class="ts-cells" role="img" aria-label="dev: ${t("timesheet.workedIn", { ranges: "09:00–10:00" })}">`,
        ) &&
        /<span class="ts-who"><a class="tc" data-role="dev" href="\/admin\/team\/staff\/dev\/"/.test(html),
    );
    assert.ok(
      !html.includes('class="ts-days"') &&
        html.includes(
          `<p class="periods"><a href="/admin/team/spend/?days=1">${t("periods.today")}</a><a href="/admin/team/spend/?days=7" class="cur">${t("periods.days7")}</a><a href="/admin/team/spend/?days=30">${t("periods.days30")}</a><a href="/admin/team/spend/?days=90">${t("periods.days90")}</a></p>`,
        ),
      "one period switch per page",
    );
    assert.ok(
      (await (await hit("/admin/team/spend/?days=30")).text()).includes(
        `<details class="blk" id="activity"><summary><h2>${t("spend.activityTitle")}</h2></summary>`,
      ),
      "over 30 days the heavy block comes collapsed",
    );
    globalThis.fetch = async () => new Response("x", { status: 503 });
    const down = await (await hit("/admin/team/spend/?days=7")).text();
    assert.ok(
      down.includes('<p class="msg">Табель не получен: '),
      "the worker did not answer: the page itself says so",
    );
  } finally {
    globalThis.fetch = real;
  }
});

test("Activity: the period is today, 7, 30 and 90 days; MCP calls by role as chips; at 90 the timesheet honestly says 30", async () => {
  const { callsBlock, ACTIVITY_DAYS } = await import("../functions/_lib/timesheet.mjs");
  assert.deepEqual(ACTIVITY_DAYS, [1, 7, 30, 90]);
  const roles = [
    { id: "lead", name: "Руководитель <сайта>", kind: "lead", state: "active" },
    { id: "ceo", name: "Стратег", kind: "ceo", state: "active" },
  ];
  const calls = [
    {
      actor: "lead",
      n: 12,
      tools: [
        ["board", 5],
        ["memo", 3],
        ["start", 1],
        ["team", 1],
        ["growth", 1],
        ["links", 1],
      ].map(([tool, n]) => ({ tool, n })),
    },
    { actor: "gone", n: 2, tools: [{ tool: "board", n: 2 }] },
  ];
  const m = timeModel({ days: 30, now_hour: 9, roles: [] });
  const html = timeBody({ m, period: 90, calls, roles });
  assert.ok(
    html.includes(`href="/admin/team/spend/?days=90" class="cur" aria-current="true">${t("periods.days90")}</a>`) &&
      html.includes(`href="/admin/team/spend/?days=1">${t("periods.today")}</a>`),
  );
  assert.ok(
    html.includes("Табель по часам — за 30 дней") &&
      html.includes(t("timesheet.callsTitle", { period: t("periods.days90") })),
  );
  assert.ok(
    html.includes('href="/admin/team/staff/lead/"') &&
      html.includes("Руководитель &lt;сайта&gt;") &&
      !html.includes("<сайта>"),
    "a role is a chip linking to its page, the name escaped",
  );
  assert.ok(
    html.includes('<b class="mono">12</b>') &&
      html.includes('<span class="chip"><code>board</code> 5</span>') &&
      html.includes(t("timesheet.andMore", { count: 1 })),
    "the count and the five most frequent tools",
  );
  assert.ok(
    html.includes('<span class="tc-n">gone</span>') && html.includes("Всего 14 вызовов у 2 ролей"),
    "a role no longer on staff is shown by id",
  );
  assert.ok(
    html.includes('Какие инструменты не вызывают совсем — в <a href="/admin/team/commands/">«Командах»</a>.') &&
      !html.includes("/admin/system/"),
    "which tools go unused lives in Commands (formerly Usage)",
  );
  assert.ok(!timeBody({ m }).includes("Вызовы MCP"), "the counter was not requested, no block");
  assert.match(
    callsBlock({ calls: null, period: 7, error: "воркер не ответил" }),
    /Счётчик вызовов не получен: воркер не ответил\. <a href="\/admin\/team\/spend\/\?days=7">Повторить<\/a>/,
  );
  assert.match(callsBlock({ calls: [], period: 1 }), /Вызовы MCP по ролям · сегодня[^]*никто из ролей не вызывал/);
  assert.ok(
    !/работник|тимлид|контрол[её]р/i.test(
      timeBody({ m: timeModel({ days: 1, now_hour: 9, roles: [role("w", { 9: 1 }, { kind: "worker" })] }) }),
    ),
    "the role kind without disputed labels",
  );
});
