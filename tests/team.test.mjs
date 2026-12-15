// Team in the admin: timeline buckets by due (Vienna), tasks for Tyoma by level, the Overview row, page sections
// (functions/_lib/team.mjs). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bucketize,
  forOwner,
  dayIn,
  tokenHtml,
  tokenPrompt,
  roleNumbers,
  BUCKETS,
  STUCK_DAYS,
} from "../functions/_lib/team.mjs";
import { SECTIONS } from "../functions/_lib/html.mjs";

const NOW = Date.parse("2026-11-23T22:30:00Z"); // in Vienna it is already 23:30 on 23.11 — in UTC still 22:30
const task = (id, over) => ({
  id,
  kind: "task",
  status: "open",
  author: "директор",
  role: "director",
  assignee: "marketer",
  text: `ЧТО: задача ${id}\nЗАЧЕМ: …`,
  created_at: "2026-11-20T10:00:00Z",
  updated_at: "2026-11-23T10:00:00Z",
  archived: false,
  replies: 0,
  returns: 0,
  ...over,
});

test("dayIn: календарный день в Вене", () => {
  assert.equal(dayIn(NOW), "2026-11-23");
  assert.equal(dayIn(Date.parse("2026-11-23T23:30:00Z")), "2026-11-24", "после 23:00 UTC в Вене уже завтра");
});

test("bucketize: просрочено, сейчас, сегодня, завтра, неделя, позже, сделано; Тёмины и архивные не входят", () => {
  const tasks = [
    task(1, { due: "2026-11-22" }),
    task(2, { status: "doing", due: "2026-11-25" }),
    task(3, { due: "2026-11-23" }),
    task(4, { due: "2026-11-24" }),
    task(5, { due: "2026-11-30" }),
    task(6, { due: "2026-12-15" }),
    task(7),
    task(8, { status: "done", updated_at: "2026-11-20T10:00:00Z" }),
    task(9, { status: "approved", updated_at: "2026-10-01T10:00:00Z" }),
    task(10, { status: "rejected" }),
    task(11, { assignee: "admin", level: "urgent" }),
    task(12, { archived: true }),
    { ...task(13), kind: "idea", status: null },
    task(14, { status: "doing", due: "2026-11-01" }),
  ];
  const t = bucketize(tasks, NOW);
  assert.equal(t.today, "2026-11-23");
  assert.deepEqual(Object.fromEntries(Object.entries(t.buckets).map(([k, v]) => [k, v.map((x) => x.id)])), {
    overdue: [14, 1],
    now: [2],
    today: [3],
    tomorrow: [4],
    week: [5],
    later: [6, 7],
    done: [8],
  });
  assert.deepEqual(t.counts, { overdue: 2, now: 1, today: 1, tomorrow: 1, week: 1, later: 2, done: 1, stuck: 0 });
  const stuck = bucketize([task(2, { status: "doing", due: "2026-11-25", updated_at: "2026-11-10T10:00:00Z" })], NOW);
  assert.deepEqual(
    [stuck.counts.stuck, stuck.buckets.now[0].stuck, stuck.buckets.now[0].age_days >= STUCK_DAYS],
    [1, true, true],
    "в работе без движения дольше недели — застряла",
  );
  assert.equal(t.buckets.today[0].title, "задача 3", "заголовок — первая строка без «ЧТО:»");
  assert.equal(t.buckets.done[0].took_days, 0, "у сделанных — факт в днях от постановки до сдачи");
  assert.deepEqual(
    BUCKETS.map(([k]) => k),
    ["overdue", "now", "today", "tomorrow", "week", "later", "done"],
  );
});

test("forOwner: задачи Тёме по уровням, возраст и «висит» с 14 дней, без уровня — на неделе", () => {
  const o = forOwner(
    [
      task(1, { assignee: "admin", level: "urgent", created_at: "2026-11-01T10:00:00Z" }),
      task(2, { assignee: "admin", level: "someday" }),
      task(3, { assignee: "admin" }),
      task(4, { assignee: "admin", level: "week", status: "done" }),
      task(5),
    ],
    NOW,
  );
  assert.deepEqual(o.counts, { urgent: 1, week: 1, someday: 1 });
  assert.deepEqual(
    [o.groups.urgent[0].age_days, o.groups.urgent[0].stale, o.groups.week[0].id, o.groups.week[0].stale],
    [22, true, 3, false],
  );
});

