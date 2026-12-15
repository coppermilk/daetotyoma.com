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
import { ADMIN } from "../shared/phrases/admin.mjs";

/** A phrase of the board script's catalog (public/admin/board.js reads it with phrase("clientBoard.key")). */
const boardWord = (key) => ADMIN.ru.clientBoard[key];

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

test("короткое описание — первая строка без «ЧТО:», длинное — остальное; длинный заголовок режется, текст целиком уходит в длинное", () => {
  assert.equal(titleOf("ЧТО: выложить пост\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел"), "выложить пост");
  assert.equal(
    detailsOf("ЧТО: выложить пост\nЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел"),
    "ЗАЧЕМ: охват\nГОТОВО, КОГДА: вышел",
  );
  assert.equal(detailsOf("просто заголовок"), "", "длинное описание необязательно");
  const long = "я".repeat(200);
  assert.equal([...titleOf(long)].length, 141);
  assert.equal(detailsOf(long), long, "обрезанный заголовок не теряет текст");
  assert.equal(titleOf(null), "");
});

test("приоритет — это уровень задачи: срочно → P1, на неделе → P2, обычная → P3, когда-нибудь → P4; без уровня P3, у задач Тёме P2", () => {
  assert.deepEqual(
    ["urgent", "week", "normal", "someday"].map((level) => priorityOf({ level })),
    [1, 2, 3, 4],
  );
  assert.deepEqual(Object.values(PRIORITY_LEVELS), LEVELS, "уровни доски и воркера — одни и те же");
  assert.equal(priorityOf({ level: "urgent", due: "2026-12-30" }), 1, "срок на приоритет не влияет");
  assert.equal(priorityOf({ due: "2026-11-01" }), 3, "просрочка без уровня — не срочность");
  assert.equal(priorityOf({}, "owner"), 2, "задача Тёме без уровня — «на неделе», как в его списке");
  assert.equal(priorityOf({ level: "someday" }, "owner"), 4);
  assert.equal(priorityOf({ level: "мусор" }), 3, "негодный уровень не считается");
});

