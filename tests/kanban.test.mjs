// The kanban board of the Team page: layout by columns and priority, short and long description, rendering without scripts in markup,
// HTTP entry (views, return to the board, bulk archive, a worker error on the page itself), the external script public/admin/board.js.
import test from "node:test";
import { hasCode, codeIndex } from "./setup/source.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  kanban,
  kanbanInner,
  awaitingOwner,
  resolveAssignee,
  kanbanBody,
  archiveBody,
  newTaskForm,
  titleOf,
  detailsOf,
  priorityOf,
  dueInfo,
  boardConfig,
  shortTitle,
  estimateMinutes,
  headBar,
  viewSwitch,
  DONE_SHOWN,
  COLUMNS,
  MOVES,
  PRIORITY_LEVELS,
} from "../functions/_lib/kanban.mjs";
import { LEVELS } from "../functions/_lib/team.mjs";
import { NEXT, STEP_LABELS, STATUS_NAMES, noteFromRequest } from "../functions/_lib/board.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { ADMIN, t } from "../shared/phrases/admin.mjs";

/** A phrase of the board script's catalog (public/admin/board.js reads it with phrase("clientBoard.key")). */
const boardWord = (key) => ADMIN.ru.clientBoard[key];
/** A phrase of the board page's catalog (shared/phrases/ru/admin/kanban.mjs). */
const kbWord = (key, params) => t(`kanban.${key}`, params);

const NOW = Date.parse("2026-11-23T12:00:00Z");
const ROLES = [
  { id: "admin", name: "Тёма", kind: "owner", state: "active" },
  { id: "director", name: "директор", kind: "lead", state: "active" },
  { id: "marketer", name: "маркетолог", kind: "worker", state: "active" },
  { id: "old", name: "бывший", kind: "worker", state: "fired" },
  { id: "mail", name: "почта", kind: "human", state: "active" },
];
let seq = 0;
const task = (o = {}) => ({
  id: ++seq,
  board: "admin",
  kind: "task",
  status: "open",
  parent_id: null,
  author: "директор",
  role: "director",
  human: false,
  assignee: "marketer",
  due: null,
  level: null,
  expect: null,
  metric: null,
  estimate: null,
  returns: 0,
  text: `ЧТО: задача ${seq}`,
  tags: [],
  created_at: "2026-11-20T10:00:00Z",
  updated_at: "2026-11-22T10:00:00Z",
  replies: 0,
  archived: false,
  archive_note: null,
  ...o,
});
const ids = (col) => col.cards.map((c) => c.id);

test("short description is the first line without «ЧТО:», long is the rest; a long title is cut, the whole text goes to the long one", () => {
  assert.equal(titleOf("ЧТО: выложить пост\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел"), "выложить пост");
  assert.equal(
    detailsOf("ЧТО: выложить пост\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел"),
    "ЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел",
  );
  assert.equal(detailsOf("просто заголовок"), "", "the long description is optional");
  const long = "я".repeat(200);
  assert.equal([...titleOf(long)].length, 141);
  assert.equal(detailsOf(long), long, "a cut title loses no text");
  assert.equal(titleOf(null), "");
});

test("priority is the task level: urgent → P1, week → P2, normal → P3, someday → P4; no level is P3, tasks for Tyoma P2", () => {
  assert.deepEqual(
    ["urgent", "week", "normal", "someday"].map((level) => priorityOf({ level })),
    [1, 2, 3, 4],
  );
  assert.deepEqual(Object.values(PRIORITY_LEVELS), LEVELS, "the board and the worker have the same levels");
  assert.equal(priorityOf({ level: "urgent", due: "2026-12-30" }), 1, "due does not affect priority");
  assert.equal(priorityOf({ due: "2026-11-01" }), 3, "overdue without a level is not urgency");
  assert.equal(priorityOf({}, "owner"), 2, "a task for Tyoma without a level is «week», as in his list");
  assert.equal(priorityOf({ level: "someday" }, "owner"), 4);
  assert.equal(priorityOf({ level: "мусор" }), 3, "an invalid level is ignored");
});

test("due in words: overdue, today, tomorrow, date «до ДД.ММ.ГГГГ»; accepted tasks are not highlighted", () => {
  const today = "2026-11-23";
  assert.deepEqual(
    [null, "2026-11-20", today, "2026-11-24", "2026-11-26", "2026-12-01"].map((d) => dueInfo(d, today)?.txt ?? null),
    [null, "просрочено на 3 дн.", "сегодня", "завтра", "до 26.11.2026", "до 01.12.2026"],
  );
  assert.deepEqual(
    ["2026-11-20", today, "2026-11-26", "2026-12-01"].map((d) => dueInfo(d, today).cls),
    ["late", "soon", "soon", ""],
  );
  assert.equal(dueInfo("2026-11-20", today, "approved").cls, "");
});

test("columns: backlog, in progress, review, done; a rejected task is in the backlog; archive and non-tasks are not shown", () => {
  const t = [
    task({ status: "open" }),
    task({ status: "rejected", returns: 1 }),
    task({ status: "doing" }),
    task({ status: "done" }),
    task({ status: "approved", updated_at: "2026-11-22T10:00:00Z" }),
    task({ status: "open", archived: true }),
    task({ kind: "idea", status: null }),
  ];
  const k = kanban(t, { now: NOW, roles: ROLES });
  assert.deepEqual(
    k.columns.map((c) => [c.id, c.cards.length]),
    [
      ["backlog", 2],
      ["doing", 1],
      ["review", 1],
      ["done", 1],
    ],
  );
  assert.deepEqual(k.counts, { backlog: 2, doing: 1, review: 1, done: 1, open: 4, overdue: 0, scheduled: 0 });
  assert.equal(k.columns[0].cards.find((c) => c.status === "rejected").returns, 1);
});

test("sorting: priority, then due (no due goes last), then number; done ones newest first", () => {
  const a = task({ level: "normal", due: "2026-12-20" }),
    b = task({ level: "urgent", due: "2026-11-22" }),
    c = task({ level: "urgent", assignee: "admin" }),
    d = task({}),
    e = task({ level: "week", due: "2026-11-25" }),
    f = task({ level: "someday" }),
    g = task({ assignee: "admin" });
  const k = kanban([a, b, c, d, e, f, g], { now: NOW, roles: ROLES });
  assert.deepEqual(
    ids(k.columns[0]),
    [b.id, c.id, e.id, g.id, a.id, d.id, f.id],
    "P1 with due, P1 without due; P2 with due, P2 without; P3; P4",
  );
  assert.deepEqual(
    k.columns[0].cards.map((x) => x.priority),
    [1, 1, 2, 2, 3, 3, 4],
  );
  assert.equal(k.urgent, 2, "urgent count is over the whole board");
  const old = task({ status: "approved", updated_at: "2026-11-20T10:00:00Z" }),
    fresh = task({ status: "approved", updated_at: "2026-11-22T10:00:00Z" });
  assert.deepEqual(ids(kanban([old, fresh], { now: NOW }).columns[3]), [fresh.id, old.id]);
});

test("«Done» shows tasks accepted in 14 days; the rest are hidden but counted for bulk archive", () => {
  const t = [
    task({ status: "approved", updated_at: "2026-11-22T10:00:00Z" }),
    task({ status: "approved", updated_at: "2026-10-01T10:00:00Z" }),
  ];
  const k = kanban(t, { now: NOW });
  assert.deepEqual([k.columns[3].cards.length, k.hidden_done, k.approved_all], [1, 1, 2]);
});

test("assignee: filter by role and «no assignee», counters per person, the card always shows who is responsible", () => {
  const t = [
    task({ assignee: "marketer" }),
    task({ assignee: "marketer", status: "doing" }),
    task({ assignee: "admin" }),
    task({ assignee: null }),
    task({ assignee: "admin", status: "approved", updated_at: "2026-11-22T10:00:00Z" }),
  ];
  const all = kanban(t, { now: NOW, roles: ROLES });
  assert.deepEqual(
    all.people,
    [
      { id: "marketer", name: "маркетолог", count: 2, dept: null },
      { id: "admin", name: "Тёма", count: 1, dept: null },
    ],
    "accepted tasks do not count in the load",
  );
  assert.equal(all.unassigned, 1);
  const shown = (k) => k.columns.flatMap((c) => c.cards).length;
  assert.deepEqual(
    [
      shown(kanban(t, { now: NOW, roles: ROLES, who: "marketer" })),
      shown(kanban(t, { now: NOW, roles: ROLES, who: "none" })),
    ],
    [2, 1],
  );
  assert.equal(
    kanban(t, { now: NOW, roles: ROLES, who: "marketer" }).counts.open,
    4,
    "the «All» number does not depend on the filter",
  );
  assert.equal(
    kanban(t, { now: NOW, roles: ROLES, who: "admin" }).columns[3].cards.length,
    1,
    "the filter applies to «Done» too",
  );
});

test("legacy assignees as words: «админ» and «Admin» resolve to the role, an unknown word means no assignee, without the role list — as is", () => {
  const R = ROLES.map((r) => (r.id === "admin" ? { ...r, name: "админ" } : r)); // as in production: the admin role carries the Russian word for admin as its name
  assert.deepEqual(
    ["admin", "админ", "Admin", " Директор ", "qwerty", "", null].map((v) => resolveAssignee(v, R).id),
    ["admin", "admin", "admin", "director", null, null, null],
  );
  assert.equal(resolveAssignee("qwerty", R).legacy, "qwerty");
  assert.deepEqual(
    resolveAssignee("админ", []),
    { id: "админ", legacy: "" },
    "the worker did not answer — no guessing",
  );
  const k = kanban([task({ assignee: "админ" }), task({ assignee: "admin" }), task({ assignee: "qwerty" })], {
    now: NOW,
    roles: R,
  });
  assert.deepEqual(
    k.people,
    [{ id: "admin", name: "админ", count: 2, dept: null }],
    "one role is one tag, not two «админ»",
  );
  assert.equal(k.unassigned, 1);
  assert.equal(kanban([task({ assignee: "админ" })], { now: NOW, roles: R, who: "admin" }).columns[0].cards.length, 1);
  const html = kanbanInner({ k, roles: R });
  assert.ok(
    html.includes("В задаче записано: qwerty") &&
      html.includes(`>${kbWord("unassigned")}</summary>`) &&
      html.includes(`>${kbWord("assign")}</button>`),
  );
});

