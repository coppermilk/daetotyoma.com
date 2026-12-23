// Today (/admin/today/, functions/_lib/today.mjs) is the admin's first screen: what waits for Tyoma, what broke, goals,
// what came out and what will. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  waitingModel,
  alertsModel,
  splitAcks,
  pruneAcks,
  goalsModel,
  shippedModel,
  todayBody,
  undoForm,
  setAck,
  readAcks,
  median,
  short,
  ACKS_KEY,
  ACK_MS,
  ALERTS_SHOWN,
  REVIEW_SHOWN,
} from "../functions/_lib/today.mjs";
import { publications, countByStatus, applyClosed, closeKey, closeSig } from "../functions/_lib/publish.mjs";
import { STEP_LABELS } from "../functions/_lib/board.mjs";
import { yearMedian } from "../shared/metrics.mjs";
import { taskPage } from "../functions/_lib/nav.mjs";
import { withAdmin } from "./setup/admin.mjs";

const NOW = Date.parse("2026-12-01T18:08:00Z");
const ROLES = [
  { id: "admin", name: "админ", kind: "owner", state: "active" },
  { id: "strateg", name: "Стратег-CEO", kind: "ceo", reports_to: "admin", state: "active", dept: "hq" },
  { id: "site-lead", name: "Тимлид сайта", kind: "lead", reports_to: "strateg", state: "active", dept: "site" },
  { id: "mail", name: "почта", kind: "human", reports_to: "admin", state: "active" },
];
let seq = 100;
const task = (over = {}) => ({
  id: ++seq,
  kind: "task",
  status: "open",
  task_no: seq + 200,
  assignee: "admin",
  author: "Тимлид сайта",
  role: "site-lead",
  text: `ЧТО: задача ${seq}\n\nподробности`,
  created_at: "2026-11-30T10:00:00Z",
  updated_at: "2026-11-30T10:00:00Z",
  archived: false,
  replies: 0,
  ...over,
});

test("«Waiting for Tyoma»: his tasks to act on — urgent on top; deferred and others' are left out; review — what direct reports handed in", () => {
  const tasks = [
    task({ level: "week", estimate: "5 мин", expect: "письмо отправлено" }),
    task({ level: "urgent", due: "2026-11-30" }),
    task({ start: "2026-12-05", due: "2026-12-06" }), // deferred until its day
    task({ status: "done" }), // handed in by himself — nothing to wait for
    task({ assignee: "site-lead" }), // someone else's
    task({ assignee: "strateg", status: "done", expect: "таблица в треде" }), // awaiting Tyoma's acceptance
    task({ assignee: "site-lead", status: "done" }), // ceo accepts, not Tyoma
    task({ assignee: "mail", status: "done" }), // a human is not an agent awaiting acceptance
    task({ archived: true, level: "urgent" }),
  ];
  const w = waitingModel({ tasks, roles: ROLES, drafts: { counts: { pending: 2 } }, now: NOW });
  assert.deepEqual(
    w.todo.map((c) => c.priority),
    [1, 2],
    "the urgent one first",
  );
  assert.deepEqual([w.todo.length, w.snoozed.length, w.review.length, w.drafts, w.count], [2, 1, 1, 2, 5]);
  assert.deepEqual([w.minutes, w.unestimated, w.urgent, w.overdue], [5, 1, 1, 1]);
  assert.equal(w.review[0].assignee, "strateg");
  assert.equal(w.today, "2026-12-01");
});