test("цифры роли; ключ роли показывается с промптом; меню без «Публичной»", () => {
  const roles = [
    { id: "admin", name: "админ", kind: "owner", state: "active", stats: {} },
    {
      id: "director",
      name: "директор",
      kind: "lead",
      reports_to: "ceo",
      state: "active",
      has_token: true,
      last_seen_at: "2026-11-23T20:00:00Z",
      stats: {
        done: 3,
        approved: 2,
        returned: 1,
        returned_twice: 0,
        queue: 2,
        queue_runs: 5,
        last_report: "2026-11-23T08:00:00Z",
        tasks_for_owner: 1,
      },
    },
    {
      id: "marketer",
      name: "<b>маркетолог</b>",
      kind: "worker",
      reports_to: "director",
      state: "paused",
      paused_at: "2026-11-22T10:00:00Z",
      paused_by: "ceo",
      pause_note: "два прогона <пусто>",
      has_token: true,
      stats: { done: 0, returned_twice: 1 },
    },
    { id: "mail", name: "почта", kind: "human", state: "active", has_token: false, stats: {} },
  ];
  const tasks = [
    task(1, { assignee: "admin", level: "urgent", text: "BOARD_KEY в Pages", expect: "карточка NAS в «Версиях»" }),
    task(2, { due: "2026-11-24", expect: "пост вышел" }),
  ];
  const t = { days: 30, roles, timeline: bucketize(tasks, NOW), owner: forOwner(tasks, NOW) };
  const nums = roleNumbers(roles[1], 30);
  assert.ok(
    nums.includes("очередь 2 (≈ 5 прогонов)") &&
      nums.includes("сдано 3 · принято 2 · возвращено 1") &&
      nums.includes("за 30 дн."),
    "цифры роли по доске",
  );
  assert.ok(roleNumbers(roles[2], 30).includes("повторно 1"));
  assert.equal(roleNumbers(roles[3], 30), "", "у людей цифр нет");
  assert.equal(roleNumbers(roles[0], 30), "", "у владельца тоже");
  assert.ok(
    roleNumbers(roles[1], 30).includes("вход по ключу: 23.11.2026, 21:00 · "),
    "у директора виден вход по ключу роли, время — в одном формате админки, по Вене",
  );
  assert.ok(
    roleNumbers(roles[2], 30).includes('<span class="down">после выдачи ключа входа не было</span>'),
    "у маркетолога без входа — пометка",
  );
  assert.ok(
    !/токен/i.test(roleNumbers(roles[1], 30) + roleNumbers(roles[2], 30)),
    "в интерфейсе — «ключ роли», слова «токен» нет",
  );
  const tok = tokenHtml({ role: roles[1], token: "dt_secret" });
  assert.ok(tok.includes('<code class="og-id">director</code>'), "в окне ключа виден id роли");
  assert.ok(
    tok.includes("dt_secret") &&
      tok.includes("team://rules") &&
      tok.includes("<b>Ключ показывается один раз</b>") &&
      tok.includes("Бриф роли"),
  );
  assert.ok(
    tok.includes("<h1>Роль «директор»: ключ</h1>") &&
      tok.includes("«новый ключ» в карточке роли") &&
      tok.includes("значение — ключ выше (только ключ, без слова Bearer)"),
    "страница выдачи: «ключ роли», а не «токен»",
  );
  // the routine instruction is one for all roles: no role id, name or token; its own part — the brief and skills from start
  const p = tokenPrompt({ role: roles[1] });
  assert.equal(p, tokenPrompt({ role: roles[2] }), "текст одинаковый у всех ролей");
  assert.ok(
    !p.includes("director") && !p.includes("директор") && !p.includes("dt_secret"),
    "в инструкции нет роли и токена",
  );
  assert.ok(p.includes("brief") && p.includes("skills") && p.includes("Брифа нет"), "своё роль берёт из start");
  const team = SECTIONS.find((s) => s.id === "team");
  assert.deepEqual(
    [team.name, team.pages.map((p) => p.name)],
    ["Команда", ["Доска", "Штат", "Расход", "Документы", "Команды"]],
    "страницы «Команды» (пять разделов, 15 страниц); «Публичной» доски в меню нет",
  );
  assert.deepEqual(
    team.pages.map((p) => [p.id, p.href]),
    [
      ["team.board", "/admin/team/board/"],
      ["team.staff", "/admin/team/staff/"],
      ["team.spend", "/admin/team/spend/"],
      ["team.docs", "/admin/team/docs/"],
      ["team.commands", "/admin/team/commands/"],
    ],
  );
  assert.deepEqual(
    [SECTIONS.map((s) => s.id), SECTIONS.reduce((n, s) => n + s.pages.length, 0)],
    [["content", "today", "team", "analytics", "settings"], 15],
  );
  assert.ok(!SECTIONS.some((s) => s.pages.some((p) => /публичн/i.test(p.name))));
});

test("команда team — источник истины о структуре: отделы, роли и права по видам (rights) отдаёт она, а не регламент", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  const { RIGHTS } = await import("../functions/_lib/labels.mjs");
  const team = COMMANDS.find((c) => c.name === "team");
  const roles = [
    { id: "admin", name: "админ", kind: "owner", state: "active" },
    { id: "site-lead", name: "Тимлид сайта", kind: "lead", dept: "site", reports_to: "strateg", state: "active" },
  ];
  const ctx = {
    role: { id: "site-lead" },
    callGo: async (path) => ({
      ok: true,
      status: 200,
      data: path.startsWith("/api/team") ? { roles, departments: [{ id: "site", name: "Сайт" }] } : { notes: [] },
    }),
  };
  const r = await team.run(ctx, {});
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.data.rights, RIGHTS, "права по видам — из shared/org.mjs, те же, по которым проверяет воркер");
  assert.equal(r.data.me.id, "site-lead");
  assert.deepEqual(r.data.departments, [{ id: "site", name: "Сайт" }], "отделы — из базы воркера");
  assert.ok(team.description.includes("Источник истины о структуре") && team.description.includes("rights"));
});