test("changing the assignee asks for the missing plan: an old task without expect makes the field required; with it — not asked", () => {
  const bare = kanbanInner({ k: kanban([task({ assignee: null })], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(
    /name="expect" maxlength="300" required/.test(bare) &&
      bare.includes('name="due"') &&
      bare.includes('name="metric"') &&
      bare.includes('name="estimate"'),
    "everything is missing — ask for everything",
  );
  const full = kanbanInner({
    k: kanban([task({ expect: "вышел", due: "2026-12-01", metric: "м", estimate: "2 прогона" })], {
      now: NOW,
      roles: ROLES,
    }),
    roles: ROLES,
  });
  const form = full.match(/<form[^>]*\/plan\?back=board"[^>]*>.*?<\/form>/s)[0];
  assert.ok(
    !form.includes('name="expect"') &&
      !form.includes('name="due"') &&
      !form.includes('name="metric"') &&
      form.includes(`>${kbWord("change")}</button>`),
  );
});

test("move buttons are a subset of the worker's transition machine; every column is reachable from any other without «rejected» (the script walks it)", () => {
  for (const [from, list] of Object.entries(MOVES))
    for (const to of list) assert.ok(NEXT[from].includes(to), `${from} → ${to}`);
  const cfg = boardConfig({ roles: ROLES });
  assert.deepEqual(cfg.next, NEXT, "the script gets the worker's transition machine as is");
  const route = (from, to) => {
    // the same breadth-first search as in public/admin/board.js
    if (from === to) return [];
    const seen = new Set([from]),
      queue = [[from]];
    while (queue.length) {
      const way = queue.shift();
      for (const nx of cfg.next[way.at(-1)] || []) {
        if (seen.has(nx) || nx === "rejected") continue;
        const next = [...way, nx];
        if (nx === to) return next.slice(1);
        seen.add(nx);
        queue.push(next);
      }
    }
    return null;
  };
  for (const from of Object.keys(NEXT))
    for (const col of COLUMNS) assert.ok(route(from, col.drop), `${from} → «${col.name}»`);
  assert.deepEqual(route("open", "approved"), ["done", "approved"], "from backlog to «Done» via review and acceptance");
  assert.deepEqual(route("approved", "doing"), ["open", "doing"]);
  assert.deepEqual(route("rejected", "done"), ["open", "done"]);
});

test("card of a repeating task: «every N days» badge; «stands» only once overdue by its own period", () => {
  const fresh = task({ repeat_days: 7, due: "2026-11-20" }),
    late = task({ repeat_days: 3, due: "2026-11-20" }),
    plain = task({ due: "2026-11-01" });
  const k = kanban([fresh, late, plain], { now: NOW, roles: ROLES });
  const html = kanbanInner({ k, roles: ROLES });
  assert.equal(html.split(kbWord("stalled", { days: 3 })).length - 1, 1, "stands: due 20.11 + 3 days <= 23.11");
  assert.equal(html.split(kbWord("stalled", { days: 7 })).length - 1, 0, "due 20.11 + 7 days is still ahead");
  assert.equal(html.split(t("board.repeatEvery", { days: 7 })).length - 1, 1);
  assert.equal(html.split(t("board.repeatEvery", { days: 3 })).length - 1, 1);
  assert.equal(html.split("kb-badge").filter((p) => p.startsWith(' bad" title="' + kbWord("stalledTitle"))).length, 1);
});

test("card of a task set in a thread: from whom, to whom and a link to the thread (#110 → #111)", () => {
  const sub = task({ parent_id: 110, author: "директор", role: "director", assignee: "marketer" });
  const k = kanban([sub, task({ author: "", role: "admin" })], { now: NOW, roles: ROLES });
  assert.deepEqual([k.columns[0].cards[0].from, k.columns[0].cards[0].parent], ["директор", 110]);
  assert.equal(k.columns[0].cards[1].from, "Тёма", "without a signature — the author role's name");
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(
    html.includes(
      '<span class="kb-by">от</span><a class="tc kb-chip" data-role="director" href="/admin/team/staff/director/"',
    ) &&
      html.includes(
        '<span class="tc-n">директор</span></a></span><span class="kb-to" aria-hidden="true">→</span><details class="kb-who">',
      ) &&
      html.includes('<a class="kb-badge" href="/admin/dashboard/110" title="Поставлена в треде #110">по #110</a>'),
    "«from» is a chip with an avatar, like the assignee",
  );
  assert.equal(html.split(">по #").length - 1, 1, "a root task has no thread link");
});

test("render: title and details apart, foreign text escaped, no scripts or handlers, forms return to the board", () => {
  const t = task({
    text: "ЧТО: <b>пост</b>\nЗАЧЕМ: см. #7 <script>alert(1)</script>",
    expect: "вышел",
    due: "2026-11-22",
    returns: 2,
    replies: 3,
  });
  const bare = task({ text: "ЧТО: без подробностей" });
  const html = kanbanInner({
    k: kanban([t, bare, task({ assignee: null }), task({ status: "done" })], { now: NOW, roles: ROLES }),
    roles: ROLES,
  });
  assert.ok(
    html.includes('<h3 class="kb-title">&lt;b&gt;пост&lt;/b&gt;</h3>'),
    "the short description is the card title",
  );
  assert.ok(
    html.includes(`<details class="kb-long"><summary>${kbWord("more")}</summary>`) &&
      html.includes('<b class="fld">ЗАЧЕМ:</b> см. <a href="/admin/dashboard/7">#7</a> &lt;script&gt;'),
    "the long one is under «подробнее», numbers are links",
  );
  assert.ok(html.includes("готово, когда: вышел"));
  assert.equal(html.split('class="kb-long"').length - 1, 1, "a card without details has no disclosure");
  assert.ok(!/<script/i.test(html) && !/\son[a-z]+=/i.test(html), "no scripts or handlers in attributes (CSP)");
  assert.ok(
    html.includes('data-who="marketer"') && html.includes('class="av xs"'),
    "assignee chips with the department avatar",
  );
  assert.ok(
    /<summary class="tc kb-chip"[^>]*title="Кому: маркетолог \(агент[^"]*"[^>]*><span class="av xs"[^>]*>[^<]*<\/span><span class="tc-n">маркетолог<\/span><\/summary>/.test(
      html,
    ) &&
      !html.includes('class="k"') &&
      html.includes(`>${kbWord("unassigned")}</summary>`),
    "the addressee on every card: a colored tag, name only (who does it is in the tooltip)",
  );
  assert.ok(
    html.includes('class="av xs" style="--c:#8b949e"'),
    "a role without a department gets a neutral tile (department colors are in tests/tchip.test.mjs)",
  );
  assert.ok(
    html.includes(
      '<span class="kb-from" title="Поставил: директор"><span class="kb-by">от</span><a class="tc kb-chip" data-role="director" href="/admin/team/staff/director/" draggable="false" title="директор · карточка роли в «Штате»" style="--dc:',
    ) &&
      html.includes(
        'директор</span></a></span><span class="kb-to" aria-hidden="true">→</span><details class="kb-who">',
      ),
    "the card shows from whom and to whom in a row, both chips with avatars; «from» links to the role card",
  );
  assert.ok(
    html.includes("kb-f warn") && html.includes("?who=none") && html.includes(`⚠ ${kbWord("checkAssignee")}`),
    "an empty assignee is a separate chip in the filter panel",
  );
  assert.ok(
    html.includes('<span class="kb-due late" title="срок проверки 22.11.2026">просрочено на 1 дн.</span>') &&
      html.includes("возвратов 2") &&
      html.includes("ответов 3"),
  );
  assert.ok(
    html.includes(">P3 · обычная</button>") && html.includes('class="kb-card p3 '),
    "priority is a button with its name, color by class",
  );
  assert.ok(
    html.includes(`action="/admin/dashboard/${t.id}/status/doing?back=board"`) &&
      html.includes(`action="/admin/dashboard/${t.id}/archive?back=board"`) &&
      html.includes(`action="/admin/dashboard/${t.id}/plan?back=board"`),
  );
  assert.ok(
    html.includes(">в процесс →</button>") && html.includes(">← в процесс</button>"),
    "the arrow follows the column direction: forward from backlog, back from review",
  );
  assert.ok(
    kanbanInner({ k: kanban([task({ status: "rejected" })], { now: NOW }), roles: ROLES }).includes(
      ">в бэклог</button>",
    ),
    "returning a rejected task stays in the same column — no arrow",
  );
  assert.ok(
    html.includes('draggable="true"') && html.includes(`data-task="{&quot;id&quot;:${t.id},`),
    "card data for the edit window is in an attribute, not in a script",
  );
  assert.ok(
    html.includes(">принять →</button>") &&
      html.includes('<button type="submit" class="kb-mv mv-rejected">вернуть</button>') &&
      !html.includes("отклонить"),
    "on review — accept and return (one action vocabulary: STEP_LABELS)",
  );
  for (const r of ["сделано", "не нужна", "заменена", "дубль"]) assert.ok(html.includes(`<option>${r}</option>`), r);
  assert.ok(
    html.includes(kbWord("urgentHtml", { count: 0 })) &&
      html.includes(kbWord("overdue", { count: 1 })) &&
      html.includes("<b>3</b> бэклог") &&
      html.includes("<b>1</b> ревью"),
    "status line: numbers per column, urgent, overdue",
  );
});

test("the board page gives the script its settings: assignees with colors without mail humans and fired roles, moves, columns, priorities, archive reasons", () => {
  const html = kanbanBody({ k: kanban([task({})], { now: NOW, roles: ROLES, archived: 3 }), roles: ROLES });
  const cfg = JSON.parse(
    html
      .match(/id="kb" data-base="[^"]*" data-cfg="([^"]*)"/)[1]
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&"),
  );
  assert.deepEqual(
    cfg.roles.map((r) => [r.id, r.kind, r.color]),
    [
      ["admin", "человек", "#d8dde8"],
      ["director", "агент", "#8b949e"],
      ["marketer", "агент", "#8b949e"],
    ],
  );
  assert.equal(cfg.roles[0].owner, true);
  assert.deepEqual(
    cfg.cols.map((c) => c.id),
    ["backlog", "doing", "review", "done"],
  );
  assert.deepEqual(
    Object.entries(cfg.prio).map(([n, p]) => [n, p.level]),
    [
      ["1", "urgent"],
      ["2", "week"],
      ["3", "normal"],
      ["4", "someday"],
    ],
  );
  assert.deepEqual(cfg.reasons, ["сделано", "не нужна", "заменена", "дубль"]);
  assert.ok(
    html.includes("Архив (3)") && html.includes('class="kb-status"'),
    "the archive count is in the tab; the status bar is in place",
  );
  assert.ok(
    html.includes('class="kb-new-btn" hidden') &&
      html.includes('id="kb-overlay" hidden') &&
      html.includes('id="kb-toast"'),
  );
  assert.ok(!/<script/i.test(html) && !/\son[a-z]+=/i.test(html));
  const dir = cfg.roles.find((r) => r.id === "director"),
    adm = cfg.roles.find((r) => r.id === "admin");
  assert.deepEqual(
    [dir.glyph, dir.top, dir.live],
    ["ДИ", false, false],
    "a role for the board script: letters, not staff «top», not «online»",
  );
  assert.deepEqual([adm?.glyph, adm?.top], ["ТЁ", true], "admin is a black tile");
});

test("new task form: short is required, details are not, assignee is required with no empty choice, fired roles and humans are not offered", () => {
  const f = newTaskForm({ roles: ROLES });
  assert.ok(
    /name="title" required minlength="3" maxlength="140"/.test(f) &&
      /<textarea name="details" rows="4"/.test(f) &&
      !/name="details"[^>]*required/.test(f),
  );
  assert.ok(/<select name="assignee" required><option value="" selected disabled>/.test(f));
  assert.ok(
    f.includes('<option value="admin">Тёма</option>') &&
      f.includes('<option value="marketer">') &&
      !f.includes('value="old"') &&
      !f.includes('value="mail"'),
  );
  assert.ok(f.includes('<option value="task" selected>') && f.includes('action="/admin/dashboard?back=board"'));
});

test("the form covers every field of the board_post command: record kind, type, parent, links, tags; rules are visible before sending", async () => {
  const { TASK_HINTS, assigneeGroups } = await import("../functions/_lib/kanban.mjs");
  const { MAX_DUE_DAYS } = await import("../workers/go/src/board.mjs");
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  assert.equal(TASK_HINTS.maxDueDays, MAX_DUE_DAYS, "the due hint is the same number the worker checks");
  const f = newTaskForm({ roles: ROLES, today: "2026-12-01", tomorrow: "2026-12-02" });
  const post = COMMANDS.find((c) => c.name === "board_post").input.properties;
  for (const field of [
    "kind",
    "assignee",
    "due",
    "start",
    "level",
    "expect",
    "metric",
    "estimate",
    "type",
    "parent_no",
    "related",
    "tags",
  ]) {
    assert.ok(post[field], `the command accepts ${field}`);
    assert.ok(f.includes(`name="${field}"`), `the form has the field ${field}`);
  }
  for (const kind of ["task", "note", "idea", "question"])
    assert.ok(f.includes(`<option value="${kind}"`), `what we create: ${kind}`);
  assert.ok(
    f.includes('<option value="epic">') && f.includes('<option value="defect">'),
    "type: epic and defect at creation, not only later",
  );
  assert.ok(
    f.includes('name="due" value="2026-12-02" min="2026-12-01" max="2027-01-30"'),
    "due: not before today and not beyond 60 days — the rule is in the field itself",
  );
  assert.ok(
    f.includes(`maxlength="${TASK_HINTS.expect}"`) &&
      f.includes(`maxlength="${TASK_HINTS.metric}"`) &&
      f.includes(`pattern="${TASK_HINTS.estimatePattern}"`),
  );
  assert.ok(
    new RegExp(`^${TASK_HINTS.estimatePattern}$`).test("2 прогона") &&
      new RegExp(`^${TASK_HINTS.estimatePattern}$`).test("30 мин") &&
      !new RegExp(`^${TASK_HINTS.estimatePattern}$`).test("скоро"),
  );
  assert.ok(f.includes("<optgroup label="), "assignees are grouped by department");
  assert.ok(assigneeGroups(ROLES).every(([, list]) => list.every((r) => r.state !== "fired" && r.state !== "planned")));
  assert.ok(
    newTaskForm({ roles: ROLES, open: true }).includes('<details class="card kb-new" id="new" open>') &&
      !f.includes('id="new" open'),
    "«+ Create → Task» opens the form at once",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  for (const part of [
    'label: phrase("clientBoard.kind")',
    'label: phrase("clientBoard.type")',
    'fld(phrase("clientBoard.parent"), fParent',
    'fld(phrase("clientBoard.related"), fRelated',
    "type: fType.value || null, parent_no: fParent.value.trim() || null, related: fRelated.value.trim() || null",
  ])
    assert.ok(hasCode(js, part), `task window: ${part}`);
  assert.deepEqual(
    ["kind", "type", "parent", "related"].map(boardWord),
    ["Что создаём", "Тип", "Часть задачи №", "Связана с №"],
    "window labels come from the script catalog",
  );
  assert.ok(
    hasCode(js, 'fieldError(fDue, phrase("clientBoard.dueTooFar", { days: H.maxDueDays') &&
      boardWord("dueTooFar").startsWith("Срок дальше {days} дней") &&
      js.includes("aria-invalid"),
    "a rule violation is shown in words next to the field before sending",
  );
  assert.ok(
    hasCode(js, "type: fType.value, parent_no: fParent.value.trim(), related:"),
    "editing the plan uses the same fields: form and edit are one component",
  );
});

test("epics and subtasks on the board: type chip, «часть №N», an epic shows «подзадач 3 из 5» with a list", () => {
  const epic = task({ type: "epic", task_no: 500, text: "ЧТО: эпик рефакторинга" });
  const kids = [
    task({ parent_no: 500, task_no: 501, status: "approved" }),
    task({ parent_no: 500, task_no: 502, status: "done" }),
    task({ parent_no: 500, task_no: 503, status: "doing" }),
    task({ parent_no: 500, task_no: 504, status: "open", archived: true }),
  ];
  const k = kanban([epic, ...kids], { roles: ROLES, scope: "all", now: NOW });
  const card = k.columns.flatMap((c) => c.cards).find((c) => c.no === 500);
  assert.deepEqual(
    [card.subtasks.done, card.subtasks.total],
    [2, 3],
    "done means accepted and submitted; archived ones do not count",
  );
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(
    html.includes(`${kbWord("subtasks", { done: 2, total: 3 })}</summary>`) &&
      html.includes('href="/admin/team/board/task/501"') &&
      !html.includes('href="/admin/dashboard/task/') &&
      html.includes("type-epic"),
  );
  assert.ok(
    html.includes(`title="${kbWord("partOfTitle", { no: 500 })}">${kbWord("partOf", { no: 500 })}</a>`),
    "a subtask links to its epic",
  );
  assert.equal(
    k.columns.flatMap((c) => c.cards).find((c) => c.no === 501).subtasks,
    null,
    "a plain task has no counter",
  );
});

test("pages: archive with «вернуть» and «удалить» behind confirmation, the board shows a worker error in words", () => {
  const a = archiveBody({
    tasks: [task({ archived: true, archive_note: "заменена → #9", archived_by: "Тёма", status: "done" })],
    roles: ROLES,
  });
  assert.ok(
    a.includes("/unarchive?back=archive") &&
      a.includes('в архиве: заменена → <a href="/admin/dashboard/9">#9</a> — Тёма'),
  );
  const gone = a.match(
    /<details class="confirm"><summary class="linkbtn">удалить<\/summary><form method="post" action="\/admin\/dashboard\/(\d+)\/remove\?back=archive"[^>]*><p>Удалить #\1 из архива насовсем\?<\/p><button type="submit" class="danger">Да, удалить<\/button><\/form><\/details>/,
  );
  assert.ok(
    gone && a.includes("«удалить» убирает насовсем"),
    "an archived task has «удалить» with confirmation: the write button is hidden under a disclosure",
  );
  assert.ok(archiveBody({ tasks: [], roles: ROLES }).includes(kbWord("archiveEmpty")));
  const ext = 'target="_blank" rel="noopener noreferrer"';
  assert.ok(
    archiveBody({
      tasks: [task({ archived: true, archive_note: "не нужна, см. https://x.example/a.", status: "done" })],
      roles: ROLES,
    }).includes(`см. <a href="https://x.example/a" ${ext}>https://x.example/a</a>.`),
    "an address in the archive reason is a link",
  );
  const d = kanbanBody({
    k: kanban([task({ text: "ЧТО: памятка\nГДЕ: (https://wko.at/p.pdf). и #7" })], { now: NOW, roles: ROLES }),
    roles: ROLES,
  });
  assert.ok(
    d.includes(
      `(<a href="https://wko.at/p.pdf" ${ext}>https://wko.at/p.pdf</a>). и <a href="/admin/dashboard/7">#7</a>`,
    ),
    "card «подробнее»: address and number are links",
  );
  const b = kanbanBody({ k: kanban([], { now: NOW }), roles: ROLES, error: "Доска не получена: воркер не ответил" });
  assert.ok(b.includes("Доска не получена") && b.includes('id="kb"'));
});

test("form parsing: title and details join into one text — title, blank line, details", async () => {
  const A = "https://daetotyoma.com/admin/dashboard";
  const post = (fields) =>
    noteFromRequest(
      new Request(A, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      }),
      new URL(A),
    );
  const both = await post({
    title: "  Выложить\nпост ",
    details: "ЗАЧЕМ: охват\r\nГОТОВО, КОГДА: вышел",
    kind: "task",
    assignee: "marketer",
  });
  assert.equal(both.note.text, "Выложить пост\n\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел");
  assert.equal((await post({ title: "Только коротко", kind: "task" })).note.text, "Только коротко");
  assert.equal(
    (await post({ title: " ", details: "без заголовка" })).note,
    null,
    "long without short does not become a task",
  );
  assert.equal(
    (await post({ title: "заголовок", text: "text главнее" })).note.text,
    "text главнее",
    "the old text field still works",
  );
});

// ---------- HTTP entry ----------

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
function fakeGo(notes) {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const u = new URL(String(input)),
      method = (init.method || "GET").toUpperCase(),
      body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path: u.pathname, query: u.searchParams, body });
    if (u.pathname === "/api/team")
      return json({
        days: 30,
        roles: ROLES.map((r) => ({ ...r, stats: {} })),
        timeline: { today: "2026-11-23", buckets: {}, counts: {} },
        owner: { groups: {}, counts: {} },
      });
    if (method === "GET" && u.pathname === "/api/board") {
      const arch = u.searchParams.get("archived") === "1",
        status = u.searchParams.get("status");
      return json({
        board: "admin",
        notes: notes.filter((n) => n.archived === arch && (!status || n.status === status)),
        next: null,
      });
    }
    if (method === "POST" && u.pathname === "/api/board") {
      const n = task({
        text: body.text,
        assignee: body.assignee,
        ...(body.kind && body.kind !== "task" ? { kind: body.kind, status: null } : {}),
        parent_id: body.parent || null,
      });
      notes.push(n);
      return json({ note: n }, 201);
    }
    const m = u.pathname.match(/^\/api\/board\/(\d+)\/(status|archive|plan)$/);
    if (m && method === "POST") {
      const n = notes.find((x) => x.id === Number(m[1]));
      if (!n) return json({ error: "Нет такой заметки" }, 404);
      if (m[2] === "status") {
        if (!NEXT[n.status].includes(body.status))
          return json({ error: `Из «${n.status}» в «${body.status}» не переводят` }, 400);
        n.status = body.status;
      }
      if (m[2] === "archive") {
        n.archived = body.archived !== false;
        n.archive_note = body.reason || null;
      }
      if (m[2] === "plan" && body.assignee) n.assignee = body.assignee;
      return json({ note: n, from: "open" });
    }
    return json({ error: "нет такого" }, 404);
  };
  return { calls, fetch };
}
async function withBoard(notes, fn) {
  const go = fakeGo(notes),
    real = globalThis.fetch;
  globalThis.fetch = go.fetch;
  try {
    const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
    const browser = { accept: "text/html,application/xhtml+xml", "sec-fetch-site": "same-origin" };
    const hit = (path, init = {}) => {
      const url = new URL(`https://daetotyoma.com/admin/dashboard${path}`);
      return boardAdmin(
        new Request(url, { ...init, headers: { ...browser, ...(init.headers || {}) } }),
        env,
        url,
        url.pathname.slice("/admin/dashboard".length),
      );
    };
    const post = (path, fields = {}, headers = {}) =>
      hit(path, {
        method: "POST",
        body: new URLSearchParams(fields).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      });
    return await fn({ hit, post, calls: go.calls });
  } finally {
    globalThis.fetch = real;
  }
}