test("alerts: broken before «soon»; each has a stable key; what is fixed is not an alert", () => {
  const connections = {
    worker_alive: true,
    rows: [
      {
        id: "tiktok",
        name: "TikTok",
        state: "expired",
        reason: "срок входа прошёл",
        login_url: "https://social.test/login/tiktok",
      },
      {
        id: "pinterest",
        name: "Pinterest",
        state: "soon",
        days_left: 5,
        relogin_by: "2026-12-06T12:00:00Z",
        login_url: "https://social.test/login/pinterest",
      },
      { id: "youtube", name: "YouTube", state: "failing", reason: "синхронизация с ошибкой: <code>quota</code>" },
      { id: "instagram", name: "Instagram", state: "ok" },
      { id: "x", name: "X", state: "planned" },
    ],
  };
  const feeds = {
    log_summary: {
      errors: 2,
      open_errors: 1,
      open: { platform: "fresh", at: "2026-12-01T14:00:00Z", error: "The <code>playlistId</code> not found" },
    },
  };
  const versions = {
    problems: [
      {
        id: "minion2-windows",
        name: "minion2 на Windows",
        state: "unknown",
        note: "отчётов ещё не было",
        at: "2026-11-29T09:00:00Z",
      },
      {
        id: "site",
        name: "Сайт",
        state: "failed",
        note: "сборка упала",
        commit: "abc1234",
        at: "2026-12-01T12:00:00Z",
      },
    ],
  };
  const autopost = {
    items: [
      { id: "a1", status: "error", name: "x.mp4", error: "файл больше 2 ГБ" },
      { id: "a2", status: "ready", name: "y.mp4" },
    ],
  };
  const list = alertsModel({ connections, feeds, versions, autopost, now: NOW });
  assert.deepEqual(
    list.map((a) => a.key),
    [
      "conn:tiktok:expired",
      "conn:youtube:failing",
      "feed:fresh",
      "version:site:failed",
      "publish:a1",
      "conn:pinterest:soon:2026-12-06",
      "version:minion2-windows:unknown",
    ],
  );
  assert.ok(list.slice(0, 5).every((a) => a.tone === "bad") && list.slice(5).every((a) => a.tone === "warn"));
  assert.ok(!list.some((a) => /<code>/.test(a.text)), "markup from foreign errors is cleaned out");
  // the cause fingerprint (sig): "closed" holds while the cause is the same — the sync error time, the commit (none — the report
  // time), the publishing error text
  assert.deepEqual(
    list.map((a) => a.sig),
    [undefined, undefined, "2026-12-01T14:00:00Z", "abc1234", "файл больше 2 ГБ", undefined, "2026-11-29T09:00:00Z"],
  );
  assert.deepEqual(
    list.filter((a) => a.key.startsWith("conn:")).map((a) => a.to),
    [
      ["https://social.test/login/tiktok", "Войти заново", true],
      ["/admin/settings/connections/", "Подключения"],
      ["https://social.test/login/pinterest", "Войти заново", true],
    ],
    "one dictionary: signing in to a network is «sign in again»; no sign-in address — «Connections»",
  );
  assert.equal(list[5].title, "Pinterest: войти заново до 06.12.2026", "the date is DD.MM.YYYY");
  assert.ok(list[2].text.startsWith("01.12.2026, 15:00 — "), "the error time is DD.MM.YYYY, HH:MM Vienna time");
  assert.deepEqual(
    [list[2].to, list[3].to, list[4].to],
    [
      ["/admin/settings/status/#log", "Журнал"],
      ["/admin/settings/status/", "Состояние"],
      ["/admin/content/queue/", "Очередь"],
    ],
    "alert links go to the new addresses",
  );
  assert.deepEqual(
    alertsModel({
      connections: { worker_alive: true, rows: [{ id: "instagram", name: "Instagram", state: "ok" }] },
      feeds: { log_summary: { errors: 2, open_errors: 0, open: null } },
      versions: { problems: [] },
      autopost: { items: [] },
    }),
    [],
    "an error after which the source synced again does not light up",
  );
  assert.equal(alertsModel({ connections: { worker_alive: false, rows: [] } })[0].key, "worker:social");
});