test("срок словами: просрочено, сегодня, завтра, дата «до ДД.ММ.ГГГГ»; у принятых подсветки нет", () => {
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

test("колонки: бэклог, в процессе, ревью, сделано; отклонённая — в бэклоге; архив и не задачи не показываются", () => {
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

test("сортировка: приоритет, потом срок (без срока — в конец), потом номер; сделанные — свежие сверху", () => {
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
    "P1 со сроком, P1 без срока; P2 со сроком, P2 без; P3; P4",
  );
  assert.deepEqual(
    k.columns[0].cards.map((x) => x.priority),
    [1, 1, 2, 2, 3, 3, 4],
  );
  assert.equal(k.urgent, 2, "срочных — по всей доске");
  const old = task({ status: "approved", updated_at: "2026-11-20T10:00:00Z" }),
    fresh = task({ status: "approved", updated_at: "2026-11-22T10:00:00Z" });
  assert.deepEqual(ids(kanban([old, fresh], { now: NOW }).columns[3]), [fresh.id, old.id]);
});

test("«Сделано» — принятые за 14 дней; остальные скрыты, но посчитаны для массового архива", () => {
  const t = [
    task({ status: "approved", updated_at: "2026-11-22T10:00:00Z" }),
    task({ status: "approved", updated_at: "2026-10-01T10:00:00Z" }),
  ];
  const k = kanban(t, { now: NOW });
  assert.deepEqual([k.columns[3].cards.length, k.hidden_done, k.approved_all], [1, 1, 2]);
});

test("исполнитель: фильтр по роли и «без исполнителя», счётчики по людям, у карточки всегда видно, кто ответственный", () => {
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
    "принятые в нагрузку не входят",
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
    "число у «Все» от фильтра не зависит",
  );
  assert.equal(
    kanban(t, { now: NOW, roles: ROLES, who: "admin" }).columns[3].cards.length,
    1,
    "фильтр действует и на «Сделано»",
  );
});

test("старые исполнители словом: «админ» и «Admin» узнаются как роль, незнакомое слово — без исполнителя, без списка ролей — как есть", () => {
  const R = ROLES.map((r) => (r.id === "admin" ? { ...r, name: "админ" } : r)); // as in production: the admin role is called «админ»
  assert.deepEqual(
    ["admin", "админ", "Admin", " Директор ", "qwerty", "", null].map((v) => resolveAssignee(v, R).id),
    ["admin", "admin", "admin", "director", null, null, null],
  );
  assert.equal(resolveAssignee("qwerty", R).legacy, "qwerty");
  assert.deepEqual(resolveAssignee("админ", []), { id: "админ", legacy: "" }, "воркер не ответил — не гадаем");
  const k = kanban([task({ assignee: "админ" }), task({ assignee: "admin" }), task({ assignee: "qwerty" })], {
    now: NOW,
    roles: R,
  });
  assert.deepEqual(
    k.people,
    [{ id: "admin", name: "админ", count: 2, dept: null }],
    "одна роль — один тег, а не два «админ»",
  );
  assert.equal(k.unassigned, 1);
  assert.equal(kanban([task({ assignee: "админ" })], { now: NOW, roles: R, who: "admin" }).columns[0].cards.length, 1);
  const html = kanbanInner({ k, roles: R });
  assert.ok(
    html.includes("В задаче записано: qwerty") &&
      html.includes(">кому?</summary>") &&
      html.includes(">назначить</button>"),
  );
});

test("смена исполнителя просит недостающий план: у старой задачи нет «готово, когда» — поле обязательно, есть — не спрашиваем", () => {
  const bare = kanbanInner({ k: kanban([task({ assignee: null })], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(
    /name="expect" maxlength="300" required/.test(bare) &&
      bare.includes('name="due"') &&
      bare.includes('name="metric"') &&
      bare.includes('name="estimate"'),
    "не хватает всего — просим всё",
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
      form.includes(">сменить</button>"),
  );
});

test("кнопки перехода — подмножество машины переходов воркера; в любую колонку из любой есть цепочка без «отклонена» (её ходит скрипт)", () => {
  for (const [from, list] of Object.entries(MOVES))
    for (const to of list) assert.ok(NEXT[from].includes(to), `${from} → ${to}`);
  const cfg = boardConfig({ roles: ROLES });
  assert.deepEqual(cfg.next, NEXT, "скрипт получает машину переходов воркера как есть");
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
  assert.deepEqual(route("open", "approved"), ["done", "approved"], "из бэклога в «Сделано» — через ревью и приёмку");
  assert.deepEqual(route("approved", "doing"), ["open", "doing"]);
  assert.deepEqual(route("rejected", "done"), ["open", "done"]);
});

test("карточка задачи, поставленной в треде: от кого, кому и ссылка на тред (#110 → #111)", () => {
  const sub = task({ parent_id: 110, author: "директор", role: "director", assignee: "marketer" });
  const k = kanban([sub, task({ author: "", role: "admin" })], { now: NOW, roles: ROLES });
  assert.deepEqual([k.columns[0].cards[0].from, k.columns[0].cards[0].parent], ["директор", 110]);
  assert.equal(k.columns[0].cards[1].from, "Тёма", "без подписи — имя роли автора");
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(
    html.includes(
      '<span class="kb-by">от</span><a class="tc kb-chip" data-role="director" href="/admin/team/staff/director/"',
    ) &&
      html.includes(
        '<span class="tc-n">директор</span></a></span><span class="kb-to" aria-hidden="true">→</span><details class="kb-who">',
      ) &&
      html.includes('<a class="kb-badge" href="/admin/dashboard/110" title="Поставлена в треде #110">по #110</a>'),
    "от кого — плашка с аватаркой, как у исполнителя",
  );
  assert.equal(html.split(">по #").length - 1, 1, "у корневой задачи ссылки на тред нет");
});

test("рендер: заголовок и подробности раздельно, чужой текст экранирован, нет скриптов и обработчиков, формы возвращают на доску", () => {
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
    "короткое описание — заголовок карточки",
  );
  assert.ok(
    html.includes('<details class="kb-long"><summary>подробнее</summary>') &&
      html.includes('<b class="fld">ЗАЧЕМ:</b> см. <a href="/admin/dashboard/7">#7</a> &lt;script&gt;'),
    "длинное — под «подробнее», номера — ссылки",
  );
  assert.ok(html.includes("готово, когда: вышел"));
  assert.equal(html.split('class="kb-long"').length - 1, 1, "у карточки без подробностей раскрывашки нет");
  assert.ok(!/<script/i.test(html) && !/\son[a-z]+=/i.test(html), "нет скриптов и обработчиков в атрибутах (CSP)");
  assert.ok(
    html.includes('data-who="marketer"') && html.includes('class="av xs"'),
    "чипы исполнителей с аватаркой отдела",
  );
  assert.ok(
    /<summary class="tc kb-chip"[^>]*title="Кому: маркетолог \(агент[^"]*"[^>]*><span class="av xs"[^>]*>[^<]*<\/span><span class="tc-n">маркетолог<\/span><\/summary>/.test(
      html,
    ) &&
      !html.includes('class="k"') &&
      html.includes(">кому?</summary>"),
    "адресат на каждой карточке: тег с цветом, только имя (кто делает — в подсказке)",
  );
  assert.ok(
    html.includes('class="av xs" style="--c:#8b949e"'),
    "роль без отдела — нейтральная плитка (цвета по отделам — в tests/tchip.test.mjs)",
  );
  assert.ok(
    html.includes(
      '<span class="kb-from" title="Поставил: директор"><span class="kb-by">от</span><a class="tc kb-chip" data-role="director" href="/admin/team/staff/director/" draggable="false" title="директор · карточка роли в «Штате»" style="--dc:',
    ) &&
      html.includes(
        'директор</span></a></span><span class="kb-to" aria-hidden="true">→</span><details class="kb-who">',
      ),
    "на карточке — от кого и кому, подряд, обе плашки с аватаркой; «от» — ссылка на карточку роли",
  );
  assert.ok(
    html.includes("kb-f warn") && html.includes("?who=none") && html.includes("⚠ проверить исполнителя"),
    "пустой исполнитель — в панели фильтров отдельным чипом",
  );
  assert.ok(
    html.includes('<span class="kb-due late" title="срок проверки 22.11.2026">просрочено на 1 дн.</span>') &&
      html.includes("возвратов 2") &&
      html.includes("ответов 3"),
  );
  assert.ok(
    html.includes(">P3 · обычная</button>") && html.includes('class="kb-card p3 '),
    "приоритет — кнопка с названием, цвет — по классу",
  );
  assert.ok(
    html.includes(`action="/admin/dashboard/${t.id}/status/doing?back=board"`) &&
      html.includes(`action="/admin/dashboard/${t.id}/archive?back=board"`) &&
      html.includes(`action="/admin/dashboard/${t.id}/plan?back=board"`),
  );
  assert.ok(
    html.includes(">в процесс →</button>") && html.includes(">← в процесс</button>"),
    "стрелка — по направлению колонок: из бэклога вперёд, с ревью назад",
  );
  assert.ok(
    kanbanInner({ k: kanban([task({ status: "rejected" })], { now: NOW }), roles: ROLES }).includes(
      ">в бэклог</button>",
    ),
    "возврат отклонённой остаётся в той же колонке — без стрелки",
  );
  assert.ok(
    html.includes('draggable="true"') && html.includes(`data-task="{&quot;id&quot;:${t.id},`),
    "данные карточки для окна правки — в атрибуте, а не в скрипте",
  );
  assert.ok(
    html.includes(">принять →</button>") &&
      html.includes('<button type="submit" class="kb-mv mv-rejected">вернуть</button>') &&
      !html.includes("отклонить"),
    "на ревью — принять и вернуть (один словарь действий: STEP_LABELS)",
  );
  for (const r of ["сделано", "не нужна", "заменена", "дубль"]) assert.ok(html.includes(`<option>${r}</option>`), r);
  assert.ok(
    html.includes('срочных: <span class="pr">0</span>') &&
      html.includes("просрочено 1") &&
      html.includes("<b>3</b> бэклог") &&
      html.includes("<b>1</b> ревью"),
    "строка состояния: числа по колонкам, срочные, просрочено",
  );
});

test("страница доски отдаёт скрипту настройки: исполнители с цветом без людей-почты и уволенных, переходы, колонки, приоритеты, причины архива", () => {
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
    "число архива — во вкладке; полоса состояния на месте",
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
    "роль для скрипта доски: буквы, не «верх» штата, не «на связи»",
  );
  assert.deepEqual([adm?.glyph, adm?.top], ["ТЁ", true], "админ — чёрная плитка");
});

test("форма новой задачи: коротко обязательно, подробно нет, исполнитель обязателен и без пустого выбора, уволенные и люди не предлагаются", () => {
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

test("форма отвечает всем полям команды board_post: вид записи, тип, родитель, связи, теги; правила видны до отправки", async () => {
  const { TASK_HINTS, assigneeGroups } = await import("../functions/_lib/kanban.mjs");
  const { MAX_DUE_DAYS } = await import("../workers/go/src/board.mjs");
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  assert.equal(TASK_HINTS.maxDueDays, MAX_DUE_DAYS, "подсказка срока — то же число, что проверяет воркер");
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
    assert.ok(post[field], `команда принимает ${field}`);
    assert.ok(f.includes(`name="${field}"`), `в форме есть поле ${field}`);
  }
  for (const kind of ["task", "note", "idea", "question"])
    assert.ok(f.includes(`<option value="${kind}"`), `что создаём: ${kind}`);
  assert.ok(
    f.includes('<option value="epic">') && f.includes('<option value="defect">'),
    "тип: эпик и дефект — при создании, а не только после",
  );
  assert.ok(
    f.includes('name="due" value="2026-12-02" min="2026-12-01" max="2027-01-30"'),
    "срок: не раньше сегодня и не дальше 60 дней — правило в самом поле",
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
  assert.ok(f.includes("<optgroup label="), "исполнители — группами по отделам");
  assert.ok(assigneeGroups(ROLES).every(([, list]) => list.every((r) => r.state !== "fired" && r.state !== "planned")));
  assert.ok(
    newTaskForm({ roles: ROLES, open: true }).includes('<details class="card kb-new" id="new" open>') &&
      !f.includes('id="new" open'),
    "«+ Создать → Задача» открывает форму сразу",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  for (const part of [
    'label: phrase("clientBoard.kind")',
    'label: phrase("clientBoard.type")',
    'fld(phrase("clientBoard.parent"), fParent',
    'fld(phrase("clientBoard.related"), fRelated',
    "type: fType.value || null, parent_no: fParent.value.trim() || null, related: fRelated.value.trim() || null",
  ])
    assert.ok(hasCode(js, part), `окно задачи: ${part}`);
  assert.deepEqual(
    ["kind", "type", "parent", "related"].map(boardWord),
    ["Что создаём", "Тип", "Часть задачи №", "Связана с №"],
    "подписи окна — из каталога скрипта",
  );
  assert.ok(
    hasCode(js, 'fieldError(fDue, phrase("clientBoard.dueTooFar", { days: H.maxDueDays') &&
      boardWord("dueTooFar").startsWith("Срок дальше {days} дней") &&
      js.includes("aria-invalid"),
    "нарушение правила — словами рядом с полем до отправки",
  );
  assert.ok(
    hasCode(js, "type: fType.value, parent_no: fParent.value.trim(), related:"),
    "правка плана — тот же набор полей: форма и правка — один компонент",
  );
});

test("эпики и подзадачи на доске: чип типа, «часть №N», у эпика — «подзадач 3 из 5» со списком", () => {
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
    "сделано — принятые и сданные; архивные не считаются",
  );
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(
    html.includes("подзадач 2 из 3</summary>") &&
      html.includes('href="/admin/team/board/task/501"') &&
      !html.includes('href="/admin/dashboard/task/') &&
      html.includes("type-epic"),
  );
  assert.ok(html.includes('title="Часть задачи №500">часть №500</a>'), "у подзадачи — ссылка на эпик");
  assert.equal(
    k.columns.flatMap((c) => c.cards).find((c) => c.no === 501).subtasks,
    null,
    "у обычной задачи счётчика нет",
  );
});

test("страницы: архив с «вернуть» и «удалить» под подтверждением, доска показывает ошибку воркера словами", () => {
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
    "у архивной задачи — «удалить» с подтверждением: кнопка записи спрятана под раскрывашкой",
  );
  assert.ok(archiveBody({ tasks: [], roles: ROLES }).includes("В архиве пусто."));
  const ext = 'target="_blank" rel="noopener noreferrer"';
  assert.ok(
    archiveBody({
      tasks: [task({ archived: true, archive_note: "не нужна, см. https://x.example/a.", status: "done" })],
      roles: ROLES,
    }).includes(`см. <a href="https://x.example/a" ${ext}>https://x.example/a</a>.`),
    "адрес в причине архива — ссылка",
  );
  const d = kanbanBody({
    k: kanban([task({ text: "ЧТО: памятка\nГДЕ: (https://wko.at/p.pdf). и #7" })], { now: NOW, roles: ROLES }),
    roles: ROLES,
  });
  assert.ok(
    d.includes(
      `(<a href="https://wko.at/p.pdf" ${ext}>https://wko.at/p.pdf</a>). и <a href="/admin/dashboard/7">#7</a>`,
    ),
    "«подробнее» карточки: адрес и номер — ссылки",
  );
  const b = kanbanBody({ k: kanban([], { now: NOW }), roles: ROLES, error: "Доска не получена: воркер не ответил" });
  assert.ok(b.includes("Доска не получена") && b.includes('id="kb"'));
});

test("разбор формы: title и details склеиваются в один текст — заголовок, пустая строка, подробности", async () => {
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
    "длинное без короткого задачей не становится",
  );
  assert.equal(
    (await post({ title: "заголовок", text: "text главнее" })).note.text,
    "text главнее",
    "прежнее поле text не сломано",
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

test("страница «Команда»: доска по умолчанию, свой CSP со скриптом только с этого адреса, фильтр who, виды без ленты и старые адреса фильтров", async () => {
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
    assert.ok(!/script-src[^;]*unsafe/.test(csp), "inline-скриптов нет");
    // the shared stylesheet loads Inter and JetBrains Mono from /admin/assets/: without font-src they are blocked
    assert.ok(csp.includes("font-src 'self'"), "шрифты админки с этого же адреса");
    const html = await res.text();
    assert.ok(
      html.includes('<script src="/admin/board.js" defer></script>') &&
        !html.includes('class="views"') &&
        html.includes('data-col="backlog"') &&
        !html.includes('<h2 id="feed">'),
    );
    assert.ok(!/<script>/.test(html), "ни одного инлайн-скрипта");
    const q = calls.find(
      (c) => c.method === "GET" && c.path === "/api/board" && c.query.get("limit") === "500" && c.query.has("all"),
    ).query; // its own selection, not team command requests
    assert.deepEqual(
      [q.get("kind"), q.get("limit"), q.get("all")],
      ["task", "500", "1"],
      "задачи одной выборкой, оценённые вниз тоже",
    );
    const mine = await (await hit("?who=admin")).text();
    assert.ok(
      mine.includes('class="kb-f kb-ld cur"') &&
        mine.includes('data-who="admin"') &&
        mine.split('class="kb-card ').length - 1 === 1,
      "у активного чипа ссылка снимает фильтр",
    );
    assert.ok(
      mine.includes("Архив (0)") && calls.some((c) => c.query?.get("archived") === "1"),
      "число архива — отдельной выборкой",
    );
    const legacy = await (await hit("?kind=task&assignee=marketer")).text();
    assert.ok(
      legacy.includes('id="kb"') &&
        legacy.includes('data-who="marketer"') &&
        legacy.includes('class="kb-f kb-ld cur"') &&
        !legacy.includes('id="feed"'),
      "ленты нет: старые адреса фильтров открывают доску, исполнитель — фильтром",
    );
    assert.ok(
      (await (await hit("?view=feed")).text()).includes('id="kb"') &&
        !html.includes(">Лента<") &&
        !html.includes("view=feed"),
      "вкладки «Лента» нет, ?view=feed открывает доску",
    );
    assert.ok(
      (await (await hit("?archived=1&kind=task")).text()).includes("Задачи, убранные с доски"),
      "старый адрес архива ведёт в архив",
    );
    assert.ok((await (await hit("?view=archive")).text()).includes("Задачи, убранные с доски"));
    assert.ok((await (await hit("?view=staff")).text()).includes('class="og-tree"'), "вид штата — граф");
    assert.ok(
      html.includes('<a href="/admin/team/docs/">Документы</a>') && !html.includes("/admin/team/rules/"),
      "«Правила» (бывш. «Регламент») — теперь страница «Что получает агент» внутри пункта «Документы» раздела «Команда»; своего пункта и прежнего адреса в меню нет",
    );
    assert.ok(
      html.includes('<link rel="stylesheet" href="/admin/assets/admin.css?v=') && !/<style[\s>]/.test(html),
      "стили — только общим файлом, встроенного CSS нет",
    );
    const rules = await hit("?view=rules");
    assert.equal(rules.status, 303);
    assert.equal(
      rules.headers.get("location"),
      "/admin/team/docs/start/",
      "?view=rules ведёт на страницу «Что получает агент» (бывш. «Правила»)",
    );
    assert.ok(
      (await (await hit(".json", { headers: { accept: "*/*" } })).text()).includes('"notes"'),
      "JSON ленты — как прежде",
    );
  });
});

test("карточки: перевод статуса, архив и смена исполнителя возвращают на доску (формы) или отвечают JSON (скрипт); правила воркера — текстом", async () => {
  const notes = [task({ status: "open" }), task({ status: "open" })];
  const [a, b] = notes;
  await withBoard(notes, async ({ hit, post, calls }) => {
    const r1 = await post(`/${a.id}/status/doing?back=board`);
    assert.equal(r1.status, 303);
    assert.ok(
      decodeURIComponent(r1.headers.get("location")).startsWith("/admin/team/board/?msg="),
      "форма без скрипта — обратно на доску, а не в тред",
    );
    assert.equal(a.status, "doing");
    const j = await post(`/${a.id}/status/done?back=board`, {}, { accept: "application/json" });
    assert.equal(j.status, 200);
    assert.deepEqual([(await j.json()).ok, a.status], [true, "done"], "скрипту — JSON, ответ не зависит от ?back");
    const bad = await post(`/${b.id}/status/approved?back=board`, {}, { accept: "application/json" });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /не переводят/, "нельзя из бэклога сразу в «Сделано» — решает воркер");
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
      "из архива — обратно в архив",
    );
    await post(`/${a.id}/plan?back=board`, { assignee: "director" });
    assert.equal(a.assignee, "director");
    const evil = await post(`/${a.id}/status/open?back=https://evil.test/`);
    assert.ok(
      evil.headers.get("location").startsWith("/admin/dashboard/"),
      "чужой back игнорируется — возврат только на свои страницы",
    );
    assert.ok(!calls.some((c) => c.path.startsWith("/evil")));
    const foreign = await post(`/${a.id}/status/open?back=board`, {}, { "sec-fetch-site": "cross-site" });
    assert.equal(foreign.status, 403, "чужая форма не принята");
  });
});