test("«Team» page: board by default, its own CSP with a script only from this origin, the who filter, views without the feed and old filter addresses", async () => {
  const notes = [
    task({ status: "open", assignee: "marketer" }),
    task({ status: "doing", assignee: "admin" }),
    task({ status: "open", assignee: null }),
  ];
  await withBoard(notes, async ({ hit, calls }) => {
    const res = await hit("");
    assert.equal(res.status, 200);
    const csp = res.headers.get("content-security-policy");
    assert.ok(
      csp.includes("script-src 'self'") && csp.includes("connect-src 'self'") && csp.includes("default-src 'none'"),
    );
    assert.ok(!/script-src[^;]*unsafe/.test(csp), "no inline scripts");
    // the shared stylesheet loads Inter and JetBrains Mono from /admin/assets/: without font-src they are blocked
    assert.ok(csp.includes("font-src 'self'"), "admin fonts from the same origin");
    const html = await res.text();
    assert.ok(
      html.includes('<script src="/admin/board.js" defer></script>') &&
        !html.includes('class="views"') &&
        html.includes('data-col="backlog"') &&
        !html.includes('<h2 id="feed">'),
    );
    assert.ok(!/<script>/.test(html), "not a single inline script");
    const q = calls.find(
      (c) => c.method === "GET" && c.path === "/api/board" && c.query.get("limit") === "500" && c.query.has("all"),
    ).query; // its own selection, not team command requests
    assert.deepEqual(
      [q.get("kind"), q.get("limit"), q.get("all")],
      ["task", "500", "1"],
      "tasks in one query, rated-down ones too",
    );
    const mine = await (await hit("?who=admin")).text();
    assert.ok(
      mine.includes('class="kb-f kb-ld cur"') &&
        mine.includes('data-who="admin"') &&
        mine.split('class="kb-card ').length - 1 === 1,
      "the active chip's link clears the filter",
    );
    assert.ok(
      mine.includes("Архив (0)") && calls.some((c) => c.query?.get("archived") === "1"),
      "the archive count is a separate query",
    );
    const legacy = await (await hit("?kind=task&assignee=marketer")).text();
    assert.ok(
      legacy.includes('id="kb"') &&
        legacy.includes('data-who="marketer"') &&
        legacy.includes('class="kb-f kb-ld cur"') &&
        !legacy.includes('id="feed"'),
      "no feed: old filter addresses open the board, the assignee as a filter",
    );
    assert.ok(
      (await (await hit("?view=feed")).text()).includes('id="kb"') &&
        !html.includes(">Лента<") &&
        !html.includes("view=feed"),
      "no «Лента» tab, ?view=feed opens the board",
    );
    assert.ok(
      (await (await hit("?archived=1&kind=task")).text()).includes("Задачи, убранные с доски"),
      "the old archive address leads to the archive",
    );
    assert.ok((await (await hit("?view=archive")).text()).includes("Задачи, убранные с доски"));
    assert.ok((await (await hit("?view=staff")).text()).includes('class="og-tree"'), "the staff view is a graph");
    assert.ok(
      html.includes('<a href="/admin/team/docs/">Документы</a>') && !html.includes("/admin/team/rules/"),
      "«Правила» (formerly «Регламент») is now the «Что получает агент» page inside «Документы» of the «Команда» section; no menu item or old address of its own",
    );
    assert.ok(
      html.includes('<link rel="stylesheet" href="/admin/assets/admin.css?v=') && !/<style[\s>]/.test(html),
      "styles only from the shared file, no inline CSS",
    );
    const rules = await hit("?view=rules");
    assert.equal(rules.status, 303);
    assert.equal(
      rules.headers.get("location"),
      "/admin/team/docs/start/",
      "?view=rules leads to the «Что получает агент» page (formerly «Правила»)",
    );
    assert.ok(
      (await (await hit(".json", { headers: { accept: "*/*" } })).text()).includes('"notes"'),
      "the feed JSON is as before",
    );
  });
});