test("«acknowledge»: the alert goes to «Accepted» for a day and comes back when the time is up; marks are cleaned", async () => {
  const alerts = [
    { key: "conn:tiktok:expired", tone: "bad", title: "TikTok" },
    { key: "feed:fresh", tone: "bad", title: "Свежие" },
  ];
  const { live, acked } = splitAcks(alerts, { "feed:fresh": NOW + 1000, "conn:tiktok:expired": NOW - 1 }, NOW);
  assert.deepEqual(
    [live.map((a) => a.key), acked.map((a) => a.key)],
    [["conn:tiktok:expired"], ["feed:fresh"]],
    "an expired mark does not work",
  );
  assert.equal(acked[0].until, NOW + 1000, "one accepted for a day carries the deadline");
  // "close": a { closed, sig } mark hides the alert while the cause fingerprint is the same; a new cause — the alert lights up again
  const withSig = [
    { key: "feed:fresh", sig: "2026-12-01T14:00:00Z", tone: "bad", title: "Свежие" },
    { key: "publish:a1", sig: "файл больше 2 ГБ", tone: "bad", title: "x.mp4" },
  ];
  const closedMarks = {
    "feed:fresh": { closed: NOW - 5000, sig: "2026-12-01T14:00:00Z" },
    "publish:a1": { closed: NOW - 5000, sig: "нет места в хранилище" },
  };
  const closed = splitAcks(withSig, closedMarks, NOW);
  assert.deepEqual(
    [closed.live.map((a) => a.key), closed.acked.map((a) => [a.key, a.closed, a.until])],
    [["publish:a1"], [["feed:fresh", NOW - 5000, undefined]]],
    "closed with the same reason — in «Closed», with a new reason — an alert again",
  );
  assert.deepEqual(pruneAcks({ "feed:fresh": NOW + 1, old: NOW - 1, "<x>": NOW + 1 }, NOW), { "feed:fresh": NOW + 1 });
  const store = new Map(),
    env = {
      ADMIN_KV: {
        get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null),
        put: async (k, v) => {
          store.set(k, v);
        },
      },
    };
  const t0 = Date.now();
  assert.match(await setAck(env, "feed:fresh", true, t0), /на сутки/);
  assert.equal((await readAcks(env))["feed:fresh"], t0 + ACK_MS);
  assert.match(await setAck(env, "publish:a1", "close", t0, "файл больше 2 ГБ"), /^Закрыто/);
  assert.deepEqual(
    JSON.parse(store.get(ACKS_KEY)),
    { "feed:fresh": t0 + ACK_MS, "publish:a1": { closed: t0, sig: "файл больше 2 ГБ" } },
    "both marks are in one key: a number (accepted until) and { closed, sig } (closed)",
  );
  assert.equal(await setAck(env, "publish:a1", false), "Возвращено");
  await setAck(env, "feed:fresh", false);
  assert.deepEqual(JSON.parse(store.get(ACKS_KEY)), {});
  assert.match(await setAck(env, "<script>", true), /Нет такой строки/);
  assert.match(await setAck(env, "<script>", "close"), /Нет такой строки/);
  assert.deepEqual(JSON.parse(store.get(ACKS_KEY)), {}, "a foreign key is not written");
  assert.match(await setAck({}, "feed:fresh", true), /не подключено/);
});

test("goals: letters and clicks to Telegram are the result; links next to them; followers and views are «the road»", () => {
  const g = goalsModel({
    site: {
      days: 30,
      behavior: {
        goals: [
          { key: "contact", clicks: 4, visitors: 3 },
          { key: "telegram", clicks: 7, visitors: 6 },
        ],
      },
      mail: { letters: 3, counted_since: "2026-11-27T10:51:25Z" },
    },
    links: { totals: { clicks: 865, uniques: 492, links: 26 } },
    growth: {
      totals: {
        followers: 32514,
        views: 11673125,
        as_of: "2026-12-01T03:00:25Z",
        growth: { 7: { followers: 98 }, 30: null },
      },
    },
  });
  assert.deepEqual(
    [g.letters, g.telegram, g.telegram_clicks, g.link_clicks, g.followers, g.followers_30, g.followers_7],
    [3, 6, 7, 865, 32514, null, 98],
  );
  assert.deepEqual(goalsModel({}).letters, null, "no data — a dash, not zero");
});