test("новая задача: коротко + подробно уходят воркеру одним текстом; без исполнителя — ошибка на доске", async () => {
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

test("всё принятое — в архив: только принятые, причина «сделано», итог числом; остановка на первой ошибке", async () => {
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
      "номера — чтобы скрипт мог вернуть их кнопкой «Отменить»",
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

test("тред несуществующей заметки: в браузере — на доску с сообщением (не петля на тот же адрес), машине — 404", async () => {
  await withBoard([task({})], async ({ hit }) => {
    const res = await hit("/999");
    assert.equal(res.status, 303);
    const to = new URL(res.headers.get("location"), "https://daetotyoma.com");
    assert.deepEqual([to.pathname, to.searchParams.get("msg")], ["/admin/team/board/", "Нет такой заметки"]);
    assert.equal((await hit("/999.json", { headers: { accept: "*/*" } })).status, 404);
  });
});

test("воркер недоступен: страница доски открывается с сообщением и кодом 503, а не уходит в бесконечный редирект", async () => {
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
    assert.equal(res.status, 503, "сервис доски не ответил и копии нет — код ошибки, а не пустая доска с кодом 200");
    assert.equal(res.headers.get("location"), null, "не редирект: страница отвечает сама");
    const html = await res.text();
    assert.ok(html.includes("Доска не получена") && html.includes('id="kb"'));
  } finally {
    globalThis.fetch = real;
  }
});

test("ответы в задаче: из окна задачи и со страницы треда — в тред, назад к ответу; у задачи из треда — тред, где её поставили", async () => {
  const root = task({ status: "open" }),
    sub = task({ parent_id: root.id });
  const html = kanbanInner({ k: kanban([root, sub], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(
    html.includes(
      `&quot;thread&quot;:${root.id},&quot;replies&quot;:0,&quot;no&quot;:null,&quot;thread_no&quot;:null}" draggable`,
    ),
    "окно задачи знает свой тред",
  );
  assert.equal(
    html.split(`&quot;thread&quot;:${root.id},`).length - 1,
    2,
    "и у задачи из треда это тред, где её поставили",
  );
  const cfg = boardConfig({ roles: ROLES });
  assert.deepEqual(
    cfg.replyKinds,
    ["note", "idea", "report", "question"],
    "ответом задачу не поставить: без исполнителя она не записалась бы",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes("reply: (id) => `${base}/${id}/reply`") &&
      js.includes(".json`") &&
      js.includes('phrase("clientBoard.replySend")') &&
      boardWord("replySend") === "Ответить",
    "окно читает тред тем же адресом и пишет туда же, что форма",
  );
  assert.ok(
    !/innerHTML\s*=\s*[^n]/.test(js.replace("root.innerHTML = next.innerHTML", "")),
    "чужой текст ответов — не через innerHTML",
  );

  const notes = [root];
  await withBoard(notes, async ({ post, calls }) => {
    const r = await post(`/${root.id}/reply`, { text: "уточнение от Тёмы", kind: "note" });
    const id = notes.at(-1).id;
    assert.equal(r.status, 303);
    assert.equal(
      r.headers.get("location"),
      `/admin/dashboard/${root.id}?msg=${encodeURIComponent(`Записано: #${id}`)}#r${id}`,
      "назад в тред, к якорю ответа, а не на страницу самого ответа",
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
      "окно задачи получает JSON с номером ответа",
    );
  });
});

test("скрипт доски: внешний файл, роутер отдаёт его после пароля, на чужие адреса не ходит, ничего не исполняет из строк", () => {
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(!/\beval\s*\(|new Function|document\.write|https?:\/\//.test(js), "ни eval, ни чужих адресов");
  assert.ok(js.includes("/status/") && js.includes('hasAttribute("data-kb")'));
  assert.ok(js.includes('Accept: "application/json"'), "ходит за JSON, как MCP и админка");
  const router = readFileSync(new URL("../functions/admin/[[path]].js", import.meta.url), "utf8");
  assert.ok(/STATIC =\s*[^\n]*board\\\.js/.test(router), "файл отдаётся роутером после пароля");
  assert.ok(
    /STATIC =\s*[^\n]*\|team\\\/docs\|/.test(router) && !/STATIC =\s*[^\n]*team\\\/rules/.test(router),
    "«Документы» с «Что получает агент» (/admin/team/docs/start/, бывш. «Правила» /admin/team/rules/) отдаются роутером только после пароля",
  );
  const STATIC = new RegExp(router.match(/const STATIC =\s*\/(.+)\/;/)[1]);
  assert.ok(
    STATIC.test("/team/docs/start/") && STATIC.test("/board.js") && !STATIC.test("/team/rules/"),
    "страница сборки по новому адресу — в списке, прежнего адреса в нём нет (его ведёт moved())",
  );
  assert.deepEqual(
    COLUMNS.map((c) => c.drop),
    ["open", "doing", "done", "approved"],
  );
});

test("окно задачи: «Кому», приоритет, колонка, срок, оценка, теги и вид ответа — чипы, а не выпадающие списки", () => {
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/admin/assets/admin.css", import.meta.url), "utf8");
  assert.ok(!/h\("select"/.test(js), "в скрипте доски выпадающих списков не осталось");
  for (const field of ["who", "priority", "column", "due", "estimate", "replyKind"])
    assert.ok(hasCode(js, `chipPick({ label: phrase("clientBoard.${field}")`), `${boardWord(field)} — чипы`);
  assert.ok(js.includes("tagInput(") && js.includes('type: "radio"'), "теги — чипы, выбор — настоящие радиокнопки");
  assert.ok(
    css.includes(".kb-pick input:checked+.kb-pc") && css.includes(".kb-pick input:focus-visible+.kb-pc"),
    "выбранный чип залит, у фокуса есть кольцо",
  );
  assert.ok(
    !/\.kb-pick[^{]*\{[^}]*display:none/.test(css),
    "радиокнопка не скрыта через display:none — иначе пропадёт с клавиатуры",
  );
});

test("канбан по отделам: чипы отделов, фильтр ?dept=, роли в плане не назначаются", () => {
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
  assert.deepEqual(k.depts, [{ id: "audience", name: "Аудитория", count: 2 }], "чипы — только отделы с задачами");
  assert.deepEqual(
    kanban(t, { now: NOW, roles: R2 }).depts,
    [],
    "без списка отделов чипов нет: своего списка у доски нет",
  );
  assert.equal(
    kanban(t, { now: NOW, roles: R2, departments, dept: "audience" }).columns.flatMap((c) => c.cards).length,
    2,
  );
  assert.equal(
    kanban(t, { now: NOW, roles: R2, departments, dept: "none" }).columns.flatMap((c) => c.cards).length,
    1,
    "без отдела — маркетолог",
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
    "роль в плане не предлагается, подпись чипа — отдел",
  );
});

// ---------- "Me / Agents / All", a calm card, the window on the right ----------

test("заголовок для показа: адресат в начале («Тимлиду сайта · …», «Тёма, …») не повторяется на карточке", () => {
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
    "не адресат — не режем",
  );
  assert.equal(
    shortTitle("Тимлиду · ок", { name: "Тимлид сайта" }),
    "Тимлиду · ок",
    "остаток слишком короткий — не режем",
  );
  assert.equal(
    shortTitle("Тимлиду сайта · правка пути бренда", {}),
    "Тимлиду сайта · правка пути бренда",
    "исполнитель неизвестен — не режем",
  );
  assert.equal(
    shortTitle("Тёмный режим для админки", { owner: true }),
    "Тёмный режим для админки",
    "слово на «Тём…» — не обращение",
  );
  assert.equal(shortTitle("Ответить на письмо", { owner: true }), "Ответить на письмо");
});

test("оценка в минутах: «5 мин», «1,5 ч»; «2 прогона» и пустое — нет числа", () => {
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

test("режимы доски: «Мне» — задачи владельца, «Агентам» — остальные с исполнителем; исполнитель и отдел главнее; без ролей — всё", () => {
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
  assert.deepEqual([me.scope, shown(me)], ["me", 4], "три открытых и одна принятая задача Тёмы");
  assert.deepEqual(
    me.scopes,
    { me: 3, agents: 1, all: 5 },
    "числа переключателя — по незавершённому, от режима не зависят",
  );
  assert.deepEqual(
    me.mine,
    { count: 2, urgent: 1, overdue: 0, minutes: 15, unestimated: 0, review: 1, accept: 0 },
    "«ждёт меня» — то, что надо сделать самому: открытые и в работе, без сданных на проверку; «ждёт приёмки» — отдельным числом",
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
    "только сданная задача прямого подчинённого-агента",
  );
  assert.equal(kanban(sent, { now: NOW, roles: R, scope: "me" }).mine.accept, 1, "число на доске — то же определение");
  assert.equal(
    kanban(sent, { now: NOW, roles: R, scope: "agents", who: "marketer" }).mine.accept,
    1,
    "от режима и фильтров не зависит",
  );
  assert.equal(
    shown(kanban(t, { now: NOW, roles: ROLES, scope: "agents" })),
    1,
    "агентам — с исполнителем-не-владельцем, без «никому»",
  );
  assert.equal(shown(kanban(t, { now: NOW, roles: ROLES, scope: "all" })), 6);
  assert.equal(shown(kanban(t, { now: NOW, roles: ROLES })), 6, "без режима — вся доска (так работала доска раньше)");
  const who = kanban(t, { now: NOW, roles: ROLES, scope: "me", who: "marketer" });
  assert.deepEqual([who.scope, shown(who)], ["all", 1], "выбранный исполнитель главнее режима");
  assert.equal(kanban(t, { now: NOW, roles: ROLES, scope: "me", dept: "none" }).scope, "all", "отдел — тоже");
  assert.deepEqual(
    [kanban(t, { now: NOW, scope: "me" }).scope, shown(kanban(t, { now: NOW, scope: "me" }))],
    ["all", 6],
    "воркер не ответил (ролей нет) — «Мне» не определить, показываем всё",
  );
});

test("«Сделано» показывает последние пять; остальное — «Показать ещё N», счётчик колонки полный", () => {
  const many = Array.from({ length: 8 }, (_, i) => task({ status: "approved", updated_at: `2026-11-22T10:0${i}:00Z` }));
  const k = kanban(many, { now: NOW });
  const done = k.columns[3];
  assert.deepEqual(
    [DONE_SHOWN, done.cards.length, done.total, done.more, k.counts.done, k.approved_all, k.doneAll],
    [5, 5, 8, 3, 8, 8, false],
  );
  assert.equal(done.cards[0].id, many[7].id, "свежие сверху");
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(
    html.includes("Показать ещё 3") &&
      html.includes('href="/admin/team/board/?scope=all&amp;done=all"') &&
      html.includes('<span class="kb-count">8</span>'),
  );
  const all = kanban(many, { now: NOW, doneLimit: Infinity });
  assert.deepEqual([all.columns[3].cards.length, all.doneAll], [8, true]);
  assert.ok(
    kanbanInner({ k: all, roles: ROLES }).includes("Свернуть до 5") &&
      !kanbanInner({ k: all, roles: ROLES }).includes("Показать ещё"),
  );
});

test("доска: переключатель режимов, строка «ждёт меня», в «Мне» нет тега исполнителя, «⋯» на карточке, «всё в архив» только на полной доске", () => {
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
    "три режима, текущий отмечен",
  );
  assert.ok(
    me.includes('<p class="kb-me" role="status"><b>1</b> задача ждёт тебя · ≈ 5 мин</p>') &&
      me.includes('class="kb-cols kb-cols-me"'),
  );
  assert.ok(!me.includes('<details class="kb-who">'), "в «Мне» все задачи свои — тег исполнителя не нужен");
  assert.ok(
    me.includes('<h3 class="kb-title" title="Тёма, ответить на письмо">Ответить на письмо</h3>'),
    "без обращения в заголовке; полный текст — в подсказке",
  );
  assert.ok(
    me.includes('class="kb-more-btn"') && me.includes('class="kb-arch"'),
    "«⋯» для скрипта, а форма «в архив» остаётся для работы без него",
  );
  assert.ok(!me.includes("всё в архив"), "в режиме «Мне» массового архива нет: он забирает принятое со всей доски");
  assert.ok(me.includes("Тебе сейчас ничего не нужно делать") === false);
  const all = kanbanInner({ k: kanban(t, { now: NOW, roles: ROLES, scope: "all" }), roles: ROLES });
  assert.ok(
    all.includes("всё в архив (1)") &&
      all.includes('class="kb-load"') &&
      !all.includes('<details class="kb-filters" open>'),
    "на полной доске есть массовый архив и строка загрузки агентов; фильтры свёрнуты",
  );
  assert.ok(all.includes('<details class="kb-who">'), "в «Все» тег исполнителя на месте");
  assert.ok(
    kanbanInner({ k: kanban(t, { now: NOW, roles: ROLES, who: "marketer" }), roles: ROLES }).includes(
      'class="kb-f kb-ld cur"',
    ),
    "выбран исполнитель — его плашка в строке загрузки подсвечена",
  );
  const none = kanbanInner({
    k: kanban([task({ assignee: "marketer" })], { now: NOW, roles: ROLES, scope: "me" }),
    roles: ROLES,
  });
  assert.ok(none.includes("Тебе сейчас ничего не нужно делать ✓"), "пустое «Мне» — спокойное «ничего не нужно»");
  assert.ok(
    /<a class="kb-f kb-n" href="\/admin\/team\/board\/\?scope=me&amp;col=backlog"[^>]*><b>1<\/b> бэклог<\/a>/.test(me),
    "счётчики полосы состояния — те же числа, что в колонках, и они же фильтры",
  );
  assert.ok(
    all.includes('<a class="kb-f kb-me" href="/admin/team/board/?scope=me"') &&
      all.includes("data-keys-open") &&
      !all.includes("kb-hint"),
    "вне «Мне» плашка ведёт в «Мне»; подсказки клавиш — под «?»",
  );
  const one = kanbanInner({ k: kanban(t, { now: NOW, roles: ROLES, scope: "all", col: "backlog" }), roles: ROLES });
  assert.ok(
    one.includes('class="kb-cols kb-cols-one"') &&
      one.match(/<section class="kb-col"/g).length === 1 &&
      one.includes('class="kb-f kb-n cur" href="/admin/team/board/?scope=all"'),
    "счётчик колонки оставляет одну колонку, повторное нажатие возвращает все",
  );
  assert.equal(kanban(t, { now: NOW, roles: ROLES, col: "nope" }).col, "", "незнакомая колонка — без фильтра");
  assert.ok(
    all.includes('placeholder="фильтр: слова, №задачи, @роль" aria-label="Фильтр доски: слова, номер задачи, роль"') &&
      all.includes('<button type="submit" class="kb-btn">применить</button>') &&
      !/поиск|>найти</i.test(all),
    "поле над доской — «фильтр» с кнопкой «применить», не «поиск»",
  );
  assert.ok(
    /<span class="kb-id"><span class="kb-badge kb-type type-task"[^>]*>задача<\/span><a class="kb-num" href="\/admin\/dashboard\/\d+"/.test(
      me,
    ),
    "номер задачи — внутри карточки (.kb-id), рядом с типом",
  );
  assert.ok(!/<script/i.test(me + all) && !/\son[a-z]+=/i.test(me + all));
});

test("один переключатель вида доски: Мне · Агентам · Все · Заявки · Архив; на «Штате», «Активности» и «Правилах» его нет", () => {
  for (const v of ["staff", "time", "rules", "board", "archive"])
    assert.ok(
      !/kb-arch-btn|kb-seg|Архив \(/.test(headBar("/admin/dashboard", v, { archived: 4 })),
      `${v}: в шапке видов нет`,
    );
  const sw = viewSwitch({ active: "board", scope: "me", counts: { me: 4, agents: 56, all: 65 }, archived: 4 });
  assert.deepEqual(
    [...sw.matchAll(/>(Мне|Агентам|Все|Заявки|Архив)[ <(]/g)].map((m) => m[1]),
    ["Мне", "Агентам", "Все", "Заявки", "Архив"],
    "пять видов одним рядом",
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
    "в архиве отмечен «Архив», режимы — ссылками назад на доску",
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
    "заявок нет — вкладки «Заявки» нет",
  );
  assert.ok(!noTools.includes("view=tools"));
  assert.ok(
    viewSwitch({ active: "tools", tools: 0 }).includes(
      'kb-view on" href="/admin/team/board/?view=tools" aria-current="page">Заявки</a>',
    ),
    "но на самих «Заявках» вкладка остаётся",
  );
  assert.ok(
    viewSwitch({ active: "board", tools: 3 }).includes('href="/admin/team/board/?view=tools">Заявки (3)</a>'),
    "заявки есть — вкладка с числом",
  );
});

test("страница «Команда»: без параметров — «Мне», ?scope= — режим, исполнитель, отдел и поиск открывают всю доску", async () => {
  const notes = [
    task({ status: "open", assignee: "marketer" }),
    task({ status: "doing", assignee: "admin" }),
    task({ status: "open", assignee: null }),
  ];
  await withBoard(notes, async ({ hit }) => {
    const cards = async (path) => (await (await hit(path)).text()).split('class="kb-card ').length - 1;
    assert.equal(await cards(""), 1, "по умолчанию — «Мне»: одна задача Тёмы");
    assert.equal(await cards("?scope=me"), 1);
    assert.equal(await cards("?scope=agents"), 1);
    assert.equal(await cards("?scope=all"), 3);
    assert.equal(await cards("?who=marketer"), 1, "исполнитель — вся доска с фильтром, а не «Мне»");
    assert.equal(await cards("?q=задача"), 3, "поиск идёт по всей доске");
    const html = await (await hit("")).text();
    assert.ok(
      html.includes('data-scope="me"') && html.includes("kb-seg on") && html.includes("<b>1</b> задача ждёт тебя"),
    );
  });
});

test("окно задачи (public/admin/board.js): справа, с крестиком, сверху; в треде последние ответы и «Показать все»; таблицы без innerHTML; «⋯» и ответы открывают окно", () => {
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('class: "kb-x"') &&
      js.includes('"aria-label": phrase("clientBoard.close")') &&
      boardWord("close") === "Закрыть" &&
      js.includes("body.scrollTop = 0"),
    "крестик и открытие сверху",
  );
  assert.ok(
    js.includes("PREVIEW = 3") &&
      hasCode(js, 'phrase("clientBoard.showAll", { count: all.length })') &&
      js.includes('phrase("clientBoard.showLatest")') &&
      boardWord("showAll") === "Показать все {count}",
    "тред: последние три и «Показать все»",
  );
  assert.ok(
    js.includes("function richText") &&
      hasCode(js, 'h("table"') &&
      !/innerHTML\s*=\s*[^n]/.test(js.replace("root.innerHTML = next.innerHTML", "")),
    "таблицы строятся из узлов",
  );
  assert.ok(
    js.includes('".kb-more-btn"') && js.includes('[data-open="thread"]') && js.includes("hint?.thread"),
    "«⋯» и «ответов N» открывают окно",
  );
  assert.ok(
    js.includes("cfg.moves") &&
      js.includes("const NOW_LABELS = cfg.stepLabels ||") &&
      !js.includes("Готово — на проверку") &&
      !js.includes("Взять в работу"),
    "кнопки следующего шага — из машины переходов, слова — из настроек страницы (один словарь с сервером)",
  );
  assert.ok(
    boardConfig({ roles: ROLES }).moves.open.includes("done") &&
      boardConfig({ roles: ROLES }).moveLabels.done === "на ревью",
    "скрипт получает переходы карточки",
  );
  assert.deepEqual(
    STEP_LABELS,
    { open: "В бэклог", doing: "В процесс", done: "На ревью", approved: "Принять", rejected: "Вернуть" },
    "один словарь действий задачи",
  );
  assert.deepEqual(
    STATUS_NAMES,
    { open: "в бэклоге", doing: "в процессе", done: "на ревью", approved: "сделано", rejected: "возврат" },
    "и один словарь статусов — по колонкам доски",
  );
  assert.deepEqual(
    boardConfig({ roles: ROLES }).stepLabels,
    STEP_LABELS,
    "окну задачи слова действий приходят в настройках",
  );
  assert.deepEqual(
    boardConfig({ roles: ROLES }).moveLabels,
    { open: "в бэклог", doing: "в процесс", done: "на ревью", approved: "принять", rejected: "вернуть" },
    "кнопки карточки — те же слова со строчной",
  );
  for (const [to, label] of Object.entries(STEP_LABELS)) {
    const key = `step${to[0].toUpperCase()}${to.slice(1)}`;
    assert.ok(
      js.includes(`${to}: phrase("clientBoard.${key}")`) && boardWord(key) === label,
      `запасной словарь скрипта совпадает с сервером: ${to}`,
    );
  }
});

test("загрузка агентов: бэклог + в процессе на каждом, ревью не считается, свободные — списком, режим и фильтры счёт не меняют", () => {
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
    "сданное — в ревью, принятое не считается; люди и уволенные без задач не показываются",
  );
  assert.deepEqual(kanban(tasks, { now: NOW, roles: ROLES2, scope: "me" }).load, k.load, "режим на загрузку не влияет");
  assert.deepEqual(
    kanban(tasks, { now: NOW, roles: ROLES2, who: "director" }).load,
    k.load,
    "фильтр по исполнителю — тоже",
  );
  const html = kanbanInner({ k, roles: ROLES2 });
  const row = html.match(/<div class="kb-load".*?<\/div>/s)?.[0] || "";
  assert.ok(
    row.includes('data-who="marketer"') &&
      row.includes('style="--p:100%;--dc:') &&
      row.includes('style="--p:33%;--dc:'),
    "полоска — доля от самого загруженного; --dc — цвет отдела для подсветки чипа",
  );
  assert.ok(
    row.includes('title="маркетолог: в бэклоге 2 · в процессе 1 · на ревью 1.'),
    "подсказка — разбивка по колонкам",
  );
  assert.ok(
    row.includes("свободны: ресёрчер") && !row.includes("Тёма") && !row.includes("ушедший"),
    "свободные списком; Тёмы и уволенных в строке нет",
  );
  assert.ok(
    row.includes('href="/admin/team/board/?who=marketer&amp;scope=all"') ||
      row.includes('href="/admin/team/board/?who=marketer"'),
    "нажатие — только его задачи",
  );
  const picked = kanbanInner({ k: kanban(tasks, { now: NOW, roles: ROLES2, who: "marketer" }), roles: ROLES2 });
  assert.ok(
    picked.includes('class="kb-f kb-ld cur"') && picked.includes('data-who="marketer"'),
    "выбранный подсвечен, повторное нажатие снимает фильтр",
  );
  assert.ok(
    !kanbanInner({ k: kanban(tasks, { now: NOW, roles: [] }), roles: [] }).includes('class="kb-load"'),
    "без списка ролей строки нет",
  );
});

test("плашка «от кого»: цвет отдела роли автора, человек без роли — админ, подпись без роли — серая; в режиме «Мне» без стрелки к исполнителю", () => {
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
    "у роли — цвет её отдела (Штаб) и буква имени",
  );
  assert.ok(
    byMail.includes('class="av xs top"') && byMail.includes('>Т</span><span class="tc-n">письмо'),
    "человек без роли — Тёма: чёрная плитка, как в треде",
  );
  assert.ok(
    bySite.includes('<span class="av xs" style="--c:#8b949e"') && bySite.includes('>С</span><span class="tc-n">сайт'),
    "без роли и не человек — серая плашка",
  );
  assert.ok(!/<span class="kb-from"[^>]*>[^]*?<summary/.test(byDir), "плашка автора — не кнопка смены исполнителя");
  assert.ok(
    byDir.includes('<a class="tc kb-chip" data-role="director" href="/admin/team/staff/director/" draggable="false"'),
    "роль из «Штата» — чип ссылкой на её карточку",
  );
  assert.ok(
    !bySite.includes("<a ") && !byMail.includes("<a "),
    "автор без роли в «Штате» (сайт, письмо) — чип без ссылки: карточки нет",
  );
  const me = kanbanInner({
    k: kanban([task({ assignee: "admin" })], { now: NOW, roles: ROLES, scope: "me" }),
    roles: ROLES,
  });
  assert.ok(
    me.includes('class="kb-from"') && !me.includes('class="kb-to"'),
    "в «Мне» плашка автора есть, стрелки без исполнителя нет",
  );
});

test("срок новой задачи по умолчанию — завтра: от даты доски, через конец месяца и года и перевод часов; в форме без скриптов и в окне", async () => {
  const { tomorrowOf, newTaskForm, boardConfig, kanbanBody } = await import("../functions/_lib/kanban.mjs");
  assert.equal(tomorrowOf("2026-11-26"), "2026-11-27");
  assert.equal(tomorrowOf("2026-11-30"), "2026-12-01", "через конец месяца");
  assert.equal(tomorrowOf("2026-12-31"), "2027-01-01", "через конец года");
  assert.equal(
    tomorrowOf("2026-10-25"),
    "2026-10-26",
    "в день перевода часов (25-часовые сутки) — всё равно следующий день",
  );
  assert.equal(tomorrowOf("2026-03-29"), "2026-03-30", "и 23-часовые сутки");
  assert.ok(
    newTaskForm({ roles: ROLES, tomorrow: "2026-11-27" }).includes('<input type="date" name="due" value="2026-11-27">'),
    "форма без скриптов — с датой завтра",
  );
  assert.ok(
    newTaskForm({ roles: ROLES }).includes('<input type="date" name="due">'),
    "без даты — пустое поле, как раньше",
  );
  assert.equal(
    boardConfig({ roles: ROLES, tomorrow: "2026-11-27" }).tomorrow,
    "2026-11-27",
    "окну скрипта дата приходит в настройках",
  );
  const body = kanbanBody({ k: kanban([task()], { now: NOW, roles: ROLES }), roles: ROLES });
  const today = kanban([task()], { now: NOW, roles: ROLES }).today;
  assert.ok(
    body.includes(`value="${tomorrowOf(today)}"`) &&
      body.includes(`&quot;tomorrow&quot;:&quot;${tomorrowOf(today)}&quot;`),
    "страница доски: дата завтра по «сегодня» доски, в форме и в настройках",
  );
  const js = (await import("node:fs")).readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('fDue.value = patch.due ?? (isNew ? cfg.tomorrow || "" : d.due)'),
    "у новой задачи окно подставляет завтра, у существующей — её срок",
  );
});

test("новая задача: «Кому» по умолчанию — ceo, в форме без скриптов и в окне; нет ceo (расстались, «в плане») — выбор пустой", async () => {
  const { defaultAssignee } = await import("../functions/_lib/kanban.mjs");
  const R = [...ROLES, { id: "strateg", name: "Стратег", kind: "ceo", state: "active" }];
  assert.equal(defaultAssignee(R), "strateg");
  assert.equal(defaultAssignee(ROLES), "", "ceo нет — пусто");
  assert.equal(
    defaultAssignee(R.map((r) => (r.kind === "ceo" ? { ...r, state: "fired" } : r))),
    "",
    "с ceo расстались — пусто",
  );
  assert.equal(
    defaultAssignee(R.map((r) => (r.kind === "ceo" ? { ...r, state: "planned" } : r))),
    "",
    "ceo «в плане» — задачу не поставить, пусто",
  );
  const f = newTaskForm({ roles: R });
  assert.ok(
    f.includes('<option value="strateg" selected>Стратег</option>') && !f.includes("выбери исполнителя"),
    "форма без скриптов: ceo выбран, пустого выбора нет",
  );
  assert.ok(
    f.includes('<option value="admin">Тёма</option>') && f.includes('<option value="marketer">'),
    "остальные исполнители остаются в списке",
  );
  assert.equal(
    boardConfig({ roles: R }).assignee,
    "strateg",
    "окну скрипта исполнитель по умолчанию приходит в настройках",
  );
  assert.equal(boardConfig({ roles: ROLES }).assignee, "");
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('assignee: roles.has(cfg.assignee) ? cfg.assignee : ""'),
    "окно «+ Задача» подставляет ceo из настроек",
  );
});

test("начало работы: на карточке «запланирована · ДД.ММ.ГГГГ», пока день не настал; поле в форме без скриптов, в окне и в форме плана треда; разбор формы передаёт start", async () => {
  const k = kanban(
    [task({ start: "2026-11-28" }), task({ start: "2026-11-23" }), task({ start: "2026-11-28", status: "doing" })],
    { now: NOW, roles: ROLES },
  );
  const html = kanbanInner({ k, roles: ROLES });
  assert.equal(
    html.split('class="kb-badge kb-start"').length - 1,
    1,
    "только у открытой задачи, чей день ещё не настал",
  );
  assert.ok(
    html.includes(
      'title="Начало работы 28.11.2026: исполнитель получит сигнал взяться за задачу в этот день, не раньше">запланирована · 28.11.2026</span>',
    ),
    "подсказка — понятным языком, дата как на значке",
  );
  assert.ok(html.includes("&quot;start&quot;:&quot;2026-11-28&quot;"), "окно задачи получает начало в данных карточки");
  assert.ok(
    newTaskForm({ roles: ROLES }).includes('<input type="date" name="start"'),
    "форма без скриптов — поле «Начало работы»",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    hasCode(js, "start: fStart.value || null") && hasCode(js, "start: fStart.value, metric"),
    "окно шлёт начало при создании и при правке плана",
  );
  assert.ok(js.includes("fStart.value > fDue.value"), "окно не даёт поставить начало позже срока");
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
    "та же проверка, что у воркера, до похода к нему",
  );
  const { boardHtml, boardTxt } = await import("../functions/_lib/board.mjs");
  const t = task({ start: "2026-11-28", due: "2026-12-01", score: 0 });
  const page = boardHtml({ thread: { note: t, replies: [] }, roles: ROLES, today: "2026-11-26" });
  assert.ok(
    page.includes('<input type="date" name="start" value="2026-11-28">') && page.includes(">начало 28.11.2026</span>"),
    "тред: начало в фактах и в форме плана",
  );
  assert.match(
    boardTxt({ data: { notes: [t] } }),
    /· начало 2026-11-28 · срок/,
    "агенту в тексте доски — начало рядом со сроком",
  );
});

test("начало работы по умолчанию — сегодня и стоит перед сроком; быстрые сроки окна считаются от дня начала (решение Тёмы 26.11.2026)", async () => {
  const f = newTaskForm({ roles: ROLES, today: "2026-11-26", tomorrow: "2026-11-27" });
  assert.ok(f.includes('<input type="date" name="start" value="2026-11-26"'), "форма без скриптов: начало — сегодня");
  assert.ok(f.indexOf('name="start"') < f.indexOf('name="due"'), "сначала начало работы, потом срок проверки");
  assert.ok(
    newTaskForm({ roles: ROLES }).includes('<input type="date" name="start" title='),
    "без даты доски — пустое поле, как раньше",
  );
  const body = kanbanBody({ k: kanban([task()], { now: NOW, roles: ROLES }), roles: ROLES });
  assert.ok(
    body.includes(`name="start" value="${kanban([task()], { now: NOW, roles: ROLES }).today}"`),
    "страница доски передаёт форме «сегодня» доски",
  );
  const { boardHtml } = await import("../functions/_lib/board.mjs");
  const page = boardHtml({
    thread: { note: task({ start: "2026-11-28", due: "2026-12-01", score: 0 }), replies: [] },
    roles: ROLES,
    today: "2026-11-26",
  });
  assert.ok(page.indexOf('name="start"') < page.indexOf('name="due"'), "в плане треда — тот же порядок");
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('fStart.value = patch.start ?? (isNew ? today : d.start || "")'),
    "окно: у новой задачи начало — сегодня, у старой — её",
  );
  assert.ok(
    codeIndex(js, 'fld(phrase("clientBoard.start"), fStart') > 0 &&
      codeIndex(js, 'fld(phrase("clientBoard.start"), fStart') <
        codeIndex(js, 'fldGroup(req(phrase("clientBoard.due"))'),
    "окно: начало перед сроком",
  );
  assert.ok(!js.includes("fStartChips"), "начало работы — просто дата, без быстрых кнопок");
  assert.ok(
    js.includes("const dueFrom = () => (fStart.value && fStart.value > today ? fStart.value : today)") &&
      js.includes('phrase("clientBoard.dueAtStart")') &&
      boardWord("dueAtStart") === "в день начала",
    "быстрые сроки — от дня начала, подписи меняются",
  );
  assert.ok(js.includes("fDue.value = shiftDay(from, off)"), "срок, выбранный чипом, едет вместе с началом");
});

test("запланированные задачи отличаются от обычных: пунктирная карточка, значок «запланирована · ДД.ММ.ГГГГ», в бэклоге — после готовых, по дню начала; счётчик в строке состояния (решение Тёмы 27.11.2026)", () => {
  const ready = task({ level: "someday" }),
    later = task({ start: "2026-11-30", level: "urgent" }),
    sooner = task({ start: "2026-11-25", level: "week" }),
    started = task({ start: "2026-11-23" });
  const k = kanban([later, ready, sooner, started], { now: NOW, roles: ROLES });
  const backlog = k.columns.find((c) => c.id === "backlog");
  assert.deepEqual(
    backlog.cards.map((c) => c.id),
    [started.id, ready.id, sooner.id, later.id],
    "сначала готовые к работе (по приоритету), потом запланированные — по дню начала, даже срочная",
  );
  assert.equal(k.counts.scheduled, 2);
  const html = kanbanInner({ k, roles: ROLES });
  assert.equal(html.split(' sched" id="t').length - 1, 2, "класс sched — только у двух запланированных карточек");
  assert.ok(
    html.includes(`sched" id="t${later.id}"`) && !html.includes(`sched" id="t${started.id}"`),
    "день начала настал — обычная карточка",
  );
  assert.ok(
    html.includes('<span class="kb-sched-n">запланировано 2</span>'),
    "в строке состояния — сколько запланировано",
  );
  assert.ok(html.includes(".kb-card.sched{border-style:dashed") === false, "стили — в CSS страницы, не в карточке");
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    hasCode(js, 'h("span", { class: "kb-st kb-sched"') &&
      hasCode(js, 'phrase("clientBoard.scheduled", { date: dmy(d.start) })') &&
      boardWord("scheduled") === "запланирована · {date}" &&
      hasCode(js, 'const dmy = (day) => String(day || "").split("-").reverse().join(".")'),
    "в окне задачи — тот же значок",
  );
});

test("тип задачи на доске (№425): значок у каждой карточки, «связана: №…», чипы-фильтр со счётчиками; ?type= оставляет один тип и сохраняется в ссылках", async () => {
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
    "счётчики типов: задача без типа и с неизвестным типом — «задача»",
  );
  assert.equal(all.type, "");
  const html = kanbanInner({ k: all, roles: ROLES });
  assert.ok(
    html.includes('<span class="kb-badge kb-type type-epic" title="Тип задачи: эпик">эпик</span>') &&
      html.includes('kb-type type-defect" title="Тип задачи: дефект">дефект</span>') &&
      html.includes('kb-type type-task" title="Тип задачи: задача">задача</span>'),
    "значок типа — у каждой карточки, в первой строке",
  );
  assert.ok(!html.includes("<x>") && !html.includes("type-&lt;x"), "неизвестный тип в разметку не попадает");
  assert.ok(
    html.includes('связана: <a href="/admin/team/board/task/503" draggable="false">№503</a>') &&
      html.includes("часть №501"),
    "связи и родитель — на карточке",
  );
  assert.ok(
    /aria-label="Фильтр по типу задачи">.*эпики <span class="n">1<\/span>.*задачи <span class="n">2<\/span>.*дефекты <span class="n">1<\/span>/s.test(
      html,
    ) && html.includes("type=defect"),
    "чипы типа со счётчиками и ссылкой ?type=",
  );
  const def = kanban(tasks, { now: NOW, roles: ROLES, scope: "all", type: "defect" });
  assert.deepEqual(
    def.columns.flatMap((c) => c.cards).map((c) => c.no),
    [502],
    "фильтр оставляет только дефекты",
  );
  assert.deepEqual(def.types, all.types, "счётчики чипов от выбранного типа не зависят");
  const dh = kanbanInner({ k: def, roles: ROLES });
  assert.ok(
    /class="kb-f kb-type type-defect cur" href="[^"]*scope=all"[^>]*aria-current="true"/.test(dh),
    "выбранный чип отмечен, повторное нажатие снимает фильтр",
  );
  assert.ok(
    dh.includes('<input type="hidden" name="type" value="defect">') && /col=doing&amp;type=defect/.test(dh),
    "тип сохраняется в поиске и в счётчиках колонок",
  );
  assert.equal(
    kanban(tasks, { now: NOW, roles: ROLES, scope: "all", type: "nope" }).type,
    "",
    "чужое значение ?type= — без фильтра",
  );
});