test("cards: status change, archive and assignee change return to the board (forms) or answer JSON (script); worker rules as text", async () => {
  const notes = [task({ status: "open" }), task({ status: "open" })];
  const [a, b] = notes;
  await withBoard(notes, async ({ hit, post, calls }) => {
    const r1 = await post(`/${a.id}/status/doing?back=board`);
    assert.equal(r1.status, 303);
    assert.ok(
      decodeURIComponent(r1.headers.get("location")).startsWith("/admin/team/board/?msg="),
      "a form without the script goes back to the board, not to the thread",
    );
    assert.equal(a.status, "doing");
    const j = await post(`/${a.id}/status/done?back=board`, {}, { accept: "application/json" });
    assert.equal(j.status, 200);
    assert.deepEqual(
      [(await j.json()).ok, a.status],
      [true, "done"],
      "the script gets JSON, the answer does not depend on ?back",
    );
    const bad = await post(`/${b.id}/status/approved?back=board`, {}, { accept: "application/json" });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /не переводят/, "backlog cannot go straight to «Done» — the worker decides");
    const badForm = await post(`/${b.id}/status/approved?back=board`);
    assert.ok(
      decodeURIComponent(badForm.headers.get("location")).startsWith("/admin/team/board/?msg=") &&
        decodeURIComponent(badForm.headers.get("location")).includes("не переводят"),
    );
    const arch = await post(`/${b.id}/archive?back=board`, { reason: "не нужна", detail: "дубль #1" });
    assert.ok(decodeURIComponent(arch.headers.get("location")).startsWith("/admin/team/board/?msg="));
    assert.deepEqual([b.archived, b.archive_note], [true, "не нужна дубль #1"]);
    const back = await post(`/${b.id}/unarchive?back=archive`);
    assert.ok(
      back.headers.get("location").startsWith("/admin/team/board/?view=archive&msg="),
      "from the archive back to the archive",
    );
    await post(`/${a.id}/plan?back=board`, { assignee: "director" });
    assert.equal(a.assignee, "director");
    const evil = await post(`/${a.id}/status/open?back=https://evil.test/`);
    assert.ok(
      evil.headers.get("location").startsWith("/admin/dashboard/"),
      "a foreign back is ignored — return only to own pages",
    );
    assert.ok(!calls.some((c) => c.path.startsWith("/evil")));
    const foreign = await post(`/${a.id}/status/open?back=board`, {}, { "sec-fetch-site": "cross-site" });
    assert.equal(foreign.status, 403, "a foreign form is rejected");
  });
});

test("new task: short + details go to the worker as one text; without an assignee — an error on the board", async () => {
  await withBoard([], async ({ post, calls }) => {
    const r = await post("?back=board", {
      title: "Выложить пост",
      details: "ЗАЧЕМ: охват",
      kind: "task",
      assignee: "marketer",
      due: "2026-11-30",
      level: "",
      expect: "вышел",
      metric: "",
      estimate: "",
    });
    assert.equal(r.status, 303);
    assert.ok(decodeURIComponent(r.headers.get("location")).startsWith("/admin/team/board/?msg=Записано: #"));
    const sent = calls.find((c) => c.method === "POST" && c.path === "/api/board").body;
    assert.deepEqual(
      [sent.text, sent.kind, sent.assignee, sent.due, sent.expect, sent.level, sent.actor_id],
      ["Выложить пост\n\nЗАЧЕМ: охват", "task", "marketer", "2026-11-30", "вышел", undefined, "admin"],
    );
    const j = await post(
      "?back=board",
      { title: "ещё", kind: "task", assignee: "admin" },
      { accept: "application/json" },
    );
    assert.deepEqual([j.status, (await j.json()).ok], [201, true]);
  });
});

test("archive all accepted: only accepted ones, reason «сделано», the total as a number; stop at the first error", async () => {
  const notes = [
    task({ status: "approved" }),
    task({ status: "approved" }),
    task({ status: "open" }),
    task({ status: "done" }),
  ];
  await withBoard(notes, async ({ post, calls }) => {
    const r = await post("/archive-done?back=board", {}, { accept: "application/json" });
    assert.deepEqual(
      await r.json(),
      { ok: true, archived: 2, total: 2, ids: [notes[0].id, notes[1].id] },
      "the numbers let the script return them with the «Отменить» button",
    );
    assert.deepEqual(
      notes.map((n) => n.archived),
      [true, true, false, false],
    );
    assert.ok(
      calls
        .filter((c) => c.path.endsWith("/archive"))
        .every((c) => c.body.reason === "сделано" && c.body.archived === true),
    );
    const html = await post("/archive-done?back=board");
    assert.ok(decodeURIComponent(html.headers.get("location")).includes("В архив: 0 из 0"));
  });
});

test("thread of a missing note: a browser goes to the board with a message (no loop to the same address), a machine gets 404", async () => {
  await withBoard([task({})], async ({ hit }) => {
    const res = await hit("/999");
    assert.equal(res.status, 303);
    const to = new URL(res.headers.get("location"), "https://daetotyoma.com");
    assert.deepEqual([to.pathname, to.searchParams.get("msg")], ["/admin/team/board/", "Нет такой заметки"]);
    assert.equal((await hit("/999.json", { headers: { accept: "*/*" } })).status, 404);
  });
});

test("worker down: the board page opens with a message and code 503 instead of an endless redirect", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("x", { status: 503 });
  try {
    const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
    const url = new URL("https://daetotyoma.com/admin/dashboard");
    const res = await boardAdmin(
      new Request(url, { headers: { accept: "text/html", "sec-fetch-site": "same-origin" } }),
      env,
      url,
      "",
    );
    assert.equal(
      res.status,
      503,
      "the board service did not answer and there is no copy — an error code, not an empty board with 200",
    );
    assert.equal(res.headers.get("location"), null, "not a redirect: the page answers itself");
    const html = await res.text();
    assert.ok(html.includes("Доска не получена") && html.includes('id="kb"'));
  } finally {
    globalThis.fetch = real;
  }
});