test("what came out: the last five sketches against the year median; what is coming: the three nearest publications from the queue", () => {
  const v = (title, published, views) => ({
    key: title,
    kind: "short",
    title,
    published,
    views,
    platforms: ["tiktok", "youtube"],
  });
  const videos = [
    v("старый", "2024-01-01T10:00:00Z", 900000),
    v("a", "2026-11-26T10:00:00Z", 4735),
    v("b", "2026-11-23T10:00:00Z", 2607),
    v("c", "2026-11-19T10:00:00Z", 52300),
    v("d", "2026-11-16T10:00:00Z", 7470),
    v("e", "2026-11-12T10:00:00Z", 70500),
    v("f", "2026-10-01T10:00:00Z", 24700),
    { key: "без даты", title: "x", published: null, views: 1 },
  ];
  const autopost = {
    items: [
      { id: "1", status: "ready", name: "поздний", at: "2026-12-10T16:00:00Z", networks: ["youtube"] },
      { id: "2", status: "ready", name: "ближний", at: "2026-12-03T16:00:00Z", networks: ["tiktok", "instagram"] },
      { id: "3", status: "cancelled", at: "2026-12-02T16:00:00Z" },
      { id: "4", status: "ready", at: "2026-11-30T16:00:00Z" },
    ],
  };
  const s = shippedModel({ videos, autopost, now: NOW });
  assert.deepEqual(
    s.recent.map((x) => x.title),
    ["a", "b", "c", "d", "e"],
  );
  assert.equal(
    s.median,
    16085,
    "the median is over sketches of the last 365 days (six: 2607, 4735, 7470, 24700, 52300, 70500), the old one is left out",
  );
  assert.equal(s.year_count, 6);
  assert.deepEqual(
    [s.median, s.year_count],
    [yearMedian(videos, NOW).median, yearMedian(videos, NOW).count],
    "one definition of the median — shared/metrics.mjs",
  );
  // the reference moment is the data build (asOf), not "now": the 365-day window counts from asOf
  const later = shippedModel({ videos, now: NOW, asOf: Date.parse("2027-10-15T00:00:00Z") });
  assert.deepEqual(
    [later.median, later.year_count],
    [7470, 5],
    "asOf = 15.10.2027 — «f» (01.10.2026) fell out of the window: five sketches (2607, 4735, 7470, 52300, 70500), median 7470",
  );
  assert.deepEqual(
    s.queue,
    { approval: 0, error: 0, queued: 3, draft: 0, published: 0 },
    "queue counters are as on the «Queue» page: three videos queued, the withdrawn one does not count",
  );
  assert.ok(s.recent[2].ratio > 3 && s.recent[1].ratio < 0.2);
  assert.deepEqual(
    s.upcoming.map((x) => x.name),
    ["ближний", "поздний"],
    "only future and not cancelled ones, the nearest first",
  );
  assert.equal(median([]), null);
  assert.deepEqual([short(25400), short(1200000), short(950), short(null)], ["25,4 тыс.", "1,2 млн", "950", "—"]);
});

test("markup: blocks are independent, foreign text is escaped, long lists are collapsed, «Undo» only for its own values", () => {
  const tasks = [
    task({ level: "urgent", text: "ЧТО: <img src=x onerror=alert(1)>", expect: "готово <b>" }),
    ...Array.from({ length: 6 }, () => task({ assignee: "strateg", status: "done" })),
  ];
  const waiting = waitingModel({ tasks, roles: ROLES, now: NOW }),
    id = tasks[0].id;
  const alerts = splitAcks(
    Array.from({ length: 6 }, (_, i) => ({
      key: `feed:n${i}`,
      sig: `2026-12-01T1${i}:00:00Z`,
      tone: "bad",
      title: `Сбой ${i}`,
      text: "",
      to: ["/admin/settings/status/#log", "Журнал"],
    })),
    { "feed:n4": NOW + 1000, "feed:n5": { closed: NOW - 60_000, sig: "2026-12-01T15:00:00Z" } },
    NOW,
  );
  const html = todayBody({
    waiting,
    alerts,
    goals: null,
    shipped: null,
    roles: ROLES,
    errors: { goals: ["сайт: не успел ответить"], shipped: "снимок сборки не открылся" },
    now: NOW,
    msg: "№379: в бэклоге → на ревью",
    undo: `${id}:status:doing`,
  });
  assert.ok(
    !html.includes("<img src=x") &&
      html.includes("&lt;img src=x onerror=alert(1)&gt;") &&
      html.includes("готово &lt;b&gt;"),
    "task text is escaped",
  );
  assert.ok(
    html.indexOf('id="wait"') < html.indexOf('id="broken"') &&
      html.indexOf('id="broken"') < html.indexOf('id="goals"') &&
      html.indexOf('id="goals"') < html.indexOf('id="shipped"'),
    "order: what needs action → what is happening → reference",
  );
  assert.ok(
    html.includes(`action="/admin/dashboard/${id}/status/done?back=today"`) &&
      html.includes("/reply?back=today") &&
      html.includes("/plan?back=today") &&
      html.includes('name="start" value="2026-12-02"'),
    "actions in the row: done, reply, postpone till tomorrow",
  );
  assert.equal(html.split("status/approved?back=today").length - 1, 6, "every handed-in work has «Accept»");
  // one dictionary of statuses and actions — board.mjs: «На ревью», «Принять», «Вернуть»; task numbers with «№»; task links go under the board
  assert.deepEqual([STEP_LABELS.done, STEP_LABELS.approved, STEP_LABELS.rejected], ["На ревью", "Принять", "Вернуть"]);
  assert.ok(!html.includes("${"), "the markup has no unfilled templates");
  assert.ok(
    html.includes(
      `action="/admin/dashboard/${id}/status/done?back=today"><button type="submit" title="Сделал: задача уходит на ревью тому, кто её поставил">На ревью</button>`,
    ),
    "the button to hand in one's own task is «To review»",
  );
  assert.deepEqual(
    [
      html.split('<button type="submit" class="ghost">Принять</button>').length - 1,
      html.split('<button type="submit" class="ghost">Вернуть</button>').length - 1,
      html.split("status/rejected?back=today").length - 1,
    ],
    [6, 6, 6],
    "every handed-in work has «Accept» and «Return»",
  );
  assert.ok(
    html.includes("<h3>На ревью · 6</h3>") &&
      html.includes('1 задача · на ревью 6 · <span class="down">срочных 1</span>'),
    "the review heading and counter say «to review»",
  );
  const no = tasks[0].task_no,
    rvNo = tasks[1].task_no;
  assert.equal(taskPage(no), `/admin/team/board/task/${no}`);
  assert.ok(
    html.includes(`<a class="td-title" href="/admin/team/board/task/${no}"><span class="mono">№${no}</span>`) &&
      html.includes(`<a href="/admin/team/board/task/${no}">Открыть тред`) &&
      html.includes(`<span>Ответ в тред №${no}</span>`) &&
      html.includes(`<a class="td-title" href="/admin/team/board/task/${rvNo}"><span class="mono">№${rvNo}</span>`),
    "a task is /admin/team/board/task/N, the number with «№»",
  );
  assert.ok(!html.includes("/admin/dashboard/task/"), "the markup has no old task address");
  assert.ok(
    html.includes("сдал ") && html.includes(" · 30.11.2026, 11:00</div>"),
    "when handed in — DD.MM.YYYY, HH:MM Vienna time",
  );
  assert.ok(
    html.includes(
      '<p class="lead">Что требует тебя, что сломано и движутся ли цели. вторник, 01.12.2026, 19:08 по Вене.</p>',
    ),
    "the header: weekday, DD.MM.YYYY, HH:MM Vienna time",
  );
  assert.ok(
    html.includes(`<summary>ещё ${6 - REVIEW_SHOWN}</summary>`),
    "review: the first are visible, the rest behind «N more»",
  );
  assert.ok(
    html.includes(`<summary>ещё ${4 - ALERTS_SHOWN}</summary>`) &&
      html.includes("<summary>Закрыто: 2</summary>") &&
      !html.includes("Принято: "),
    "no more than three alerts are visible; closed and accepted for a day ones go to a separate «Closed: N» list",
  );
  assert.equal(html.split('action="/admin/today/close"').length - 1, 4, "every lit alert has «close»");
  for (const i of [0, 1, 2, 3])
    assert.ok(
      html.includes(
        `<form method="post" action="/admin/today/close"><input type="hidden" name="key" value="feed:n${i}"><input type="hidden" name="sig" value="2026-12-01T1${i}:00:00Z"><button type="submit" class="light" title="Тревога уйдёт в «Закрыто» и загорится снова сама, если причина изменится">закрыть</button></form>`,
      ),
      `the «close» form carries the key and the reason fingerprint: feed:n${i}`,
    );
  for (const i of [4, 5])
    assert.ok(
      html.includes(
        `<form method="post" action="/admin/today/unack"><input type="hidden" name="key" value="feed:n${i}"><button type="submit" class="light">вернуть в тревоги</button></form>`,
      ),
      `a closed one can be returned: feed:n${i}`,
    );
  assert.equal(html.split('action="/admin/today/unack"').length - 1, 2);
  assert.ok(
    html.includes("· принято до 01.12.2026, 19:08</span>") && html.includes("· закрыто 01.12.2026, 19:07</span>"),
    "a closed one shows when it was closed, an accepted one until when",
  );
  assert.ok(
    html.indexOf("<summary>Закрыто: 2</summary>") > html.indexOf('value="feed:n3"') &&
      html.indexOf("<summary>Закрыто: 2</summary>") < html.indexOf('value="feed:n5"'),
    "closed ones come after lit ones",
  );
  assert.ok(
    html.includes("сайт: не успел ответить") &&
      html.includes("снимок сборки не открылся") &&
      html.includes("Повторить"),
    "a block error shows the reason and «Retry», the other blocks stay",
  );
  assert.ok(
    html.includes('class="msg td-msg" role="status"') &&
      html.includes(`action="/admin/dashboard/${id}/status/doing?back=today"`) &&
      html.includes(">Отменить</button>"),
  );
  assert.equal(
    undoForm("101:start").includes('name="start" value=""'),
    true,
    "undoing «postpone» clears the work start",
  );
  for (const bad of ["", "101:status:approved", "../x", '101:status:done"><script>', "abc:start"])
    assert.equal(undoForm(bad), "", `a foreign undo value is not accepted: ${bad}`);
  const calm = todayBody({
    waiting: waitingModel({ tasks: [], roles: ROLES, now: NOW }),
    alerts: { live: [], acked: [] },
    goals: goalsModel({}),
    shipped: shippedModel({ videos: [], now: NOW }),
    roles: ROLES,
    now: NOW,
  });
  assert.ok(
    calm.includes("Тебе сейчас ничего не нужно делать") &&
      calm.includes("Всё в порядке") &&
      calm.includes("проверены в 19:08") &&
      calm.includes("В очереди публикаций пусто"),
    "a calm day: one green line and empty states with a first action",
  );
  assert.ok(
    calm.includes("Задач на твоё имя, работ на ревью и согласований нет.") &&
      calm.includes('<a class="btn ghost" href="/admin/content/queue/#new">Поставить публикацию</a>') &&
      !calm.includes('class="td-queue"') &&
      !calm.includes("Закрыто: "),
    "a calm day: the same dictionary, no queue counter line and no closed list",
  );
  assert.ok(!/<script/.test(html) && !/\son[a-z]+="/.test(html), "no scripts and no handlers");
});

test("the page opens when the workers are silent (each block says the reason), an alert mark is written by a form", async () => {
  await withAdmin(async ({ hit, kv }) => {
    const res = await hit("/admin/today/");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(
      /class="cur" aria-current="page">Сегодня<\/a>/.test(html) &&
        html.includes('id="wait"') &&
        html.includes('id="broken"') &&
        html.includes('id="goals"') &&
        html.includes('id="shipped"'),
    );
    const ack = await hit("/admin/today/ack", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "key=feed%3Afresh",
    });
    assert.equal(ack.status, 303);
    assert.ok(decodeURIComponent(ack.headers.get("location")).startsWith("/admin/today/?msg=Принято к сведению"));
    assert.ok(JSON.parse(kv.get(ACKS_KEY))["feed:fresh"] > Date.now());
    const foreign = await hit("/admin/today/ack", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site" },
      body: "key=feed%3Afresh",
    });
    assert.equal(foreign.status, 403, "a foreign form is not accepted");
    // "close": a { closed, sig } mark under the same storage key; "back to alerts" removes it
    const t0 = Date.now();
    const close = await hit("/admin/today/close", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "key=publish%3Aa1&sig=%D1%81%D0%B1%D0%BE%D0%B9",
    });
    assert.equal(close.status, 303);
    assert.ok(
      decodeURIComponent(close.headers.get("location")).startsWith(
        "/admin/today/?msg=Закрыто: строка вернётся сама, если причина изменится",
      ),
    );
    const mark = JSON.parse(kv.get(ACKS_KEY))["publish:a1"];
    assert.ok(
      mark.sig === "сбой" && mark.closed >= t0 && mark.closed <= Date.now() && Object.keys(mark).length === 2,
      "a closed alert: the time and the reason fingerprint",
    );
    assert.ok(JSON.parse(kv.get(ACKS_KEY))["feed:fresh"] > Date.now(), "the earlier «accepted» mark is in place");
    const unknown = await hit("/admin/today/close", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "key=%3Cscript%3E&sig=x",
    });
    assert.ok(decodeURIComponent(unknown.headers.get("location")).startsWith("/admin/today/?msg=Нет такой строки"));
    const reopen = await hit("/admin/today/unack", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "key=publish%3Aa1",
    });
    assert.equal(reopen.status, 303);
    assert.ok(decodeURIComponent(reopen.headers.get("location")).startsWith("/admin/today/?msg=Возвращено"));
    assert.deepEqual(Object.keys(JSON.parse(kv.get(ACKS_KEY))), ["feed:fresh"]);
    const foreignClose = await hit("/admin/today/close", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site" },
      body: "key=feed%3Afresh&sig=x",
    });
    assert.equal(foreignClose.status, 403, "a foreign «close» form is not accepted");
  });
});