test("replies in a task: from the task window and the thread page go to the thread, back to the reply; a task from a thread uses the thread where it was set", async () => {
  const root = task({ status: "open" }),
    sub = task({ parent_id: root.id });
  const html = kanbanInner({ k: kanban([root, sub], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(
    html.includes(
      `&quot;thread&quot;:${root.id},&quot;replies&quot;:0,&quot;no&quot;:null,&quot;thread_no&quot;:null}" draggable`,
    ),
    "the task window knows its thread",
  );
  assert.equal(
    html.split(`&quot;thread&quot;:${root.id},`).length - 1,
    2,
    "and for a task from a thread it is the thread where it was set",
  );
  const cfg = boardConfig({ roles: ROLES });
  assert.deepEqual(
    cfg.replyKinds,
    ["note", "idea", "report", "question"],
    "a reply cannot set a task: without an assignee it would not be written",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes("reply: (id) => `${base}/${id}/reply`") &&
      js.includes(".json`") &&
      js.includes('phrase("clientBoard.replySend")') &&
      boardWord("replySend") === "Ответить",
    "the window reads the thread at the same address and writes where the form does",
  );
  assert.ok(
    !/innerHTML\s*=\s*[^n]/.test(js.replace("root.innerHTML = next.innerHTML", "")),
    "foreign reply text does not go through innerHTML",
  );

  const notes = [root];
  await withBoard(notes, async ({ post, calls }) => {
    const r = await post(`/${root.id}/reply`, { text: "уточнение от Тёмы", kind: "note" });
    const id = notes.at(-1).id;
    assert.equal(r.status, 303);
    assert.equal(
      r.headers.get("location"),
      `/admin/dashboard/${root.id}?msg=${encodeURIComponent(`Записано: #${id}`)}#r${id}`,
      "back to the thread at the reply anchor, not to the reply's own page",
    );
    const sent = calls.find((c) => c.method === "POST" && c.path === "/api/board");
    assert.deepEqual([sent.body.parent, sent.body.kind, sent.body.actor_id], [root.id, "note", "admin"]);
    const fromJs = await post(
      `/${root.id}/reply`,
      { text: "из окна задачи", kind: "report" },
      { accept: "application/json" },
    );
    const data = await fromJs.json();
    assert.deepEqual(
      [fromJs.status, data.ok, data.note.parent_id, data.note.kind],
      [201, true, root.id, "report"],
      "the task window gets JSON with the reply number",
    );
  });
});

test("board script: an external file served by the router after the password, calls no foreign addresses, executes nothing from strings", () => {
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(!/\beval\s*\(|new Function|document\.write|https?:\/\//.test(js), "no eval, no foreign addresses");
  assert.ok(js.includes("/status/") && js.includes('hasAttribute("data-kb")'));
  assert.ok(js.includes('Accept: "application/json"'), "fetches JSON, like MCP and the admin");
  const router = readFileSync(new URL("../functions/admin/[[path]].js", import.meta.url), "utf8");
  assert.ok(/STATIC =\s*[^\n]*board\\\.js/.test(router), "the file is served by the router after the password");
  assert.ok(
    /STATIC =\s*[^\n]*\|team\\\/docs\|/.test(router) && !/STATIC =\s*[^\n]*team\\\/rules/.test(router),
    "«Документы» with «Что получает агент» (/admin/team/docs/start/, formerly «Правила» /admin/team/rules/) are served by the router only after the password",
  );
  const STATIC = new RegExp(router.match(/const STATIC =\s*\/(.+)\/;/)[1]);
  assert.ok(
    STATIC.test("/team/docs/start/") && STATIC.test("/board.js") && !STATIC.test("/team/rules/"),
    "the build page at its new address is in the list, the old address is not (moved() handles it)",
  );
  assert.deepEqual(
    COLUMNS.map((c) => c.drop),
    ["open", "doing", "done", "approved"],
  );
});

test("task window: «Кому», priority, column, due, estimate, tags and reply kind are chips, not dropdowns", () => {
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/admin/assets/admin.css", import.meta.url), "utf8");
  assert.ok(!/h\("select"/.test(js), "no dropdowns left in the board script");
  for (const field of ["who", "priority", "column", "due", "estimate", "replyKind"])
    assert.ok(hasCode(js, `chipPick({ label: phrase("clientBoard.${field}")`), `${boardWord(field)} — chips`);
  assert.ok(js.includes("tagInput(") && js.includes('type: "radio"'), "tags are chips, choice is real radio buttons");
  assert.ok(
    css.includes(".kb-pick input:checked+.kb-pc") && css.includes(".kb-pick input:focus-visible+.kb-pc"),
    "the selected chip is filled, focus has a ring",
  );
  assert.ok(
    !/\.kb-pick[^{]*\{[^}]*display:none/.test(css),
    "the radio button is not hidden with display:none — otherwise the keyboard loses it",
  );
});

test("kanban by department: department chips, the ?dept= filter, planned roles are not assignable", () => {
  const R2 = [
    ...ROLES,
    {
      id: "analyst",
      name: "Аналитик",
      kind: "worker",
      state: "active",
      dept: "audience",
      dept_name: "Аудитория",
      mode: "agent",
      reports_to: "admin",
    },
    { id: "strateg", name: "Стратег", kind: "ceo", state: "planned", dept: "hq", mode: "agent", reports_to: "admin" },
  ];
  const t = [task({ assignee: "analyst" }), task({ assignee: "analyst" }), task({ assignee: "marketer" })];
  const departments = [
    { id: "audience", name: "Аудитория" },
    { id: "sales", name: "Продажи" },
  ]; // departments come from the database (team → departments), the code has none
  const k = kanban(t, { now: NOW, roles: R2, departments });
  assert.deepEqual(k.depts, [{ id: "audience", name: "Аудитория", count: 2 }], "chips only for departments with tasks");
  assert.deepEqual(
    kanban(t, { now: NOW, roles: R2 }).depts,
    [],
    "no department list — no chips: the board has no list of its own",
  );
  assert.equal(
    kanban(t, { now: NOW, roles: R2, departments, dept: "audience" }).columns.flatMap((c) => c.cards).length,
    2,
  );
  assert.equal(
    kanban(t, { now: NOW, roles: R2, departments, dept: "none" }).columns.flatMap((c) => c.cards).length,
    1,
    "no department — the marketer",
  );
  const html = kanbanInner({ k, roles: R2 });
  assert.ok(
    html.includes('class="kb-f kb-dept"') &&
      html.includes('href="/admin/team/board/?dept=audience"') &&
      html.includes('Аудитория <span class="n">2</span>'),
  );
  const cfg = boardConfig({ roles: R2 });
  assert.ok(
    cfg.roles.some((r) => r.id === "analyst" && r.kind === "агент" && r.role === "Аудитория") &&
      !cfg.roles.some((r) => r.id === "strateg"),
    "a planned role is not offered, the chip label is the department",
  );
});

// ---------- "Me / Agents / All", a calm card, the window on the right ----------

test("display title: the addressee at the start («Тимлиду сайта · …», «Тёма, …») is not repeated on the card", () => {
  assert.equal(
    shortTitle("Тимлиду сайта · правка пути бренда к письму", { name: "Тимлид сайта" }),
    "Правка пути бренда к письму",
  );
  assert.equal(
    shortTitle("Руководителю аудитории · узкое место недели", { name: "Руководитель аудитории" }),
    "Узкое место недели",
  );
  assert.equal(
    shortTitle("Разработчику · раскладка №122 (от Руководителя дохода)", { name: "Разработчик Astro" }),
    "Раскладка №122 (от Руководителя дохода)",
  );
  assert.equal(
    shortTitle("Тёма, 5 минут: токен для движка правок канала.", { owner: true }),
    "5 минут: токен для движка правок канала.",
  );
  assert.equal(
    shortTitle("Для Тёмы · чистка канала одним пакетом (№92, №93).", { owner: true }),
    "Чистка канала одним пакетом (№92, №93).",
  );
  assert.equal(
    shortTitle("Выложить пост · потом ещё одно дело", { name: "Маркетолог" }),
    "Выложить пост · потом ещё одно дело",
    "not the addressee — not cut",
  );
  assert.equal(shortTitle("Тимлиду · ок", { name: "Тимлид сайта" }), "Тимлиду · ок", "the rest is too short — not cut");
  assert.equal(
    shortTitle("Тимлиду сайта · правка пути бренда", {}),
    "Тимлиду сайта · правка пути бренда",
    "unknown assignee — not cut",
  );
  assert.equal(
    shortTitle("Тёмный режим для админки", { owner: true }),
    "Тёмный режим для админки",
    "a word starting with «Тём…» is not an address",
  );
  assert.equal(shortTitle("Ответить на письмо", { owner: true }), "Ответить на письмо");
});

test("estimate in minutes: «5 мин», «1,5 ч»; «2 прогона» and empty give no number", () => {
  assert.deepEqual(["5 мин", "30 мин", "3 ч", "1,5 ч", "2 прогона", "", null].map(estimateMinutes), [
    5,
    30,
    180,
    90,
    null,
    null,
    null,
  ]);
});

test("board modes: «Мне» is the owner's tasks, «Агентам» the rest with an assignee; assignee and department win; without roles — everything", () => {
  const t = [
    task({ assignee: "admin", estimate: "5 мин" }),
    task({ assignee: "admin", status: "doing", estimate: "10 мин", level: "urgent" }),
    task({ assignee: "admin", status: "done" }),
    task({ assignee: "marketer" }),
    task({ assignee: null }),
    task({ assignee: "admin", status: "approved", updated_at: "2026-11-22T10:00:00Z" }),
  ];
  const shown = (k) => k.columns.flatMap((c) => c.cards).length;
  const me = kanban(t, { now: NOW, roles: ROLES, scope: "me" });
  assert.deepEqual([me.scope, shown(me)], ["me", 4], "three open and one accepted task of Tyoma");
  assert.deepEqual(
    me.scopes,
    { me: 3, agents: 1, all: 5 },
    "switch numbers count unfinished tasks and do not depend on the mode",
  );
  assert.deepEqual(
    me.mine,
    { count: 2, urgent: 1, overdue: 0, minutes: 15, unestimated: 0, review: 1, accept: 0 },
    "«waiting for me» is what to do yourself: open and doing, without ones submitted for review; «waiting for acceptance» is a separate number",
  );
  // "awaiting acceptance" has one definition (awaitingOwner): a handed-in task not from the archive whose assignee reports directly to the owner and is not a human
  const R = [
    ...ROLES.map((r) =>
      r.id === "director" || r.id === "mail"
        ? { ...r, reports_to: "admin" }
        : r.id === "marketer"
          ? { ...r, reports_to: "director" }
          : r,
    ),
  ];
  const sent = [
    task({ assignee: "director", status: "done" }),
    task({ assignee: "director", status: "done", archived: true }),
    task({ assignee: "director", status: "doing" }),
    task({ assignee: "marketer", status: "done" }),
    task({ assignee: "mail", status: "done" }),
    task({ assignee: "admin", status: "done" }),
  ];
  assert.deepEqual(
    awaitingOwner(sent, R).map((n) => n.id),
    [sent[0].id],
    "only a submitted task of a direct agent report",
  );
  assert.equal(
    kanban(sent, { now: NOW, roles: R, scope: "me" }).mine.accept,
    1,
    "the number on the board uses the same definition",
  );
  assert.equal(
    kanban(sent, { now: NOW, roles: R, scope: "agents", who: "marketer" }).mine.accept,
    1,
    "does not depend on mode and filters",
  );
  assert.equal(
    shown(kanban(t, { now: NOW, roles: ROLES, scope: "agents" })),
    1,
    "agents: with a non-owner assignee, without «nobody»",
  );
  assert.equal(shown(kanban(t, { now: NOW, roles: ROLES, scope: "all" })), 6);
  assert.equal(
    shown(kanban(t, { now: NOW, roles: ROLES })),
    6,
    "no mode — the whole board (as the board used to work)",
  );
  const who = kanban(t, { now: NOW, roles: ROLES, scope: "me", who: "marketer" });
  assert.deepEqual([who.scope, shown(who)], ["all", 1], "the chosen assignee wins over the mode");
  assert.equal(kanban(t, { now: NOW, roles: ROLES, scope: "me", dept: "none" }).scope, "all", "so does the department");
  assert.deepEqual(
    [kanban(t, { now: NOW, scope: "me" }).scope, shown(kanban(t, { now: NOW, scope: "me" }))],
    ["all", 6],
    "the worker did not answer (no roles) — «Мне» is unknown, show everything",
  );
});

test("«Done» shows the last five; the rest behind «Показать ещё N», the column counter is full", () => {
  const many = Array.from({ length: 8 }, (_, i) => task({ status: "approved", updated_at: `2026-11-22T10:0${i}:00Z` }));
  const k = kanban(many, { now: NOW });
  const done = k.columns[3];
  assert.deepEqual(
    [DONE_SHOWN, done.cards.length, done.total, done.more, k.counts.done, k.approved_all, k.doneAll],
    [5, 5, 8, 3, 8, 8, false],
  );
  assert.equal(done.cards[0].id, many[7].id, "newest first");
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(
    html.includes(kbWord("showMore", { count: 3 })) &&
      html.includes('href="/admin/team/board/?scope=all&amp;done=all"') &&
      html.includes('<span class="kb-count">8</span>'),
  );
  const all = kanban(many, { now: NOW, doneLimit: Infinity });
  assert.deepEqual([all.columns[3].cards.length, all.doneAll], [8, true]);
  assert.ok(
    kanbanInner({ k: all, roles: ROLES }).includes(kbWord("collapse", { count: 5 })) &&
      !kanbanInner({ k: all, roles: ROLES }).includes("Показать ещё"),
  );
});

test("board: mode switch, the «waiting for me» line, no assignee tag in «Мне», «⋯» on the card, «всё в архив» only on the full board", () => {
  const t = [
    task({ assignee: "admin", estimate: "5 мин", text: "ЧТО: Тёма, ответить на письмо" }),
    task({ assignee: "marketer" }),
    task({ assignee: "marketer", status: "approved", updated_at: "2026-11-22T10:00:00Z" }),
  ];
  const me = kanbanInner({ k: kanban(t, { now: NOW, roles: ROLES, scope: "me" }), roles: ROLES });
  assert.ok(
    me.includes('class="kb-f kb-seg on" href="/admin/team/board/?scope=me" data-scope="me"') &&
      me.includes('href="/admin/team/board/?scope=agents" data-scope="agents"') &&
      me.includes('href="/admin/team/board/?scope=all" data-scope="all"'),
    "three modes, the current one marked",
  );
  assert.ok(
    me.includes('<p class="kb-me" role="status"><b>1</b> задача ждёт тебя · ≈ 5 мин</p>') &&
      me.includes('class="kb-cols kb-cols-me"'),
  );
  assert.ok(!me.includes('<details class="kb-who">'), "in «Мне» all tasks are own — no assignee tag needed");
  assert.ok(
    me.includes('<h3 class="kb-title" title="Тёма, ответить на письмо">Ответить на письмо</h3>'),
    "no address in the title; the full text is in the tooltip",
  );
  assert.ok(
    me.includes('class="kb-more-btn"') && me.includes('class="kb-arch"'),
    "«⋯» for the script, and the «в архив» form stays for working without it",
  );
  assert.ok(!me.includes("всё в архив"), "no bulk archive in «Мне» mode: it takes accepted tasks from the whole board");
  assert.ok(me.includes("Тебе сейчас ничего не нужно делать") === false);
  const all = kanbanInner({ k: kanban(t, { now: NOW, roles: ROLES, scope: "all" }), roles: ROLES });
  assert.ok(
    all.includes(kbWord("archiveAll", { count: 1 })) &&
      all.includes('class="kb-load"') &&
      !all.includes('<details class="kb-filters" open>'),
    "the full board has bulk archive and the agent load line; filters collapsed",
  );
  assert.ok(all.includes('<details class="kb-who">'), "in «Все» the assignee tag is in place");
  assert.ok(
    kanbanInner({ k: kanban(t, { now: NOW, roles: ROLES, who: "marketer" }), roles: ROLES }).includes(
      'class="kb-f kb-ld cur"',
    ),
    "a chosen assignee's chip in the load line is highlighted",
  );
  const none = kanbanInner({
    k: kanban([task({ assignee: "marketer" })], { now: NOW, roles: ROLES, scope: "me" }),
    roles: ROLES,
  });
  assert.ok(none.includes(kbWord("nothingToDo")), "an empty «Мне» says a calm «nothing to do»");
  assert.ok(
    /<a class="kb-f kb-n" href="\/admin\/team\/board\/\?scope=me&amp;col=backlog"[^>]*><b>1<\/b> бэклог<\/a>/.test(me),
    "status bar counters are the same numbers as the columns and work as filters",
  );
  assert.ok(
    all.includes('<a class="kb-f kb-me" href="/admin/team/board/?scope=me"') &&
      all.includes("data-keys-open") &&
      !all.includes("kb-hint"),
    "outside «Мне» the chip leads to «Мне»; key hints are under «?»",
  );
  const one = kanbanInner({ k: kanban(t, { now: NOW, roles: ROLES, scope: "all", col: "backlog" }), roles: ROLES });
  assert.ok(
    one.includes('class="kb-cols kb-cols-one"') &&
      one.match(/<section class="kb-col"/g).length === 1 &&
      one.includes('class="kb-f kb-n cur" href="/admin/team/board/?scope=all"'),
    "a column counter leaves one column, pressing again brings all back",
  );
  assert.equal(kanban(t, { now: NOW, roles: ROLES, col: "nope" }).col, "", "an unknown column — no filter");
  assert.ok(
    all.includes(`placeholder="${kbWord("filterPlaceholder")}" aria-label="${kbWord("filterLabel")}"`) &&
      all.includes(`<button type="submit" class="kb-btn">${kbWord("apply")}</button>`) &&
      !/поиск|>найти</i.test(all),
    "the field above the board is «фильтр» with the «применить» button, not «поиск»",
  );
  assert.ok(
    /<span class="kb-id"><span class="kb-badge kb-type type-task"[^>]*>задача<\/span><a class="kb-num" href="\/admin\/dashboard\/\d+"/.test(
      me,
    ),
    "the task number is inside the card (.kb-id), next to the type",
  );
  assert.ok(!/<script/i.test(me + all) && !/\son[a-z]+=/i.test(me + all));
});

test("one board view switch: Мне · Агентам · Все · Заявки · Архив; «Штат», «Активность» and «Правила» do not have it", () => {
  for (const v of ["staff", "time", "rules", "board", "archive"])
    assert.ok(
      !/kb-arch-btn|kb-seg|Архив \(/.test(headBar("/admin/dashboard", v, { archived: 4 })),
      `${v}: no views in the header`,
    );
  const sw = viewSwitch({ active: "board", scope: "me", counts: { me: 4, agents: 56, all: 65 }, archived: 4 });
  assert.deepEqual(
    [...sw.matchAll(/>(Мне|Агентам|Все|Заявки|Архив)[ <(]/g)].map((m) => m[1]),
    ["Мне", "Агентам", "Все", "Заявки", "Архив"],
    "five views in one row",
  );
  assert.ok(
    sw.includes(
      'class="kb-f kb-seg on" href="/admin/team/board/?scope=me" data-scope="me" aria-current="true">Мне <span class="n">4</span>',
    ) &&
      sw.includes("Архив (4)") &&
      sw.includes('href="/admin/team/board/?view=tools"'),
  );
  assert.ok(
    viewSwitch({ active: "archive", archived: 7 }).includes(
      'kb-view on" href="/admin/team/board/?view=archive" aria-current="page">Архив (7)</a>',
    ),
    "in the archive «Архив» is marked, the modes link back to the board",
  );
  assert.equal((viewSwitch({ active: "tools" }).match(/aria-current/g) || []).length, 1);
  const noTools = viewSwitch({
    active: "board",
    scope: "me",
    counts: { me: 4, agents: 56, all: 65 },
    archived: 4,
    tools: 0,
  });
  assert.deepEqual(
    [...noTools.matchAll(/>(Мне|Агентам|Все|Заявки|Архив)[ <(]/g)].map((m) => m[1]),
    ["Мне", "Агентам", "Все", "Архив"],
    "no requests — no «Заявки» tab",
  );
  assert.ok(!noTools.includes("view=tools"));
  assert.ok(
    viewSwitch({ active: "tools", tools: 0 }).includes(
      'kb-view on" href="/admin/team/board/?view=tools" aria-current="page">Заявки</a>',
    ),
    "but on «Заявки» itself the tab stays",
  );
  assert.ok(
    viewSwitch({ active: "board", tools: 3 }).includes('href="/admin/team/board/?view=tools">Заявки (3)</a>'),
    "requests exist — the tab with a number",
  );
});

test("«Team» page: no parameters — «Мне», ?scope= is the mode, assignee, department and search open the whole board", async () => {
  const notes = [
    task({ status: "open", assignee: "marketer" }),
    task({ status: "doing", assignee: "admin" }),
    task({ status: "open", assignee: null }),
  ];
  await withBoard(notes, async ({ hit }) => {
    const cards = async (path) => (await (await hit(path)).text()).split('class="kb-card ').length - 1;
    assert.equal(await cards(""), 1, "«Мне» by default: one task of Tyoma");
    assert.equal(await cards("?scope=me"), 1);
    assert.equal(await cards("?scope=agents"), 1);
    assert.equal(await cards("?scope=all"), 3);
    assert.equal(await cards("?who=marketer"), 1, "an assignee gives the whole board with a filter, not «Мне»");
    assert.equal(await cards("?q=задача"), 3, "search covers the whole board");
    const html = await (await hit("")).text();
    assert.ok(
      html.includes('data-scope="me"') && html.includes("kb-seg on") && html.includes("<b>1</b> задача ждёт тебя"),
    );
  });
});

test("task window (public/admin/board.js): on the right, with a close cross, at the top; the thread shows the last replies and «Показать все»; tables without innerHTML; «⋯» and replies open the window", () => {
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('class: "kb-x"') &&
      js.includes('"aria-label": phrase("clientBoard.close")') &&
      boardWord("close") === "Закрыть" &&
      js.includes("body.scrollTop = 0"),
    "the cross and opening at the top",
  );
  assert.ok(
    js.includes("PREVIEW = 3") &&
      hasCode(js, 'phrase("clientBoard.showAll", { count: all.length })') &&
      js.includes('phrase("clientBoard.showLatest")') &&
      boardWord("showAll") === "Показать все {count}",
    "thread: the last three and «Показать все»",
  );
  assert.ok(
    js.includes("function richText") &&
      hasCode(js, 'h("table"') &&
      !/innerHTML\s*=\s*[^n]/.test(js.replace("root.innerHTML = next.innerHTML", "")),
    "tables are built from nodes",
  );
  assert.ok(
    js.includes('".kb-more-btn"') && js.includes('[data-open="thread"]') && js.includes("hint?.thread"),
    "«⋯» and «ответов N» open the window",
  );
  assert.ok(
    js.includes("cfg.moves") &&
      js.includes("const NOW_LABELS = cfg.stepLabels ||") &&
      !js.includes("Готово — на проверку") &&
      !js.includes("Взять в работу"),
    "next-step buttons come from the transition machine, words from the page settings (one vocabulary with the server)",
  );
  assert.ok(
    boardConfig({ roles: ROLES }).moves.open.includes("done") &&
      boardConfig({ roles: ROLES }).moveLabels.done === "на ревью",
    "the script gets the card's moves",
  );
  assert.deepEqual(
    STEP_LABELS,
    { open: "В бэклог", doing: "В процесс", done: "На ревью", approved: "Принять", rejected: "Вернуть" },
    "one vocabulary of task actions",
  );
  assert.deepEqual(
    STATUS_NAMES,
    { open: "в бэклоге", doing: "в процессе", done: "на ревью", approved: "сделано", rejected: "возврат" },
    "and one vocabulary of statuses — by board columns",
  );
  assert.deepEqual(
    boardConfig({ roles: ROLES }).stepLabels,
    STEP_LABELS,
    "the task window gets action words in the settings",
  );
  assert.deepEqual(
    boardConfig({ roles: ROLES }).moveLabels,
    { open: "в бэклог", doing: "в процесс", done: "на ревью", approved: "принять", rejected: "вернуть" },
    "card buttons use the same words in lowercase",
  );
  for (const [to, label] of Object.entries(STEP_LABELS)) {
    const key = `step${to[0].toUpperCase()}${to.slice(1)}`;
    assert.ok(
      js.includes(`${to}: phrase("clientBoard.${key}")`) && boardWord(key) === label,
      `the script's fallback vocabulary matches the server: ${to}`,
    );
  }
});

test("agent load: backlog + in progress per agent, review not counted, free ones as a list, mode and filters do not change the count", () => {
  const ROLES2 = [
    ...ROLES,
    { id: "researcher", name: "ресёрчер", kind: "worker", state: "active" },
    { id: "gone", name: "ушедший", kind: "worker", state: "fired" },
  ];
  const tasks = [
    task({ assignee: "marketer", status: "open" }),
    task({ assignee: "marketer", status: "doing" }),
    task({ assignee: "marketer", status: "rejected" }),
    task({ assignee: "marketer", status: "done" }),
    task({ assignee: "marketer", status: "approved" }),
    task({ assignee: "director", status: "open" }),
    task({ assignee: "admin", status: "open" }),
  ];
  const k = kanban(tasks, { now: NOW, roles: ROLES2, scope: "agents" });
  assert.deepEqual(
    k.load.map((p) => [p.id, p.backlog, p.doing, p.review, p.count]),
    [
      ["marketer", 2, 1, 1, 3],
      ["director", 1, 0, 0, 1],
      ["researcher", 0, 0, 0, 0],
    ],
    "submitted is in review, accepted is not counted; humans and fired roles without tasks are not shown",
  );
  assert.deepEqual(
    kanban(tasks, { now: NOW, roles: ROLES2, scope: "me" }).load,
    k.load,
    "the mode does not affect the load",
  );
  assert.deepEqual(
    kanban(tasks, { now: NOW, roles: ROLES2, who: "director" }).load,
    k.load,
    "neither does the assignee filter",
  );
  const html = kanbanInner({ k, roles: ROLES2 });
  const row = html.match(/<div class="kb-load".*?<\/div>/s)?.[0] || "";
  assert.ok(
    row.includes('data-who="marketer"') &&
      row.includes('style="--p:100%;--dc:') &&
      row.includes('style="--p:33%;--dc:'),
    "the bar is a share of the most loaded; --dc is the department color for highlighting the chip",
  );
  assert.ok(
    row.includes('title="маркетолог: в бэклоге 2 · в процессе 1 · на ревью 1.'),
    "the tooltip is a breakdown by column",
  );
  assert.ok(
    row.includes("свободны: ресёрчер") && !row.includes("Тёма") && !row.includes("ушедший"),
    "free ones as a list; Tyoma and fired roles are not in the line",
  );
  assert.ok(
    row.includes('href="/admin/team/board/?who=marketer&amp;scope=all"') ||
      row.includes('href="/admin/team/board/?who=marketer"'),
    "clicking shows only their tasks",
  );
  const picked = kanbanInner({ k: kanban(tasks, { now: NOW, roles: ROLES2, who: "marketer" }), roles: ROLES2 });
  assert.ok(
    picked.includes('class="kb-f kb-ld cur"') && picked.includes('data-who="marketer"'),
    "the chosen one is highlighted, clicking again clears the filter",
  );
  assert.ok(
    !kanbanInner({ k: kanban(tasks, { now: NOW, roles: [] }), roles: [] }).includes('class="kb-load"'),
    "no role list — no line",
  );
});

test("the «from» chip: the author role's department color, a human without a role is admin, a signature without a role is grey; in «Мне» mode no arrow to the assignee", () => {
  const dir = task({ author: "директор", role: "director" }),
    mail = task({ author: "письмо", role: null, human: true, assignee: "admin" }),
    site = task({ author: "сайт", role: null, human: false });
  const R = ROLES.map((r) => (r.id === "director" ? { ...r, dept: "hq" } : r));
  const all = kanbanInner({ k: kanban([dir, mail, site], { now: NOW, roles: R, scope: "all" }), roles: R });
  const bySite = all.match(/<span class="kb-from" title="Поставил: сайт">.*?сайт<\/span><\/span><\/span>/)?.[0] || "";
  const byDir =
    all.match(/<span class="kb-from" title="Поставил: директор">.*?директор<\/span><\/a><\/span>/)?.[0] || "";
  const byMail =
    all.match(/<span class="kb-from" title="Поставил человек: письмо">.*?письмо<\/span><\/span><\/span>/)?.[0] || "";
  assert.ok(
    byDir.includes('<span class="av xs" style="--c:#c9d1e0"') &&
      byDir.includes('>Д</span><span class="tc-n">директор') &&
      !byDir.includes("#8b949e"),
    "a role has its department color (Штаб) and the name's letter",
  );
  assert.ok(
    byMail.includes('class="av xs top"') && byMail.includes('>Т</span><span class="tc-n">письмо'),
    "a human without a role is Tyoma: a black tile, as in the thread",
  );
  assert.ok(
    bySite.includes('<span class="av xs" style="--c:#8b949e"') && bySite.includes('>С</span><span class="tc-n">сайт'),
    "no role and not a human — a grey chip",
  );
  assert.ok(
    !/<span class="kb-from"[^>]*>[^]*?<summary/.test(byDir),
    "the author chip is not the assignee change button",
  );
  assert.ok(
    byDir.includes('<a class="tc kb-chip" data-role="director" href="/admin/team/staff/director/" draggable="false"'),
    "a role from «Штат» is a chip linking to its card",
  );
  assert.ok(
    !bySite.includes("<a ") && !byMail.includes("<a "),
    "an author without a role in «Штат» (site, mail) is a chip without a link: there is no card",
  );
  const me = kanbanInner({
    k: kanban([task({ assignee: "admin" })], { now: NOW, roles: ROLES, scope: "me" }),
    roles: ROLES,
  });
  assert.ok(
    me.includes('class="kb-from"') && !me.includes('class="kb-to"'),
    "in «Мне» the author chip is there, no arrow without an assignee",
  );
});

test("a new task's due defaults to tomorrow: from the board date, across month and year ends and clock changes; in the scriptless form and in the window", async () => {
  const { tomorrowOf, newTaskForm, boardConfig, kanbanBody } = await import("../functions/_lib/kanban.mjs");
  assert.equal(tomorrowOf("2026-11-26"), "2026-11-27");
  assert.equal(tomorrowOf("2026-11-30"), "2026-12-01", "across the month end");
  assert.equal(tomorrowOf("2026-12-31"), "2027-01-01", "across the year end");
  assert.equal(
    tomorrowOf("2026-10-25"),
    "2026-10-26",
    "on a clock-change day (a 25-hour day) it is still the next day",
  );
  assert.equal(tomorrowOf("2026-03-29"), "2026-03-30", "and a 23-hour day");
  assert.ok(
    newTaskForm({ roles: ROLES, tomorrow: "2026-11-27" }).includes('<input type="date" name="due" value="2026-11-27">'),
    "the scriptless form has tomorrow's date",
  );
  assert.ok(
    newTaskForm({ roles: ROLES }).includes('<input type="date" name="due">'),
    "no date — an empty field, as before",
  );
  assert.equal(
    boardConfig({ roles: ROLES, tomorrow: "2026-11-27" }).tomorrow,
    "2026-11-27",
    "the script window gets the date in the settings",
  );
  const body = kanbanBody({ k: kanban([task()], { now: NOW, roles: ROLES }), roles: ROLES });
  const today = kanban([task()], { now: NOW, roles: ROLES }).today;
  assert.ok(
    body.includes(`value="${tomorrowOf(today)}"`) &&
      body.includes(`&quot;tomorrow&quot;:&quot;${tomorrowOf(today)}&quot;`),
    "board page: tomorrow by the board's «today», in the form and in the settings",
  );
  const js = (await import("node:fs")).readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('fDue.value = patch.due ?? (isNew ? cfg.tomorrow || "" : d.due)'),
    "the window fills tomorrow for a new task and its own due for an existing one",
  );
});

test("new task: «Кому» defaults to ceo, in the scriptless form and in the window; no ceo (fired, «planned») — empty choice", async () => {
  const { defaultAssignee } = await import("../functions/_lib/kanban.mjs");
  const R = [...ROLES, { id: "strateg", name: "Стратег", kind: "ceo", state: "active" }];
  assert.equal(defaultAssignee(R), "strateg");
  assert.equal(defaultAssignee(ROLES), "", "no ceo — empty");
  assert.equal(
    defaultAssignee(R.map((r) => (r.kind === "ceo" ? { ...r, state: "fired" } : r))),
    "",
    "ceo fired — empty",
  );
  assert.equal(
    defaultAssignee(R.map((r) => (r.kind === "ceo" ? { ...r, state: "planned" } : r))),
    "",
    "ceo «planned» — cannot get a task, empty",
  );
  const f = newTaskForm({ roles: R });
  assert.ok(
    f.includes('<option value="strateg" selected>Стратег</option>') && !f.includes("выбери исполнителя"),
    "scriptless form: ceo selected, no empty choice",
  );
  assert.ok(
    f.includes('<option value="admin">Тёма</option>') && f.includes('<option value="marketer">'),
    "the other assignees stay in the list",
  );
  assert.equal(
    boardConfig({ roles: R }).assignee,
    "strateg",
    "the script window gets the default assignee in the settings",
  );
  assert.equal(boardConfig({ roles: ROLES }).assignee, "");
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('assignee: roles.has(cfg.assignee) ? cfg.assignee : ""'),
    "the «+ Задача» window fills ceo from the settings",
  );
});

test("start of work: the card shows «запланирована · ДД.ММ.ГГГГ» until the day comes; a field in the scriptless form, in the window and in the thread plan form; form parsing passes start", async () => {
  const k = kanban(
    [task({ start: "2026-11-28" }), task({ start: "2026-11-23" }), task({ start: "2026-11-28", status: "doing" })],
    { now: NOW, roles: ROLES },
  );
  const html = kanbanInner({ k, roles: ROLES });
  assert.equal(
    html.split('class="kb-badge kb-start"').length - 1,
    1,
    "only on an open task whose day has not come yet",
  );
  assert.ok(
    html.includes(
      'title="Начало работы 28.11.2026: исполнитель получит сигнал взяться за задачу в этот день, не раньше">запланирована · 28.11.2026</span>',
    ),
    "the tooltip is in plain words, the date as on the badge",
  );
  assert.ok(
    html.includes("&quot;start&quot;:&quot;2026-11-28&quot;"),
    "the task window gets the start in the card data",
  );
  assert.ok(
    newTaskForm({ roles: ROLES }).includes('<input type="date" name="start"'),
    "the scriptless form has the «Начало работы» field",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    hasCode(js, "start: fStart.value || null") && hasCode(js, "start: fStart.value, metric"),
    "the window sends the start on create and on plan edit",
  );
  assert.ok(js.includes("fStart.value > fDue.value"), "the window does not allow a start after the due");
  const { noteFromRequest, validate } = await import("../functions/_lib/board.mjs");
  const req = new Request("https://daetotyoma.com/admin/dashboard", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      kind: "task",
      title: "позже",
      assignee: "marketer",
      due: "2026-12-05",
      start: "2026-12-01",
    }).toString(),
  });
  const { note } = await noteFromRequest(req, new URL(req.url));
  assert.equal(validate(note).note.start, "2026-12-01");
  assert.match(
    validate({ ...note, start: "2026-12-09" }).error,
    /позже срока проверки/,
    "the same check as the worker's, before calling it",
  );
  const { boardHtml, boardTxt } = await import("../functions/_lib/board.mjs");
  const t = task({ start: "2026-11-28", due: "2026-12-01", score: 0 });
  const page = boardHtml({ thread: { note: t, replies: [] }, roles: ROLES, today: "2026-11-26" });
  assert.ok(
    page.includes('<input type="date" name="start" value="2026-11-28">') && page.includes(">начало 28.11.2026</span>"),
    "thread: the start in the facts and in the plan form",
  );
  assert.match(
    boardTxt({ data: { notes: [t] } }),
    /· начало 2026-11-28 · срок/,
    "for an agent the board text shows the start next to the due",
  );
});

test("start of work defaults to today and comes before the due; the window's quick dues count from the start day (Tyoma's decision 26.11.2026)", async () => {
  const f = newTaskForm({ roles: ROLES, today: "2026-11-26", tomorrow: "2026-11-27" });
  assert.ok(f.includes('<input type="date" name="start" value="2026-11-26"'), "scriptless form: start is today");
  assert.ok(f.indexOf('name="start"') < f.indexOf('name="due"'), "start of work first, then the due");
  assert.ok(
    newTaskForm({ roles: ROLES }).includes('<input type="date" name="start" title='),
    "без даты доски — пустое поле, как раньше",
  );
  const body = kanbanBody({ k: kanban([task()], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(
    body.includes(`name="start" value="${kanban([task()], { now: NOW, roles: ROLES }).today}"`),
    "the board page passes the board's «today» to the form",
  );
  const { boardHtml } = await import("../functions/_lib/board.mjs");
  const page = boardHtml({
    thread: { note: task({ start: "2026-11-28", due: "2026-12-01", score: 0 }), replies: [] },
    roles: ROLES,
    today: "2026-11-26",
  });
  assert.ok(page.indexOf('name="start"') < page.indexOf('name="due"'), "the thread plan has the same order");
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('fStart.value = patch.start ?? (isNew ? today : d.start || "")'),
    "window: a new task starts today, an old one keeps its own",
  );
  assert.ok(
    codeIndex(js, 'fld(phrase("clientBoard.start"), fStart') > 0 &&
      codeIndex(js, 'fld(phrase("clientBoard.start"), fStart') <
        codeIndex(js, 'fldGroup(req(phrase("clientBoard.due"))'),
    "window: start before due",
  );
  assert.ok(!js.includes("fStartChips"), "start of work is just a date, without quick buttons");
  assert.ok(
    js.includes("const dueFrom = () => (fStart.value && fStart.value > today ? fStart.value : today)") &&
      js.includes('phrase("clientBoard.dueAtStart")') &&
      boardWord("dueAtStart") === "в день начала",
    "quick dues count from the start day, labels change",
  );
  assert.ok(js.includes("fDue.value = shiftDay(from, off)"), "a due chosen by chip moves with the start");
});

test("scheduled tasks differ from plain ones: a dashed card, the «запланирована · ДД.ММ.ГГГГ» badge, in the backlog after the ready ones by start day; a counter in the status line (Tyoma's decision 27.11.2026)", () => {
  const ready = task({ level: "someday" }),
    later = task({ start: "2026-11-30", level: "urgent" }),
    sooner = task({ start: "2026-11-25", level: "week" }),
    started = task({ start: "2026-11-23" });
  const k = kanban([later, ready, sooner, started], { now: NOW, roles: ROLES });
  const backlog = k.columns.find((c) => c.id === "backlog");
  assert.deepEqual(
    backlog.cards.map((c) => c.id),
    [started.id, ready.id, sooner.id, later.id],
    "ready ones first (by priority), then scheduled ones by start day, even an urgent one",
  );
  assert.equal(k.counts.scheduled, 2);
  const html = kanbanInner({ k, roles: ROLES });
  assert.equal(html.split(' sched" id="t').length - 1, 2, "the sched class only on the two scheduled cards");
  assert.ok(
    html.includes(`sched" id="t${later.id}"`) && !html.includes(`sched" id="t${started.id}"`),
    "the start day has come — a plain card",
  );
  assert.ok(
    html.includes(`<span class="kb-sched-n">${kbWord("scheduledCount", { count: 2 })}</span>`),
    "the status line shows how many are scheduled",
  );
  assert.ok(
    html.includes(".kb-card.sched{border-style:dashed") === false,
    "styles are in the page CSS, not in the card",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    hasCode(js, 'h("span", { class: "kb-st kb-sched"') &&
      hasCode(js, 'phrase("clientBoard.scheduled", { date: dmy(d.start) })') &&
      boardWord("scheduled") === "запланирована · {date}" &&
      hasCode(js, 'const dmy = (day) => String(day || "").split("-").reverse().join(".")'),
    "the task window has the same badge",
  );
});

test("task type on the board (№425): a badge on every card, «связана: №…», filter chips with counters; ?type= leaves one type and is kept in links", async () => {
  const tasks = [
    task({ task_no: 501, type: "epic", text: "эпик" }),
    task({ task_no: 502, type: "defect", parent_no: 501, related: [503], text: "дефект" }),
    task({ task_no: 503, text: "обычная" }),
    task({ task_no: 504, type: "<x>", text: "чужой тип" }),
  ];
  const all = kanban(tasks, { now: NOW, roles: ROLES, scope: "all" });
  assert.deepEqual(
    all.types,
    { epic: 1, task: 2, defect: 1 },
    "type counters: a task without a type or with an unknown type is «задача»",
  );
  assert.equal(all.type, "");
  const html = kanbanInner({ k: all, roles: ROLES });
  assert.ok(
    html.includes('<span class="kb-badge kb-type type-epic" title="Тип задачи: эпик">эпик</span>') &&
      html.includes('kb-type type-defect" title="Тип задачи: дефект">дефект</span>') &&
      html.includes('kb-type type-task" title="Тип задачи: задача">задача</span>'),
    "the type badge is on every card, in the first line",
  );
  assert.ok(!html.includes("<x>") && !html.includes("type-&lt;x"), "an unknown type does not get into the markup");
  assert.ok(
    html.includes('связана: <a href="/admin/team/board/task/503" draggable="false">№503</a>') &&
      html.includes("часть №501"),
    "links and parent are on the card",
  );
  assert.ok(
    /aria-label="Фильтр по типу задачи">.*эпики <span class="n">1<\/span>.*задачи <span class="n">2<\/span>.*дефекты <span class="n">1<\/span>/s.test(
      html,
    ) && html.includes("type=defect"),
    "type chips with counters and a ?type= link",
  );
  const def = kanban(tasks, { now: NOW, roles: ROLES, scope: "all", type: "defect" });
  assert.deepEqual(
    def.columns.flatMap((c) => c.cards).map((c) => c.no),
    [502],
    "the filter leaves only defects",
  );
  assert.deepEqual(def.types, all.types, "chip counters do not depend on the chosen type");
  const dh = kanbanInner({ k: def, roles: ROLES });
  assert.ok(
    /class="kb-f kb-type type-defect cur" href="[^"]*scope=all"[^>]*aria-current="true"/.test(dh),
    "the chosen chip is marked, clicking again clears the filter",
  );
  assert.ok(
    dh.includes('<input type="hidden" name="type" value="defect">') && /col=doing&amp;type=defect/.test(dh),
    "the type is kept in search and in column counters",
  );
  assert.equal(
    kanban(tasks, { now: NOW, roles: ROLES, scope: "all", type: "nope" }).type,
    "",
    "a foreign ?type= value — no filter",
  );
});