test("«Today» and «Queue» count the same: shippedModel().queue is the same count as countByStatus(applyClosed(publications(…))) of the «Queue» page", () => {
  // all four queue sources and a closed error: Today used to count only videos and say "empty" when Queue showed "2"
  const input = {
    autopost: {
      items: [
        {
          id: "a1",
          status: "error",
          name: "сбой.mp4",
          error: "файл больше 2 ГБ",
          at: "2026-11-30T16:00:00Z",
          networks: ["youtube"],
        },
        {
          id: "a2",
          status: "error",
          name: "сбой-2.mp4",
          error: "нет места",
          at: "2026-11-29T16:00:00Z",
          networks: ["tiktok"],
        },
        {
          id: "a3",
          status: "ready",
          name: "ближний.mp4",
          at: "2026-12-03T16:00:00Z",
          networks: ["tiktok", "instagram"],
        },
        { id: "a4", status: "copying", name: "копия.mp4", at: "2026-12-04T16:00:00Z", networks: ["youtube"] },
        {
          id: "a5",
          status: "published",
          name: "вышел.mp4",
          at: "2026-11-28T16:00:00Z",
          networks: ["youtube"],
          posts: { youtube: { status: "published", url: "https://youtu.be/x" } },
        },
        { id: "a6", status: "cancelled", name: "снят.mp4", at: "2026-12-02T16:00:00Z", networks: ["youtube"] },
      ],
    },
    drafts: {
      drafts: [
        { id: "d1", status: "pending", rev: 2, title: "пост 1" },
        { id: "d2", status: "pending", rev: 1, title: "пост 2" },
      ],
      decided: [
        { id: "d3", status: "yes", by: "админ" },
        { id: "d4", status: "stuck", by: "админ", at: "2026-11-30T09:00:00Z" },
        { id: "d5", status: "no", reason: "не то" },
      ],
    },
    autocomment: {
      networks: { youtube: { connected: true, can_comment: true, enabled: false }, instagram: { connected: false } },
    },
    tgedit: {
      feed: { packages: [{ package: "relink-1" }] },
      skipped: [{ at: "2026-11-30T12:00:00Z", reason: "нет поста" }],
      archive: [{ at: "2026-11-29T12:00:00Z", package: "relink-0" }],
    },
    now: NOW,
  };
  const rows = publications(input),
    errors = rows.filter((r) => r.status === "error");
  assert.deepEqual(
    errors.map((r) => r.id).sort(),
    ["comment:instagram", "edit:error", "telegram:d4", "video:a1", "video:a2"],
    "five errors from four sources",
  );
  const a1 = rows.find((r) => r.id === "video:a1"),
    a2 = rows.find((r) => r.id === "video:a2");
  // a1 is closed with the same cause (leaves the counter), a2 is closed but the cause is already different (stays an error)
  const acks = {
    [closeKey(a1)]: { closed: NOW - 3_600_000, sig: closeSig(a1) },
    [closeKey(a2)]: { closed: NOW - 3_600_000, sig: "2026-11-20T16:00:00Z" },
  };
  const s = shippedModel({ videos: [], ...input, acks });
  assert.deepEqual(
    s.queue,
    countByStatus(applyClosed(publications(input), acks, NOW)),
    "«Today» takes the counters with the same function as «Queue»",
  );
  assert.deepEqual(
    s.queue,
    { approval: 2, error: 4, queued: 4, draft: 1, published: 2 },
    "numbers: 2 posts wait for approval; 4 errors (the fifth is closed); queued — 2 videos, an approved post and edits; a disabled autocomment is a draft; came out — a video and an edits package",
  );
  assert.deepEqual(
    shippedModel({ videos: [], ...input }).queue,
    countByStatus(publications(input)),
    "without marks — all rows are counted",
  );
  assert.equal(shippedModel({ videos: [], ...input }).queue.error, 5);
  assert.deepEqual(
    s.upcoming.map((x) => [x.name, x.status]),
    [
      ["ближний.mp4", "ready"],
      ["копия.mp4", "copying"],
    ],
  );
  // the counter row under the upcoming publications: each number leads to its own Queue filter
  const html = todayBody({
    waiting: waitingModel({ tasks: [], roles: ROLES, now: NOW }),
    alerts: { live: [], acked: [] },
    goals: goalsModel({}),
    shipped: s,
    roles: ROLES,
    now: NOW,
  });
  assert.ok(
    html.includes(
      '<p class="td-queue"><a href="/admin/content/queue/?status=queued">в очереди — 4</a> · <a href="/admin/content/queue/?status=approval">ждёт согласования — 2</a> · <a href="/admin/content/queue/?status=error">с ошибкой — 4</a></p>',
    ),
  );
  assert.ok(
    html.includes('<b class="mono">03.12.2026, 17:00</b>') && html.includes('<b class="mono">04.12.2026, 17:00</b>'),
    "the publication time is DD.MM.YYYY, HH:MM Vienna time",
  );
  // no scheduled videos, but there are posts and comments — the block does not say "empty"
  const noVideo = shippedModel({ videos: [], drafts: input.drafts, now: NOW });
  assert.deepEqual(noVideo.queue, countByStatus(publications({ drafts: input.drafts, now: NOW })));
  const quiet = todayBody({
    waiting: waitingModel({ tasks: [], roles: ROLES, now: NOW }),
    alerts: { live: [], acked: [] },
    goals: goalsModel({}),
    shipped: noVideo,
    roles: ROLES,
    now: NOW,
  });
  assert.ok(
    !quiet.includes("В очереди публикаций пусто") &&
      quiet.includes("Роликов с Диска по расписанию нет; в очереди — посты и комментарии:") &&
      quiet.includes(
        '<a href="/admin/content/queue/?status=queued">в очереди — 1</a> · <a href="/admin/content/queue/?status=approval">ждёт согласования — 2</a> · <a href="/admin/content/queue/?status=error">с ошибкой — 1</a>',
      ),
  );
});

test("the year median has one definition (yearMedian): only short videos of the 365 days before the data was built", () => {
  const asOf = Date.parse("2026-12-01T03:00:00Z"),
    YEAR = 365 * 86_400_000;
  const rows = [
    { kind: "short", published: "2026-11-26T10:00:00Z", views: 4000 },
    { kind: "short", published: "2026-06-01T10:00:00Z", views: 1000 },
    { kind: "short", published: new Date(asOf - YEAR).toISOString(), views: 9000 }, // exactly 365 days ago — still in
    { kind: "long", published: "2026-11-20T10:00:00Z", views: 5_000_000 }, // a long video is not a sketch
    { published: "2026-11-21T10:00:00Z", views: 7_000_000 }, // kind not named — not counted
    { kind: "short", published: new Date(asOf - YEAR - 1).toISOString(), views: 8_000_000 }, // a millisecond older than the window
    { kind: "short", published: "2024-01-01T10:00:00Z", views: 900_000 },
    { kind: "short", published: null, views: 6_000_000 }, // no date
    { kind: "short", published: "2026-11-01T10:00:00Z", views: "нет" }, // no number
  ];
  assert.deepEqual(
    yearMedian(rows, asOf),
    { median: 4000, count: 3 },
    "three short ones of the year count: 1000, 4000, 9000",
  );
  assert.deepEqual(
    yearMedian(
      rows.filter((r) => r.kind !== "long"),
      asOf,
    ),
    yearMedian(rows, asOf),
    "long videos do not affect the median",
  );
  assert.deepEqual(
    yearMedian([...rows, { kind: "short", published: "2026-11-30T10:00:00Z", views: 2000 }], asOf),
    { median: 3000, count: 4 },
    "an even count — the mean of the two middle ones",
  );
  assert.deepEqual(
    yearMedian(rows, asOf + 2 * YEAR),
    { median: null, count: 0 },
    "the window moved on — no sketches, no median",
  );
  assert.deepEqual(
    [yearMedian([], asOf), yearMedian(null, asOf)],
    [
      { median: null, count: 0 },
      { median: null, count: 0 },
    ],
  );
  // Today takes the same definition with the same reference moment
  const s = shippedModel({ videos: rows.map((r, i) => ({ key: `k${i}`, title: `t${i}`, ...r })), now: NOW, asOf });
  assert.deepEqual([s.median, s.year_count], [4000, 3]);
});
